"""明细模式「哪些消息进列表」的回归（对齐 Web ``messagesSlice.processMessage``）。

背景（本轮修复的 bug）：明细模式的实时路径做了过滤，历史路径（``/messages`` 一行
一行归一化后直接进列表）没有。于是**每个 step 都会多出 2~3 张只有头部的空卡片**：

* ``step_start`` / ``step_end``（一次会话几千条）；
* ``turn_start`` / ``turn_end``；
* ``agent_response`` 里 ``content == ""`` 且带 ``tool_calls`` 的行（模型决定调工具的
  那一次回答没有正文，Web 直接丢弃，工具调用本身另有 ``tool_call`` 卡片）。

覆盖：
1. 纯函数 ``process_message`` 逐条对齐 Web 判据（含边界：只带思考的响应要保留）；
2. 历史加载路径真的把这些行滤掉（不再产生空卡片）；
3. 实时路径与历史路径判据一致（同一份输入两条路径结果相同）；
4. 分页不会被「整页不可渲染」卡住（继续往更早的页翻）。
"""

from __future__ import annotations

import json

import pytest
from broca.session.models import Message

from broca_tui.core.message_process import process_message
from broca_tui.stores.chat_store import ChatStore


def _msg(message_type: str, data: dict | None = None, **kwargs) -> dict:
    return {
        "message_id": kwargs.pop("message_id", "m-1"),
        "message_type": message_type,
        "turn_id": kwargs.pop("turn_id", "t-1"),
        "agent_id": kwargs.pop("agent_id", "main"),
        "sender_id": kwargs.pop("sender_id", "main"),
        "role": kwargs.pop("role", ""),
        "data": data or {},
        **kwargs,
    }


def _response(text: str = "", reasoning: str = "", **extra) -> dict:
    """``agent_response`` 的真实 wire 形状（``content`` 是 JSON 字符串）。"""
    payload = {"content": text, "reasoning_content": reasoning, **extra}
    return _msg("agent_response", {"content": json.dumps(payload, ensure_ascii=False)})


def _row(message_id: str, message_type: str, data: dict | None = None, seq: int = 1) -> dict:
    """``GET /messages`` 的一行（扁平、带 ``role`` / ``sender_id``）。"""
    return {
        "message_id": message_id,
        "message_type": message_type,
        "turn_id": "t-1",
        "agent_id": "main",
        "sender_id": "main",
        "sequence_number": seq,
        "timestamp": f"2026-01-01T00:00:{seq:02d}Z",
        "data": data or {},
    }


def _store(rows: list[dict], total: int | None = None) -> ChatStore:
    store = ChatStore()
    store.session_id = "sess-1"

    class _Api:
        async def get_session_messages(self, session_id, skip=0, limit=50, execution_id=None):
            return {
                "total": len(rows) if total is None else total,
                "messages": rows[skip : skip + limit],
            }

    store._api = _Api()
    return store


# ---------------------------------------------------------------------------
# 1. 纯判据
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("msg_type", ["step_start", "step_end", "turn_start", "turn_end"])
def test_boundary_markers_are_never_rendered(msg_type):
    """step / turn 边界标记永不进列表（它们是骨架，不是会话内容）。"""
    assert process_message(_msg(msg_type, {"step_id": "s-1"})) is None


@pytest.mark.parametrize(
    "msg_type",
    [
        "command",
        "permission_request",
        "permission_response",
        "agent_query",
        "user_answer",
        "request_resolved",
        "subscribe",
        "unsubscribe",
        "connect",
        "disconnect",
        "ping",
        "pong",
        "task_start",
        "task_complete",
        "task_error",
    ],
)
def test_protocol_messages_are_filtered(msg_type):
    """协议层消息（Web ``filteredTypes``）不进列表。"""
    assert process_message(_msg(msg_type, {"content": "x"})) is None


def test_empty_agent_response_with_tool_calls_is_dropped():
    """``content == ""`` 且只有 ``tool_calls`` 的回答 = 空卡片来源，必须丢弃。"""
    empty = _response("", "", tool_calls=[{"id": "call-1"}])
    assert process_message(empty) is None


def test_reasoning_only_agent_response_is_kept():
    """只有思考没有正文的响应要保留（Web 同样保留：头部 + 思考折叠）。"""
    only_reasoning = _response("", "我先看看代码")
    assert process_message(only_reasoning) is not None


def test_agent_response_with_body_is_kept():
    assert process_message(_response("**答案**")) is not None


def test_non_json_agent_response_is_dropped_like_web():
    """``content`` 不是 JSON → Web ``catch`` 分支返回 null，TUI 同样丢弃。"""
    assert process_message(_msg("agent_response", {"content": "纯文本增量"})) is None


def test_agent_response_without_content_field_is_kept():
    """老数据可能没有 ``content`` 字段 —— 无从判断就不丢（Web 同样放过）。"""
    assert process_message(_msg("agent_response", {"step_id": "s-1"})) is not None


def test_tool_call_and_user_message_are_kept():
    assert process_message(_msg("tool_call", {"tool_name": "read_file"})) is not None
    assert process_message(_msg("user_message", {"content": "你好"})) is not None


def test_agent_sourced_user_message_needs_task_id():
    """别的 agent 发的 user_message 不进明细；编排任务回执例外（对齐 Web）。"""
    assert process_message(_msg("user_message", {"content": "来自 agent", "from_agent": True})) is None
    assert (
        process_message(
            _msg("user_message", {"content": "编排任务", "from_agent": True, "task_id": "task-1"})
        )
        is not None
    )


def test_connection_hints_are_dropped():
    """握手时的 connect / subscribe 提示不是会话内容。"""
    for text in ("Connected to session", "Subscribed to room x"):
        assert process_message(_msg("system_message", {"content": text})) is None


def test_reverted_and_untyped_messages_are_dropped():
    assert process_message({**_msg("user_message", {"content": "x"}), "reverted": True}) is None
    assert process_message({**_msg("user_message", {"content": "x"}), "message_type": ""}) is None


# ---------------------------------------------------------------------------
# 2. 历史加载路径（真正的 bug 现场）
# ---------------------------------------------------------------------------


def _history_with_skeleton() -> list[dict]:
    """一段真实形状的历史：step/turn 骨架 + 空回答 + 一条真正的回答。"""
    return [
        _row("u-1", "user_message", {"content": "你好", "raw_input": "你好"}, 1),
        _row("ts-1", "turn_start", {"turn_id": "t-1"}, 2),
        _row("ss-1", "step_start", {"step_id": "s-1"}, 3),
        _row(
            "r-tool",
            "agent_response",
            {"content": json.dumps({"content": "", "tool_calls": [{"id": "call-1"}]})},
            4,
        ),
        _row("tc-1", "tool_call", {"tool_name": "read_file", "tool_call_id": "call-1"}, 5),
        _row("se-1", "step_end", {"step_id": "s-1"}, 6),
        _row(
            "r-final",
            "agent_response",
            {"content": json.dumps({"content": "最终回答", "reasoning_content": "想了想"})},
            7,
        ),
        _row("te-1", "turn_end", {"turn_id": "t-1"}, 8),
    ]


@pytest.mark.asyncio
async def test_history_load_drops_empty_cards():
    """历史里的骨架 / 空回答不能变成空卡片（bug 的直接回归）。"""
    store = _store(_history_with_skeleton())
    await store.load_messages()

    assert [m["message_id"] for m in store.messages] == ["u-1", "tc-1", "r-final"]


@pytest.mark.asyncio
async def test_history_and_live_paths_agree():
    """同一批消息走历史与走实时，进入列表的集合必须一致（判据只有一处）。"""
    rows = _history_with_skeleton()
    history_store = _store(rows)
    await history_store.load_messages()

    live_store = _store([])
    for row in rows:
        live_store._process_incoming_message(
            Message(
                message_id=row["message_id"],
                message_type=row["message_type"],
                turn_id=row["turn_id"],
                sender_id=row["sender_id"],
                data=row["data"],
            )
        )

    assert [m["message_id"] for m in live_store.messages] == [
        m["message_id"] for m in history_store.messages
    ]


@pytest.mark.asyncio
async def test_page_made_only_of_skeleton_rows_keeps_paging():
    """整页都是不可渲染行时继续往更早的页翻，不能停在原地（否则明细一片空白）。"""
    skeleton = [_row(f"ss-{i}", "step_start", {"step_id": f"s-{i}"}, i) for i in range(50)]
    older = [_row("u-old", "user_message", {"content": "更早的话"}, 60)]

    class _Api:
        async def get_session_messages(self, session_id, skip=0, limit=50, execution_id=None):
            pages = {0: skeleton, 50: older}
            return {"total": 51, "messages": pages.get(skip, [])}

    store = ChatStore()
    store.session_id = "sess-1"
    store._api = _Api()
    await store.load_messages()

    assert [m["message_id"] for m in store.messages] == ["u-old"]
