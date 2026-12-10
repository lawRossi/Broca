"""ChatScreen 增量更新回归：store 变化后 MessageList 立刻重渲染。

历史问题：先绕过 store 直接往 MessageList 灌数据，随后 ``_on_chat_change``
又被 store 的空数据覆盖 → 页面空白。本用例验证正确顺序：

1. store 里已经有 turn（来自 FakeBackend 的 turns 接口）
2. 再次通过 store 注入/清空 turn 数据并 ``_notify_change()``
3. MessageList 必须跟着增删 TurnCard（不会出现"数据在 store、页面空"）
"""

from __future__ import annotations

from pathlib import Path

import pytest

from textual.app import App

from broca_tui.screens.chat import ChatScreen
from broca_tui.stores.chat_store import TurnSummary
from broca_tui.widgets.message_list import MessageList
from broca_tui.widgets.turn_card import TurnCard

pytestmark = pytest.mark.asyncio
CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")


class TestApp(App):
    CSS_PATH = CSS_PATH

    def on_mount(self):
        self.push_screen(ChatScreen(session_id="sess-alpha"))


async def _wait_for(pilot, predicate, attempts: int = 40) -> bool:
    for _ in range(attempts):
        if predicate():
            return True
        await pilot.pause(0.05)
    return predicate()


def _make_turn(turn_id: str, seq: int) -> TurnSummary:
    return TurnSummary(
        turn_id=turn_id,
        sequence_number=seq,
        agent_id="agent-main",
        agent_name="Broca",
        user_message=f"question {seq}",
        status="completed",
        total_duration=1.0,
        final_response=f"**answer** {seq}",
        last_message_id=f"msg-{seq}",
    )


async def test_store_change_rerenders_turn_list(offline_backend):
    """store → MessageList 单向数据流：增/删都会立即反映到 DOM。"""
    app = TestApp()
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
