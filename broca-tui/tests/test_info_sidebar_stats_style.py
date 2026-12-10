"""Textual 8 升级引入的**静默样式语义变化**回归测试。

背景：``styles.color = ""`` 在 Textual 7.x 里等价于"清除内联覆盖、回退到 CSS 值"，
但 8.x 会把它解析成白色 ``#ffffff``——于是"Tool Call Errors"为 0 时数字本来是
深灰（``$gray-800``），升级后变成白色，肉眼看是"数字消失了"。

这类回归不会被功能测试发现，只能通过渲染断言或快照对比发现，因此单独固化：
- 0 个错误 → 继承 ``.stat-value`` 的颜色（不是白色）
- >0 个错误 → ``$error`` 红色
"""

from __future__ import annotations

from pathlib import Path

import pytest

from textual.app import App, ComposeResult
from textual.color import Color
from textual.widgets import Label

from broca_tui.stores.chat_store import ChatStore
from broca_tui.widgets.info_sidebar import InfoSidebar

pytestmark = pytest.mark.asyncio
CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")

GRAY_800 = Color.parse("#1e293b")
ERROR_RED = Color.parse("#ef4444")
WHITE = Color.parse("#ffffff")


class InfoSidebarApp(App):
    CSS_PATH = CSS_PATH

    def __init__(self, chat_store: ChatStore):
        super().__init__()
        self._chat_store = chat_store

    def compose(self) -> ComposeResult:
        yield InfoSidebar(
            session_id="sess-alpha", chat_store=self._chat_store, id="info-sidebar"
        )


def _stats(error_count: int) -> dict:
    return {
        "total_messages": 3,
        "messages_by_type": {
            "USER_MESSAGE": 1,
            "AGENT_RESPONSE": 1,
            "TOOL_CALL": 1,
        },
        "tool_call_errors": error_count,
    }


async def test_no_errors_uses_inherited_stat_color(offline_backend):
    """0 个工具调用错误时，数字颜色是 .stat-value 的 $gray-800，而不是白色。"""
    app = InfoSidebarApp(ChatStore())
    async with app.run_test(size=(120, 40)) as pilot:
        sidebar = app.query_one("#info-sidebar", InfoSidebar)
        sidebar._update_stats_from_api(_stats(error_count=0))
        await pilot.pause()

        label = sidebar.query_one("#stat-errors", Label)
        assert label.render() == "0" or str(label.render()) == "0"
        assert "stat-value-error" not in label.classes
        assert label.styles.color == GRAY_800, (
            f"错误数为 0 时颜色应为 $gray-800，实际 {label.styles.color}"
        )
        assert label.styles.color != WHITE, (
            "styles.color 被写成了白色——说明又用 styles.color = '' 覆盖了 CSS 值"
        )


async def test_errors_are_highlighted_red(offline_backend):
    """有工具调用错误时数字变红色（对齐 Web 端）。"""
    app = InfoSidebarApp(ChatStore())
    async with app.run_test(size=(120, 40)) as pilot:
        sidebar = app.query_one("#info-sidebar", InfoSidebar)
        sidebar._update_stats_from_api(_stats(error_count=3))
        await pilot.pause()

        label = sidebar.query_one("#stat-errors", Label)
        assert "stat-value-error" in label.classes
        assert label.styles.color == ERROR_RED
        assert str(label.render()) == "3"

        # 错误数回到 0 → 红类移除，颜色回退
        sidebar._update_stats_from_api(_stats(error_count=0))
        await pilot.pause()
        assert "stat-value-error" not in label.classes
        assert label.styles.color == GRAY_800
