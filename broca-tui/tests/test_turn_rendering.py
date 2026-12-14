"""turn 列表渲染回归：空白页面 / 增量更新 / 三栏布局。

本文件由 3 个 ``*debug*`` 探针合并而来（重构前它们是「出 bug 时写下的临时脚本」，
里面有大量 ``print`` 且断言很弱）。合并时只保留**能防住历史 bug 的断言**，
并全部改走 FakeBackend，不再有任何裸 ``print`` 调试语句。

历史 bug（每条对应下面一个用例）：

1. ``#turn-area`` 高度 0 / 无子节点 → 页面空白。
   根因之一：``await self.mount()`` 误用、compose 阶段 yield 失效。
2. 绕过 store 直接往 MessageList 灌数据，随后 ``_on_chat_change`` 被 store 的空数据
   覆盖 → 「数据在 store、页面空」。
3. ChatScreen 三栏（header / agent-sidebar / message-list / chat-input / info-sidebar）
   缺一个就整块布局塌陷，且 ``store.loading`` 卡死会让 UI 永远显示「消息加载中」。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from textual.app import ComposeResult
from textual.containers import ScrollableContainer, Vertical

from broca_tui.screens.chat import ChatScreen
from broca_tui.stores.chat_store import TurnSummary
from broca_tui.widgets.message.message_list import MessageList
from broca_tui.widgets.message.turn_card import TurnCard
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio
CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")


async def _wait_for(pilot, predicate, attempts: int = 40) -> bool:
    """泵事件循环直到 predicate() 为真（或尝试次数耗尽）。"""
    for _ in range(attempts):
        if predicate():
            return True
        await pilot.pause(0.05)
    return predicate()


def _make_turn(
    turn_id: str,
    seq: int,
    *,
    user_message: str | None = None,
    final_response: str | None = None,
) -> TurnSummary:
    return TurnSummary(
        turn_id=turn_id,
        sequence_number=seq,
        agent_id="agent-main",
        agent_name="Broca",
        user_message=user_message if user_message is not None else f"question {seq}",
        status="completed",
        total_duration=float(seq),
        final_response=final_response if final_response is not None else f"**answer** {seq}",
        last_message_id=f"msg-{seq}",
    )


# ============================================================================
# 1. 原语层：MessageList 独立渲染（不经过 ChatScreen / store）
# ============================================================================


class _MessageListHostApp(ThemedApp):
    CSS_PATH = CSS_PATH

    def compose(self) -> ComposeResult:
        yield MessageList(id="ml")


async def test_message_list_renders_injected_turns():
    """直接向 MessageList 注入 turn，卡片数量与容器高度都要正确。"""
    app = _MessageListHostApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()
        ml = app.query_one("#ml", MessageList)

        ml.set_turn_summaries(
            [_make_turn("t1", 1), _make_turn("t2", 2)],
            agent_name_map={"a1": "Agent A"},
        )
        await pilot.pause()

        scroll = ml.query_one("#turn-scroll", ScrollableContainer)
        area = ml.query_one("#turn-area", Vertical)

        assert len(area.children) == 2, f"Expected 2 TurnCards, got {len(area.children)}"
        assert all(isinstance(child, TurnCard) for child in area.children)
        # 历史 bug：容器高度塌陷成 0 → 卡片存在但完全看不见
        assert scroll.size.height > 0, "ScrollableContainer should have height"
        assert area.size.height > 0, "Turn area should have height"


class _TurnCardHostApp(ThemedApp):
    CSS_PATH = CSS_PATH

    def __init__(self, card: TurnCard) -> None:
        super().__init__()
        self.card = card

    def compose(self) -> ComposeResult:
        yield self.card


async def test_turn_card_composes_standalone():
    """TurnCard 可脱离 MessageList / store 单独 mount（Markdown 子块要真的挂上）。"""
    card = TurnCard(
        turn=_make_turn("t1", 1, user_message="Hello", final_response="**bold** response"),
        agent_name_map={"a1": "Agent A"},
    )
    # CSS_PATH 是 App 的 Classvar，只能在类定义里声明，
    # 传给 App.__init__ 会抛 TypeError（Textual 各版本一致）。
    app = _TurnCardHostApp(card)
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()
        await pilot.pause()

        assert card.size.height > 0, "TurnCard should have height"
        assert len(card.children) > 0, "TurnCard should have children"


# ============================================================================
# 2. 真实数据链路：REST → ChatStore → MessageList（只把网络层换成 FakeBackend）
# ============================================================================


class _ChatScreenHostApp(ThemedApp):
    CSS_PATH = CSS_PATH

    def __init__(self, session_id: str = "sess-alpha", **kwargs) -> None:
        super().__init__(**kwargs)
        self._session_id = session_id

    def on_mount(self) -> None:
        self.push_screen(ChatScreen(session_id=self._session_id))


async def test_chat_screen_renders_turns_from_backend(offline_backend):
    """mount 后应通过 REST 加载并由 store 渲染出 2 个 TurnCard。"""
    app = _ChatScreenHostApp()
    async with app.run_test(size=(120, 40)) as pilot:
        screen = app.screen
        ml = screen.query_one("#message-list", MessageList)
        area = ml.query_one("#turn-area", Vertical)

        rendered = await _wait_for(pilot, lambda: len(area.children) == 2)
        assert rendered, (
            f"Expected 2 TurnCards, got {len(area.children)}; "
            f"store turns={len(screen._chat_store.turn_summaries)}"
        )
        assert all(isinstance(child, TurnCard) for child in area.children)

        # 等一次布局刷新（mount 完成后 Textual 才会算出实际尺寸）
        await pilot.pause()
        await pilot.pause()

        # 布局不能塌陷（历史 bug：height == 0 → 页面空白）
        scroll = ml.query_one("#turn-scroll", ScrollableContainer)
        assert scroll.size.height > 0
        assert area.size.height > 0

        # 数据确实来自后端 turns 接口
        assert offline_backend.called("/session/sess-alpha/turns")


async def test_chat_screen_lifecycle(offline_backend):
    """ChatScreen mount 后三栏 + 关键 widget 齐全，store 状态正常。"""
    app = _ChatScreenHostApp()
    async with app.run_test(size=(120, 40)) as pilot:
        screen = app.screen

        for selector in (
            "#chat-header",
            "#agent-sidebar",
            "#message-list",
            "#chat-input",
            "#info-sidebar",
        ):
            assert screen.query_one(selector) is not None, f"missing {selector}"

        store = screen._chat_store
        await _wait_for(pilot, lambda: len(store.turn_summaries) == 2)

        assert store.session_id == "sess-alpha"
        assert store.loading is False, "loading 卡死会让 UI 一直显示'消息加载中'"
        assert len(store.turn_summaries) == 2
        assert [t.turn_id for t in store.turn_summaries] == ["turn-1", "turn-2"]


# ============================================================================
# 3. 增量更新：store 变化后 MessageList 立刻重渲染
# ============================================================================


async def test_store_change_rerenders_turn_list(offline_backend):
    """store → MessageList 单向数据流：增/删都会立即反映到 DOM。"""
    app = _ChatScreenHostApp()
    async with app.run_test(size=(120, 40)) as pilot:
        screen = app.screen
        ml = screen.query_one("#message-list", MessageList)
        area = ml.query_one("#turn-area")

        # 1) 初始：后端返回 2 个 turn
        await _wait_for(pilot, lambda: len(area.children) == 2)
        assert len(area.children) == 2

        # 2) 追加一个 turn → 立即多一张卡片
        screen._chat_store.turn_summaries = [
            *screen._chat_store.turn_summaries,
            _make_turn("turn-3", 3),
        ]
        screen._chat_store.loading = False
        screen._chat_store._notify_change()
        assert await _wait_for(pilot, lambda: len(area.children) == 3), (
            f"Expected 3 TurnCards, got {len(area.children)}"
        )

        # 3) 清空 → 回到空态占位
        screen._chat_store.turn_summaries = []
        screen._chat_store._notify_change()
        assert await _wait_for(
            pilot, lambda: not any(isinstance(c, TurnCard) for c in area.children)
        ), "clearing turns should remove all TurnCard widgets"
