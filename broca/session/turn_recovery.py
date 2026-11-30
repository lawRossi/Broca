"""孤儿 Turn 终态收敛服务。

当 runner 崩溃 / 主动停止 / 后端重启时，可能有 turn 停留在 ``active``（或
``status IS NULL``）却没有对应的 TURN_END 消息。本服务把这些孤儿 turn 在
**同一个 DB 事务**内写成终态：补一条确定性的 TURN_END 消息 + 将
``Turn.status`` 设为 ``error``（卡片文案「中断」）。

不依赖 Socket.IO：广播由调用方（Web 后端 notifier）根据返回的消息列表负责。
确定性 message_id + 写入前预检保证重复调用幂等。
"""

from __future__ import annotations

from typing import Optional

from sqlalchemy import select, update

from broca.logging_config import get_logger
from broca.session.database import db_manager
from broca.session.models import Message, MessageProtocol, Turn
from broca.session.service import TurnSummaryBundle, get_turn_service

logger = get_logger(__name__)

ORPHAN_END_ID_PREFIX = "msg_orphan_end_"


class TurnRecoveryService:
    """把孤儿 active turn 收敛为终态的唯一入口。"""

    async def finalize_orphan_turns(
        self, session_id: str, reason: str
    ) -> list[Message]:
        """收敛指定 session 中所有「无 TURN_END 的 active/NULL turn」。

        Args:
            session_id: 要收敛的会话 ID。
            reason: 写入补偿消息 content 的原因文本（如 ``runner crashed``）。

        Returns:
            本次**新写出**的补偿 TURN_END 消息列表（供调用方广播）。
            重复调用、或 turn 已有 TURN_END 时返回空列表；补偿消息已存在但
            turn 状态异常时只补齐状态，不重复写消息。
        """
        turn_service = get_turn_service()

        # 1. 筛选 status 为 active / NULL 的 turn。
        all_turns = await turn_service.get_batch(filters={"session_id": session_id})
        candidates: list[Turn] = [
            t for t in all_turns if t.status in (None, "active")
        ]
        if not candidates:
            return []

        # 2. 用批量摘要排除已有 TURN_END（end_time 非空）的 turn。
        summaries = await turn_service.get_turn_page_summaries(
            [t.turn_id for t in candidates]
        )
        orphans: list[Turn] = []
        for turn in candidates:
            bundle: TurnSummaryBundle = summaries.get(turn.turn_id) or TurnSummaryBundle()
            if bundle.end_time is None:
                orphans.append(turn)
        if not orphans:
            return []

        written: list[Message] = []
        # 3. 一个事务内：写补偿消息 + 更新 Turn.status。
        async with db_manager.get_multi_session() as db_session:
            for turn in orphans:
                deterministic_id = f"{ORPHAN_END_ID_PREFIX}{turn.turn_id}"

                # 预检：确定性 id 已存在则只补齐状态，不重复写消息。
                existing = (
                    await db_session.exec(
                        select(Message).where(Message.message_id == deterministic_id)
                    )
                ).first()
                if existing is None:
                    seq_row = (
                        await db_session.exec(
                            select(Message.sequence_number)
                            .where(Message.turn_id == turn.turn_id)
                            .order_by(Message.sequence_number.desc())
                            .limit(1)
                        )
                    ).first()
                    next_seq = (int(seq_row[0]) if seq_row is not None else 0) + 1

                    message = MessageProtocol.create_turn_end(
                        turn_id=turn.turn_id,
                        result="aborted",
                        message_id=deterministic_id,
                        session_id=session_id,
                        agent_id=turn.agent_id,
                        sender_id=turn.agent_id,
                        subscription=session_id,
                        execution_id=turn.execution_id,
                        sequence_number=next_seq,
                    )
                    # create_turn_end() 只把 turn_id 写进 data，DB 列需显式设置
                    message.turn_id = turn.turn_id
                    message.data["content"] = f"Turn ended abnormally: {reason}"
                    db_session.add(message)
                    written.append(message)
                else:
                    logger.debug(
                        "Compensation turn_end already exists, skip write: %s",
                        deterministic_id,
                    )

                # 状态更新（幂等：无论消息是新写还是已存在都确保为 error）。
                await db_session.exec(
                    update(Turn).where(Turn.turn_id == turn.turn_id).values(status="error")
                )

        if written:
            logger.info(
                "Finalized %d orphan turn(s) in session %s (reason=%s)",
                len(written),
                session_id,
                reason,
            )
        return written
