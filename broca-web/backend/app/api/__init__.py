from fastapi import APIRouter
from loguru import logger

from .auth import router as auth_router
from .commands import router as commands_router
from .config import router as config_router
from .skills import router as skills_router
from .tools import router as tools_router
from .crew import router as crew_router
from .extensions import router as extensions_router
from .files import router as files_router
from .job import router as job_router
from .session import router as session_router
from .session_runner import router as session_runner_router
from .task import router as task_router
from .user import router as user_router

api_router = APIRouter()

api_router.include_router(auth_router, prefix="/auth", tags=["auth"])
api_router.include_router(user_router, prefix="/user", tags=["users"])
api_router.include_router(session_runner_router, prefix="/session", tags=["session-runners"])
api_router.include_router(session_router, prefix="/session", tags=["sessions"])
api_router.include_router(job_router, prefix="/job", tags=["jobs"])
api_router.include_router(task_router, prefix="/task", tags=["tasks"])
api_router.include_router(files_router, tags=["files"])
api_router.include_router(config_router, prefix="/config", tags=["config"])
api_router.include_router(commands_router, prefix="/commands", tags=["commands"])
api_router.include_router(crew_router, prefix="/crews", tags=["crews"])
api_router.include_router(tools_router, prefix="/tools", tags=["tools"])
api_router.include_router(skills_router, prefix="/skills", tags=["skills"])
# 扩展管理面：不受扩展启停影响（它自己不是扩展），必须在扩展路由之前注册。
api_router.include_router(extensions_router, tags=["extensions"])


# === 扩展路由（必须在核心路由之后，避免扩展路径抢占核心路径）===
# api_router 在 import 时装配，而扩展目录可能不存在 / manifest 可能损坏 / 扩展 import
# 可能抛异常 —— ExtensionHost 只记 warning 并跳过，这里再兜一层，保证核心 API 起得来。
# 扩展 router 不得自带 /api 前缀（api_router 整体挂在 /api 下），manifest.prefix 用于
# /session 这类公共前缀。
#
# 注意：**WS 由 app/main.py 单独装配，且不吃 manifest.prefix**（固定挂 /api、不带
# verify_token，见 app/extensions/host.py::mount_extension_ws_routers）。本文件只装 router。
try:
    from app.extensions.host import get_extension_host

    for _ext in get_extension_host().load():
        if _ext.router is not None:
            api_router.include_router(
                _ext.router,
                prefix=_ext.manifest.prefix or "",
                tags=[f"ext:{_ext.manifest.id}"],
            )
except Exception as exc:
    logger.warning("扩展路由装配失败，核心 API 不受影响: {}", exc)
