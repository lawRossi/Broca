from fastapi import APIRouter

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


# === 扩展路由 ===
# 扩展路由**不在本文件装配**：它挪到了 app/main.py 的
# `get_extension_host().mount_app_routes(app, dependencies=[Depends(verify_token)])`，
# 与运行期「启用/停用扩展」的装卸走同一条代码路径（否则两套实现必然漂移：
# 测试绿而真机不生效）。位置仍在核心 api_router 之后，扩展路径不会抢占核心路径。

