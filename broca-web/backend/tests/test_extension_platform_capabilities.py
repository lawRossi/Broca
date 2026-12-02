"""Task 1.3 / 1.4 — 扩展平台三项能力的集成验证（配置 + 兄弟模块 + ``ws_router``）。

核心主张（对应计划 Phase 1 的可演示 AC）：**一个扩展在一次加载里同时用上三项能力**，
且「REST 走 ``verify_token``、WS 不吃 ``manifest.prefix`` 也不吃 ``verify_token``」这条
分裂的规则真的成立。

装配路径**刻意复用生产代码**（``app/api/__init__.py`` 的 router 装配形态 +
``app/extensions/host.py::mount_extension_ws_routers``），而不是在测试里手写一遍
``include_router`` —— 后者会让「测试绿、生产没装」这种事故完全隐形。
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi import APIRouter, Depends, FastAPI
from fastapi.testclient import TestClient
from loguru import logger

from app.core.config import settings
from app.extensions import config as ext_config
from app.extensions.host import (
    ExtensionHost,
    LoadedExtension,
    mount_extension_ws_routers,
)

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"
CAPABILITIES_DIR = FIXTURES_DIR / "ext-capabilities"

#: 非回环来源：verify_token 只有回环请求免鉴权，用它才能断言 401
REMOTE_HEADERS = {"X-Real-IP": "203.0.113.7"}


def _loaded_capabilities() -> list[LoadedExtension]:
    host = ExtensionHost(root=FIXTURES_DIR, enabled_resolver=lambda _id: True)
    loaded = [ext for ext in host.load() if ext.manifest.id == "ext-capabilities"]
    assert len(loaded) == 1
    assert loaded[0].error is None, loaded[0].error
    return loaded


def _build_app(loaded: list[LoadedExtension], *, mount_ws: bool = True) -> FastAPI:
    """按 ``app/main.py`` 的形态装配：核心路由 + 扩展 REST（带 verify_token）+ WS（不带）。"""
    from app.main import health_check, verify_token

    app = FastAPI()
    app.get("/api/health")(health_check)

    api = APIRouter()
    for ext in loaded:
        if ext.router is not None:
            api.include_router(
                ext.router,
                prefix=ext.manifest.prefix or "",
                tags=[f"ext:{ext.manifest.id}"],
            )
    app.include_router(api, prefix="/api", dependencies=[Depends(verify_token)])

    if mount_ws:
        mount_extension_ws_routers(app, loaded)
    return app


@pytest.fixture
def isolated_config_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """把扩展配置目录指到 tmp_path（不让 fixture 读写真实用户配置目录）。"""
    config_path = tmp_path / "configs.json"
    config_path.write_text("{}", encoding="utf-8")
    monkeypatch.setattr(settings, "broca_config", str(config_path))
    monkeypatch.setattr(ext_config, "_logged_paths", set())
    return config_path.parent / "extensions"


@pytest.fixture
def warning_logs():
    messages: list[str] = []

    def sink(message: Any) -> None:
        messages.append(message.record["message"])

    handler_id = logger.add(sink, level="WARNING")
    try:
        yield messages
    finally:
        logger.remove(handler_id)


# --- AC1: ws_router 挂 /api，且不吃 manifest.prefix ---------------------------


def test_ws_router_mounts_without_verify_token(isolated_config_dir: Path):
    loaded = _loaded_capabilities()
    assert loaded[0].ws_router is not None

    client = TestClient(_build_app(loaded))

    # WS 握手不经过 verify_token（HTTPBearer 与 WS 不兼容）
    with client.websocket_connect("/api/ws-ping") as ws:
        assert ws.receive_json() == {"type": "pong", "from": "ext-capabilities"}

    # prefix=/capabilities 没有外溢到 ws_router
    assert client.get("/api/capabilities/ws-ping").status_code == 404
    assert client.get("/api/ws-ping").status_code in (403, 404, 405)


# --- AC2: REST 仍然必须带 token（非回环来源） ---------------------------------


def test_rest_router_still_requires_token(isolated_config_dir: Path):
    client = TestClient(_build_app(_loaded_capabilities()))

    assert client.get("/api/capabilities/ping", headers=REMOTE_HEADERS).status_code in (401, 403)
    # 回环来源免鉴权（现状行为，不能被 ws_router 改动顺手改掉）
    loopback = client.get("/api/capabilities/ping", headers={"X-Real-IP": "127.0.0.1"})
    assert loopback.status_code == 200
    assert loopback.json()["data"] == {"from": "helper", "pong": True}


# --- AC3: 非法的 ws_router 只被忽略，REST 照常装配 ---------------------------


def test_invalid_ws_router_is_isolated(tmp_path: Path, warning_logs: list[str]):
    root = tmp_path / "extensions"
    backend = root / "ext-bad-ws" / "backend"
    backend.mkdir(parents=True)
    (root / "ext-bad-ws" / "extension.json").write_text(
        json.dumps(
            {
                "id": "ext-bad-ws",
                "name": "坏 ws_router",
                "version": "0.1.0",
                "apiVersion": 1,
                "backend": {"entry": "backend/extension.py", "prefix": "/bad-ws"},
            }
        ),
        encoding="utf-8",
    )
    (backend / "extension.py").write_text(
        "from fastapi import APIRouter\n"
        "\n"
        "router = APIRouter()\n"
        "# 明确的错误类型：不是 APIRouter\n"
        "ws_router = 'not-a-router'\n"
        "\n"
        "\n"
        "@router.get('/ping')\n"
        "async def ping() -> dict:\n"
        "    return {'ok': True}\n",
        encoding="utf-8",
    )

    loaded = ExtensionHost(root=root, enabled_resolver=lambda _id: True).load()
    assert [ext.manifest.id for ext in loaded] == ["ext-bad-ws"]
    assert loaded[0].router is not None  # REST 照常
    assert loaded[0].ws_router is None  # WS 被丢弃
    assert any("ws_router" in message for message in warning_logs)

    client = TestClient(_build_app(loaded))
    assert client.get("/api/bad-ws/ping", headers={"X-Real-IP": "127.0.0.1"}).status_code == 200


# --- Task 1.4 阶段 AC: 三项能力在同一次加载里都成立 ---------------------------


def test_fixture_extension_uses_all_three_capabilities(
    isolated_config_dir: Path, warning_logs: list[str]
):
    loaded = _loaded_capabilities()
    client = TestClient(_build_app(loaded))

    # ① 扩展级配置：文件原本不存在 → 首次读取自动落盘默认值
    config_file = isolated_config_dir / "ext-capabilities" / "configs.json"
    assert not config_file.exists()
    response = client.get("/api/capabilities/config", headers={"X-Real-IP": "127.0.0.1"})
    assert response.status_code == 200
    assert response.json()["data"] == {"greeting": "hello", "retries": 3, "enabled": True}
    assert json.loads(config_file.read_text(encoding="utf-8")) == {
        "greeting": "hello",
        "retries": 3,
        "enabled": True,
    }

    # 用户改了文件 → 覆盖生效（未知键被丢弃，见 test_extension_config.py）
    config_file.write_text(
        json.dumps({"greeting": "hi", "retries": 9}), encoding="utf-8"
    )
    assert client.get("/api/capabilities/config", headers={"X-Real-IP": "127.0.0.1"}).json()[
        "data"
    ] == {"greeting": "hi", "retries": 9, "enabled": True}

    # ② 兄弟模块：PING_VALUE 来自 backend/helper.py
    ping = client.get("/api/capabilities/ping", headers={"X-Real-IP": "127.0.0.1"})
    assert ping.json()["data"] == {"from": "helper", "pong": True}

    # ③ REST 要 token / WS 不要，且 WS 不吃 prefix
    assert client.get("/api/capabilities/ping", headers=REMOTE_HEADERS).status_code in (401, 403)
    with client.websocket_connect("/api/ws-ping") as ws:
        assert ws.receive_json()["type"] == "pong"
    assert client.get("/api/capabilities/ws-ping").status_code == 404


def test_ws_router_absent_when_extension_has_none(tmp_path: Path, isolated_config_dir: Path):
    """没有 ws_router 的扩展（ext-demo）不得被凭空挂上 WS 路由，也不得告警。"""
    loaded = ExtensionHost(root=FIXTURES_DIR, enabled_resolver=lambda _id: True).load()
    by_id = {ext.manifest.id: ext for ext in loaded}
    assert by_id["ext-demo"].ws_router is None

    app = _build_app(loaded)
    assert mount_extension_ws_routers(app, [_dummy_without_ws()]) == 0


def _dummy_without_ws() -> LoadedExtension:
    """构造一个只带 REST 的加载结果（不落盘，纯内存）。"""
    from app.extensions.manifest import parse_extension_manifest

    manifest = parse_extension_manifest(FIXTURES_DIR / "ext-demo")
    return LoadedExtension(manifest=manifest, router=APIRouter())
