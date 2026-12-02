"""Task 1.3 — 扩展配置文件 REST（`GET/PUT /api/extensions/{id}/config`）。

核心主张：配置文件的**原文**可以通过 HTTP 读写，而坏输入（非法 JSON / 顶层不是对象 /
超长）连一个字节都不落盘，且没有配置文件的扩展不会被 API 凭空造出一个文件来。

隔离要求（仓库 AGENTS.md）：绝不读写真实的 `~/.broca`。
- 配置目录：`fake_configs` 把 `settings.broca_config` 指到 `tmp_path`，
  于是 `extension_config_dir()` = `tmp_path/extensions`；
  另有一条 autouse 兜底断言，真实 `~/.broca/configs/extensions` 必须原封不动。
- 状态文件：`state_path` 把 `app.extensions.state.extensions_state_path` 指到 `tmp_path`。
- 扩展根目录：默认用**仓库真实**的 `extensions/`（白名单要求真实 id），
  `ExtensionHost(root=..., enabled_resolver=...)` 注入，不启动任何扩展的 `startup()`。

最后一条用例是 G3 的闭环：改配置 → 真实 feishu-bridge 扩展的 `/status` 立刻读到新值
（`/status` 每次请求都重读文件，不发网络请求）。
"""

from __future__ import annotations

import json
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.api import extensions as extensions_api
from app.core.config import settings
from app.core.exception_handlers import http_exception_handler
from app.extensions import config as ext_config
from app.extensions import host as extension_host
from app.extensions import state as extension_state
from app.extensions.config import extension_config_dir
from app.extensions.host import ExtensionHost

#: 仓库根的 `extensions/`（`tests` → `backend` → `broca-web` → 仓库根）
REPO_EXTENSIONS_ROOT = Path(__file__).resolve().parents[3] / "extensions"

#: 有配置文件的扩展（feishu-bridge 的 DEFAULTS 里就有凭据）
BRIDGE_ID = "feishu-bridge"

#: 没有配置文件的扩展（纯前端，从未生成过 `configs.json`）
NO_CONFIG_ID = "file-preview"


# --- 隔离 ----------------------------------------------------------------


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
def fake_configs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """把扩展配置目录指到 `tmp_path`，顺带重置「已生成默认配置」的日志去重集合。"""
    config_path = tmp_path / "configs.json"
    monkeypatch.setattr(settings, "broca_config", str(config_path))
    monkeypatch.setattr(ext_config, "_logged_paths", set())
    return extension_config_dir()


@pytest.fixture(autouse=True)
def state_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """状态文件也重定向到 `tmp_path`（本文件不写状态，纯粹不碰真实文件）。"""
    target = tmp_path / "extensions.json"
    monkeypatch.setattr(extension_state, "extensions_state_path", lambda: target)
    return target


# --- 装配 ----------------------------------------------------------------


def _host(enabled: Callable[[str], bool] | None = None) -> ExtensionHost:
    """在**仓库真实** `extensions/` 上的宿主（`enabled` 决定哪些扩展会被 import）。"""
    return ExtensionHost(root=REPO_EXTENSIONS_ROOT, enabled_resolver=enabled or (lambda _id: True))


def _build_client(host: ExtensionHost, monkeypatch: pytest.MonkeyPatch, *, mount_backends: bool = False) -> TestClient:
    """只挂 extensions router（可选：把宿主已加载的扩展路由按 manifest.prefix 一起挂上）。

    `mount_backends=True` 时的拼装与生产 `app/api/__init__.py` 同形
    （`/api` + `manifest.prefix`），这样「prefix 漏写」这类错会直接变红。
    异常处理器也照 `app/main.py` 注册：错误体必须是 `ApiResponse` 形状（`msg` 字段），
    前端/VS Code 才能统一解析。
    """
    monkeypatch.setattr(extension_host, "get_extension_host", lambda: host)
    app = FastAPI()
    app.add_exception_handler(HTTPException, http_exception_handler)
    app.include_router(extensions_api.router, prefix="/api")
    if mount_backends:
        for entry in host.load():
            if entry.router is not None:
                app.include_router(entry.router, prefix=f"/api{entry.manifest.prefix or ''}")
    return TestClient(app)


def _client(monkeypatch: pytest.MonkeyPatch, *, enabled: Callable[[str], bool] | None = None) -> TestClient:
    """常规用例的客户端：真实扩展清单，但一个后端都不 import。"""
    return _build_client(_host(enabled), monkeypatch)


def _write_config(text: str, extension_id: str = BRIDGE_ID) -> Path:
    """预置一份配置文件（PUT 不会为没有配置文件的扩展创建它）。"""
    path = extension_config_dir() / extension_id / "configs.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


# --- AC1: 原文往返 ----------------------------------------------------------


def test_put_then_get_roundtrips_text_verbatim(fake_configs: Path, monkeypatch):
    """PUT 一份合法内容后再 GET：响应 content 与磁盘文件都**逐字符**相同。"""
    _write_config("{}")
    client = _client(monkeypatch)

    # 刻意带上不规则缩进 + 尾随换行：任何「解析后重新序列化」的实现都会改掉它
    content = '{\n  "client_id":   "feishu_bridge",\n\t"socketio_url": ""\n}\n'

    put = client.put(f"/api/extensions/{BRIDGE_ID}/config", json={"content": content})
    assert put.status_code == 200, put.text
    put_data = put.json()["data"]
    assert put_data["id"] == BRIDGE_ID
    expected_path = fake_configs / BRIDGE_ID / "configs.json"
    assert put_data["path"] == str(expected_path)
    assert expected_path.read_text(encoding="utf-8") == content

    got = client.get(f"/api/extensions/{BRIDGE_ID}/config")
    assert got.status_code == 200, got.text
    got_data = got.json()["data"]
    assert got_data["id"] == BRIDGE_ID
    assert got_data["path"] == str(expected_path)
    assert got_data["content"] == content
    assert expected_path.read_text(encoding="utf-8") == content


# --- AC2: 覆盖前备份 --------------------------------------------------------


def test_overwrite_keeps_previous_content_in_bak(fake_configs: Path, monkeypatch):
    """连续写两次后，`configs.json.bak` 的内容等于**第一次**写入的内容。"""
    _write_config("{}")
    client = _client(monkeypatch)

    first = '{"client_id": "first"}\n'
    second = '{"client_id": "second"}\n'

    assert client.put(f"/api/extensions/{BRIDGE_ID}/config", json={"content": first}).status_code == 200
    assert client.put(f"/api/extensions/{BRIDGE_ID}/config", json={"content": second}).status_code == 200

    path = fake_configs / BRIDGE_ID / "configs.json"
    backup = path.with_name(path.name + ".bak")
    assert path.read_text(encoding="utf-8") == second
    assert backup.read_text(encoding="utf-8") == first


# --- AC3: 坏 JSON 不落盘 ----------------------------------------------------


def test_put_rejects_invalid_json_without_touching_the_file(fake_configs: Path, monkeypatch):
    """`{"a":` 与 `[1,2]` 都返回 400，磁盘文件的字节与 mtime_ns 均未变化。"""
    original = '{"client_id": "feishu_bridge", "socketio_url": ""}\n'
    path = _write_config(original)
    before_stat = path.stat()
    before_bytes = path.read_bytes()

    client = _client(monkeypatch)

    for bad in ('{"a":', "[1,2]"):
        resp = client.put(f"/api/extensions/{BRIDGE_ID}/config", json={"content": bad})
        assert resp.status_code == 400, f"{bad!r} 应被拒绝，实际 {resp.status_code}"
        assert path.read_bytes() == before_bytes
        assert path.stat().st_mtime_ns == before_stat.st_mtime_ns
        # 也不该留下备份或临时文件（校验在写之前）
        assert not path.with_name(path.name + ".bak").exists()
        assert not path.with_name(path.name + ".tmp").exists()

    message = client.put(f"/api/extensions/{BRIDGE_ID}/config", json={"content": '{"a":'}).json()
    assert "JSON 解析失败" in message["msg"]
    assert (
        "顶层必须是 JSON 对象"
        in client.put(f"/api/extensions/{BRIDGE_ID}/config", json={"content": "[1,2]"}).json()["msg"]
    )


# --- AC4: 未知 id 不写任何东西 ----------------------------------------------


def test_unknown_extension_returns_404_and_writes_nothing(fake_configs: Path, monkeypatch):
    """未知扩展 id 的 GET 与 PUT 都 404，且配置目录下没有新文件/新目录。"""
    client = _client(monkeypatch)

    assert client.get("/api/extensions/no-such-ext/config").status_code == 404
    put = client.put("/api/extensions/no-such-ext/config", json={"content": "{}"})
    assert put.status_code == 404
    assert "扩展不存在" in put.json()["msg"]

    assert not fake_configs.exists(), f"配置目录不该被创建: {fake_configs}"
    assert list(fake_configs.parent.rglob("configs.json")) == []


# --- AC5: 没有配置文件的扩展不被凭空造文件 ----------------------------------


def test_put_refuses_to_create_config_for_extension_without_one(fake_configs: Path, monkeypatch):
    """`file-preview` 从来没有配置文件：PUT 404 且不创建，GET 也 404。"""
    client = _client(monkeypatch)

    assert not (fake_configs / NO_CONFIG_ID).exists()

    put = client.put(f"/api/extensions/{NO_CONFIG_ID}/config", json={"content": '{"a": 1}'})
    assert put.status_code == 404
    assert "没有配置文件" in put.json()["msg"]

    get = client.get(f"/api/extensions/{NO_CONFIG_ID}/config")
    assert get.status_code == 404
    assert "没有配置文件" in get.json()["msg"]

    assert not (fake_configs / NO_CONFIG_ID).exists(), "API 不得为一个没有配置的扩展造文件"
    assert list(fake_configs.rglob("*.json")) == []


# --- AC6: 停用的扩展也改得了配置 --------------------------------------------


def test_config_endpoints_work_for_disabled_extension(fake_configs: Path, monkeypatch):
    """feishu-bridge 停用（`enabled_resolver` 全 false）时 GET/PUT 仍成功。

    白名单必须用 `discover()`：用只看已启用扩展的 `host.load()` 会让「先停用 → 再改配置
    → 重新启用」这条路永远走不通。
    """
    _write_config('{"client_id": "feishu_bridge"}\n')
    host = _host(lambda _extension_id: False)
    assert host.load() == []  # 前置条件：没有任何扩展被加载
    client = _build_client(host, monkeypatch)

    got = client.get(f"/api/extensions/{BRIDGE_ID}/config")
    assert got.status_code == 200, got.text
    assert json.loads(got.json()["data"]["content"]) == {"client_id": "feishu_bridge"}

    content = '{"client_id": "feishu_bridge", "socketio_url": "http://127.0.0.1:7301"}\n'
    put = client.put(f"/api/extensions/{BRIDGE_ID}/config", json={"content": content})
    assert put.status_code == 200, put.text
    assert (fake_configs / BRIDGE_ID / "configs.json").read_text(encoding="utf-8") == content


# --- AC7: G3 闭环 —— 扩展真的读到新配置 -------------------------------------


def test_saved_config_is_read_back_by_the_extension(fake_configs: Path, monkeypatch):
    """通过 API 改 `socketio_url` 后，真实 feishu-bridge 的 `/status` 立刻回报新值。

    不发网络请求：`/status` 每次请求只重读配置文件；扩展的 `startup()`（真正连
    Socket.IO / 飞书）**不会**被路由装配触发，本用例也从不调用它。
    """
    host = _host(lambda extension_id: extension_id == BRIDGE_ID)
    client = _build_client(host, monkeypatch, mount_backends=True)

    loaded = [entry for entry in host.load() if entry.manifest.id == BRIDGE_ID]
    assert len(loaded) == 1, [entry.manifest.id for entry in host.load()]
    assert loaded[0].error is None, loaded[0].error
    bridge_config = loaded[0].module.config

    # PUT 拒绝为没有配置文件的扩展创建文件 —— 所以先按扩展自己的 DEFAULTS 预置一份
    _write_config(json.dumps(bridge_config.DEFAULTS, ensure_ascii=False, indent=2))

    new_url = "http://127.0.0.1:7301"
    content = json.dumps({**bridge_config.DEFAULTS, "socketio_url": new_url}, ensure_ascii=False, indent=2)
    put = client.put(f"/api/extensions/{BRIDGE_ID}/config", json={"content": content})
    assert put.status_code == 200, put.text

    status = client.get(f"/api/{BRIDGE_ID}/status")
    assert status.status_code == 200, status.text
    data = status.json()

    assert data["socketio_url"] == new_url
    assert data["config_error"] is None
    assert data["config_path"].endswith(f"extensions/{BRIDGE_ID}/configs.json")
    assert Path(data["config_path"]).read_text(encoding="utf-8") == content
