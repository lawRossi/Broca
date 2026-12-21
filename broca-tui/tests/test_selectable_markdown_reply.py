"""Agent 回复（Markdown）能被选中复制、且选中时有高亮的回归。

背景（bug，Textual 8.2.8 里 ``RichVisual`` 的两个「文本选中」缺陷）：简洁模式
TurnCard 的「最终回复」区域是 ``Static(Markdown(...))``，``Markdown`` 经
``visualize()`` 会变成 ``RichVisual``（纯文本 ``Label`` 走的是 ``Content``）：

1. **选不中（提取不到文本）**：``Widget.get_selection`` 只认 ``Text`` / ``Content``，
   ``RichVisual`` 落到 ``else: return None``，``get_selected_text()`` 拿不到文字。
2. **选中没有高亮**：高亮由 ``Visual.to_strips`` 把 ``selection_style`` 经
   ``RenderOptions`` 交给 ``visual.render_strips`` 画，``Content`` 会应用，但
   ``RichVisual.render_strips`` 完全忽略 ``options.selection``。

修复：新增 ``SelectableStatic``（``widgets/common/selectable_static.py``）：
``get_selection`` 从渲染后的 strips 重建文本；``_render`` 换成会画高亮的
``_SelectableRichVisual``。TurnCard 回复区与明细模式正文都换成它。

覆盖：
1. ``SelectableStatic(Markdown(...))`` 本身可选中；
2. TurnCard 历史快照路径（compose 直出）回复可选中；
3. TurnCard 流式路径（``update_turn`` 重渲染 Markdown）回复仍可选中；
4. 明细模式 ``MessageCard`` 的 Markdown 正文可选中；
5. 选中时回复的渲染 strips 出现选中背景色（高亮）。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from rich.markdown import Markdown
from textual.app import ComposeResult
from textual.containers import Vertical
from textual.geometry import Region

from broca_tui.core.models import TurnSummary
from broca_tui.widgets.common.selectable_static import SelectableStatic
from broca_tui.widgets.message.message_card import MessageCard
from broca_tui.widgets.message.turn_card import TurnCard
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio
CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")

MARKER = "selectable-marker-7f3a"


class _Host(ThemedApp):
    """挂载单个被测 widget 的 headless host。"""

    CSS_PATH = CSS_PATH

    def __init__(self, widget, **kwargs) -> None:
        super().__init__(**kwargs)
        self._widget = widget

    def compose(self) -> ComposeResult:
        yield Vertical(self._widget, id="wrap")


def make_turn(**kwargs) -> TurnSummary:
    defaults = {
        "turn_id": "turn-sel-1",
        "sequence_number": 1,
        "agent_id": "agent-main",
        "agent_name": "Broca",
        "user_message": "问题里不含标记",
        "status": "completed",
        "total_steps": 1,
        "tool_call_stats": [],
        "current_todo_list": [],
        "changed_files": None,
        # 只有回复正文里出现 MARKER —— 用来确认选中文本确实来自 Markdown 回复区
        "final_response": f"这是**回复**正文，标记 {MARKER} 在这里。",
        "is_active": False,
        "started_at": 0.0,
        "last_message_id": "msg-sel-1",
    }
    defaults.update(kwargs)
    return TurnSummary(**defaults)


async def _selected_text(app, pilot) -> str:
    """把整屏全选，返回 ``get_selected_text()``（无选区则空串）。"""
    screen = app.screen
    screen.text_select_all()
    await pilot.pause()
    return screen.get_selected_text() or ""


# ---------------------------------------------------------------------------
# 1. SelectableStatic 本体
# ---------------------------------------------------------------------------


async def test_selectable_static_with_markdown_is_selectable():
    """SelectableStatic 包 Markdown 时，渲染内容能进入选中文本。"""
    widget = SelectableStatic(Markdown(f"# 标题\n\n正文包含 {MARKER}"), id="md")
    app = _Host(widget)
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()
        selected = await _selected_text(app, pilot)
        assert MARKER in selected, f"Markdown 内容没被选中：{selected!r}"


# ---------------------------------------------------------------------------
# 2. TurnCard 历史快照路径
# ---------------------------------------------------------------------------


async def test_turn_card_markdown_reply_is_selectable():
    """TurnCard 直接 compose（历史快照路径）的 Markdown 回复必须能选中。"""
    app = _Host(TurnCard(make_turn()))
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()
        selected = await _selected_text(app, pilot)
        assert MARKER in selected, f"TurnCard 回复文字没被选中：{selected!r}"


# ---------------------------------------------------------------------------
# 3. TurnCard 流式路径（update_turn 会重建 Markdown）
# ---------------------------------------------------------------------------


async def test_turn_card_reply_still_selectable_after_update():
    """流式更新把回复换成新的 Markdown 后，仍需可选中。"""
    app = _Host(TurnCard(make_turn(final_response="初始")))
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()
        card = app.query_one(TurnCard)
        card.update_turn(make_turn(final_response=f"更新后的**回复** {MARKER}"))
        await pilot.pause()
        selected = await _selected_text(app, pilot)
        assert MARKER in selected, f"update_turn 之后回复文字没被选中：{selected!r}"


# ---------------------------------------------------------------------------
# 4. 明细模式 MessageCard 正文
# ---------------------------------------------------------------------------


async def test_message_card_markdown_body_is_selectable():
    """明细模式里 agent 回复正文（Markdown）同样要能选中。"""
    message = {
        "message_type": "agent_response",
        "message_id": "m-sel-2",
        "data": {"content": f"明细正文 **加粗** {MARKER}"},
    }
    app = _Host(MessageCard(message))
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()
        selected = await _selected_text(app, pilot)
        assert MARKER in selected, f"MessageCard 正文没被选中：{selected!r}"


# ---------------------------------------------------------------------------
# 5. 选中高亮（RichVisual.render_strips 忽略 selection 的回归）
# ---------------------------------------------------------------------------


def _bg_colors(widget) -> set:
    """取 widget 渲染 strips 上出现过的所有背景色。"""
    strips = widget.render_lines(Region(0, 0, widget.size.width, widget.size.height))
    return {seg.style.bgcolor for strip in strips for seg in strip if seg.style is not None}


async def test_turn_card_reply_selection_has_highlight():
    """拖选回复后，回复的渲染 strips 必须出现选中背景色（否则用户看着像没选中）。"""
    app = _Host(TurnCard(make_turn()))
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()
        reply = app.query_one(TurnCard).query_one("#response-text")
        before = _bg_colors(reply)

        app.screen.text_select_all()
        await pilot.pause()
        await pilot.pause()  # selection_updated → refresh，多 pump 一帧让重绘落地
        after = _bg_colors(reply)

        assert after - before, (
            f"选中后回复区没有新增背景色（高亮没生效）：before={before} after={after}"
        )


async def test_selected_highlight_keeps_text_readable():
    """高亮只叠背景、保留原文字颜色 —— 否则前景=底色，整块文字看不见。"""
    app = _Host(TurnCard(make_turn()))
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()
        reply = app.query_one(TurnCard).query_one("#response-text")
        before = _bg_colors(reply)

        app.screen.text_select_all()
        await pilot.pause()
        await pilot.pause()

        new_bg = _bg_colors(reply) - before
        assert new_bg, "选中没有新增背景色（高亮未生效）"

        strips = reply.render_lines(Region(0, 0, reply.size.width, reply.size.height))
        highlighted = [
            seg.style
            for strip in strips
            for seg in strip
            if seg.style is not None and seg.style.bgcolor in new_bg
        ]
        assert highlighted, "没有高亮 segment"
        for st in highlighted:
            assert st.color is None or st.color != st.bgcolor, (
                f"高亮前景与背景同色，文字看不见: color={st.color} bgcolor={st.bgcolor}"
            )


async def test_drag_selection_is_partial_not_whole_block():
    """拖选回复里的一小段：应只选中拖过的字符，而不是整块（RichVisual 缺选区偏移的回归）。"""
    turn = make_turn(
        final_response="alpha bravo charlie delta echo foxtrot golf hotel india"
    )
    app = _Host(TurnCard(turn))
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()
        reply = app.query_one(TurnCard).query_one("#response-text")

        # 完整回复文本（对照基准）
        app.screen.text_select_all()
        await pilot.pause()
        full = (app.screen.get_selected_text() or "").strip()
        app.screen.clear_selection()
        await pilot.pause()

        # 在回复第一行拖一小段（col 0 → col 5）
        await pilot.mouse_down(reply, offset=(0, 0))
        await pilot.pause()
        await pilot.mouse_up(reply, offset=(5, 0))
        await pilot.pause()
        partial = (app.screen.get_selected_text() or "").strip()

        assert partial, "拖选没选中任何文字"
        assert partial in full, f"拖选结果 {partial!r} 不在完整回复 {full!r} 里"
        assert partial != full, "拖选变成了整块选中（应为字符级选区，不是 SELECT_ALL）"


# ---------------------------------------------------------------------------
# 6. 中文宽字符（字符坐标 vs 列坐标）+ 空行
# ---------------------------------------------------------------------------


async def test_cjk_drag_selection_is_not_corrupted():
    """中文拖选：偏移是字符坐标，高亮/提取不能把宽字符裁成空格。

    回归点：早期用 ``Strip.crop``（按列）叠高亮，中文 1 字 2 列会被劈开补成空格，
    导致选中文本变成 ``'这  '`` 这种被裁坏的结果。
    """
    first_line = "这是第一段的第一行，写得长一点让它换行到第二行去。"
    turn = make_turn(final_response=f"{first_line}\n\n这是第二段内容。")
    app = _Host(TurnCard(turn))
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()
        reply = app.query_one(TurnCard).query_one("#response-text")

        await pilot.mouse_down(reply, offset=(0, 0))
        await pilot.pause()
        await pilot.mouse_up(reply, offset=(6, 0))
        await pilot.pause()
        selected = app.screen.get_selected_text() or ""

        assert selected, "拖选没选中任何文字"
        assert selected in first_line, f"选中结果不是第一行的连续子串：{selected!r}"
        assert "  " not in selected, f"中文选中出现多余空格（宽字符被裁坏）：{selected!r}"


async def test_cjk_highlight_keeps_text_intact():
    """选中后回复的渲染文本必须完整（高亮只能改样式，不能破坏中文）。"""
    first_line = "这是第一段的第一行。"
    turn = make_turn(final_response=f"{first_line}\n\n这是第二段。")
    app = _Host(TurnCard(turn))
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()
        reply = app.query_one(TurnCard).query_one("#response-text")

        app.screen.text_select_all()
        await pilot.pause()
        await pilot.pause()

        strips = reply.render_lines(Region(0, 0, reply.size.width, reply.size.height))
        rendered = "\n".join(strip.text for strip in strips)
        assert first_line in rendered, f"高亮破坏了中文文本：{rendered!r}"


async def test_blank_line_segments_keep_widget_background():
    """空行补的空格 segment 必须带 widget 底色，否则透出终端默认底色 → 小黑块。

    回归点：早期空行补 ``Segment(" ", None)``，经 ``apply_offsets`` 后变成只有 meta、
    没有背景色的裸 segment；合成器只给 padding 段补背景，于是空行首格在深色终端里
    显示成一个黑块。
    """
    turn = make_turn(final_response="第一段内容。\n\n第二段内容。\n\n第三段内容。")
    app = _Host(TurnCard(turn))
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()
        reply = app.query_one(TurnCard).query_one("#response-text")
        strips = reply.render_lines(Region(0, 0, reply.size.width, reply.size.height))

        # 回复区所有可见 segment 都应带背景色；尤其不能出现"只有 meta、无背景"的裸段。
        naked = [
            (y, seg.text)
            for y, strip in enumerate(strips)
            for seg in strip
            if seg.text and (seg.style is None or seg.style.bgcolor is None)
        ]
        assert not naked, f"回复区存在无背景色的 segment（会透出小黑块）：{naked!r}"


async def test_drag_across_blank_line_still_selects():
    """跨空行拖选：空行也要有选区偏移（否则 get_widget_and_offset_at 返回 None 卡住）。"""
    first_line = "第一段内容在这里。"
    turn = make_turn(final_response=f"{first_line}\n\n第二段内容在这里。")
    app = _Host(TurnCard(turn))
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()
        reply = app.query_one(TurnCard).query_one("#response-text")
        reg = app.screen.find_widget(reply).region
        # 空行（row1）也必须能拿到字符偏移，不能是 None
        _widget, offset = app.screen.get_widget_and_offset_at(reg.x + 2, reg.y + 1)
        assert offset is not None, "空行没有选区偏移（get_widget_and_offset_at 返回 None）"

        # 从第一行拖到空行
        await pilot.mouse_down(reply, offset=(0, 0))
        await pilot.pause()
        await pilot.mouse_up(reply, offset=(0, 1))
        await pilot.pause()
        selected = app.screen.get_selected_text() or ""
        assert first_line in selected, f"跨空行拖选没选到第一段：{selected!r}"


# ---------------------------------------------------------------------------
# 7. 回复区无「左侧空洞」（布局回归：图标与正文并排 → 上下排布）
#
# 旧布局把 🤖 图标与正文并排（Horizontal）：图标只占首行，其左侧那 2 列在其余行上是
# ``#response-section`` 的空洞（``get_widget_and_offset_at`` 返回 offset=None）。用户拖选
# 时手一偏落进空洞，Textual 退化成跨控件选区，回复区被套上 ``Selection(None, end)``
# （= 从整个回复的最顶端开始选），表现为**高亮出现在实际拖拽位置的上方** —— 正是
# 「选中比较困难 / 选取区域出现在实际滑动区域的前面」。
# 修复：回复区改成上下排布（图标在上、正文满宽），正文行内任意拖拽都命中同一个
# SelectableStatic。
# ---------------------------------------------------------------------------


async def test_reply_text_spans_full_width_no_left_gap():
    """回复正文必须从图标左缘对齐起铺满整行，正文行最左列不存在空洞。"""
    turn = make_turn(
        final_response="LINE-00 marker-00\n\nLINE-01 marker-01\n\nLINE-02 marker-02"
    )
    app = _Host(TurnCard(turn))
    async with app.run_test(size=(100, 40)) as pilot:
        await pilot.pause()
        card = app.query_one(TurnCard)
        reply = card.query_one("#response-text")
        icon = card.query_one(".turn-response-icon")
        reply_reg = app.screen.find_widget(reply).region
        icon_reg = app.screen.find_widget(icon).region

        # 正文左缘与图标左缘对齐（旧布局正文会被图标宽度顶开 2 列，留下空洞）
        assert reply_reg.x == icon_reg.x, (
            f"正文左缘 {reply_reg.x} 未与图标左缘 {icon_reg.x} 对齐（存在左侧缩进空洞）"
        )

        # 正文最左列（含后续行）必须命中 reply 本身且带有效字符偏移（无空洞）
        for row in range(reply_reg.y, reply_reg.y + 3):
            w, off = app.screen.get_widget_and_offset_at(reply_reg.x, row)
            assert w is reply, f"正文第 {row} 行最左列未命中回复控件：{w}"
            assert off is not None, f"正文第 {row} 行最左列没有字符偏移（空洞）"


async def test_drag_from_left_edge_does_not_select_from_top():
    """从正文某行最左列向右拖选，只能选中拖过的字符，绝不能跳到回复顶端。"""
    turn = make_turn(
        final_response="TOP-MARKER-AAA\n\nSECOND-MARKER-BBB\n\nTHIRD-MARKER-CCC"
    )
    app = _Host(TurnCard(turn))
    async with app.run_test(size=(100, 40)) as pilot:
        await pilot.pause()
        card = app.query_one(TurnCard)
        reply = card.query_one("#response-text")

        # 正文 widget 行 4 是 "THIRD-MARKER-CCC"（行 0/2/4 为三段正文，奇数为空行）。
        # 从该行最左列拖到第 5 列。
        await pilot.mouse_down(reply, offset=(0, 4))
        await pilot.pause()
        await pilot.mouse_up(reply, offset=(5, 4))
        await pilot.pause()

        selection = app.screen.selections.get(reply)
        assert selection is not None and selection.start is not None, (
            f"选区从回复顶端开始（跨控件退化）：{selection}"
        )
        assert selection.start.y == 4, (
            f"选区起点不在拖拽行（应从行 4 开始）：{selection}"
        )
        selected = (app.screen.get_selected_text() or "").strip()
        assert "TOP-MARKER-AAA" not in selected, (
            f"选区误包含了回复顶端内容：{selected!r}"
        )
        assert "THIRD" in selected, f"没选中拖拽行内容：{selected!r}"


async def test_drag_with_intermediate_moves_keeps_offsets_correct():
    """真实拖选（连续 mousemove）时，高亮切分 segment 后偏移元数据必须仍正确。

    回归：``_apply_highlight`` 把一条 segment 按字符劈成多段，若在 ``apply_offsets``
    **之后**做，劈出的每段都继承原段的 ``offset_x=0`` → 拖选中途（高亮已生效、
    ``_render_cache`` 已重建）``get_widget_and_offset_at`` 读到的偏移全错 → 选区终点
    错位、高亮跑到拖拽范围前面 / 比拖动范围小很多（bug：「高亮出现在拖动范围前面」）。

    只有真实连续 mousemove 拖选才会触发：down→up 一次性拖，高亮在 mouse_up 之后才
    生效，选区只算一次（起点/终点都取自尚未高亮的偏移），看不出问题。
    """
    from textual.events import MouseMove

    turn = make_turn(final_response="AAAA BBBB CCCC DDDD EEEE FFFF GGGG HHHH")
    app = _Host(TurnCard(turn))
    async with app.run_test(size=(100, 40)) as pilot:
        await pilot.pause()
        await pilot.pause()
        reply = app.query_one("#response-text", SelectableStatic)
        reg = app.screen.find_widget(reply).region
        x1 = reg.x + 10  # 列 10 = 'C'
        x2 = reg.x + 25  # 列 25 = 'F'
        y = reg.y

        await pilot.mouse_down(offset=(x1, y))
        await pilot.pause()
        # 真实拖选：连续 mousemove（关键——高亮在移动过程中就生效了）
        for step in range(1, 16):
            xi = x1 + (x2 - x1) * step // 15
            await pilot._post_mouse_events([MouseMove], None, (xi, y), button=1)
            await pilot.pause(0.01)
        await pilot.mouse_up(offset=(x2, y))
        await pilot.pause()
        await pilot.pause()

        sel = app.screen.selections.get(reply)
        assert sel is not None and sel.start is not None
        assert sel.start.x == 10, f"选区起点漂移（应从列 10 开始）：{sel}"
        assert sel.start.y == 0 and sel.end.y == 0, f"选区跨行了：{sel}"
        assert sel.end.x == 26, f"选区终点错位（应在列 26）：{sel}"
        selected = (app.screen.get_selected_text() or "").strip()
        assert selected == "CCCC DDDD EEEE F", f"选中文本错位：{selected!r}"
