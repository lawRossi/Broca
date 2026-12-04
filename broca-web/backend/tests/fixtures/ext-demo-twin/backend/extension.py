"""``ext-demo-twin`` 的后端部分 —— ``ext-demo`` 的**兄弟扩展**。

和 ``ext-demo`` 共用 ``backend.prefix = "/demo"``，用于证明两件事：

1. 两个扩展可以共存于同一个前缀（``/api/demo/ping`` 与 ``/api/demo/twin``）；
2. 停用/启用其中一个**不会**碰到另一个（按扩展 id + route 对象身份摘除，
   生命周期钩子按 entry 调用，而不是遍历全部已加载扩展）。
"""

from fastapi import APIRouter

from app.schemas.schemas import ApiResponse

router = APIRouter()

#: 每次 ``startup()`` 追加一项；测试用它断言「兄弟扩展没被牵连启动/停用」。
STARTUP_CALLS: list[str] = []
SHUTDOWN_CALLS: list[str] = []


@router.get("/twin")
async def twin() -> ApiResponse:
    return ApiResponse.success({"twin": True})


async def startup() -> None:
    STARTUP_CALLS.append("ext-demo-twin")


async def shutdown() -> None:
    SHUTDOWN_CALLS.append("ext-demo-twin")
