"""Runner 终止事件 → 孤儿 Turn 终态收敛 + 补偿广播。

Web 后端此前只消费 ``runner_error``（转发 AGENT_ERROR），心跳监控发出的
``session_crashed`` / ``session_stopped`` 无人收敛 turn，前端卡片会一直停在
「进行中」。本模块把三个事件统一接到 ``TurnRecoveryService``：

1. 先 await DB 收敛（补偿 TURN_END + Turn.status='error'，幂等）；
2. 再把本次**新写出**的补偿消息按 session subscription 广播给在线客户端。

设计约束：
- ``session_crashed`` 同时表示「心跳超时但进程仍活」（ERROR）和「已判死」（DEAD）。
  只有 DEAD 才收敛，避免把仍在执行的 turn 提前终结。
- 每一步（取事件字段 / DB / 取 server / 广播）独立 try/except，handler 绝不把
  异常抛回 EventBus；socket 不可用时 DB 收敛已经完成，重连可经 API 对账兜底。
- 不改动既有 ``runner_error`` AGENT_ERROR 转发语义；这里只增加 turn 收敛。
"""

from __future__ import annotations

from typing import Any, Callable, Optional

from broca.logging_config import get_logger
from broca.session.turn_recovery import TurnRecoveryService
from broca.session_runner.models import RunnerStatus

logger = get_logger(__name__)

_REASONS = {
    "session_crashed": "runner crashed",
    "session_stopped": "runner stopped by user",
    "runner_error": "runner error",
}


def register_turn_recovery_handlers(
    manager: Any,
    get_socket_server: Callable[[], Any],
    service: Optional[TurnRecoveryService] = None,
) -> None:
    """在 ``manager`` 的事件总线上注册三个终止事件的 turn 收敛 handler。

    Args:
        manager: 具备 ``on(event, handler)`` 的对象（RunnerManager 或 EventBus）。
        get_socket_server: 返回具备 ``send_message(msg, subscription=...)`` 的对象；
            返回 ``None`` 表示当前无广播通道，DB 收敛仍照常执行。
        service: 可选注入的收敛服务（测试用）；默认使用 ``TurnRecoveryService()``。
    """
    recovery = service if service is not None else TurnRecoveryService()

    async def _handle(event: str, runner_info: Any, *, dead_only: bool) -> None:
        # 1) 事件字段提取 / 门控（心跳 ERROR 不算终止）
        try:
            if dead_only:
                status = getattr(runner_info, "status", None)
                status_value = getattr(status, "value", status)
                if status_value != RunnerStatus.DEAD.value:
                    logger.debug(
                        "Skip turn recovery for %s: status=%s (not DEAD)",
                        event,
                        status_value,
                    )
                    return
            session_id = getattr(runner_info, "session_id", None)
        except Exception as exc:  # noqa: BLE001 - 不让事件字段异常打断 EventBus
            logger.error("Failed to read runner info for %s: %s", event, exc)
            return

        if not session_id:
            logger.warning("Turn recovery skipped for %s: missing session_id", event)
            return

        reason = _REASONS[event]
        try:
            detail = getattr(runner_info, "error_message", None)
        except Exception:  # noqa: BLE001 - error_message 对收敛非必需
            detail = None
        if detail:
            reason = f"{reason}: {detail}"

        # 2) DB 收敛（幂等；失败则不广播，避免声明不存在的终态）
        try:
            messages = await recovery.finalize_orphan_turns(session_id, reason)
        except Exception as exc:  # noqa: BLE001 - handler 必须隔离异常
            logger.error(
                "Turn recovery failed for session %s (%s): %s",
                session_id,
                event,
                exc,
                exc_info=exc,
            )
            return

        if not messages:
            return

        # 3) 取广播通道。socket 未就绪 / 查询失败都不影响已完成的 DB 收敛。
        try:
            server = get_socket_server()
        except Exception as exc:  # noqa: BLE001
            logger.error(
                "Socket server unavailable for session %s (%s): %s",
                session_id,
                event,
                exc,
            )
            return
        if server is None:
            logger.debug(
                "No socket server; compensated turn_end persisted for %s (%s)",
                session_id,
                event,
            )
            return

        # 4) 逐条广播；单条失败不影响其余订阅者，也不向上抛。
        for message in messages:
            try:
                await server.send_message(message, subscription=session_id)
            except Exception as exc:  # noqa: BLE001
                logger.error(
                    "Failed to broadcast compensated turn_end for session %s: %s",
                    session_id,
                    exc,
                )

    async def _on_crashed(runner_info: Any) -> None:
        await _handle("session_crashed", runner_info, dead_only=True)

    async def _on_stopped(runner_info: Any) -> None:
        await _handle("session_stopped", runner_info, dead_only=False)

    async def _on_runner_error(runner_info: Any) -> None:
        await _handle("runner_error", runner_info, dead_only=False)

    manager.on("session_crashed", _on_crashed)
    manager.on("session_stopped", _on_stopped)
    manager.on("runner_error", _on_runner_error)
