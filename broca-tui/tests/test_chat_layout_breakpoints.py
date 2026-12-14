"""三栏布局的**列断点**与运行期重排（计划 Task 2.1 / G1 / F1 / F5 / F6）。

为什么必须单独守这三条：
- TCSS **没有 `@media`**，终端改列数不会让样式表重新求值；重排只能由 ``on_resize``
  驱动。重构前 ``broca_tui/`` 里 ``on_resize`` / ``Resize`` / ``size.width`` 全 0 命中，
  所以「窄屏退化」在运行期根本不生效（F5）。
- 断点值必须只有一处来源（``theme/tokens.py`` 的 ``LAYOUT_BREAKPOINTS``），
  否则三档阈值会在 ``app.tcss`` 与 ``chat.py`` 里各自演化（F1）。
- 110 列是**实现分支**（只显示中+左），没有用例就等于没有行为（F6）。

三档语义（计划关键决策）：
``>=120`` 三栏同显 · ``100–119`` 中+左（右栏靠 ``ctrl+r``）· ``<100`` 单栏 + 快捷键。
"""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest
from textual.app import ComposeResult
from textual.containers import ScrollableContainer

from broca_tui.core.models import TurnSummary
from broca_tui.screens.chat import ChatScreen
from broca_tui.theme.tokens import (
    LAYOUT_BREAKPOINTS,
    LAYOUT_TIER_MEDIUM,
    LAYOUT_TIER_NARROW,
    LAYOUT_TIER_WIDE,
)
from broca_tui.widgets.message.message_list import MessageList
from tests._themed_app import ThemedApp


class ChatApp(ThemedApp):
    """把 ``ChatScreen`` 压栈的最小宿主（与生产 ``broca tui`` 的落地形态一致）。"""

    # 与生产同一个样式表：三栏宽度（`.sidebar` / `.main-content`）都在这里，
    # 不挂 CSS_PATH 的话所有 widget 都是 1×1，布局断言会变成假绿。
    CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")

    def __init__(self, session_id: str = "sess-alpha", **kwargs):
        super().__init__(**kwargs)
        self._session_id = session_id

    def compose(self) -> ComposeResult:
        # 不 yield 任何 widget：屏幕栈的下层只要存在即可
        return iter(())

    def on_mount(self) -> None:
        self.push_screen(ChatScreen(session_id=self._session_id))


def _make_turns(count: int, agent_id: str = "agent-main") -> list[TurnSummary]:
    return [
        TurnSummary(
            turn_id=f"turn-{i}",
            sequence_number=i,
            agent_id=agent_id,
            agent_name="Broca",
            user_message=f"问题 {i}",
            final_response=f"回答 {i} " + "内容" * 20,
            status="completed",
            is_active=False,
            started_at=1_700_000_000_000 + i * 1000,
            total_duration=1.0,
        )
        for i in range(1, count + 1)
    ]


async def _settle(pilot, times: int = 4) -> None:
    """等布局/滚动稳定。

    光 ``pause()`` 只推进事件循环，不等真实时间——而 ``MessageList`` 的补滚用的是
    ``set_timer(0.01/0.02, ...)``，所以后面再睡一小段让定时器真正跑到。
    """
    for _ in range(times):
        await pilot.pause()
    await asyncio.sleep(0.05)


async def _fill_turns(pilot, screen: ChatScreen, count: int = 20) -> None:
    """往 store 灌 turn 并贴底（走生产同一条 ``_on_chat_change`` 渲染链路）。

    贴底必须显式做一次：批量 mount 时 ``scroll_end`` 拿到的 ``max_scroll_y`` 还是 0，
    只有布局完成后再滚才是真的到底（生产里靠 0.01s 的补滚定时器兜住）。
    """
    screen._chat_store.turn_summaries = _make_turns(count)
    screen._on_chat_change()
    await _settle(pilot)
    screen.query_one("#message-list", MessageList).scroll_to_bottom()
    await _settle(pilot)


# ---------------------------------------------------------------------------
# AC1：>=120 列三栏同显，中栏最宽，消息区无横向滚动
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_breakpoints_are_single_source():
    """断点值只来自 ``LAYOUT_BREAKPOINTS``，三档边界在 120 / 100。"""
    assert LAYOUT_BREAKPOINTS.wide == 120
    assert LAYOUT_BREAKPOINTS.medium == 100
    assert LAYOUT_BREAKPOINTS.tier(120) == LAYOUT_TIER_WIDE
    assert LAYOUT_BREAKPOINTS.tier(119) == LAYOUT_TIER_MEDIUM
    assert LAYOUT_BREAKPOINTS.tier(100) == LAYOUT_TIER_MEDIUM
    assert LAYOUT_BREAKPOINTS.tier(99) == LAYOUT_TIER_NARROW
    # 三档默认可见性：只有 wide 显示右栏，narrow 两栏都不显示
    assert LAYOUT_BREAKPOINTS.right_visible(140) is True
    assert LAYOUT_BREAKPOINTS.right_visible(110) is False
    assert LAYOUT_BREAKPOINTS.left_visible(110) is True
    assert LAYOUT_BREAKPOINTS.left_visible(80) is False


@pytest.mark.asyncio
async def test_three_columns_at_140_cols(offline_backend):
    """140 列：左中右同时可见，中栏最宽，消息区没有横向溢出。"""
    app = ChatApp()
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot)
        screen = app.screen
        assert isinstance(screen, ChatScreen)
        assert screen._layout_tier == LAYOUT_TIER_WIDE

        left = screen.query_one("#agent-sidebar")
        right = screen.query_one("#info-sidebar")
        main = screen.query_one(".main-content")

        assert left.display is True
        assert right.display is True
        assert main.size.width > left.size.width
        assert main.size.width > right.size.width

        scroll = screen.query_one("#turn-scroll", ScrollableContainer)
        assert scroll.virtual_size.width <= scroll.size.width, (
            f"消息区出现横向溢出：virtual={scroll.virtual_size} size={scroll.size}"
        )


# ---------------------------------------------------------------------------
# AC2：运行中 140 → 80 → 140，无需重进
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_live_resize_140_to_80_and_back(offline_backend):
    """运行中收窄到 80 列退化为单栏，拉回 140 列恢复三栏且仍停在最新一条。"""
    app = ChatApp()
    async with app.run_test(size=(140, 24)) as pilot:
        await _settle(pilot)
        screen = app.screen
        assert isinstance(screen, ChatScreen)
        await _fill_turns(pilot, screen, 20)

        scroll = screen.query_one("#turn-scroll", ScrollableContainer)
        assert scroll.max_scroll_y > 0, "注入的 20 轮没有撑出滚动条，用例失去意义"

        # ---- 140 → 80：单栏 ----
        await pilot.resize_terminal(80, 24)
        await _settle(pilot)

        assert screen._layout_tier == LAYOUT_TIER_NARROW
        assert screen.query_one("#agent-sidebar").display is False
        assert screen.query_one("#info-sidebar").display is False

        chat_input = screen.query_one("#chat-input")
        assert chat_input.display is True
        assert chat_input.size.width <= 80
        # 消息区仍然可读：没有横向溢出 + 停在最新一条
        assert scroll.virtual_size.width <= scroll.size.width
        assert scroll.scroll_y >= scroll.max_scroll_y - 1

        # ---- 80 → 140：三栏恢复 ----
        await pilot.resize_terminal(140, 24)
        await _settle(pilot)

        assert screen._layout_tier == LAYOUT_TIER_WIDE
        assert screen.query_one("#agent-sidebar").display is True
        assert screen.query_one("#info-sidebar").display is True
        assert scroll.scroll_y >= scroll.max_scroll_y - 1, (
            "拉回宽屏后没有停在最新一条"
        )


@pytest.mark.asyncio
async def test_same_tier_resize_keeps_user_toggle(offline_backend):
    """同一档位内的 Resize 不得把用户手动收起的侧栏弹回来。"""
    app = ChatApp()
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot)
        screen = app.screen
        assert isinstance(screen, ChatScreen)

        screen.action_toggle_right_sidebar()
        await _settle(pilot, 2)
        assert screen.query_one("#info-sidebar").display is False

        # 140 → 130 仍是 wide 档，不该重置可见性
        await pilot.resize_terminal(130, 40)
        await _settle(pilot)
        assert screen._layout_tier == LAYOUT_TIER_WIDE
        assert screen.query_one("#info-sidebar").display is False


# ---------------------------------------------------------------------------
# AC3：110 列 = 中 + 左，右栏靠快捷键
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_medium_width_hides_right_sidebar_but_ctrl_r_opens_it(offline_backend):
    """110 列：左+中可见、无横向滚动，ctrl+r 开合右栏。"""
    app = ChatApp()
    async with app.run_test(size=(110, 40)) as pilot:
        await _settle(pilot)
        screen = app.screen
        assert isinstance(screen, ChatScreen)
        assert screen._layout_tier == LAYOUT_TIER_MEDIUM

        assert screen.query_one("#agent-sidebar").display is True
        assert screen.query_one("#info-sidebar").display is False

        scroll = screen.query_one("#turn-scroll", ScrollableContainer)
        assert scroll.virtual_size.width <= scroll.size.width

        await pilot.press("ctrl+r")
        await _settle(pilot, 2)
        assert screen.query_one("#info-sidebar").display is True

        await pilot.press("ctrl+r")
        await _settle(pilot, 2)
        assert screen.query_one("#info-sidebar").display is False


@pytest.mark.asyncio
async def test_narrow_tier_lets_shortcut_summon_left_sidebar(offline_backend):
    """<100 列默认单栏，但 ctrl+l 仍可把左栏叫出来（计划：单栏 + 快捷键切换）。"""
    app = ChatApp()
    async with app.run_test(size=(90, 30)) as pilot:
        await _settle(pilot)
        screen = app.screen
        assert isinstance(screen, ChatScreen)
        assert screen._layout_tier == LAYOUT_TIER_NARROW
        assert screen.query_one("#agent-sidebar").display is False

        await pilot.press("ctrl+l")
        await _settle(pilot, 2)
        assert screen.query_one("#agent-sidebar").display is True


@pytest.mark.asyncio
async def test_empty_state_shortcuts_do_not_crash(offline_backend):
    """空态页没有侧栏，ctrl+l / ctrl+r 不得抛 ``NoMatches`` 崩屏。"""
    app = ChatApp(session_id="")
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot)
        screen = app.screen
        assert isinstance(screen, ChatScreen)
        assert screen._empty_state is True
        # 不抛异常即为通过（空态没有侧栏可查）
        await pilot.press("ctrl+l", "ctrl+r")
        await _settle(pilot, 2)
        assert screen.is_attached
