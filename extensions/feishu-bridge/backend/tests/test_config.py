"""feishu-bridge 配置与状态端点。

装配路径复用**生产代码**：``ExtensionHost`` 加载真实 ``extensions/feishu-bridge``，
``/api`` + ``manifest.prefix`` 的拼装与 ``app/api/__init__.py`` 同形 —— 这样
「``backend.prefix`` 漏写 → status 落到 ``/api/status``」会直接变红，而不是等验收 curl。
"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient

from app.core.config import settings
from app.extensions.host import LoadedExtension

from conftest import BRIDGE_ID, STATUS_PATH, load_bridge  # noqa: E402 - 与 conftest 同目录

FULL_CONFIG: dict[str, Any] = {
    "app_id": "cli_test_app_id_0001",
    "app_secret": "secret_value_0123456789",
    "agent_id": "agent_test_001",
    "text_prefix": "[飞书消息] ",
    "dedup_max": 512,
    "queue_maxsize": 0,
    "client_id": "feishu_bridge",
    "socketio_url": "",
}


_load_bridge = load_bridge


def _build_app(loaded: LoadedExtension) -> FastAPI:
    app = FastAPI()
    api = APIRouter()
    api.include_router(loaded.router, prefix=loaded.manifest.prefix or "")
    app.include_router(api, prefix="/api")
    return app


def _write_config(config_dir: Path, **overrides: Any) -> Path:
    config_dir.mkdir(parents=True, exist_ok=True)
    path = config_dir / f"{BRIDGE_ID}.json"
    values = dict(FULL_CONFIG)
    values.update(overrides)
    path.write_text(json.dumps(values, ensure_ascii=False), encoding="utf-8")
    return path


def _fake_runtime(clients: list[dict[str, Any]] | None) -> SimpleNamespace:
    """伪造 ``app.state.socketio_runtime``（只要 ``_server.get_clients``）。"""
    server = SimpleNamespace(get_clients=lambda: list(clients or []))
    return SimpleNamespace(_server=server)


# --- AC1: 缺配置 → configured:false + 点名字段 + config_path -------------------


def test_status_reports_missing_fields(config_dir: Path):
    loaded = _load_bridge()
    client = TestClient(_build_app(loaded))

    response = client.get(STATUS_PATH)
    assert response.status_code == 200
    data = response.json()

    assert data["configured"] is False
    assert data["running"] is False
    assert data["connected"] is False
    for name in ("app_id", "app_secret", "agent_id"):
        assert name in data["reason"], data["reason"]

    # 首次读取即自动落盘一份可编辑的默认配置
    config_file = config_dir / f"{BRIDGE_ID}.json"
    assert data["config_path"] == str(config_file)
    assert config_file.is_file()
    assert json.loads(config_file.read_text(encoding="utf-8"))["app_secret"] == ""


# --- AC2: running 与 connected 是两件事 --------------------------------------


def test_status_reports_disconnected(config_dir: Path):
    _write_config(config_dir)
    loaded = _load_bridge()
    module = loaded.module
    assert module is not None

    # 配置合法 + 组件已启动，但 Socket.IO 还没连上（冷启动竞态的正常形态）
    module._state["running"] = True
    module._state["client"] = SimpleNamespace(
        connection_info=SimpleNamespace(connected=False)
    )

    client = TestClient(_build_app(loaded))
    data = client.get(STATUS_PATH).json()
    assert data["configured"] is True
    assert data["running"] is True
    assert data["connected"] is False
    assert data["reason"] is None

    # connected 只认 client.connection_info.connected
    module._state["client"] = SimpleNamespace(
        connection_info=SimpleNamespace(connected=True)
    )
    assert client.get(STATUS_PATH).json()["connected"] is True


# --- AC3/AC4: socketio_url 解析链 --------------------------------------------


def test_socketio_url_falls_back_to_system_config(
    config_dir: Path, monkeypatch: pytest.MonkeyPatch
):
    _write_config(config_dir, socketio_url="")
    loaded = _load_bridge()
    client = TestClient(_build_app(loaded))

    import broca.configs as broca_configs

    monkeypatch.setattr(
        broca_configs,
        "get_configs",
        lambda *a, **k: SimpleNamespace(socket_server_url="http://h:1234"),
    )

    data = client.get(STATUS_PATH).json()
    assert data["socketio_url"] == "http://h:1234"


def test_socketio_url_override_wins(config_dir: Path, monkeypatch: pytest.MonkeyPatch):
    _write_config(config_dir, socketio_url="http://override:7777")
    loaded = _load_bridge()
    client = TestClient(_build_app(loaded))

    import broca.configs as broca_configs

    monkeypatch.setattr(
        broca_configs,
        "get_configs",
        lambda *a, **k: SimpleNamespace(socket_server_url="http://h:1234"),
    )

    data = client.get(STATUS_PATH).json()
    assert data["socketio_url"] == "http://override:7777"


def test_socketio_url_falls_back_to_settings_port(
    config_dir: Path, monkeypatch: pytest.MonkeyPatch
):
    """系统配置也没有时，用 ``settings.socketio_port`` 拼回环地址。"""
    _write_config(config_dir, socketio_url="")
    loaded = _load_bridge()
    client = TestClient(_build_app(loaded))

    import broca.configs as broca_configs

    monkeypatch.setattr(
        broca_configs, "get_configs", lambda *a, **k: SimpleNamespace(socket_server_url="")
    )
    monkeypatch.setattr(settings, "socketio_port", 6868)

    assert client.get(STATUS_PATH).json()["socketio_url"] == "http://127.0.0.1:6868"


# --- AC5: agent_online 是纯诊断，缺席为 null ----------------------------------


def test_status_reports_agent_online(config_dir: Path):
    _write_config(config_dir, agent_id="agent_test_001")
    loaded = _load_bridge()
    app = _build_app(loaded)
    client = TestClient(app)

    # socketio_runtime 缺席 → null（不抛、不阻塞启动）
    assert client.get(STATUS_PATH).json()["agent_online"] is None

    app.state.socketio_runtime = _fake_runtime(
        [{"client_id": "someone_else", "client_type": "cli"}]
    )
    assert client.get(STATUS_PATH).json()["agent_online"] is False

    app.state.socketio_runtime = _fake_runtime(
        [{"client_id": "agent_test_001", "client_type": "cli"}]
    )
    assert client.get(STATUS_PATH).json()["agent_online"] is True


# --- 附属断言：掩码 / 校验 / 队列容量 ----------------------------------------


def test_status_masks_secret_and_app_id(config_dir: Path):
    _write_config(config_dir)
    loaded = _load_bridge()
    data = TestClient(_build_app(loaded)).get(STATUS_PATH).json()

    assert data["app_id"] == "cli_te…"
    assert "secret_value" not in json.dumps(data)


def test_validate_reports_bad_socketio_url(config_dir: Path):
    config = _load_bridge().module.config  # type: ignore[union-attr]
    cfg = dict(config.DEFAULTS)
    cfg.update(app_id="a", app_secret="b", agent_id="c", socketio_url="ws://nope")

    problems = config.validate(cfg)
    assert problems and "http" in problems[0]


def test_queue_maxsize_defaults_to_four_times_dedup():
    config = _load_bridge().module.config  # type: ignore[union-attr]
    assert config.resolve_queue_maxsize({"dedup_max": 10, "queue_maxsize": 0}) == 40
    assert config.resolve_queue_maxsize({"dedup_max": 10, "queue_maxsize": 7}) == 7
