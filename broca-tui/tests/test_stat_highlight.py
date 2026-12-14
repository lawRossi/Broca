"""「Tool Call Errors 高亮」渲染语义回归（从 ``test_info_sidebar_stats_style.py`` 迁移）。

背景（原封不动保留，因为它解释了为什么这条测试必须存在）：
``styles.color = ""`` 在 Textual 7.x 里等价于「清除内联覆盖、回退到 CSS 值」，
但 8.x 会把它解析成白色 ``#ffffff``——于是「Tool Call Errors」为 0 时数字本来应该是
深灰（``$broca-gray-800``），升级后变成白色，肉眼看是「数字消失了」。

这类回归不会被功能测试发现，只能通过渲染断言发现，因此单独固化：

- 0 个错误 → 继承默认色（不是白色）
- >0 个错误 → ``$error`` 红色

**为什么换了主体**：右栏内建的 Message Statistics 已在 Task 2.2 删除（统计改由
Phase 4 的 message-stats 插件提供）。但行为不能跟着删（计划 G4 / F9），因此高亮语义
收敛成 ``widgets/common/stat_row.py`` 的可复用原语 ``StatRow``，插件的统计卡片直接
复用它。这两条断言从 `InfoSidebar` 迁到 `StatRow`，语义一字未改。
"""

from __future__ import annotations

import pytest
from textual.app import ComposeResult
from textual.color import Color

from broca_tui.theme import tokens as theme_tokens
from broca_tui.widgets.common.stat_row import StatRow
from tests._themed_app import ThemedApp

GRAY_800 = Color.parse(theme_tokens.LIGHT_TOKENS.extras["broca-gray-800"])
ERROR_RED = Color.parse(theme_tokens.LIGHT_TOKENS.native["error"])
WHITE = Color.parse("#ffffff")


def _close_to(actual: Color, expected: Color, tolerance: int = 4) -> bool:
    """Textual 会对前景色做对比度微调（$error 可能被调 1~2 个色阶），故按容差比较。"""
    return (
        abs(actual.r - expected.r) <= tolerance
        and abs(actual.g - expected.g) <= tolerance
        and abs(actual.b - expected.b) <= tolerance
    )


class StatRowApp(ThemedApp):
    """只挂一行统计的宿主（原语级断言，不依赖任何侧栏/会话）。"""

    def __init__(self, value: int | str = 0):
        super().__init__()
        self._value = value

    def compose(self) -> ComposeResult:
        yield StatRow(
            "Tool Call Errors",
            self._value,
            positive_is_error=True,
            id="stat-row",
        )


@pytest.mark.asyncio
async def test_zero_uses_inherited_stat_color():
    """0 个工具调用错误时，数值颜色是默认 `$broca-gray-800`，而不是白色。"""
    app = StatRowApp(0)
    async with app.run_test(size=(40, 10)) as pilot:
        await pilot.pause()
        row = app.query_one("#stat-row", StatRow)
        label = row.query_one(".stat-row-value")

        assert str(label.render()) == "0"
        assert "error" not in label.classes
        assert label.styles.color == GRAY_800, (
            f"0 错时颜色应为 $broca-gray-800，实际 {label.styles.color}"
        )
        assert label.styles.color != WHITE, (
            "styles.color 被写成了白色——说明又用 styles.color = '' 覆盖了 CSS 值"
        )


@pytest.mark.asyncio
async def test_positive_value_is_highlighted_red():
    """有工具调用错误时数值变危险色；回落到 0 时颜色与类名一起回退。"""
    app = StatRowApp(3)
    async with app.run_test(size=(40, 10)) as pilot:
        await pilot.pause()
        row = app.query_one("#stat-row", StatRow)
        label = row.query_one(".stat-row-value")

        assert str(label.render()) == "3"
        assert "error" in label.classes
        assert _close_to(label.styles.color, ERROR_RED), (
            f"错误数 >0 时颜色应为 $error({ERROR_RED})，实际 {label.styles.color}"
        )

        row.set_value(0)
        await pilot.pause()
        assert "error" not in label.classes
        assert label.styles.color == GRAY_800
        assert str(label.render()) == "0"


@pytest.mark.asyncio
async def test_non_positive_is_error_variant_never_highlights():
    """``positive_is_error=False`` 的行（普通计数）永远不用危险色。"""
    app = StatRowApp(7)
    async with app.run_test(size=(40, 10)) as pilot:
        await pilot.pause()

        yield_row = StatRow("Tool Calls", 7, id="plain-row")
        await app.mount(yield_row)
        await pilot.pause()

        label = yield_row.query_one(".stat-row-value")
        assert "error" not in label.classes
        assert label.styles.color == GRAY_800


@pytest.mark.asyncio
async def test_non_numeric_value_does_not_raise():
    """非数字字符串按 0 处理，不抛异常（插件可能塞进「-」这类占位符）。"""
    app = StatRowApp("-")
    async with app.run_test(size=(40, 10)) as pilot:
        await pilot.pause()
        row = app.query_one("#stat-row", StatRow)
        label = row.query_one(".stat-row-value")
        assert str(label.render()) == "-"
        assert "error" not in label.classes


@pytest.mark.asyncio
async def test_plugin_card_tool_errors_row_uses_stat_row():
    """插件卡片里 Tool Call Errors 那一行必须就是 ``StatRow``（计划 G4 / F9）。

    这条守的是「换实现时渲染语义静默丢失」：上面三条断言的是**原语**行为，而这里断言
    **真实插件卡片**复用了它。若有人把卡片改成自己画 Label，上面三条仍然全绿，只有这条会红。
    """
    from tests._stats_card import FakePluginContext, StatsCardApp, make_card, wait_until

    context = FakePluginContext()
    context.scope.update(session_id="sess-alpha", runner_alive=False)
    card = make_card(context, interval=30.0)
    app = StatsCardApp(card)
    async with app.run_test(size=(60, 30)) as pilot:
        assert await wait_until(pilot, lambda: card.displayed_values()["stat-tool-errors"] == "2")

        error_label = card.query_one("#stat-tool-errors")
        row = error_label.parent
        assert isinstance(row, StatRow), (
            f"卡片的 Tool Call Errors 行不是 StatRow 而是 {type(row).__name__} —— 高亮语义丢了"
        )
        assert row._positive_is_error is True
        assert "error" in error_label.classes
        assert _close_to(error_label.styles.color, ERROR_RED), (
            f"错误数 >0 时颜色应为 $error({ERROR_RED})，实际 {error_label.styles.color}"
        )

        # 回到 0 错：类名与颜色一起回退（不能变白）
        card._apply(type(card.counts)(user_messages=1, assistant_messages=2, tool_calls=3, tool_errors=0))
        await pilot.pause()
        assert "error" not in error_label.classes
        assert error_label.styles.color == GRAY_800
