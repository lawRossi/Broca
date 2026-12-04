"""端到端（**真进程**）验收：启用/停用扩展不需要重启后端。

`test_extension_hot_toggle.py` 里那 25 条用例跑在 `TestClient` 的内存态上，覆盖不到
「真 uvicorn 监听真端口」这一层：路由表是运行期改的，事件循环是不是真在跑、启动事件
有没有把 host 初始化错、`PUT` 之后**下一条真 HTTP 连接**能不能命中新路由 —— 只有起一个
真的子进程才能证明。计划 `plans/extension-hot-toggle-plan.md` 的 Phase 3（任务 3.1）
要求的正是这个。

被测对象是**生产入口** `app.main:app`（不是手写的 harness）：`app/main.py` 在 import 期
调用 `get_extension_host().mount_app_routes(app, dependencies=[Depends(verify_token)])`，
与运行期 `PUT` 走同一条装配路径。

隔离手段（一条都不能省，否则这测试会去读写真实的 `~/.broca`）：

- `HOME` → 临时目录（`~/.broca` 的兜底路径全部落空）；
- `BROCA_CONFIG` → 临时 `configs.json`（`database_dir` / `log_dir` / `snapshot_home` 全指到
  临时目录；扩展状态文件按契约取 `<broca_config>.parent/extensions.json`，也在临时目录）；
- `BROCA_EXTENSIONS_DIR` → 临时 `extensions/`（只含本测试需要的 fixture 拷贝）；
- `BROCA_SOCKETIO_ENABLED=false`（不抢 6868 端口，也不干扰正在运行的真实服务）；
- 端口用 `socket.bind(("127.0.0.1", 0))` 现取空闲端口，用完 `terminate` → `wait(10)` →
  `kill`，不留孤儿进程。

注意：后端的 `Settings` **只读 `.env` 文件、不读 `os.environ`**（见
`app/core/config.py` 的 `settings_customise_sources`），所以子进程的 CWD 必须是临时目录、
且里面写一份 `.env`；`app` 包靠 `PYTHONPATH=<broca-web/backend>` 解析。
"""

from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path

import httpx
import pytest

BACKEND_DIR = Path(__file__).resolve().parents[1]
FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"
DEMO_ID = "ext-demo"
TWIN_ID = "ext-demo-twin"
BROKEN_ID = "ext-broken"

#: 回环来源：``verify_token`` 对本机请求免鉴权
LOOPBACK = {"X-Real-IP": "127.0.0.1"}
#: 非回环来源：才能断言「动态挂上的路由仍然要 token」
REMOTE = {"X-Real-IP": "8.8.8.8"}

#: 兄弟扩展的生命周期探针：把 `startup()` / `shutdown()` 调用写到文件里。
#: 追加到**临时目录里的副本**（仓库 fixture 原文件一个字节都不改），因为真进程里的
#: 模块级 list 没法从外面读 —— 但「兄弟扩展的钩子有没有被牵连调用」必须被观测到。
_TWIN_PROBE = '''

# --- live-test instrumentation（只存在于临时副本里）---

import os as _os
from pathlib import Path as _Path

_original_startup = startup
_original_shutdown = shutdown


def _log_lifecycle(event: str) -> None:
    target = _os.environ.get("BROCA_LIVE_LIFECYCLE_LOG")
    if not target:
        return
    with _Path(target).open("a", encoding="utf-8") as handle:
        handle.write(f"__EXT_ID__:{event}\\n")


async def startup() -> None:
    await _original_startup()
    _log_lifecycle("startup")


async def shutdown() -> None:
    await _original_shutdown()
    _log_lifecycle("shutdown")
'''

_BROKEN_EXTENSION = '''

# --- G4 子案①：import 就抛错的扩展 ---
import module_that_does_not_exist  # noqa: F401
'''


def _free_port() -> int:
    """取一个当前空闲的本机端口（不写死端口，避免与真实服务/其它测试撞车）。"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _append(path: Path, snippet: str) -> None:
    path.write_text(path.read_text(encoding="utf-8") + snippet, encoding="utf-8")


@dataclass
class LiveServer:
    """一个真 uvicorn 子进程 + 它的临时目录布局。"""

    base_url: str
    root: Path
    process: subprocess.Popen
    log_path: Path
    lifecycle_path: Path
    client: httpx.Client = field(repr=False)

    # --- HTTP ---

    def get(self, path: str, headers: dict[str, str] | None = None) -> httpx.Response:
        return self.client.get(f"{self.base_url}{path}", headers=headers or LOOPBACK)

    def set_enabled(self, extension_id: str, enabled: bool) -> httpx.Response:
        return self.client.put(
            f"{self.base_url}/api/extensions/{extension_id}",
            json={"enabled": enabled},
            headers=LOOPBACK,
        )

    # --- 兄弟扩展的生命周期观测 ---

    def lifecycle_events(self, extension_id: str) -> list[str]:
        """该扩展被调用过的钩子序列，例如 ``['startup']`` / ``['startup', 'shutdown']``。"""
        if not self.lifecycle_path.exists():
            return []
        events = []
        for raw in self.lifecycle_path.read_text(encoding="utf-8").splitlines():
            owner, _, event = raw.partition(":")
            if owner == extension_id and event:
                events.append(event)
        return events

    # --- 诊断 ---

    def server_log(self) -> str:
        try:
            return self.log_path.read_text(encoding="utf-8", errors="replace")
        except OSError:  # pragma: no cover - 只有在日志没生成时才会走到
            return "(uvicorn 日志不可读)"


def _seed_extensions(root: Path) -> Path:
    """铺好临时扩展目录：ext-demo（初始停用）、兄弟 ext-demo-twin、坏扩展 ext-broken。"""
    extensions = root / "extensions"
    extensions.mkdir()
    for fixture in (DEMO_ID, TWIN_ID):
        shutil.copytree(FIXTURES_DIR / fixture, extensions / fixture)
    _append(extensions / TWIN_ID / "backend" / "extension.py", _TWIN_PROBE.replace("__EXT_ID__", TWIN_ID))

    broken = extensions / BROKEN_ID
    (broken / "backend").mkdir(parents=True)
    broken.joinpath("extension.json").write_text(
        json.dumps(
            {
                "id": BROKEN_ID,
                "name": "import 会抛错的扩展",
                "version": "0.0.1",
                "apiVersion": 1,
                "backend": {"entry": "backend/extension.py", "prefix": "/broken"},
            }
        ),
        encoding="utf-8",
    )
    broken.joinpath("backend", "extension.py").write_text(_BROKEN_EXTENSION, encoding="utf-8")
    return extensions


def _write_temp_home(root: Path, extensions: Path, port: int) -> Path:
    """写临时 `configs.json` + `.env`（后端只认 `.env` 文件，不读 os.environ）。"""
    for name in ("home", "data", "logs", "snapshots", "configs"):
        (root / name).mkdir()

    config_path = root / "configs.json"
    config_path.write_text(
        json.dumps(
            {
                "database_dir": str(root / "data"),
                "log_file": str(root / "logs" / "agent.log"),
                "log_dir": str(root / "logs"),
                "log_level": "INFO",
                "llm_config_file": str(root / "configs" / "llm_config.json"),
                "agents_config_dir": str(root / "configs" / "agents"),
                "snapshot_home": str(root / "snapshots"),
            },
            indent=2,
        ),
        encoding="utf-8",
    )

    # 扩展状态文件与 configs.json 同目录（见 app/extensions/state.py）
    (root / "extensions.json").write_text(
        json.dumps({"extensions": {DEMO_ID: {"enabled": False}, BROKEN_ID: {"enabled": False}}}),
        encoding="utf-8",
    )

    (root / ".env").write_text(
        "\n".join(
            [
                "ENV=dev",
                f"PORT={port}",
                "HOST=127.0.0.1",
                "RELOAD=false",
                "BROCA_SOCKETIO_ENABLED=false",
                f"BROCA_CONFIG={config_path}",
                f"BROCA_EXTENSIONS_DIR={extensions}",
                f"SQLITE_DATABASE_PATH=sqlite:///{root / 'data' / 'backend.db'}",
                "",
            ]
        ),
        encoding="utf-8",
    )
    return config_path


def _wait_until_ready(server: LiveServer, *, timeout: float = 20.0) -> None:
    """轮询 `/api/health` 直到 200；子进程中途退出则立刻失败并贴日志。"""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if server.process.poll() is not None:
            raise AssertionError(
                f"uvicorn 在就绪前退出（exit={server.process.returncode}）：\n{server.server_log()}"
            )
        try:
            if server.client.get(f"{server.base_url}/api/health").status_code == 200:
                return
        except httpx.HTTPError:
            pass
        time.sleep(0.2)
    raise AssertionError(f"uvicorn 未在 {timeout:.0f}s 内就绪：\n{server.server_log()}")


@pytest.fixture
def live_server(tmp_path) -> LiveServer:
    """起一个**真** uvicorn 子进程（生产入口 ``app.main:app``），用完彻底收拾干净。"""
    root = tmp_path / "live"
    root.mkdir()
    extensions = _seed_extensions(root)
    port = _free_port()
    _write_temp_home(root, extensions, port)

    log_path = root / "uvicorn.log"
    lifecycle_path = root / "lifecycle.log"

    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join(
        [str(BACKEND_DIR), *([env["PYTHONPATH"]] if env.get("PYTHONPATH") else [])]
    )
    env["HOME"] = str(root / "home")  # 兜底：任何 ~/.broca 回退都落空
    env["BROCA_LIVE_LIFECYCLE_LOG"] = str(lifecycle_path)
    env["PYTHONUNBUFFERED"] = "1"
    env["LITELLM_LOCAL_MODEL_COST_MAP"] = "true"  # 不联网拉计价表
    # 父进程的环境变量不得泄漏进子进程：后端只认 .env，但先清掉更不容易被误用
    env.pop("BROCA_CONFIG", None)
    env.pop("BROCA_EXTENSIONS_DIR", None)
    env.pop("ENV", None)
    env.pop("PORT", None)

    base_url = f"http://127.0.0.1:{port}"
    log_file = log_path.open("wb")
    process = subprocess.Popen(  # noqa: S603 - 参数是常量 + 现取端口，无 shell
        [
            sys.executable,
            "-m",
            "uvicorn",
            "app.main:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--log-level",
            "info",
        ],
        cwd=root,  # CWD 决定读到哪份 .env
        env=env,
        stdout=log_file,
        stderr=subprocess.STDOUT,
        start_new_session=True,  # 独立进程组，兜底 kill 时不会漏掉子进程
    )

    client = httpx.Client(trust_env=False, timeout=10.0)
    server = LiveServer(
        base_url=base_url,
        root=root,
        process=process,
        log_path=log_path,
        lifecycle_path=lifecycle_path,
        client=client,
    )
    try:
        _wait_until_ready(server)
        yield server
    finally:
        client.close()
        _shutdown(process)
        log_file.close()


def _shutdown(process: subprocess.Popen) -> None:
    """Terminate → wait(10) → kill：保证不留孤儿 uvicorn。"""
    if process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=10)
        return
    except subprocess.TimeoutExpired:
        process.kill()
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:  # pragma: no cover - kill 之后不该还活着
        raise AssertionError("uvicorn 子进程在 kill 之后仍未退出") from None


# === 验收脚本第 2–7 步：同一进程里的 404 → 200 → 404 ==========================


@pytest.mark.slow
def test_live_toggle_takes_effect_without_restart(live_server: LiveServer):
    """G1/G2/G3：不动进程，`PUT` 一 enable 端点就通，一 disable 就 404，兄弟不受牵连。

    对应计划「端到端验收脚本」第 2–7 步。
    """
    # 第 2 步：ext-demo 初始停用 → 端点不存在
    assert live_server.get("/api/demo/ping").status_code == 404
    assert live_server.get("/api/health").status_code == 200

    # 兄弟扩展在启动期正常起来（真进程里只能靠探针文件观测钩子）
    assert live_server.get("/api/demo/twin").status_code == 200
    twin_events_before = live_server.lifecycle_events(TWIN_ID)
    assert twin_events_before == ["startup"]

    # 第 3 步：PUT enable → 响应不再声称需要重启
    enabled = live_server.set_enabled(DEMO_ID, True)
    assert enabled.status_code == 200, enabled.text
    payload = enabled.json()["data"]
    assert payload["enabled"] is True
    assert payload["restartRequired"] is False  # 老实现的谎话必须消失
    assert payload["applied"] is True
    assert payload["error"] is None

    # 第 4 步：**不重启进程**，下一次请求就命中新路由
    ping = live_server.get("/api/demo/ping")
    assert ping.status_code == 200, ping.text
    assert ping.json()["data"] == {"pong": True}

    # 第 5 步（G3）：动态挂上的路由鉴权语义与启动期装配一致
    assert live_server.get("/api/demo/ping", headers=REMOTE).status_code == 401
    assert (
        live_server.get(
            "/api/demo/ping", headers={**REMOTE, "Authorization": "Bearer garbage"}
        ).status_code
        == 401
    )
    assert live_server.get("/api/demo/ping", headers=LOOPBACK).status_code == 200

    # 第 6 步（G2）：兄弟扩展的端点与生命周期钩子都没被牵连
    assert live_server.get("/api/demo/twin").status_code == 200
    assert live_server.lifecycle_events(TWIN_ID) == twin_events_before

    # 第 7 步：PUT disable → 同一进程上立即 404，核心照常，兄弟照常
    disabled = live_server.set_enabled(DEMO_ID, False)
    assert disabled.status_code == 200, disabled.text
    assert disabled.json()["data"]["restartRequired"] is False
    assert live_server.get("/api/demo/ping").status_code == 404
    assert live_server.get("/api/health").status_code == 200
    assert live_server.get("/api/demo/twin").status_code == 200
    assert live_server.lifecycle_events(TWIN_ID) == twin_events_before

    # 往返一次（同一个进程里再启用）：证明装卸可重复、不是一次性开关
    assert live_server.set_enabled(DEMO_ID, True).status_code == 200
    assert live_server.get("/api/demo/ping").status_code == 200
    assert live_server.lifecycle_events(TWIN_ID) == twin_events_before

    # 全程没有重启：子进程还是那个 PID
    assert live_server.process.poll() is None


@pytest.mark.slow
def test_broken_extension_does_not_take_down_service(live_server: LiveServer):
    """G4 子案①：启用 import 会抛错的扩展 → `applied:false` + `error`，服务不倒。"""
    assert live_server.get("/api/health").status_code == 200

    response = live_server.set_enabled(BROKEN_ID, True)
    assert response.status_code == 200, response.text  # 不是 500，也不是 404
    payload = response.json()["data"]
    assert payload["applied"] is False
    assert payload["error"], "装载失败必须把原因回给前端（否则「开了没反应」重演）"
    assert "import failed" in payload["error"]
    assert payload["restartRequired"] is False

    # 核心 API 与兄弟扩展照常
    assert live_server.get("/api/health").status_code == 200
    assert live_server.get("/api/demo/twin").status_code == 200

    # 设置页能看到这一行的 error（`GET /api/extensions` 是 UI 的真相来源）
    listed = live_server.get("/api/extensions")
    assert listed.status_code == 200
    rows = {item["id"]: item for item in listed.json()["data"]["extensions"]}
    assert rows[BROKEN_ID]["error"]
    assert rows[BROKEN_ID]["enabled"] is True  # 状态照落盘，不回滚（与启动期语义一致）

    # 状态文件真的写了（先落盘、再装载，见 D6）
    state = json.loads((live_server.root / "extensions.json").read_text(encoding="utf-8"))
    assert state["extensions"][BROKEN_ID]["enabled"] is True

    # 进程还活着
    assert live_server.process.poll() is None
