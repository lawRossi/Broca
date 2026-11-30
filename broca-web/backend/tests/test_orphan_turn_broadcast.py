"""runner 终止事件必须把孤儿 turn 收敛并立即广播补偿 turn_end。

用真实 EventBus.emit 驱动端到端接线；DB 收敛用 AsyncMock 注入，避免任何真实
~/.broca 读写；socket 用 fake server 记录 ``(message, subscription)``。
"""

from unittest.mock import AsyncMock

import pytest

from app.services import turn_recovery_notifier as notifier
from broca.session.models import Message, MessageRole, MessageType
from broca.session_runner.events import EventBus
from broca.session_runner.models import RunnerProcessInfo, RunnerStatus

AGENT_ID = "agent-orphan-test"
TURN_ID = "turn-orphan-test"


class _FakeSocketServer:
    def __init__(self, fail_send: bool = False) -> None:
        self.sent: list[tuple[Message, str | None]] = []
        self.fail_send = fail_send

    async def send_message(self, message: Message, subscription: str | None = None) -> None:
        if self.fail_send:
            raise RuntimeError("socket channel is down")
        self.sent.append((message, subscription))


def _compensation_message(session_id: str) -> Message:
    """模拟 Task 1.1 返回的补偿 TURN_END（字段与真实服务一致）。"""
    return Message(
        message_id=f"msg_orphan_end_{TURN_ID}",
        message_type=MessageType.TURN_END,
        role=MessageRole.AGENT,
        session_id=session_id,
        subscription=session_id,
        sender_id=AGENT_ID,
        agent_id=AGENT_ID,
        turn_id=TURN_ID,
        data={"turn_id": TURN_ID, "status": "aborted", "content": "Turn ended abnormally"},
    )


def _info(session_id: str, status: object = RunnerStatus.DEAD) -> RunnerProcessInfo:
    return RunnerProcessInfo(session_id=session_id, process=None, status=status)


def _wire(
    monkeypatch: pytest.MonkeyPatch,
    session_id: str,
    *,
    socket_mode: str = "ok",
) -> tuple[EventBus, AsyncMock, _FakeSocketServer]:
    recovery = AsyncMock()
    recovery.finalize_orphan_turns = AsyncMock(return_value=[_compensation_message(session_id)])
    monkeypatch.setattr(notifier, "TurnRecoveryService", lambda: recovery)

    server = _FakeSocketServer(fail_send=socket_mode == "raising")

    def _get_socket_server():
        if socket_mode == "missing":
            raise RuntimeError("socketio runtime not initialized")
        return server

    bus = EventBus("test-turn-recovery")
    notifier.register_turn_recovery_handlers(bus, _get_socket_server)
    return bus, recovery, server


def _assert_compensation_broadcast(server: _FakeSocketServer, session_id: str) -> Message:
    assert len(server.sent) == 1, "恰好一条补偿 turn_end"
    message, subscription = server.sent[0]
    assert subscription == session_id
    assert message.subscription == session_id
    assert message.message_type == MessageType.TURN_END
    assert message.sender_id == AGENT_ID
    assert message.data["status"] == "aborted"
    assert message.message_id == f"msg_orphan_end_{TURN_ID}"
    return message


@pytest.mark.asyncio
async def test_session_crashed_broadcasts_turn_end(monkeypatch):
    session_id = "s-crash-broadcast"
    bus, recovery, server = _wire(monkeypatch, session_id)

    await bus.emit("session_crashed", _info(session_id, status=RunnerStatus.DEAD))

    recovery.finalize_orphan_turns.assert_awaited_once()
    assert recovery.finalize_orphan_turns.await_args.args[0] == session_id
    _assert_compensation_broadcast(server, session_id)


@pytest.mark.asyncio
async def test_session_stopped_broadcasts_turn_end(monkeypatch):
    session_id = "s-stop-broadcast"
    bus, recovery, server = _wire(monkeypatch, session_id)

    await bus.emit("session_stopped", _info(session_id))

    recovery.finalize_orphan_turns.assert_awaited_once()
    _assert_compensation_broadcast(server, session_id)
    # 主动停止只收敛 turn；不能顺带发出 runner_error 的 AGENT_ERROR 错误通知
    assert all(msg.message_type == MessageType.TURN_END for msg, _ in server.sent)


@pytest.mark.parametrize("socket_mode", ["missing", "raising"])
@pytest.mark.asyncio
async def test_broadcast_failure_keeps_db_terminal(monkeypatch, socket_mode):
    session_id = f"s-no-socket-{socket_mode}"
    bus, recovery, server = _wire(monkeypatch, session_id, socket_mode=socket_mode)
    handler = bus.handlers("session_stopped")[0]

    # 直接调用真实注册的 handler：广播失败也不能向外抛异常
    await handler(_info(session_id))

    recovery.finalize_orphan_turns.assert_awaited_once()
    assert recovery.finalize_orphan_turns.await_args.args[0] == session_id
    assert server.sent == [], "无可用广播通道时不应产生消息"


@pytest.mark.asyncio
async def test_duplicate_crash_no_duplicate_broadcast(monkeypatch):
    session_id = "s-duplicate-crash"
    bus, recovery, server = _wire(monkeypatch, session_id)
    # 第二次收敛按 Task 1.1 的幂等契约返回空列表
    recovery.finalize_orphan_turns.side_effect = [
        [_compensation_message(session_id)],
        [],
    ]
    info = _info(session_id, status=RunnerStatus.DEAD)

    await bus.emit("session_crashed", info)
    await bus.emit("session_crashed", info)

    assert recovery.finalize_orphan_turns.await_count == 2
    _assert_compensation_broadcast(server, session_id)


@pytest.mark.asyncio
async def test_heartbeat_error_does_not_finalize(monkeypatch):
    session_id = "s-heartbeat-error"
    bus, recovery, server = _wire(monkeypatch, session_id)

    # 心跳超时但进程仍活：ERROR 状态必须跳过，避免提前终结正在执行的 turn
    await bus.emit("session_crashed", _info(session_id, status="error"))
    recovery.finalize_orphan_turns.assert_not_awaited()
    assert server.sent == []

    # 进程已判死：DEAD 状态才收敛并广播
    await bus.emit("session_crashed", _info(session_id, status="dead"))
    recovery.finalize_orphan_turns.assert_awaited_once()
    _assert_compensation_broadcast(server, session_id)
