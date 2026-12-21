"""回归：TurnCard 回复区「同一行拖选，高亮却出现在拖拽位置上方」的根因修复。

根因：指针落在回复控件**左侧留白**（卡片 padding / 分区边框 / 图标间隙）时，
``get_widget_and_offset_at`` 命中的是外层容器（``TurnCard`` / ``response-section``），
Textual 于是走**跨控件选区**，给回复区套上 ``Selection(None, end)`` =「从整个回复
最顶端开始选」—— 于是哪怕只是同一行内拖选，高亮也铺到了拖拽点上方（用户报告：
「选取区域出现在实际滑动区域的前面」「同一行拖动，没有跨行」）。

修复：``SelectionHitRedirectMixin`` 在 Screen 层把「落在 SelectableStatic 行带内、
却命中到外层容器」的指针改判给该控件最邻近的字符偏移，使回复区任意拖拽都落成
**单控件选区**，从根上消除跨控件退化。
"""

from __future__ import annotations

import pytest
from textual.app import ComposeResult
from textual.containers import Horizontal, ScrollableContainer
from textual.screen import Screen
from textual.widgets import Static

from broca_tui.core.models import TurnSummary
from broca_tui.widgets.common.selectable_static import (
    SelectableStatic,
    SelectionHitRedirectMixin,
    redirect_selectable_hit,
)
from broca_tui.widgets.message.turn_card import TurnCard
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio

LONG = "\n\n".join(
    f"L{i:02d} line content alpha bravo charlie delta echo" for i in range(8)
)


def _make_turn(response: str) -> TurnSummary:
    return TurnSummary(
        turn_id="t1",
        sequence_number=1,
        agent_id="a",
        agent_name="Broca",
        user_message="q",
        status="completed",
        total_steps=1,
        tool_call_stats=[],
        current_todo_list=[],
        changed_files=None,
        final_response=response,
        is_active=False,
        started_at=0.0,
        last_message_id="m1",
    )


class _RedirectScreen(SelectionHitRedirectMixin, Screen):
    """挂了重定向混入的屏幕（与生产 ChatScreen 同一 MRO 位置：混入在 Screen 之前）。"""

    def __init__(self, response: str) -> None:
        super().__init__()
        self._response = response

    def compose(self) -> ComposeResult:
        with Horizontal():
            spacer = Static("")
            spacer.styles.width = 24
            yield spacer
            with ScrollableContainer(id="sc"):
                yield TurnCard(_make_turn(self._response))


class _RedirectHost(ThemedApp):
    def __init__(self, response: str) -> None:
        super().__init__()
        self._response = response

    def get_default_screen(self) -> Screen:
        return _RedirectScreen(self._response)


async def _reply_region(app):
    card = app.query_one(TurnCard)
    md = card.query_one("#response-text")
    reg = app.screen.find_widget(md).region
    return md, reg


async def test_left_margin_same_row_drag_selects_single_widget():
    """从中间行的左侧留白拖到正文（同一行）→ 单控件选区，高亮只在那一行。"""
    app = _RedirectHost(LONG)
    async with app.run_test(size=(90, 40)) as pilot:
        await pilot.pause()
        await pilot.pause()
        md, reg = await _reply_region(app)
        row = 4  # 中间行（L02，正文行）
        y = reg.y + row

        await pilot.mouse_down(offset=(reg.x - 3, y))
        await pilot.pause()
        await pilot.mouse_up(offset=(reg.x + 12, y))
        await pilot.pause()
        await pilot.pause()

        sel = app.screen.selections.get(md)
        assert sel is not None, "回复区应被选中"
        # 关键断言：不能是从顶部开始选（start=None），必须单控件、且落在被拖的同一行
        assert sel.start is not None, "不应退化成 Selection(None, end)（从回复顶部开始）"
        assert sel.start.y == row and sel.end.y == row
        assert sel.start.x == 0, "左侧留白应重定向到行首"
        # 选中文本只来自被拖的那一行，绝不能包含它上面的行
        text = app.screen.get_selected_text() or ""
        assert "L01" not in text, f"不应选到上面的行，got={text!r}"
        assert text.lstrip().startswith("L02"), f"应只选第 4 行（L02），got={text!r}"


async def test_left_margin_hits_redirect_to_reply_widget():
    """左/右留白上的每个像素点都改判给回复控件本身（不再命中 TurnCard/分区）。"""
    app = _RedirectHost(LONG)
    async with app.run_test(size=(90, 40)) as pilot:
        await pilot.pause()
        await pilot.pause()
        md, reg = await _reply_region(app)
        row = 4
        y = reg.y + row
        for dx in (-1, -2, -3, -4):
            widget, offset = app.screen.get_widget_and_offset_at(reg.x + dx, y)
            assert widget is md, f"x=reg.x{dx} 应命中回复控件，got={widget!r}"
            assert offset is not None and offset.y == row
        # 右侧留白 → 行尾
        widget, offset = app.screen.get_widget_and_offset_at(reg.right + 1, y)
        assert widget is md and offset is not None and offset.y == row


async def test_far_left_is_not_redirected():
    """离回复很远的点击（如侧栏/屏幕左边）不应被误抢给回复控件。"""
    app = _RedirectHost(LONG)
    async with app.run_test(size=(90, 40)) as pilot:
        await pilot.pause()
        await pilot.pause()
        md, reg = await _reply_region(app)
        y = reg.y + 4
        # 本 host 给容器加了 24 列左内边距，回复控件离屏幕最左侧足够远
        assert reg.x >= 20
        widget, _ = app.screen.get_widget_and_offset_at(0, y)
        assert widget is not md, "屏幕最左侧不应被重定向到回复控件"


async def test_redirect_helper_noop_for_reply_itself_and_none():
    """redirect_selectable_hit：命中回复本身 / None 时原样返回（幂等、不误伤）。"""
    assert redirect_selectable_hit(None, 0, 0) is None

    app = _RedirectHost(LONG)
    async with app.run_test(size=(90, 40)) as pilot:
        await pilot.pause()
        await pilot.pause()
        md, reg = await _reply_region(app)
        assert redirect_selectable_hit(md, reg.x + 1, reg.y) is None
