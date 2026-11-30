"""孤儿 Turn 终态收敛回归测试（Task 1.1）。

覆盖：补偿 TURN_END 原子落库 + 确定性 message_id 幂等 + 终态 turn / 其它 session 不受影响
+ 补偿消息字段完整。

测试通过 conftest._isolate_home 隔离真实 ~/.broca/，每例用独立 session_id 避免互污。
"""

from __future__ import annotations

import uuid

import pytest
import pytest_asyncio

from broca.session.models import MessageType
from broca.session.service import (
    get_message_service,
    get_session_service,
    get_turn_service,
)
from broca.session.turn_recovery import ORPHAN_END_ID_PREFIX, TurnRecoveryService


def _unique(name: str) -> str:
    return f"recovery_{name}_{uuid.uuid4().hex[:8]}"


@pytest_asyncio.fixture
async def setup():
    """每例独立 session，返回 (session_id, turn_service, message_service, session_service)。"""
    # DB 表由 broca/tests/session/conftest.py 的 temp DB fixture 创建；HOME 已被隔离。
    turn_svc = get_turn_service()
    msg_svc = get_message_service()
    session_svc = get_session_service()
    session_id = _unique("session")
    await session_svc.create(session_id=session_id, title="recovery test")
    yield session_id, turn_svc, msg_svc, session_svc
    # 清理：先删 message（级联 FK），再删 turn/session
    turns = await turn_svc.get_batch(filters={"session_id": session_id})
    for t in turns:
        msgs = await msg_svc.get_batch(filters={"turn_id": t.turn_id})
        for m in msgs:
            await msg_svc.delete(m.message_id)
        await turn_svc.delete(t.turn_id)
    await session_svc.delete(session_id)


async def _make_orphan_turn(turn_svc, msg_svc, session_id: str, name: str = "orphan"):
    """建一个只有 TURN_START、status=active 的孤儿 turn。"""
    turn_id = _unique(name)
    agent_id = _unique("agent")
    turn = await turn_svc.create(
        turn_id=turn_id,
        session_id=session_id,
        agent_id=agent_id,
        turn_description="orphan",
        sequence_number=1,
        status="active",
    )
    await msg_svc.create(
        message_id=_unique("start"),
        message_type=MessageType.TURN_START,
        turn_id=turn_id,
        session_id=session_id,
        agent_id=agent_id,
        role="system",
        data={"turn_id": turn_id},
        sequence_number=1,
    )
    return turn


@pytest.mark.asyncio
async def test_finalize_orphan_turn_writes_terminal_state(setup):
    """G1: 孤儿 turn 收敛后 DB status=error + 恰好一条 TURN_END，data.status=aborted。"""
    session_id, turn_svc, msg_svc, _ = setup
    turn = await _make_orphan_turn(turn_svc, msg_svc, session_id)
    # 端到端脚本步骤 1：崩溃点只有 TURN_START，摘要 end_time 为空 → API is_active=true
    before = await turn_svc.get_turn_page_summaries([turn.turn_id])
    assert before[turn.turn_id].end_time is None

    written = await TurnRecoveryService().finalize_orphan_turns(
        session_id, reason="runner crashed"
    )

    assert len(written) == 1
    end_msg = written[0]
    assert end_msg.message_id == f"{ORPHAN_END_ID_PREFIX}{turn.turn_id}"
    assert end_msg.data["status"] == "aborted"

    db_turn = await turn_svc.get(turn.turn_id)
    assert db_turn.status == "error"
    # 端到端脚本步骤 2：摘要 end_time 非空 → API is_active=false / ended_at 非空
    after = await turn_svc.get_turn_page_summaries([turn.turn_id])
    assert after[turn.turn_id].end_time is not None

    ends = await msg_svc.get_batch(
        filters={"turn_id": turn.turn_id, "message_type": MessageType.TURN_END}
    )
    assert len(ends) == 1
    assert ends[0].message_id == f"{ORPHAN_END_ID_PREFIX}{turn.turn_id}"
    assert ends[0].data["status"] == "aborted"
    assert "runner crashed" in ends[0].data["content"]


@pytest.mark.asyncio
async def test_finalize_orphan_turn_is_idempotent(setup):
    """G5: 连续两次调用只写一条 TURN_END，第二次返回空，DB 状态不变。"""
    session_id, turn_svc, msg_svc, _ = setup
    turn = await _make_orphan_turn(turn_svc, msg_svc, session_id)

    first = await TurnRecoveryService().finalize_orphan_turns(session_id, reason="crash")
    second = await TurnRecoveryService().finalize_orphan_turns(session_id, reason="crash again")

    assert len(first) == 1
    assert second == []
    ends = await msg_svc.get_batch(
        filters={"turn_id": turn.turn_id, "message_type": MessageType.TURN_END}
    )
    assert len(ends) == 1
    assert (await turn_svc.get(turn.turn_id)).status == "error"


@pytest.mark.asyncio
async def test_terminal_turns_are_untouched(setup):
    """G5: 已有 TURN_END 但 status=active 的 turn 不被改写；其它 session 的孤儿 turn 不受影响。"""
    session_id, turn_svc, msg_svc, session_svc = setup
    service = TurnRecoveryService()

    # 本 session 中一个「有 TURN_END 但 status 仍 active」的 turn
    terminal_id = _unique("terminal")
    await turn_svc.create(
        turn_id=terminal_id,
        session_id=session_id,
        agent_id=_unique("agent"),
        sequence_number=1,
        status="active",
    )
    await msg_svc.create(
        message_id=_unique("end"),
        message_type=MessageType.TURN_END,
        turn_id=terminal_id,
        session_id=session_id,
        role="system",
        data={"turn_id": terminal_id, "status": "completed"},
        sequence_number=2,
    )

    # 另一个 session 的孤儿 turn
    other_session = _unique("other")
    await session_svc.create(session_id=other_session, title="other")
    other_turn = await _make_orphan_turn(turn_svc, msg_svc, other_session, "other")

    written = await service.finalize_orphan_turns(session_id, reason="crash")

    assert written == []
    assert (await turn_svc.get(terminal_id)).status == "active"
    assert (await turn_svc.get(other_turn.turn_id)).status == "active"
    other_ends = await msg_svc.get_batch(
        filters={"turn_id": other_turn.turn_id, "message_type": MessageType.TURN_END}
    )
    assert other_ends == []

    # 清理其它 session
    await session_svc.delete(other_session)


@pytest.mark.asyncio
async def test_compensation_message_fields(setup):
    """G1: 补偿消息 subscription/session_id/turn_id/sender_id=agent_id/execution_id 齐全。"""
    session_id, turn_svc, msg_svc, _ = setup
    turn = await _make_orphan_turn(turn_svc, msg_svc, session_id)

    written = await TurnRecoveryService().finalize_orphan_turns(session_id, reason="stop")
    assert len(written) == 1
    msg = written[0]
    assert msg.session_id == session_id
    assert msg.turn_id == turn.turn_id
    assert msg.agent_id == turn.agent_id
    assert msg.sender_id == turn.agent_id
    assert msg.subscription == session_id
    assert msg.execution_id == turn.execution_id
    assert msg.message_type == MessageType.TURN_END
    assert msg.data["content"] == "Turn ended abnormally: stop"
