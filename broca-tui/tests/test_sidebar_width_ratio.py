"""聊天页左右侧栏的**宽度比例**（20% + 列数下限）。

为什么单独守这几条：
- 侧栏宽度曾经写死成 26 列（``$broca-sidebar-width: "26"``）。固定列数在终端宽度
  跨度极大（80~300 列）时比例完全失控：200 列只占 13%，110 列占 23.6%。改成
  ``20%`` 之后，「宽屏侧栏随之变宽」才是这个 token 的语义——但百分比是**运行期
  求值**的，样式表里看不出来，只有真实布局能证明。
- 纯百分比在窄终端会退化（90 列 → 18 列，Agent 卡片被挤成一列文字），所以必须同时
  守住 ``min-width`` 下限：``min-width`` 一旦被删掉，宽屏用例全绿、窄屏静默塌陷。
- 比例与下限都必须只有一个来源（``theme/tokens.py`` 的 ``_METRICS``），所以这里直接
  拿 token 值当期望值，不在测试里重复 ``20`` / ``22`` 这两个数字。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from textual.app import ComposeResult

from broca_tui.screens.chat import ChatScreen
from broca_tui.theme import tokens as theme_tokens
from broca_tui.theme.tokens import LAYOUT_TIER_WIDE
from tests._themed_app import ThemedApp


class ChatApp(ThemedApp):
    """把 ``ChatScreen`` 压栈的最小宿主（与 ``broca tui`` 的落地形态一致）。"""

    # 必须挂生产同一份 app.tcss：侧栏宽度只在那里定义，不挂就是 1×1 假绿。
    CSS_PATH = str(
        Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss"
    )

    def compose(self) -> ComposeResult:
        return iter(())

    def on_mount(self) -> None:
        self.push_screen(ChatScreen(session_id="sess-alpha"))


async def _settle(pilot, times: int = 4) -> None:
    for _ in range(times):
        await pilot.pause()


def _sidebar_width_token() -> str:
    return theme_tokens.default_variable_defaults()["broca-sidebar-width"]


def _sidebar_min_width_token() -> int:
    return int(theme_tokens.default_variable_defaults()["broca-sidebar-min-width"])


# ---------------------------------------------------------------------------
# 静态契约：token 是百分比 + 有下限
# ---------------------------------------------------------------------------


def test_sidebar_width_token_is_percentage():
    """侧栏宽度必须是百分比而不是固定列数（防止退回写死 26 列）。"""
    token = _sidebar_width_token()
    assert token.endswith("%"), f"侧栏宽度应为百分比，实际 {token!r}"
    ratio = float(token.rstrip("%"))
    assert 0 < ratio < 50, "左右两栏加起来不能挤掉中栏"
    # 两栏 + 中栏必须留得下中栏（否则消息区被压成窄条）
    assert ratio * 2 < 100


def test_sidebar_min_width_token_is_positive_columns():
    """百分比下限必须是正整数列数，且小于常见的 20% 宽度（否则宽屏也被牵着走）。"""
    min_width = _sidebar_min_width_token()
    assert min_width > 0
    # 120 列（三栏档的下界）下 20% = 24 列，下限必须不高于它，否则下限成了实际宽度
    ratio = float(_sidebar_width_token().rstrip("%"))
    assert min_width <= int(120 * ratio / 100)


# ---------------------------------------------------------------------------
# 运行期：比例随终端列数走
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("columns", [150, 200])
async def test_sidebars_take_configured_ratio_of_terminal(offline_backend, columns: int):
    """宽终端：两栏各占配置比例、中栏吃掉剩余（不是固定的 26 列）。"""
    expected = int(columns * float(_sidebar_width_token().rstrip("%")) / 100)
    app = ChatApp()
    async with app.run_test(size=(columns, 40)) as pilot:
        await _settle(pilot)
        screen = app.screen
        assert isinstance(screen, ChatScreen)
        assert screen._layout_tier == LAYOUT_TIER_WIDE

        left = screen.query_one("#agent-sidebar")
        right = screen.query_one("#info-sidebar")
        main = screen.query_one(".main-content")

        # 用 ``outer_size``：``size`` 是**内容区**，侧栏带 1 列边框，会比 width 少 1。
        assert left.outer_size.width == expected, f"{columns} 列下左栏应 {expected} 列"
        assert right.outer_size.width == expected, f"{columns} 列下右栏应 {expected} 列"
        # 中栏 = 总宽 - 两栏，且必须是最宽的
        assert main.outer_size.width == columns - expected * 2
        assert main.outer_size.width > left.outer_size.width


@pytest.mark.asyncio
async def test_sidebar_gets_wider_when_terminal_grows(offline_backend):
    """同一档位内变宽，侧栏必须跟着变宽 —— 这条只有百分比能过，固定列数会失败。"""
    app = ChatApp()
    async with app.run_test(size=(150, 40)) as pilot:
        await _settle(pilot)
        narrow_width = app.screen.query_one("#agent-sidebar").outer_size.width

        await pilot.resize_terminal(200, 40)
        await _settle(pilot)
        wide_width = app.screen.query_one("#agent-sidebar").outer_size.width

        assert wide_width > narrow_width, (
            f"终端变宽后侧栏没有变宽（{narrow_width} → {wide_width}），"
            "疑似宽度又写死成固定列数"
        )


@pytest.mark.asyncio
async def test_sidebar_keeps_min_width_on_narrow_terminal(offline_backend):
    """窄终端（单栏档里用 ctrl+l 呼出左栏）：宽度不得低于 token 下限。"""
    min_width = _sidebar_min_width_token()
    app = ChatApp()
    async with app.run_test(size=(80, 30)) as pilot:
        await _settle(pilot)
        screen = app.screen

        await pilot.press("ctrl+l")
        await _settle(pilot, 2)

        left = screen.query_one("#agent-sidebar")
        assert left.display is True
        # 80 列的 20% = 16 列 < 下限，必须被 min-width 抬到下限
        assert left.outer_size.width >= min_width, (
            f"窄终端下侧栏被压到 {left.outer_size.width} 列（下限 {min_width}）"
        )
