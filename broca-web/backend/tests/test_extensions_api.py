"""Task 2.2 — 扩展管理 REST（`GET /api/extensions`、`PUT /api/extensions/{id}`）。

隔离要求（仓库 AGENTS.md）：绝不读写真实的 `~/.broca` 或 `broca-web/backend/extensions.json`。
- 状态文件：把 `app.extensions.state.extensions_state_path` monkeypatch 到 `tmp_path`；
  另有一条 autouse 兜底断言，任何用例跑完真实状态文件都必须原封不动。
- 扩展根目录：`ExtensionHost(root=tests/fixtures)`，并通过 monkeypatch 把
  `get_extension_host()` 指向它（管理面本身是核心路由，不经过扩展装配）。
- 配置目录：`_client()` 把 `settings.broca_config` 指到 `tmp_path`（照
  `test_extension_config.py::fake_configs`），于是 `extension_config_dir()` 落在临时目录；
  另有一条 autouse 兜底断言，真实 `~/.broca/configs/extensions` 必须原封不动。
"""

from __future__ import annotations

import json
import shutil
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import extensions as extensions_api
from app.core.config import settings
from app.extensions import host as extension_host
from app.extensions import state as extension_state
from app.extensions.config import extension_config_dir
from app.extensions.host import ExtensionHost

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"
DEMO_ID = "ext-demo"

#: 仓库根的 `extensions/`（`tests` → `backend` → `broca-web` → 仓库根）
REPO_EXTENSIONS_ROOT = Path(__file__).resolve().parents[3] / "extensions"

#: 仓库里现有的 6 个扩展（`has_config` 用例测的是真实清单，不是 fixture）
REPO_EXTENSION_IDS = (
    "feishu-bridge",
    "file-preview",
    "message-search",
    "message-stats",
    "screenshot",
    "voice-input",
)

SUMMARY_KEYS = {
    "id",
    "name",
    "version",
    "loading",
    "hosts",
    "description",
    "enabled",
    "error",
    "has_backend",
    "has_config",
}


@pytest.fixture(autouse=True)
def guard_real_state_file() -> Iterator[Path]:
    """兜底：任何用例都不得改动真实的 extensions.json。"""
    real_path = extension_state.extensions_state_path()
    before = (real_path.exists(), real_path.read_bytes() if real_path.exists() else b"")
    yield real_path
    after = (real_path.exists(), real_path.read_bytes() if real_path.exists() else b"")
    assert after == before, f"测试污染了真实状态文件: {real_path}"


def _snapshot_tree(root: Path) -> dict[str, tuple[str, int, bytes]]:
    """把目录树拍平成「相对路径 → (类型, mtime_ns, 内容)」，用于「没被改动」的断言。"""
    if not root.exists():
        return {}
    snapshot: dict[str, tuple[str, int, bytes]] = {}
    for path in sorted(root.rglob("*")):
        stat = path.stat()
        if path.is_file():
            snapshot[str(path.relative_to(root))] = ("file", stat.st_mtime_ns, path.read_bytes())
        else:
            snapshot[str(path.relative_to(root))] = ("dir", stat.st_mtime_ns, b"")
    return snapshot


@pytest.fixture(autouse=True)
def guard_real_config_dir() -> Iterator[Path]:
    """兜底：任何用例都不得改动真实的 `~/.broca/configs/extensions`。"""
    real_dir = Path.home() / ".broca" / "configs" / "extensions"
    before = _snapshot_tree(real_dir)
    yield real_dir
    assert _snapshot_tree(real_dir) == before, f"测试污染了真实配置目录: {real_dir}"


@pytest.fixture
def state_path(tmp_path, monkeypatch) -> Path:
    """把状态文件重定向到 tmp_path（不存在，由 PUT 创建）。"""
    target = tmp_path / "extensions.json"
    monkeypatch.setattr(extension_state, "extensions_state_path", lambda: target)
    return target


def _client(
    monkeypatch,
    root: Path,
    tmp_path: Path,
    *,
    enabled: bool = True,
    resolver=None,
) -> TestClient:
    """构造只挂 extensions router 的 TestClient。

    `tmp_path` 用来把 `settings.broca_config` 重定向到临时 `configs.json`，于是
    `extension_config_dir()` = `tmp_path/extensions`（空的、每条用例独立）——
    这是「绝不触碰真实 `~/.broca`」的隔离手段，写在 `_client()` 里保证每次调用都生效。

    `enabled=False` 让 `host.load()` 跳过所有后端扩展的 import（测真实仓库扩展时用，
    避免 import 副作用污染用例）。
    """
    monkeypatch.setattr(settings, "broca_config", str(tmp_path / "configs.json"))
    # resolver=None → 用**真实状态真源**（extensions.json，已被 state_path fixture 重定向
    # 到 tmp）：常量 lambda 会让 host 把「PUT 停用」继续看成「启用」，`applied` 就成了
    # 假值 —— 那种 harness 与生产不一致，且会把热装卸的 bug 藏起来。
    host = ExtensionHost(
        root=root, enabled_resolver=resolver or (lambda _extension_id: enabled)
    )
    monkeypatch.setattr(extension_host, "get_extension_host", lambda: host)
    app = FastAPI()
    app.include_router(extensions_api.router, prefix="/api")
    return TestClient(app)


def _repo_client(monkeypatch, tmp_path: Path) -> TestClient:
    """挂在**仓库真实** `extensions/` 上的列表客户端（后端加载全部跳过）。"""
    return _client(monkeypatch, REPO_EXTENSIONS_ROOT, tmp_path, enabled=False)


def _list_by_id(client: TestClient) -> dict[str, dict]:
    resp = client.get("/api/extensions")
    assert resp.status_code == 200
    return {item["id"]: item for item in resp.json()["data"]["extensions"]}


@pytest.fixture
def client(state_path, monkeypatch, tmp_path) -> TestClient:
    return _client(monkeypatch, FIXTURES_DIR, tmp_path, resolver=extension_state.is_enabled)


def test_list_extensions_includes_fixture_extension(client):
    resp = client.get("/api/extensions")
    assert resp.status_code == 200
    body = resp.json()
    assert body["code"] == 200

    extensions = body["data"]["extensions"]
    # fixtures 根目录里还有 ext-capabilities（Phase 1 平台能力集成 fixture）与
    # ext-demo-twin（热装卸计划 Phase 1 的「兄弟扩展」fixture，与 ext-demo 共用
    # /demo 前缀）；列表顺序 = 目录名排序，三者都必须被列出（不是"只列 ext-demo"）。
    assert [item["id"] for item in extensions] == ["ext-capabilities", DEMO_ID, "ext-demo-twin"]

    item = next(entry for entry in extensions if entry["id"] == DEMO_ID)
    assert set(item) == SUMMARY_KEYS
    assert item["name"] == "扩展示例"
    assert item["version"] == "0.1.0"
    assert item["loading"] == "builtin"
    assert item["hosts"] == ["web", "vscode"]
    assert item["description"]
    # 从未写过 override → 默认启用
    assert item["enabled"] is True
    assert item["error"] is None
    assert item["has_backend"] is True


def test_put_extension_writes_state_file(client, state_path):
    assert not state_path.exists()

    resp = client.put(f"/api/extensions/{DEMO_ID}", json={"enabled": False})
    assert resp.status_code == 200
    # restartRequired 恒为 false：卸下路由是运行期动作，不再要求重启后端。
    # 该扩展此刻没被装载/挂载（管理面单测不装配扩展路由）→ 目标状态本就到位，
    # 于是 applied=True、error=None。
    assert resp.json()["data"] == {
        "id": DEMO_ID,
        "enabled": False,
        "restartRequired": False,
        "applied": True,
        "error": None,
    }

    stored = json.loads(state_path.read_text(encoding="utf-8"))
    assert stored == {"extensions": {DEMO_ID: {"enabled": False}}}

    # 管理面不受扩展启停影响：停用后列表仍可读，且如实反映 enabled=false
    listed = client.get("/api/extensions").json()["data"]["extensions"]
    by_id = {item["id"]: item for item in listed}
    assert by_id[DEMO_ID]["enabled"] is False
    assert by_id["ext-capabilities"]["enabled"] is True  # 别的扩展不受影响


def test_put_unknown_extension_returns_404_and_does_not_write(client, state_path):
    resp = client.put("/api/extensions/no-such-ext", json={"enabled": False})
    assert resp.status_code == 404
    assert not state_path.exists()


def test_put_is_idempotent(client, state_path):
    for _ in range(2):
        resp = client.put(f"/api/extensions/{DEMO_ID}", json={"enabled": False})
        assert resp.status_code == 200
        assert resp.json()["data"]["enabled"] is False

    stored = json.loads(state_path.read_text(encoding="utf-8"))
    assert stored == {"extensions": {DEMO_ID: {"enabled": False}}}


def test_put_rejects_non_boolean_enabled(client, state_path):
    resp = client.put(f"/api/extensions/{DEMO_ID}", json={"enabled": "maybe"})
    assert resp.status_code == 422
    assert not state_path.exists()


def test_list_reports_load_error_without_500(tmp_path, state_path, monkeypatch):
    """单个扩展 import 失败 → 只体现在 error 字段，列表仍 200。"""
    root = tmp_path / "extensions"
    broken = root / "ext-broken"
    (broken / "backend").mkdir(parents=True)
    broken.joinpath("extension.json").write_text(
        json.dumps(
            {
                "id": "ext-broken",
                "name": "坏的扩展",
                "version": "0.0.1",
                "apiVersion": 1,
                "loading": "builtin",
                "backend": {"entry": "backend/extension.py"},
            }
        ),
        encoding="utf-8",
    )
    broken.joinpath("backend", "extension.py").write_text("import module_that_does_not_exist\n", encoding="utf-8")

    resp = _client(monkeypatch, root, tmp_path).get("/api/extensions")
    assert resp.status_code == 200
    items = resp.json()["data"]["extensions"]
    assert [item["id"] for item in items] == ["ext-broken"]
    assert items[0]["error"] is not None
    assert "import failed" in items[0]["error"]


def _write_front_only(root: Path) -> Path:
    """写一个纯前端扩展目录（没有 backend.entry，形状与 extensions/screenshot 一致）。"""
    directory = root / "ext-front-only"
    directory.mkdir(parents=True)
    directory.joinpath("extension.json").write_text(
        json.dumps(
            {
                "id": "ext-front-only",
                "name": "纯前端扩展",
                "version": "1.0.0",
                "apiVersion": 1,
                "loading": "builtin",
                "hosts": ["web", "vscode"],
                "description": "只有前端贡献，没有后端路由",
            }
        ),
        encoding="utf-8",
    )
    return directory


def test_list_includes_pure_frontend_extension(tmp_path, state_path, monkeypatch):
    """纯前端扩展必须出现在列表里（`has_backend:false`）。

    计划 Task 2.2-AC1 的口径是「列表长度 = 扩展目录数量」；把纯前端扩展丢掉会让
    设置页的截图开关点了没反应（Phase 6 端到端第 12 步）。
    """
    root = tmp_path / "extensions"
    root.mkdir()
    _write_front_only(root)
    shutil.copytree(FIXTURES_DIR / DEMO_ID, root / DEMO_ID)

    client = _client(monkeypatch, root, tmp_path)
    items = client.get("/api/extensions").json()["data"]["extensions"]

    assert [item["id"] for item in items] == ["ext-demo", "ext-front-only"]
    front_only = items[1]
    assert set(front_only) == SUMMARY_KEYS
    assert front_only["has_backend"] is False
    assert front_only["enabled"] is True
    assert items[0]["has_backend"] is True


def test_put_pure_frontend_extension_persists_state(tmp_path, state_path, monkeypatch):
    """纯前端扩展的启停也必须落到后端（真源），否则「跨重启保持」不成立。"""
    root = tmp_path / "extensions"
    root.mkdir()
    _write_front_only(root)

    client = _client(monkeypatch, root, tmp_path)
    resp = client.put("/api/extensions/ext-front-only", json={"enabled": False})
    assert resp.status_code == 200
    # 纯前端扩展：没有后端可装，写状态即完成 → applied=True、error=None
    assert resp.json()["data"] == {
        "id": "ext-front-only",
        "enabled": False,
        "restartRequired": False,
        "applied": True,
        "error": None,
    }

    stored = json.loads(state_path.read_text(encoding="utf-8"))
    assert stored == {"extensions": {"ext-front-only": {"enabled": False}}}

    listed = client.get("/api/extensions").json()["data"]["extensions"]
    assert listed[0]["enabled"] is False


# --- Task 1.2: has_config（设置页「配置」按钮显隐的唯一判定源）-------------------


def test_has_config_is_false_without_config_files(monkeypatch, tmp_path):
    """空配置目录下，仓库真实 `extensions/` 的 6 个扩展 `has_config` 全为 false。

    用的扩展根目录是**仓库根**的 `extensions/`（`REPO_EXTENSIONS_ROOT`），所以断言的是
    真实扩展清单；配置目录被 `_client()` 重定向到本用例的 `tmp_path`（空目录），
    因此「磁盘上没有配置文件」成立。后端加载全部跳过（`enabled=False`），
    否则 import 真实扩展可能顺手写出默认配置，破坏「空目录」这个前提。
    """
    client = _repo_client(monkeypatch, tmp_path)
    config_dir = extension_config_dir()
    assert not config_dir.exists()

    by_id = _list_by_id(client)

    assert set(by_id) == set(REPO_EXTENSION_IDS)
    for extension_id in REPO_EXTENSION_IDS:
        assert by_id[extension_id]["has_config"] is False, f"{extension_id} 不该有配置文件"
    # 只 stat 不写：整个配置目录都还没被创建
    assert not config_dir.exists()


def test_has_config_tracks_file_presence_per_extension(monkeypatch, tmp_path):
    """只给 feishu-bridge 写 `configs.json` → 只有它为 true，其余扩展仍为 false。"""
    client = _repo_client(monkeypatch, tmp_path)
    assert all(item["has_config"] is False for item in _list_by_id(client).values())

    config_path = extension_config_dir() / "feishu-bridge" / "configs.json"
    config_path.parent.mkdir(parents=True)
    config_path.write_text("{}", encoding="utf-8")

    by_id = _list_by_id(client)
    assert by_id["feishu-bridge"]["has_config"] is True
    assert [item_id for item_id, item in by_id.items() if item["has_config"]] == ["feishu-bridge"]
    for other_id in ("file-preview", "message-search", "message-stats", "screenshot", "voice-input"):
        assert by_id[other_id]["has_config"] is False, f"{other_id} 不该被 feishu-bridge 的配置带成 true"


def test_listing_does_not_create_config_files(monkeypatch, tmp_path):
    """连续 3 次列表接口后配置目录仍然空无一物（`has_config` 只 stat 不写）。"""
    client = _repo_client(monkeypatch, tmp_path)
    config_dir = extension_config_dir()
    assert not config_dir.exists()

    for _ in range(3):
        assert client.get("/api/extensions").status_code == 200

    assert not config_dir.exists(), f"列表接口创建了配置目录: {config_dir}"
    assert list(tmp_path.rglob("configs.json")) == []
    assert list(tmp_path.rglob("*.tmp")) == []


# --- Task 1.4: 摘要字段集合与协议契约 ExtensionSummary 严格对齐 ----------------

#: `packages/protocol/src/types/extensions.ts::ExtensionSummary` 的全部键。
#: 后端多一个 / 少一个都必须红 —— 否则前端拿到 `undefined` 而 TS 认为它存在，
#: 症状是「按钮永远不出现」而不是编译错误。
PROTOCOL_SUMMARY_KEYS = {
    "id",
    "name",
    "version",
    "loading",
    "hosts",
    "description",
    "enabled",
    "error",
    "has_backend",
    "has_config",
}


def test_summary_keys_match_protocol_contract(client):
    """`GET /api/extensions` 每条摘要的键集合 == 协议里 `ExtensionSummary` 的键集合。"""
    items = client.get("/api/extensions").json()["data"]["extensions"]
    assert items, "列表不能为空，否则这条断言没有意义"
    for item in items:
        assert set(item) == PROTOCOL_SUMMARY_KEYS, item["id"]
    # 汇总字段本身也必须与协议表一致（防止只改了一处字典）
    assert PROTOCOL_SUMMARY_KEYS == SUMMARY_KEYS
