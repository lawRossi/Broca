"""TUI 简洁 / 明细模式与 Web 的**渲染 + 加载**对齐回归。

对照物（逐条同源）：

* ``packages/features/src/stores/turnsSlice.ts``（turn 合并 / 分页 / 终态）
* ``packages/features/src/stores/messagesSlice.ts``（明细分页 / 可见行 / 代号）
* ``packages/features/src/components/message/MessageList.vue``（简洁时间线）
* ``packages/features/src/components/message/TurnCard.vue``（卡片显隐条件）

只测 store / 纯函数 / 卡片级别：``_api`` 用 ``AsyncMock`` 注入分页结果，不联网。
"""

from __future__ import annotations

import json
import time
from unittest.mock import AsyncMock

import pytest
from broca.session.models import Message

from broca_tui.core.message_filter import filter_messages, is_message_visible
from broca_tui.core.models import TurnSummary
from broca_tui.core.turn_messages import (
    accumulate_user_message,
    get_display_user_message_entries,
)
from broca_tui.core.turn_timeline import find_owning_turn, timeline_items
from broca_tui.stores.chat import messages as messages_module
from broca_tui.stores.chat_store import ChatStore
from broca_tui.widgets.message.turn_card import TurnCard

# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------


def _store(session_id: str | None = "s-parity") -> ChatStore:
    store = ChatStore(api=AsyncMock())
    store.session_id = session_id
    return store


def _chunk(text: str, index: int = 0, reasoning: str = "") -> dict:
    return {
        "content": json.dumps(
            {"content": text, "reasoning_content": reasoning, "index": index},
            ensure_ascii=False,
        )
    }


def _msg(message_type: str, **kwargs) -> Message:
    """一条上行消息（形状对齐后端广播；``_process_incoming_message`` 只吃 Message）。"""
    return Message(
        message_id=kwargs.pop("message_id", "m-1"),
        message_type=message_type,
        turn_id=kwargs.pop("turn_id", "t-1"),
        sender_id=kwargs.pop("sender_id", "main"),
        data=kwargs.pop("data", {}),
        **kwargs,
    )


def _turn(**kwargs) -> TurnSummary:
    base = {
        "turn_id": "t-1",
        "sequence_number": 1,
        "agent_id": "main",
        "agent_name": "Broca",
        "is_active": True,
        "status": "active",
        "started_at": (time.time() - 1) * 1000,
    }
    base.update(kwargs)
    return TurnSummary(**base)


# ---------------------------------------------------------------------------
# 1. 实时归并：error 不终结轮次（C12）
# ---------------------------------------------------------------------------


def test_recoverable_error_does_not_end_turn():
    """``error`` / ``agent_error`` 只记错误信息，**不改** status / is_active。

    对齐 Web ``turnsSlice.updateTurnSummaryOnMessage``：可重试错误不是终态，
    只有 ``turn_end`` 能终结卡片（C12 / ``protocol/turnStatus.ts``）。
    """
    store = _store()
    store.turn_summaries = [_turn()]

    store._process_incoming_message(
        _msg(
            "error",
            message_id="err-1",
            data={"content": "LLM 调用失败，正在重试...", "severity": "warning"},
        )
    )

    turn = store.turn_summaries[0]
    assert turn.is_active is True, "可重试错误不得把轮次置为终态"
    assert turn.status != "error", "卡片徽标不能变成「中断」"
    assert turn.error_message == "LLM 调用失败，正在重试..."
    assert turn.error_severity == "warning"


# ---------------------------------------------------------------------------
# 2. step 边界：step_end 清「当前调用」，step_start 幂等
# ---------------------------------------------------------------------------


def test_step_end_clears_current_call_and_path():
    store = _store()
    store.turn_summaries = [_turn()]
    store._process_incoming_message(
        _msg(
            "tool_call",
            message_id="tc-1",
            data={
                "tool_name": "read_file",
                "tool_call_id": "call-1",
                "arguments": {"path": "README.md"},
            },
        )
    )
    assert store.turn_summaries[0].current_file_path == "README.md"

    store._process_incoming_message(
        _msg("step_end", message_id="se-1", data={"step_id": "step-1"})
    )

    turn = store.turn_summaries[0]
    assert turn.current_tool is None
    assert turn.current_tool_call_id is None
    assert turn.current_file_path is None, "上一步的路径不得挂到下一步的预览消息上"


def test_step_start_is_idempotent_per_step_id():
    store = _store()
    store.turn_summaries = [_turn()]
    for _ in range(3):
        store._process_incoming_message(
            _msg("step_start", message_id="ss-1", data={"step_id": "step-1"})
        )
    store._process_incoming_message(
        _msg("step_start", message_id="ss-2", data={"step_id": "step-2"})
    )
    assert store.turn_summaries[0].total_steps == 2, "重复投递不得让步骤数翻倍"


# ---------------------------------------------------------------------------
# 3. tool_call：代表调用 / 统计幂等 / 路径归属 / todo 只在成功时更新
# ---------------------------------------------------------------------------


def test_tool_call_keeps_first_call_as_the_representative_one():
    store = _store()
    store.turn_summaries = [_turn()]
    store._process_incoming_message(
        _msg(
            "tool_call",
            message_id="tc-1",
            data={
                "tool_name": "read_file",
                "tool_call_id": "call-1",
                "arguments": {"path": "a.md"},
            },
        )
    )
    # 第二个并行调用：不得覆盖「当前调用」，也不得写自己的路径
    store._process_incoming_message(
        _msg(
            "tool_call",
            message_id="tc-2",
            data={
                "tool_name": "write_file",
                "tool_call_id": "call-2",
                "arguments": {"path": "b.md"},
            },
        )
    )
    # 同一条 tool_call 的 preview→actual→result：统计只算一次
    store._process_incoming_message(
        _msg(
            "tool_call",
            message_id="tc-1",
            data={"tool_name": "read_file", "tool_call_id": "call-1"},
        )
    )

    turn = store.turn_summaries[0]
    assert turn.current_tool == "read_file"
    assert turn.current_tool_call_id == "call-1"
    assert turn.current_file_path == "a.md"
    stats = {s["tool_name"]: s["count"] for s in turn.tool_call_stats}
    assert stats == {"read_file": 1, "write_file": 1}


def test_todo_list_only_updates_on_success():
    store = _store()
    store.turn_summaries = [_turn()]
    store._process_incoming_message(
        _msg(
            "tool_call",
            message_id="tc-1",
            data={
                "tool_name": "todo_management",
                "tool_call_id": "call-1",
                "status": "error",
                "arguments": {"todos": [{"name": "失败的任务", "status": "pending"}]},
            },
        )
    )
    assert store.turn_summaries[0].current_todo_list == []

    store._process_incoming_message(
        _msg(
            "tool_call",
            message_id="tc-2",
            data={
                "tool_name": "todo_management",
                "tool_call_id": "call-2",
                "status": "success",
                "arguments": {"todos": [{"name": "写测试", "status": "completed"}]},
            },
        )
    )
    assert store.turn_summaries[0].current_todo_list == [
        {"name": "写测试", "status": "completed"}
    ]


# ---------------------------------------------------------------------------
# 4. agent_response：同 index 分片重放幂等
# ---------------------------------------------------------------------------


def test_replayed_stream_chunk_is_not_appended_twice():
    store = _store()
    store.turn_summaries = [_turn()]
    for _ in range(2):
        store._process_incoming_message(
            _msg("agent_response", message_id="resp-1", data=_chunk("第一段", 0))
        )
        store._process_incoming_message(
            _msg("agent_response", message_id="resp-1", data=_chunk("第二段", 1))
        )
    assert store.turn_summaries[0].final_response == "第一段第二段"


def test_new_llm_call_overwrites_previous_response():
    store = _store()
    store.turn_summaries = [_turn()]
    store._process_incoming_message(
        _msg("agent_response", message_id="resp-1", data=_chunk("调用一"))
    )
    store._process_incoming_message(
        _msg("agent_response", message_id="resp-2", data=_chunk("调用二"))
    )
    assert store.turn_summaries[0].final_response == "调用二"


# ---------------------------------------------------------------------------
# 5. user_message 聚合：多条 / 作者标记 / 注入类 / 附件
# ---------------------------------------------------------------------------


def test_multiple_user_messages_and_author_flags():
    store = _store()
    store.turn_summaries = [_turn()]

    store._process_incoming_message(
        _msg(
            "user_message",
            message_id="u-1",
            data={"content": "第一条", "raw_input": "第一条"},
        )
    )
    # 非阻塞注入：同一轮的第二条用户消息
    store._process_incoming_message(
        _msg(
            "user_message",
            message_id="u-2",
            data={"content": "第二条", "raw_input": "第二条"},
        )
    )
    # 别的 agent 转发过来的消息：属于本轮，但作者不是人类
    store._process_incoming_message(
        _msg(
            "user_message",
            message_id="u-3",
            data={
                "content": "来自 agent",
                "raw_input": "[Request from @explorer]: 帮我看看",
                "from_agent": True,
            },
        )
    )
    # 工具注入消息（read_image 等）：不是用户输入
    store._process_incoming_message(
        _msg(
            "user_message",
            message_id="u-4",
            data={"tool_injected": True, "content": "[image] mock.png"},
        )
    )
    # 重复投递同一条
    store._process_incoming_message(
        _msg("user_message", message_id="u-1", data={"raw_input": "第一条"})
    )

    turn = store.turn_summaries[0]
    assert turn.user_messages == ["第一条", "第二条", "[Request from @explorer]: 帮我看看"]
    assert turn.user_message_from_agent == [False, False, True]
    assert turn.user_message == "第一条", "userMessage 向后兼容：始终是第一条"
    assert get_display_user_message_entries(turn)[2] == (
        "[Request from @explorer]: 帮我看看",
        True,
    )


# ---------------------------------------------------------------------------
# process_manager 完成通知的展示门控（与 Web / VS Code 同一规则）
# ---------------------------------------------------------------------------

_PM_NOTIFY = (
    "[Notify from process_manager]: [Background job finished] job_id: job-1\nexit_code: 0"
)


def test_process_manager_notice_hidden_when_human_message_present():
    """本轮已有真人输入时，process_manager 的完成通知不再展示。"""
    turn = _turn(user_messages=["帮我跑构建", _PM_NOTIFY], user_message_from_agent=[False, True])
    assert get_display_user_message_entries(turn) == [("帮我跑构建", False)]
    assert turn.user_messages == ["帮我跑构建", _PM_NOTIFY], "只影响展示，不改 store 聚合"


def test_process_manager_notice_hidden_when_agent_message_present():
    """本轮已有 Agent 消息时同样不展示。"""
    turn = _turn(
        user_messages=["[Request from scout]: ping", _PM_NOTIFY],
        user_message_from_agent=[True, True],
    )
    assert get_display_user_message_entries(turn) == [("[Request from scout]: ping", True)]


def test_process_manager_filter_keeps_author_flags_aligned():
    """过滤后作者标记不能错位（process_manager 在中间也一样）。"""
    turn = _turn(
        user_messages=[_PM_NOTIFY, "human hi", "[Request from scout]: ping"],
        user_message_from_agent=[True, False, True],
    )
    assert get_display_user_message_entries(turn) == [
        ("human hi", False),
        ("[Request from scout]: ping", True),
    ]


def test_process_manager_notice_kept_when_alone_in_turn():
    """整轮只有 process_manager 通知时保留（卡片不能变成空白）。"""
    turn = _turn(user_messages=[_PM_NOTIFY], user_message_from_agent=[True])
    assert get_display_user_message_entries(turn) == [(_PM_NOTIFY, True)]


def test_scheduler_notice_is_not_filtered():
    """只门控 process_manager；scheduler 提醒照旧展示。"""
    turn = _turn(
        user_messages=["human hi", "[Notify from scheduler]: Reminder: check CI"],
        user_message_from_agent=[False, True],
    )
    assert get_display_user_message_entries(turn) == [
        ("human hi", False),
        ("[Notify from scheduler]: Reminder: check CI", True),
    ]


def test_user_message_files_accumulate_across_messages():
    turn = _turn()
    seen: set[str] = set()
    accumulate_user_message(
        turn,
        "u-1",
        {"raw_input": "看这两张图", "files": [{"name": "a.png"}]},
        seen,
    )
    accumulate_user_message(
        turn,
        "u-2",
        {"raw_input": "再看这张", "files": [{"name": "b.png"}]},
        seen,
    )
    assert [f["name"] for f in turn.user_files] == ["a.png", "b.png"]


# ---------------------------------------------------------------------------
# 5b. 不做乐观建卡（对齐 Web `chat.ts::sendUserMessage`）
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_send_user_message_creates_no_optimistic_turn_card():
    """发消息**不**预建卡片：简洁模式的卡片只由权威的 ``turn_start`` 创建。

    历史 bug：发送时预建一张临时 ``turn_id`` 的卡片、等 ``turn_start`` 到货再改名。
    非阻塞模式下用户在一轮执行途中继续输入时，engine 在 step 之间 drain 这条消息并
    **复用同一个 turn_id** 广播 —— 不会有属于它的 ``turn_start``，预建的卡片就永远
    停在「进行中」，同一条用户消息同时画在这张幽灵卡片和真实卡片上。
    """
    store = _store()
    store._socket = AsyncMock()

    await store.send_user_message("你好")

    store._socket.send_user_message.assert_awaited_once()
    assert store.turn_summaries == [], "发送不得预建 turn 卡片"


@pytest.mark.asyncio
async def test_mid_turn_user_message_stays_on_the_existing_card():
    """中途输入复用同一 ``turn_id``：只能落在已有卡片里，不能再开一张。"""
    store = _store()
    store._socket = AsyncMock()
    store.turn_summaries = [_turn()]  # 第 1 轮正在执行

    await store.send_user_message("补充一句")
    # engine 在 step 之间 drain：同一 turn_id 的 user_message 广播
    store._process_incoming_message(
        _msg("user_message", message_id="u-2", data={"raw_input": "补充一句"})
    )

    assert [t.turn_id for t in store.turn_summaries] == ["t-1"], "不得出现第二张卡片"
    assert store.turn_summaries[0].user_messages == ["补充一句"]
    assert len(timeline_items(store.turn_summaries, [])) == 1, "时间线上只有一张卡片"


# ---------------------------------------------------------------------------
# 6. 简洁模式加载：页大小 / 可见 turn 连翻 / 游标保留
# ---------------------------------------------------------------------------


def _raw_turn(turn_id: str, seq: int, agent_id: str = "main", ended: str | None = None):
    return {
        "turn_id": turn_id,
        "sequence_number": seq,
        "agent_id": agent_id,
        "agent_name": agent_id,
        "is_reverted": False,
        "status": "completed",
        "started_at": "2026-01-01T00:00:00Z",
        "ended_at": ended or f"2026-01-01T00:00:{seq:02d}Z",
    }


def test_turn_page_size_matches_web():
    """页大小与 Web 同源（``TURN_PAGE_SIZE = 5``）。"""
    from broca_tui.stores.chat.history import TURN_PAGE_SIZE

    assert TURN_PAGE_SIZE == 5


@pytest.mark.asyncio
async def test_paging_continues_until_visible_turn_is_found():
    """整页都是被取消勾选的 agent 的 turn 时，必须继续往更早翻（对齐 Web）。"""
    store = _store("s-visible")
    store.set_visible_agents(["main"], ["main", "explorer"])
    pages = {
        0: {"total": 8, "next_skip": 5, "turns": [_raw_turn(f"e-{i}", 80 + i, "explorer") for i in range(5)]},
        5: {"total": 8, "next_skip": 8, "turns": [_raw_turn(f"e-{i}", 90 + i, "explorer") for i in range(2)]
            + [_raw_turn("m-1", 1, "main")]},
    }

    async def _get(session_id, skip=0, limit=5, execution_id=None):
        return pages[skip]

    store._api.get_session_turns = _get
    await store.load_turn_history()

    assert "m-1" in {t.turn_id for t in store.turn_summaries}, "不能停在整页不可见的第一页"
    assert store.turn_history_skip == 8
    assert store.has_more_turns is False


def _cursor_pages() -> dict:
    """三页 turn（每页 5 条，共 15 条），page key = skip。"""
    return {
        skip: {
            "total": 15,
            "next_skip": skip + 5,
            "turns": [_raw_turn(f"t-{skip + i}", skip + i) for i in range(5)],
        }
        for skip in (0, 5, 10)
    }


@pytest.mark.asyncio
async def test_same_session_refresh_keeps_paging_cursor():
    """同会话刷新**保留**游标（对齐 Web：刷新不是「重取第 0 页」，游标原地继续）。

    如果刷新把游标归零，列表里已有的 turn 比游标多，下一次「加载更多」会拉到
    已渲染的一页 —— 用户点一次看不到任何新内容。
    """
    store = _store("s-cursor")
    pages = _cursor_pages()

    async def _get(session_id, skip=0, limit=5, execution_id=None):
        return pages[skip]

    store._api.get_session_turns = _get
    await store.load_turn_history()
    assert store.turn_history_skip == 5

    # 同会话刷新（例如从明细切回简洁）：游标不动，继续往更早翻且不重复
    await store.load_turn_history()
    assert store.turn_history_skip == 10
    assert len({t.turn_id for t in store.turn_summaries}) == len(store.turn_summaries)

    # 换会话：游标归零，从第一页重新计
    store.session_id = "s-other"
    await store.load_turn_history()
    assert store.turn_history_skip == 5, "新会话从第一页开始重新计"


@pytest.mark.asyncio
async def test_first_page_in_flight_blocks_paging():
    """首屏还在飞时不能翻页（已加载范围未定，翻页会算出错误的 skip）。"""
    store = _store("s-guard")
    store.loading = True
    store.has_more_turns = True
    store._api.get_session_turns = AsyncMock(return_value={"turns": [], "total": 0})

    await store.load_turn_history(is_load_more=True)

    store._api.get_session_turns.assert_not_awaited()


# ---------------------------------------------------------------------------
# 7. 明细模式：可见性 / 分页 / 合并
# ---------------------------------------------------------------------------


def _row(message_id: str, message_type: str, agent_id: str = "main", seq: int = 1, **data):
    return {
        "message_id": message_id,
        "message_type": message_type,
        "turn_id": "t-1",
        "agent_id": agent_id,
        "sender_id": agent_id,
        "sequence_number": seq,
        "timestamp": f"2026-01-01T00:00:{seq:02d}Z",
        "data": data,
    }


def test_message_visibility_matches_web_rules():
    visible = ["main"]
    assert is_message_visible(
        {"role": "user", "receiver_id": "main", "message_type": "user_message"},
        visible,
        False,
    )
    assert not is_message_visible(
        {"role": "user", "receiver_id": "explorer", "message_type": "user_message"},
        visible,
        False,
    )
    # 错误 / 系统消息始终可见
    assert is_message_visible({"message_type": "error"}, visible, False)
    assert is_message_visible(
        {"role": "system", "message_type": "system_message"}, visible, False
    )
    # agent 消息按 sender/agent 归属
    assert is_message_visible(
        {"message_type": "agent_response", "sender_id": "main"}, visible, False
    )
    assert not is_message_visible(
        {"message_type": "agent_response", "sender_id": "explorer"}, visible, False
    )
    # 空勾选 = 不过滤
    assert filter_messages([{"message_type": "agent_response", "sender_id": "x"}], [], 2)


@pytest.mark.asyncio
async def test_detail_paging_skips_invisible_rows():
    """明细模式：整页都是被取消勾选的 agent 的行时继续往更早翻（对齐 Web）。

    一页 50 行：第 1 页全是 explorer 的行（用户看不见），第 2 页才有主 agent 的行。
    """
    page_size = messages_module.MESSAGE_PAGE_SIZE
    store = _store("s-detail")
    store.set_visible_agents(["main"], ["main", "explorer"])
    first_page = [_row(f"e-{i}", "tool_call", "explorer", 100 - i) for i in range(page_size)]
    pages = {
        0: {"total": page_size + 1, "messages": first_page},
        page_size: {"total": page_size + 1, "messages": [_row("m-1", "user_message", "main", 1)]},
    }

    async def _get(session_id, skip=0, limit=50, execution_id=None):
        return pages.get(skip, {"total": page_size + 1, "messages": []})

    store._api.get_session_messages = _get
    await store.load_messages()

    ids = [m["message_id"] for m in store.messages]
    assert ids[0] == "m-1", "更早的一页要插到最前面，可见行必须被翻出来"
    assert len(ids) == page_size + 1
    assert store.messages_loaded is True
    assert store.has_more_messages is False


@pytest.mark.asyncio
async def test_detail_tool_call_rows_merge_by_tool_call_id():
    """同一 tool_call_id 的 preview→actual→result 合成一行（对齐 Web addMessageToList）。"""
    store = _store()
    for status, extra in (("preview", {}), ("running", {}), ("success", {"result": "ok"})):
        store._process_incoming_message(
            _msg(
                "tool_call",
                message_id=f"tc-{status}",
                data={
                    "tool_name": "read_file",
                    "tool_call_id": "call-1",
                    "status": status,
                    **extra,
                },
            )
        )
    rows = [m for m in store.messages if m["message_type"] == "tool_call"]
    assert len(rows) == 1, "同一次工具调用不能占三行"
    assert rows[0]["data"]["status"] == "success"
    assert rows[0]["data"]["result"] == "ok"


@pytest.mark.asyncio
async def test_detail_ignores_agent_forwarded_user_message():
    """``from_agent`` 且无 ``task_id`` 的 user_message 不进明细列表（对齐 Web）。"""
    store = _store()
    store._process_incoming_message(
        _msg(
            "user_message",
            message_id="u-agent",
            data={"content": "来自 agent", "from_agent": True},
        )
    )
    store._process_incoming_message(
        _msg(
            "user_message",
            message_id="u-task",
            data={"content": "编排任务", "from_agent": True, "task_id": "task-1"},
        )
    )
    ids = [m["message_id"] for m in store.messages]
    assert ids == ["u-task"]


@pytest.mark.asyncio
async def test_stale_detail_response_is_discarded():
    """整页重载取代了在飞的翻页响应 → 迟到响应必须丢弃（分页代号）。"""
    store = _store("s-stale")

    class _SlowApi:
        async def get_session_messages(self, session_id, skip=0, limit=50, execution_id=None):
            # 模拟「请求在飞时发生了新的整页重载」
            store._messages_load_generation += 1
            return {"total": 1, "messages": [_row("old-1", "agent_response", "main", 1)]}

    store._api = _SlowApi()
    await store.load_messages()

    assert store.messages == [], "过期响应不得写进新列表"


# ---------------------------------------------------------------------------
# 8. 简洁时间线：独立错误 / 系统消息归属到正在跑的那一轮
# ---------------------------------------------------------------------------


def test_timeline_places_standalone_error_below_its_turn():
    turn = _turn(
        turn_id="t-1",
        is_active=False,
        status="completed",
        started_at=1_000.0,
        ended_at=2_000.0,
    )
    error = {
        "message_id": "err-1",
        "message_type": "error",
        "timestamp": "1970-01-01T00:00:01.500Z",  # 落在 [1000, 2000]ms 之间
        "data": {"content": "boom"},
    }
    items = timeline_items([turn], [error])
    assert [item.kind for item in items] == ["turn", "error"]
    assert items[1].message["message_id"] == "err-1"


def test_timeline_orphan_message_goes_first():
    turn = _turn(
        turn_id="t-1",
        is_active=False,
        status="completed",
        started_at=10_000.0,
        ended_at=20_000.0,
    )
    system = {
        "message_id": "sys-1",
        "message_type": "agent_system_message",
        "timestamp": "1970-01-01T00:00:00.500Z",  # 早于所有卡片
        "data": {"content": "上下文已压缩"},
    }
    items = timeline_items([turn], [system])
    assert [item.kind for item in items] == ["system", "turn"]


def test_find_owning_turn_prefers_running_turn():
    running = _turn(turn_id="t-run", started_at=5_000.0, is_active=True)
    finished = _turn(
        turn_id="t-done",
        is_active=False,
        status="completed",
        started_at=1_000.0,
        ended_at=4_000.0,
    )
    assert find_owning_turn([finished, running], 6_000.0).turn_id == "t-run"
    assert find_owning_turn([finished, running], 2_000.0).turn_id == "t-done"


# ---------------------------------------------------------------------------
# 9. TurnCard 显隐条件（Web TurnCard.vue 同源）
# ---------------------------------------------------------------------------


def test_turn_card_completion_time_only_for_completed():
    completed = TurnCard(
        _turn(is_active=False, status="completed", total_duration=12.0)
    )
    interrupted = TurnCard(_turn(is_active=False, status="error", total_duration=3.0))
    assert completed._get_formatted_completion_time() != ""
    assert interrupted._get_formatted_completion_time() == ""


def test_turn_card_undo_requires_host_gate():
    """撤销入口 = 终态 + 有消息 id + 宿主条件（connected/runner/非编排）。"""
    turn = _turn(is_active=False, status="completed", last_message_id="msg-1")
    card = TurnCard(turn, undo_enabled=True)
    assert card._can_undo() is True
    card.set_undo_enabled(False)
    assert card._can_undo() is False


def test_turn_card_splits_user_panes_by_author():
    turn = _turn(
        user_messages=["人类输入", "[Request from @explorer]: 子任务"],
        user_message_from_agent=[False, True],
    )
    card = TurnCard(turn)
    human, agent = card._user_entries()
    assert human == ["人类输入"]
    assert agent == ["[Request from @explorer]: 子任务"]
    assert card._agent_user_text().startswith("来自 Agent · @explorer")


def test_turn_card_folds_long_agent_message_like_web():
    """agent 来源的长消息也要折叠（Web ``TurnCard.vue`` 对两种作者用同一阈值）。

    曾经只折叠人类输入：``_needs_user_fold`` 只看 ``_human_user_text()``，
    agent 分区的几千字任务描述 / 汇报整段铺在卡里。
    """
    long_msg = "[Delegate task t-1 from @main]: " + "读一遍渲染路径。" * 60
    card = TurnCard(
        _turn(user_messages=[long_msg], user_message_from_agent=[True])
    )
    assert card._needs_agent_fold() is True
    assert card._needs_user_fold() is False  # 人类分区是空的

    short = TurnCard(
        _turn(
            user_messages=["[Notify from process_manager] done"],
            user_message_from_agent=[True],
        )
    )
    assert short._needs_agent_fold() is False
