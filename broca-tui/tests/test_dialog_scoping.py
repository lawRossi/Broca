"""回归：权限 / ask_user 弹窗只按精确范围关闭（对齐 Web ``permissionSlice``）。

Bug 现象：TUI 中一旦收到**任意 agent** 的 ``tool_call`` / ``agent_response`` 实时
消息，就会把当前打开的 permission / ask_user 弹窗顶掉。正确语义（与 Web 一致）：
弹窗只在以下三种情况下关闭，其他 agent 的实时消息不得影响弹窗。

1. ``request_resolved`` 且 ``request_id`` 与弹窗匹配；
2. 该弹窗所属 turn 的 ``turn_end``（``turn_id`` 匹配）；
3. 本地超时兜底（见 ``ChatScreen._arm_dialog_timeout``，UI 层单测覆盖）。
"""

from __future__ import annotations

import pytest

from broca.session.models import Message, MessageRole, MessageType
from broca_tui.stores.chat_store import ChatStore


def _msg(message_type, turn_id="turn-1", sender="agent-other", data=None):
    return Message(
        message_type=message_type,
        role=MessageRole.AGENT,
        turn_id=turn_id,
        sender_id=sender,
        data=data or {},
    )


def _open_agent_query(store: ChatStore, request_id="req-1", turn_id="turn-1"):
    store.agent_query_dialog.update(
        {
            "visible": True,
            "request_id": request_id,
            "sender_id": "agent-a",
            "question": "继续吗？",
            "options": [],
            "turn_id": turn_id,
            "timeout": None,
        }
    )


def _open_permission(store: ChatStore, request_id="req-p", turn_id="turn-1"):
    store.permission_dialog.update(
        {
            "visible": True,
            "request_id": request_id,
            "sender_id": "agent-a",
            "message": "执行 bash: rm -rf build/",
            "request_type": "tool",
            "turn_id": turn_id,
            "timeout": None,
        }
    )


def _spy(store: ChatStore):
    calls: list[dict] = []
    store.on_dismiss_dialogs(lambda scope: calls.append(scope))
    return calls


@pytest.mark.asyncio
async def test_other_agent_tool_call_does_not_dismiss_ask_user():
    """其他 agent 的 tool_call 不能关闭当前 ask_user 弹窗（本次 bug 的核心）。"""
    store = ChatStore()
    _open_agent_query(store)
    calls = _spy(store)

    store._process_incoming_message(_msg(MessageType.TOOL_CALL, data={"tool_name": "bash"}))

    assert calls == []
    assert store.agent_query_dialog["visible"] is True


@pytest.mark.asyncio
async def test_other_agent_response_does_not_dismiss_permission():
    """其他 agent 的 agent_response 不能关闭当前 permission 弹窗。"""
    store = ChatStore()
    _open_permission(store)
    calls = _spy(store)

    store._process_incoming_message(
        _msg(MessageType.AGENT_RESPONSE, data={"content": '{"content": "hi"}'})
    )

    assert calls == []
    assert store.permission_dialog["visible"] is True


@pytest.mark.asyncio
async def test_request_resolved_matching_request_id_closes_dialog():
    """request_resolved 携带匹配的 request_id → 关闭并回调该 request。"""
    store = ChatStore()
    _open_agent_query(store, request_id="req-1")
    calls = _spy(store)

    store._process_incoming_message(
        _msg(MessageType.REQUEST_RESOLVED, data={"request_id": "req-1"})
    )

    assert calls == [{"request_id": "req-1"}]
    assert store.agent_query_dialog["visible"] is False


@pytest.mark.asyncio
async def test_request_resolved_other_request_id_is_ignored():
    """request_resolved 指向别的 request_id → 不影响当前弹窗。"""
    store = ChatStore()
    _open_permission(store, request_id="req-mine")
    calls = _spy(store)

    store._process_incoming_message(
        _msg(MessageType.REQUEST_RESOLVED, data={"request_id": "req-other"})
    )

    assert calls == []
    assert store.permission_dialog["visible"] is True


@pytest.mark.asyncio
async def test_turn_end_matching_turn_id_closes_dialog():
    """所属 turn 结束 → 按 turn_id 兜底关闭弹窗。"""
    store = ChatStore()
    _open_agent_query(store, turn_id="turn-1")
    calls = _spy(store)

    store._process_incoming_message(
        _msg(MessageType.TURN_END, turn_id="turn-1", data={"turn_id": "turn-1"})
    )

    assert calls == [{"turn_id": "turn-1"}]


@pytest.mark.asyncio
async def test_turn_end_other_turn_id_is_ignored():
    """别的 turn 结束 → 不关闭属于本 turn 的弹窗。"""
    store = ChatStore()
    _open_permission(store, turn_id="turn-1")
    calls = _spy(store)

    store._process_incoming_message(
        _msg(MessageType.TURN_END, turn_id="turn-2", data={"turn_id": "turn-2"})
    )

    assert calls == []
    assert store.permission_dialog["visible"] is True
