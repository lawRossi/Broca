"""列表头部（加载更多 / 没有更多历史）的可见性回归。

历史 bug（用户可见：**chat 页始终显示「加载更多」**）：

* ``#list-header`` 被挂在滚动区 ``#turn-scroll`` **外面**（MessageList 的固定一行），
  条件是 ``has_more`` —— 只要还有历史没翻完，这条提示就常驻在消息区顶部；
* Web 的 ``list-header`` 是滚动列表的**第一个子节点**，只有滚到顶部才看得见
  （``packages/features/src/components/message/MessageList.vue``）。

修复后头部位于滚动区内部第一行：贴底时它在视口上方（不可见），滚到顶部才出现。
两种显示模式共用同一个头部，因此两种模式都要覆盖。
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from textual.containers import ScrollableContainer

from broca_tui.screens.chat import ChatScreen
from broca_tui.stores.chat.history import TURN_PAGE_SIZE
from broca_tui.stores.chat.messages import MESSAGE_PAGE_SIZE
from broca_tui.widgets.message.message_list import MessageList
from tests._themed_app import ThemedApp

CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------


def _message_row(index: int) -> dict:
    return {
        "message_id": f"m-{index:03d}",
        "message_type": "agent_response" if index % 2 else "user_message",
        "turn_id": f"turn-{index}",
        "agent_id": "agent-main",
        "sequence_number": index,
        "timestamp": "2026-01-01T10:00:00Z",
        "data": {"content": json.dumps({"content": f"第 {index} 条消息内容"}, ensure_ascii=False)},
    }


def _turn_row(index: int) -> dict:
    return {
        "turn_id": f"t-{index:03d}",
        "sequence_number": index + 1,
        "agent_id": "agent-main",
        "agent_name": "Broca",
        "is_reverted": False,
        "status": "completed",
        "started_at": "2026-01-01T10:00:00Z",
        "ended_at": f"2026-01-01T10:00:{index % 60:02d}Z",
        "user_message": f"第 {index} 轮问题",
        "response_preview": f"第 {index} 轮回答",
    }


class _ChatScreenHostApp(ThemedApp):
    CSS_PATH = CSS_PATH

    def __init__(self, session_id: str = "sess-alpha", **kwargs) -> None:
        super().__init__(**kwargs)
        self._session_id = session_id

    def on_mount(self) -> None:
        self.push_screen(ChatScreen(session_id=self._session_id))


async def _settle(pilot, predicate=None, attempts: int = 40) -> bool:
    for _ in range(attempts):
        if predicate is not None and predicate():
            await pilot.pause()
            return True
        await pilot.pause(0.05)
    return predicate() if predicate is not None else True


def _header_visible(ml: MessageList) -> bool:
    """头部是否落在滚动视口内（``display`` 为真但被滚出视口 = 不可见）。"""
    header = ml.query_one("#list-header")
    scroll = ml.query_one("#turn-scroll", ScrollableContainer)
    return bool(header.display and scroll.region.y <= header.region.y < scroll.region.bottom)


# ---------------------------------------------------------------------------
# 1. 明细模式
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_detail_mode_header_only_visible_at_top(offline_backend):
    """明细模式：贴底看不到头部，滚到顶部才看到（一页装满 → 不会触发翻页）。"""
    offline_backend.messages = [_message_row(i) for i in range(MESSAGE_PAGE_SIZE)]

    app = _ChatScreenHostApp()
    async with app.run_test(size=(120, 20)) as pilot:
        screen = app.screen
        store = screen._chat_store
        ml = screen.query_one("#message-list", MessageList)
        scroll = ml.query_one("#turn-scroll", ScrollableContainer)

        screen.action_toggle_display_mode()
        await _settle(pilot, lambda: len(store.messages) == MESSAGE_PAGE_SIZE)
        await _settle(pilot)

        assert scroll.max_scroll_y > 0, "首屏内容应高于视口，否则本用例失去意义"
        assert ml.has_more is False, "一页装满的会话不该还有更多历史"
        assert ml.query_one("#list-header").content == "没有更多历史消息了"
        assert not _header_visible(ml), (
            "贴底时头部必须滚出视口（用户可见 bug：一条常驻的"
            "「加载更多 / 没有更多历史」始终挂在消息区顶部）"
        )

        scroll.scroll_to(y=0, animate=False)
        # 尾部渲染窗口下，滚到顶会先「本地揭示」被窗口挡掉的更早消息并保住视口
        # （内容在视口上方变长，头部还没露出来）；要一直滚到窗口顶到数据源头部，
        # 头部才会出现。所以这里反复滚到顶，直到头部可见。
        for _ in range(8):
            await _settle(pilot, attempts=12)
            if _header_visible(ml):
                break
            scroll.scroll_to(y=0, animate=False)
        assert _header_visible(ml), "滚到顶部时头部必须出现"


# ---------------------------------------------------------------------------
# 2. 简洁模式
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_concise_mode_header_only_visible_at_top(offline_backend):
    """简洁模式：同一个头部同样只在滚到顶部时可见。"""
    offline_backend.turns = [_turn_row(i) for i in range(TURN_PAGE_SIZE - 1, -1, -1)]

    app = _ChatScreenHostApp()
    async with app.run_test(size=(120, 20)) as pilot:
        screen = app.screen
        store = screen._chat_store
        ml = screen.query_one("#message-list", MessageList)
        scroll = ml.query_one("#turn-scroll", ScrollableContainer)

        await _settle(pilot, lambda: len(store.turn_summaries) == TURN_PAGE_SIZE)
        await _settle(pilot)

        assert scroll.max_scroll_y > 0, "首屏内容应高于视口，否则本用例失去意义"
        assert ml.has_more is False
        assert ml.query_one("#list-header").content == "没有更多历史轮次了"
        assert not _header_visible(ml), "贴底时头部必须滚出视口"

        scroll.scroll_to(y=0, animate=False)
        await _settle(pilot, attempts=6)
        assert _header_visible(ml), "滚到顶部时头部必须出现"


# ---------------------------------------------------------------------------
# 3. 空会话：头部不占行
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_empty_session_has_no_header(offline_backend):
    """空会话不得出现一行空白头部（``display`` 为假）。"""
    offline_backend.messages = []
    offline_backend.turns = []

    app = _ChatScreenHostApp()
    async with app.run_test(size=(120, 20)) as pilot:
        screen = app.screen
        ml = screen.query_one("#message-list", MessageList)
        await _settle(pilot, attempts=10)

        header = ml.query_one("#list-header")
        assert header.display is False
        assert str(header.content) == ""
