import os
from datetime import datetime
from ipaddress import IPv6Address, ip_address
from typing import Any

# 初始化日志（stderr + 文件），必须在任何 import 之后、app 创建之前
from broca.logging_config import init_logging
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from loguru import logger

from app.api import api_router
from app.core.exception_handlers import general_exception_handler, http_exception_handler
from app.core.config import settings
from app.core.socketio_runtime import SocketIOServerConfig, SocketIOServerRuntime
from app.services.auth_service import AuthService

init_logging()

LOCAL_HOSTS = {"127.0.0.1", "::1", "localhost", "0.0.0.0"}  # noqa: S104


def _is_loopback(host: str | None) -> bool:
    """判断请求来源是否为本机回环地址。

    兼容以下情况：
    - 标准 IPv4 回环：127.0.0.1
    - 标准 IPv6 回环：::1
    - IPv4-mapped IPv6 回环：::ffff:127.0.0.1（macOS 双栈默认行为）
    - IPv4-mapped IPv6 回环段：::ffff:127.x.x.x
    """
    if not host:
        return False
    if host in LOCAL_HOSTS:
        return True
    try:
        addr = ip_address(host)
        # Python 的 ipaddress 对 IPv4-mapped IPv6 地址（如 ::ffff:127.0.0.1）
        # 的 is_loopback 始终返回 False，所以需要提取 mapped IPv4 再判断
        if isinstance(addr, IPv6Address) and addr.ipv4_mapped:
            return addr.ipv4_mapped.is_loopback
        return addr.is_loopback
    except ValueError:
        # 非标准 IP 字符串（如 "localhost" 已在 LOCAL_HOSTS 中命中），不匹配
        return False

WHITE_LIST = {
    "/api/auth/login",
    "/api/auth/local-login",
    "/api/health",
}
WHITE_LIST_PREFIXES = {
    "/api/commands",
    # Local media serving for display (<img src> cannot send a Bearer token).
    # Safe: the endpoint enforces a root-directory whitelist + mime whitelist
    # + 50MB cap + path-traversal rejection on its own.
    "/api/files/raw",
}
security = HTTPBearer(auto_error=False)


def verify_token(req: Request, cred: HTTPAuthorizationCredentials = Depends(security)) -> None:
    # 本机请求不做鉴权（nginx 反向代理时通过 X-Real-IP 传递真实客户端 IP）
    # 但如果请求带了有效的 token（如 local-login 签发的），优先使用 token 中的身份
    client_host = req.headers.get("X-Real-IP") or (req.client.host if req.client else None)
    if _is_loopback(client_host):
        if cred:
            try:
                payload = AuthService.decode_access_token(cred.credentials)
                req.state.user_id = payload.get("sub")
                req.state.username = payload.get("username")
                return
            except Exception:  # noqa: S110
                pass  # token 无效，降级为匿名本地用户
        req.state.user_id = None
        req.state.username = None
        return

    path = req.url.path
    if path in WHITE_LIST:
        return
    for prefix in WHITE_LIST_PREFIXES:
        if path.startswith(prefix):
            return
    if not cred:
        raise HTTPException(401, "Unauthorized")
    try:
        payload = AuthService.decode_access_token(cred.credentials)
        req.state.user_id = payload.get("sub")
        req.state.username = payload.get("username")
    except Exception as e:
        raise HTTPException(401, "Unauthorized") from e


# NOTE: auth dependency is applied at the router level (api_router) rather than
# the app level, so that WebSocket routes (e.g. /api/asr/stream) can define
# their own authentication without HTTPBearer interfering.
app = FastAPI()

# 注册全局异常处理器 — 统一所有 API 错误响应为 ApiResponse 格式
app.add_exception_handler(HTTPException, http_exception_handler)  # type: ignore[arg-type]
app.add_exception_handler(Exception, general_exception_handler)

# CORS 中间件 — 允许前端跨域访问（vite preview / nginx 均需）
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_allow_origins.split(","),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
async def setup() -> None:
    """应用启动时初始化"""
    logger.info("Starting up")

    # === 0. 数据目录隔离检查（防止 dev 实例读写生产数据）===
    from app.core.config import check_data_dir_isolation

    leaked = check_data_dir_isolation()
    if leaked:
        logger.warning(
            "ENV=%s 但数据目录指向生产路径: %s — 请检查 BROCA_CONFIG 是否指向 "
            "configs.dev.json（参见 backend/.env.example）",
            settings.env,
            ", ".join(leaked),
        )

    # === 1. 启动 SocketIO Server ===
    enabled = settings.broca_socketio_enabled
    host = settings.broca_socketio_host
    port = settings.socketio_port
    cors = settings.broca_socketio_cors

    app.state.socketio_runtime = SocketIOServerRuntime(
        SocketIOServerConfig(enabled=enabled, host=host, port=port, cors_allowed_origins=cors)
    )
    await app.state.socketio_runtime.start()

    # === 2. 初始化 Runner Manager 并恢复活跃 Session ===
    try:
        from broca.session_runner import RunnerManager

        runner_manager = RunnerManager()
        app.state.runner_manager = runner_manager

        # 注册编排事件处理器（接收 Runner 发回的进度/完成事件）
        from app.services.crew_service import get_crew_service, set_socketio_server

        crew_service = get_crew_service()
        runner_manager.on("crew_event", crew_service.handle_crew_event)

        # 注册 Runner 错误事件处理器（转发到前端）
        async def _on_runner_error(runner_info: Any) -> None:
            """Runner 进程初始化失败或运行异常时，通过 SocketIO 通知前端"""
            socketio_runtime = getattr(app.state, "socketio_runtime", None)
            if not socketio_runtime or not socketio_runtime._server:
                return
            error_msg = getattr(runner_info, "error_message", None) or "Unknown runner error"
            recovery_hint = getattr(runner_info, "recovery_hint", None)
            session_id = getattr(runner_info, "session_id", None)
            if not session_id:
                return
            try:
                from broca.session.models import Message, MessageRole, MessageType

                data = {"content": error_msg, "code": "RUNNER_ERROR", "severity": "error"}
                if recovery_hint:
                    data["recovery_hint"] = recovery_hint
                msg = Message(
                    message_type=MessageType.AGENT_ERROR,
                    role=MessageRole.SYSTEM,
                    subscription=session_id,
                    session_id=session_id,
                    data=data,
                )
                await socketio_runtime._server.send_message(msg, subscription=session_id)
                logger.info("Runner error forwarded to frontend: %s", error_msg)
            except Exception as e:
                logger.error("Failed to forward runner error to frontend: %s", e)

        runner_manager.on("runner_error", _on_runner_error)

        # 孤儿 Turn 收敛 + 补偿广播：崩溃 / 主动停止 / runner_error 后立即把
        # 仍在 active 的 turn 写成终态并推送 turn_end，在线客户端无需刷新。
        # 与上面的 AGENT_ERROR 转发并存：错误通知语义不变，这里只补 turn 终态。
        from app.services.turn_recovery_notifier import register_turn_recovery_handlers

        def _get_socket_server() -> Any:
            runtime = getattr(app.state, "socketio_runtime", None)
            if runtime is None:
                return None
            return getattr(runtime, "_server", None)

        register_turn_recovery_handlers(runner_manager, _get_socket_server)

        # 注入 SocketIO 服务器引用，用于实时推送编排进度到前端
        if app.state.socketio_runtime and app.state.socketio_runtime._server:
            set_socketio_server(app.state.socketio_runtime._server)

        # 启动心跳监控
        await runner_manager.start_heartbeat_monitor()

        # 恢复数据库中所有 active 状态的 Session
        checked = await runner_manager.restore_active_sessions()
        logger.info(f"Startup session check complete: {checked} records verified")

    except Exception:
        logger.exception("Failed to initialize RunnerManager")

    # === 3. 启动扩展（单个扩展抛异常不影响服务启动）===
    try:
        from app.extensions.host import get_extension_host

        app.state.extension_host = get_extension_host()
        await app.state.extension_host.startup()
    except Exception:
        logger.exception("Failed to start extensions")


@app.on_event("shutdown")
async def shutdown() -> None:
    """应用关闭时清理"""
    logger.info("Shutting down")

    # === 1. 关闭 SocketIO Server ===
    runtime = getattr(app.state, "socketio_runtime", None)
    if runtime:
        await runtime.stop()

    # === 2. 关闭所有 Runner 进程 ===
    try:
        runner_manager = getattr(app.state, "runner_manager", None)
        if runner_manager:
            stopped = await runner_manager.shutdown_all()
            logger.info(f"Stopped {stopped} session runners")
    except Exception:
        logger.exception("Failed to shutdown runners")

    # === 3. 释放扩展 ===
    extension_host = getattr(app.state, "extension_host", None)
    if extension_host is not None:
        try:
            await extension_host.shutdown()
        except Exception:
            logger.exception("Failed to shutdown extensions")


@app.get("/api/health")
async def health_check() -> dict[str, Any]:
    """健康检查"""
    runner_manager = getattr(app.state, "runner_manager", None)
    runner_stats = runner_manager.get_stats() if runner_manager else {"total_runners": 0}

    return {
        "status": "healthy",
        "timestamp": datetime.now().isoformat(),
        "runners": runner_stats,
    }


# HTTP API router — auth via verify_token (Bearer token)
app.include_router(api_router, prefix="/api", dependencies=[Depends(verify_token)])

# 扩展路由（REST + WS）—— 统一由 ExtensionHost.mount_app_routes 装配，位置在核心
# api_router 之后（扩展路径不得抢占核心路径）。
# REST：挂 `/api` + `manifest.prefix`，**带** verify_token。
# WS：固定挂 `/api`、**不吃** manifest.prefix、**不带** verify_token —— HTTPBearer 与
# WS 握手不兼容，且 WS URL 被客户端硬编码（例如 /api/asr/stream），鉴权由扩展自己做。
# 与运行期装卸同一条代码路径，见 app/extensions/host.py::ExtensionHost.mount_app_routes
# 与 docs/extensions-development.md §6。
try:
    from app.extensions.host import get_extension_host

    get_extension_host().mount_app_routes(app, dependencies=[Depends(verify_token)])
except Exception:
    logger.exception("扩展路由装配失败，核心 API 不受影响")

# 语音输入的 ASR WebSocket 路由（``/api/asr/stream``）不再由核心装配：它随
# ``extensions/voice-input`` 迁移，走上一条的 ``ws_router`` 通用通道 —— 扩展停用即端点消失，
# 核心不再持有任何 ASR 代码（Phase 3 Task 3.1）。
