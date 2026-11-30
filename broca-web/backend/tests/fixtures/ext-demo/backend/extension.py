"""ext-demo 的后端部分 —— 供 ``tests/test_extension_host.py`` 使用。

契约：模块导出 ``router``（``APIRouter``，**不自带 /api 前缀**，公共前缀由
``extension.json`` 的 ``backend.prefix`` 决定 → 最终路径 ``/api/demo/ping``），
可选导出 ``startup()`` / ``shutdown()``。
"""

from fastapi import APIRouter

from app.schemas.schemas import ApiResponse

router = APIRouter()

#: 每次 ``startup()`` 追加一项；测试用它断言「启用的扩展真的被启动了」。
STARTUP_CALLS: list[str] = []
SHUTDOWN_CALLS: list[str] = []


@router.get("/ping")
async def ping() -> ApiResponse:
    return ApiResponse.success({"pong": True})


async def startup() -> None:
    STARTUP_CALLS.append("ext-demo")


async def shutdown() -> None:
    SHUTDOWN_CALLS.append("ext-demo")
