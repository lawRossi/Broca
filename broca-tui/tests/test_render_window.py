"""渲染窗口回归：切换显示模式 / 长会话时只渲染尾部窗口，运行中 turn 恒在窗口内。

用户场景：长会话 + **有 turn 运行中**时在简洁 ↔ 明细之间来回切换。旧实现每次切换
都把全部消息 / 轮次卡片重建一遍，卡片一多就要几秒，期间流式输出被阻塞（切完才恢复）。
改为「尾部渲染窗口」后：

* 切换只 mount 最近 N 张卡（明细 ``DETAIL_RENDER_LIMIT`` / 简洁 ``CONCISE_RENDER_LIMIT``）；
* 运行中的 turn 永远排在列表末尾，因此一定落在窗口内（切过去就能看到正在流式的卡）；
* 上滑到顶先「本地揭示」被窗口挡掉的更早消息（不发请求），窗口顶到数据源头部后
  才去服务器翻页（详见 ``test_scroll_load_more.py``）。

这里钉住三件事（都能直接红在「全量重建」上）：

1. 长会话切换：渲染的卡片数被窗口封顶，不再等于总数；
2. 运行中 turn：切到任一模式，运行中那张卡都在（尾部窗口不会把它切掉）；
3. 上滑揭示：明细模式窗口外还有更早消息时，滚到顶会把它们补进来（不发请求）。
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from textual.containers import ScrollableContainer, Vertical

from broca_tui.core.models import TurnSummary
from broca_tui.screens.chat import ChatScreen
from broca_tui.widgets.message.message_card import MessageCard
from broca_tui.widgets.message.message_list import MessageList
from broca_tui.widgets.message.message_list_concise import CONCISE_RENDER_LIMIT
from broca_tui.widgets.message.message_list_modes import DETAIL_RENDER_LIMIT
from broca_tui.widgets.message.turn_card import TurnCard
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio
CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")


class _ChatHost(ThemedApp):
    CSS_PATH = CSS_PATH

    def on_mount(self) -> None:
        self.push_screen(ChatScreen(session_id="sess-alpha"))


async def _settle(pilot, predicate=None, attempts: int = 120) -> bool:
    for _ in range(attempts):
        if predicate is not None and predicate():
            await pilot.pause()
            return True
        await pilot.pause(0.05)
    return predicate() if predicate is not None else True


def _turns(count: int) -> list[TurnSummary]:
    return [
        TurnSummary(
            turn_id=f"turn-{i}",
            sequence_number=i + 1,
            agent_id="agent-main",
            agent_name="Broca",
            user_message=f"问题 {i}",
            final_response="回答正文",
            status="completed",
            total_steps=1,
            total_duration=1.0,
            last_message_id=f"m-{i}",
        )
        for i in range(count)
    ]


def _messages(count: int) -> list[dict]:
    return [
        {
            "message_id": f"hist-{i}",
            "message_type": "agent_response" if i % 2 else "user_message",
            "role": "assistant" if i % 2 else "user",
            "sender_id": "agent-main",
            "receiver_id": "agent-main",
            "turn_id": f"turn-{i}",
            "timestamp": "2026-01-01T18:00:00",
            "live": False,
            "data": {"content": json.dumps({"content": f"内容 {i}"}, ensure_ascii=False)},
        }
        for i in range(count)
    ]


def _cards(area: Vertical, cls) -> list:
    return [c for c in area.children if isinstance(c, cls)]


# ---------------------------------------------------------------------------
# 1. 切换封顶：长会话切换只渲染尾部窗口
# ---------------------------------------------------------------------------


async def test_switching_to_detail_renders_only_tail_window(offline_backend):
    """简洁 → 明细：一堆消息时只 mount 尾部 ``DETAIL_RENDER_LIMIT`` 张卡。"""
    offline_backend.turns = []
    offline_backend.messages = []
    app = _ChatHost()
    async with app.run_test(size=(120, 40)) as pilot:
        screen = app.screen
        store = screen._chat_store
        ml = screen.query_one("#message-list", MessageList)
        area = ml.query_one("#turn-area", Vertical)
        await _settle(pilot, lambda: ml.is_mounted)
        store._stop_change_timer()

        total = DETAIL_RENDER_LIMIT * 3
        store.messages = _messages(total)
        store.messages_loaded = True
        store._notify_change(force=True)
        await pilot.pause()

        screen.action_toggle_display_mode()
        await _settle(pilot, lambda: ml.display_mode == "detail")
        await _settle(pilot, lambda: len(_cards(area, MessageCard)) == DETAIL_RENDER_LIMIT)

        cards = _cards(area, MessageCard)
        assert len(cards) == DETAIL_RENDER_LIMIT, (
            f"切换只应 mount 尾部窗口 {DETAIL_RENDER_LIMIT} 张，实际 {len(cards)}"
        )
        # 尾部窗口 = 最新的那一批（最后一条一定在）
        assert cards[-1].message["message_id"] == f"hist-{total - 1}"


async def test_switching_to_concise_renders_only_tail_window(offline_backend):
    """明细 → 简洁：一堆 turn 时只 mount 尾部 ``CONCISE_RENDER_LIMIT`` 张卡。"""
    offline_backend.turns = []
    offline_backend.messages = []
    app = _ChatHost()
    async with app.run_test(size=(120, 40)) as pilot:
        screen = app.screen
        store = screen._chat_store
        ml = screen.query_one("#message-list", MessageList)
        area = ml.query_one("#turn-area", Vertical)
        await _settle(pilot, lambda: ml.is_mounted)
        store._stop_change_timer()

        total = CONCISE_RENDER_LIMIT * 3
        store.turn_summaries = _turns(total)
        store.messages = _messages(4)
        store.messages_loaded = True
        store._notify_change(force=True)
        await pilot.pause()

        # 先进明细，再切回简洁
        screen.action_toggle_display_mode()
        await _settle(pilot, lambda: ml.display_mode == "detail")
        screen.action_toggle_display_mode()
        await _settle(pilot, lambda: ml.display_mode == "concise")
        await _settle(
            pilot, lambda: len(_cards(area, TurnCard)) == CONCISE_RENDER_LIMIT
        )

        cards = _cards(area, TurnCard)
        assert len(cards) == CONCISE_RENDER_LIMIT, (
            f"切回简洁只应 mount 尾部窗口 {CONCISE_RENDER_LIMIT} 张，实际 {len(cards)}"
        )
        assert cards[-1]._turn.turn_id == f"turn-{total - 1}"


# ---------------------------------------------------------------------------
# 2. 运行中 turn 恒在窗口内（核心场景）
# ---------------------------------------------------------------------------


async def test_running_turn_stays_in_window_when_switching(offline_backend):
    """长会话 + 运行中 turn：切到任一模式，运行中的那张卡都在（在窗口尾部）。

    运行中 turn 排在时间线末尾（``turn_order``：进行中恒在最后），因此尾部窗口永远
    包含它 —— 切过去就能看到正在流式的卡，不会被窗口切掉。
    """
    offline_backend.turns = []
    offline_backend.messages = []
    app = _ChatHost()
    async with app.run_test(size=(120, 40)) as pilot:
        screen = app.screen
        store = screen._chat_store
        ml = screen.query_one("#message-list", MessageList)
        area = ml.query_one("#turn-area", Vertical)
        await _settle(pilot, lambda: ml.is_mounted)
        store._stop_change_timer()

        # 大量已完成 turn + 一个运行中的 turn（排在末尾）
        completed = _turns(CONCISE_RENDER_LIMIT * 2)
        running = TurnSummary(
            turn_id="turn-running",
            sequence_number=999,
            agent_id="agent-main",
            agent_name="Broca",
            user_message="正在跑的长任务",
            final_response="流式输出中……",
            status="thinking",
            is_active=True,
            total_steps=2,
            total_duration=0.0,
            last_message_id="live-last",
        )
        store.turn_summaries = [*completed, running]
        # 明细数据源：大量历史消息 + 运行中 turn 的最新一条（在末尾）
        history = _messages(DETAIL_RENDER_LIMIT * 3)
        live = {
            "message_id": "live-last",
            "message_type": "agent_response",
            "role": "assistant",
            "sender_id": "agent-main",
            "turn_id": "turn-running",
            "timestamp": "2026-01-01T18:00:00",
            "live": True,
            "data": {"content": json.dumps({"content": "流式输出中……"})},
        }
        store.messages = [*history, live]
        store.messages_loaded = True
        store._notify_change(force=True)
        await pilot.pause()

        # -- 切到明细：运行中 turn 的流式消息卡在窗口尾部 --------------------
        screen.action_toggle_display_mode()
        await _settle(pilot, lambda: ml.display_mode == "detail")
        await _settle(pilot, lambda: len(_cards(area, MessageCard)) == DETAIL_RENDER_LIMIT)
        detail_cards = _cards(area, MessageCard)
        assert len(detail_cards) == DETAIL_RENDER_LIMIT
        assert detail_cards[-1].message["message_id"] == "live-last", (
            "运行中 turn 的最新消息必须落在明细窗口内（切过去就能看到）"
        )

        # -- 切回简洁：运行中的 TurnCard 在窗口尾部 -------------------------
        screen.action_toggle_display_mode()
        await _settle(pilot, lambda: ml.display_mode == "concise")
        await _settle(
            pilot, lambda: len(_cards(area, TurnCard)) == CONCISE_RENDER_LIMIT
        )
        turn_cards = _cards(area, TurnCard)
        assert len(turn_cards) == CONCISE_RENDER_LIMIT
        assert turn_cards[-1]._turn.turn_id == "turn-running", (
            "运行中的 turn 必须落在简洁窗口内"
        )


# ---------------------------------------------------------------------------
# 3. 上滑揭示：本地补回被窗口挡掉的更早消息（不发请求）
# ---------------------------------------------------------------------------


async def test_scroll_up_reveals_windowed_out_messages_locally(offline_backend):
    """明细模式窗口外还有更早消息时，滚到顶把它们补进来（纯本地，不发请求）。"""
    offline_backend.turns = []
    offline_backend.messages = []
    app = _ChatHost()
    async with app.run_test(size=(120, 20)) as pilot:
        screen = app.screen
        store = screen._chat_store
        ml = screen.query_one("#message-list", MessageList)
        area = ml.query_one("#turn-area", Vertical)
        scroll = ml.query_one("#turn-scroll", ScrollableContainer)
        await _settle(pilot, lambda: ml.is_mounted)
        store._stop_change_timer()

        total = DETAIL_RENDER_LIMIT * 3
        store.messages = _messages(total)
        store.messages_loaded = True
        store._notify_change(force=True)
        await pilot.pause()

        screen.action_toggle_display_mode()
        await _settle(pilot, lambda: ml.display_mode == "detail")
        await _settle(pilot, lambda: len(_cards(area, MessageCard)) == DETAIL_RENDER_LIMIT)
        assert len(_cards(area, MessageCard)) == DETAIL_RENDER_LIMIT
        # 等「换渲染器后重取滚动基准」的几轮轮询跑完，否则测试的 scroll_to(0) 会被
        # 贴底补滚拉回底部（那是切换后的正常行为，不是本用例要测的东西）。
        await _settle(pilot, lambda: ml._scroll_rebaseline_ticks == 0, attempts=40)

        # 上滑到顶 → 本地揭示一窗（卡片数增长，且不发 /messages 请求）
        scroll.scroll_to(y=0, animate=False)
        await _settle(
            pilot,
            lambda: len(_cards(area, MessageCard)) == DETAIL_RENDER_LIMIT * 2,
            attempts=60,
        )
        assert len(_cards(area, MessageCard)) == DETAIL_RENDER_LIMIT * 2, (
            "上滑到顶应本地揭示更早的一窗消息"
        )
        message_requests = [
            path for _, path, _, _ in offline_backend.calls if path.endswith("/messages")
        ]
        assert message_requests == [], "本地揭示不该向服务器请求翻页"

        # 揭示出来的必须是**更早**的消息（插在顶部），而不是新消息
        cards = _cards(area, MessageCard)
        assert cards[0].message["message_id"] == f"hist-{total - DETAIL_RENDER_LIMIT * 2}"
