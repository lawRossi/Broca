"""ext-capabilities 的后端部分 —— 供 ``tests/test_extension_platform_capabilities.py`` 使用。

一个扩展同时用上 Phase 1 的三项能力：

1. **扩展级配置**：``load_extension_config`` + ``DEFAULTS`` → 缺失时自动落盘一份默认文件。
2. **多文件后端扩展**：``helper.py`` 用 ``load_sibling_module`` 加载（不污染 ``sys.path``）。
3. **WebSocket 路由**：导出 ``ws_router``（挂 ``/api``，不吃 ``backend.prefix``）。

契约同 ``ext-demo``：``router`` 不自带 ``/api`` 前缀，公共前缀由 ``extension.json`` 的
``backend.prefix`` 提供 → REST 最终路径 ``/api/capabilities/ping``；
``ws_router`` 的 ``/ws-ping`` → 最终路径 ``/api/ws-ping``（**不带** ``/capabilities``）。
"""

from __future__ import annotations

from fastapi import APIRouter, WebSocket

from app.extensions.config import load_extension_config
from app.extensions.host import load_sibling_module
from app.schemas.schemas import ApiResponse

helper = load_sibling_module(__file__, "helper")

#: 本扩展的配置键与默认值（也是键白名单）
DEFAULTS: dict[str, object] = {
    "greeting": "hello",
    "retries": 3,
    "enabled": True,
}

router = APIRouter()
ws_router = APIRouter()


def current_config() -> dict[str, object]:
    """读一次配置（文件缺失时由 ``load_extension_config`` 自动生成）。"""
    return load_extension_config("ext-capabilities", DEFAULTS)


@router.get("/ping")
async def ping() -> ApiResponse:
    return ApiResponse.success(helper.PING_VALUE)


@router.get("/config")
async def read_config() -> ApiResponse:
    return ApiResponse.success(current_config())


@ws_router.websocket("/ws-ping")
async def ws_ping(websocket: WebSocket) -> None:
    """最小 WS 端点：接受握手后回一条，立即关闭（fixture 不做鉴权）。"""
    await websocket.accept()
    await websocket.send_json({"type": "pong", "from": "ext-capabilities"})
    await websocket.close()
