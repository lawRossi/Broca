"""message-stats 扩展的后端路由。

路径保持迁移前的形状（``/{session_id}/stats``）；装配时由 host 统一加
``extension.json`` 里声明的 ``/session`` 前缀，再由 ``app/api/__init__.py``
挂到 ``/api`` 之下 —— 因此本 router **不得**自带 ``/api`` 前缀。

迁移来源：``broca-web/backend/app/api/session.py::get_session_stats``
（本扩展的计数器卡片是它唯一的消费方，卡片搬进 ``extensions/message-stats``
后路由随之搬走，核心 session router 里不再有 ``/stats``）。

**响应形状与状态码逐字保持迁移前语义**，三端（Web / VS Code / TUI）都按原样解析：

- 200 → ``ApiResponse.success(stats, msg="Session stats retrieved successfully")``，
  ``stats`` 为 ``MessageService.get_message_stats_by_session`` 的原始字典；
- ``stats["runner"]`` 只在 ``RunnerManager.get_status()`` 返回真值时才附加
  （原实现的 ``if runner_status:`` —— 这条「有时没有这个键」的行为被回归测试锁定）；
- 会话不存在 → 404 ``Session not found``；
- 其它异常 → 500 ``Internal server error: ...``。

``get_message_stats_by_session`` 属于 ``broca`` 核心数据层（与 ``search_messages``
同类），**不下沉**到扩展：扩展只拥有 HTTP 面，不拥有会话数据聚合能力。
"""

from broca.session.service import get_message_service, get_session_service
from broca.session_runner import RunnerManager
from fastapi import APIRouter, HTTPException
from loguru import logger

from app.schemas.schemas import ApiResponse

router = APIRouter()


@router.get("/{session_id}/stats", response_model=ApiResponse)
async def get_session_stats(session_id: str) -> ApiResponse:
    """获取会话的统计信息（User Messages / Assistant Responses / Tool Calls / Tool Call Errors）"""
    try:
        session_service = get_session_service()
        session = await session_service.get(session_id)
        if not session:
            raise HTTPException(status_code=404, detail="Session not found")

        message_service = get_message_service()
        stats = await message_service.get_message_stats_by_session(session_id)

        # 附加 Runner 信息（卡片用它判断 Runner 是否在线；无 Runner 时不出现该键）
        runner_manager = RunnerManager()
        runner_status = runner_manager.get_status(session_id)
        if runner_status:
            stats["runner"] = runner_status

        return ApiResponse.success(stats, msg="Session stats retrieved successfully")

    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Error getting session stats")

        raise HTTPException(500, f"Internal server error: {e!s}") from e
