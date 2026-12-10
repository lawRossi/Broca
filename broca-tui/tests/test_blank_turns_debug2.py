"""ChatScreen 数据链路回归：mount 后能真正渲染出 TurnCard。

历史问题：turn 列表空白（#turn-area 高度 0 / 无子节点）。
本用例走**真实数据链路**（REST → ChatStore.load_turn_history → MessageList），
只把网络层换成 conftest 的 FakeBackend，因此能同时防住：

- ``await self.mount()`` 误用 / compose 阶段 yield 失效
- store 通知没接到 MessageList 上（turn 数据到底不渲染）
- 后端数据形状映射回归（turns → TurnSummary → TurnCard）
- Textual 升级后容器高度/布局塌陷（#turn-area height == 0）
"""

from __future__ import annotations

from pathlib import Path

import pytest

from textual.app import App
from textual.containers import ScrollableContainer, Vertical

from broca_tui.screens.chat import ChatScreen
from broca_tui.widgets.message_list import MessageList
from broca_tui.widgets.turn_card import TurnCard

pytestmark = pytest.mark.asyncio
CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")


class TestApp(App):
    CSS_PATH = CSS_PATH

    def __init__(self, session_id: str = "sess-alpha", **kwargs):
        super().__init__(**kwargs)
        self._session_id = session_id

    def on_mount(self):
        self.push_screen(ChatScreen(session_id=self._session_id))


async def _wait_for(pilot, predicate, attempts: int = 40) -> bool:
    """Pump the event loop until predicate() is true (or attempts exhausted)."""
    for _ in range(attempts):
        if predicate():
            return True
        await pilot.pause(0.05)
    return predicate()


async def test_chat_screen_renders_turns_from_backend(offline_backend):
    """mount 后应通过 REST 加载并由 store 渲染出 2 个 TurnCard。"""
    app = TestApp()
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
    app = TestApp()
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
