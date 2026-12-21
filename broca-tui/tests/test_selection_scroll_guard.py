"""回归：拖选途中列表自动滚动导致选区终点错位（高亮铺到拖拽范围外 / 比拖动范围小）。

根因：Textual 的单控件选区把起止偏移存成「控件本地坐标」，而 ``mouse_up`` 那一刻才
用当时的屏幕坐标反查本地行号。拖选途中（mouse_down→mouse_up 之间）若因内容增高
（流式追加 / 刚渲染完）触发 MessageList 的自动滚动（``_check_scroll_position`` 轮询 /
``_auto_scroll_bottom`` / ``_safe_scroll_end``），回复控件被整体滚走，同一个屏幕行就落到
完全不同的本地行 → 选区终点算错 → 高亮铺到拖拽范围之外（向下拖会变大，向上拖会变小），
表现为「高亮出现在拖动范围前面 / 选取范围比拖动范围小很多」。

修复：拖选进行中（``Screen._selecting`` 为真）抑制 MessageList 的自动滚动。
"""

from __future__ import annotations

import pytest
from rich.cells import cell_len
from textual.geometry import Region

from broca_tui.app import BrocaTUIApp
from broca_tui.screens.chat import ChatScreen

pytestmark = pytest.mark.asyncio

# 19 行（10 段）—— 低于 25 行自动折叠阈值，保持展开
LONG = "\n\n".join(
    f"L{i:02d} line content alpha bravo charlie delta echo" for i in range(10)
)
# 更长：内容增高会触发自动补滚到底（折叠到 25 行）
LONGER = "\n\n".join(
    f"L{i:02d} line content alpha bravo charlie delta echo" for i in range(24)
)


async def _wait_screen(pilot, screen_type, attempts: int = 80):
    for _ in range(attempts):
        screen = pilot.app.screen
        if isinstance(screen, screen_type) and len(screen.children) > 0:
            return screen
        await pilot.pause(0.05)
    raise AssertionError(f"等待超时：{type(pilot.app.screen).__name__}")


def _cols_to_chars(text: str, c1: int, c2: int) -> str:
    col = 0
    out = []
    for ch in text:
        w = cell_len(ch)
        if c1 <= col < c2:
            out.append(ch)
        col += w
    return "".join(out)


async def test_growing_content_during_drag_does_not_scroll(offline_backend):
    """拖选途中内容增高（模拟流式追加）→ 不得把回复滚走，选区须留在拖拽行。"""
    app = BrocaTUIApp()
    async with app.run_test(size=(120, 50)) as pilot:
        screen = await _wait_screen(pilot, ChatScreen)
        await pilot.pause(1.0)
        store = screen._chat_store
        last = store.turn_summaries[-1]
        last.final_response = LONG
        last.status = "completed"
        screen._on_chat_change()
        await pilot.pause(1.0)

        md = list(screen.query("#response-text"))[-1]
        reg0 = screen.find_widget(md).region
        strips = md.render_lines(Region(0, 0, md.size.width, md.size.height))
        row = 2  # 正文行 L01
        y = reg0.y + row

        # 开始拖选
        await pilot.mouse_down(offset=(reg0.x + 20, y))
        await pilot.pause(0.05)
        # 拖选途中内容继续增高（流式追加）→ 会触发 _auto_scroll_bottom 补滚
        last.final_response = LONGER
        screen._on_chat_change()
        await pilot.pause(0.5)

        md2 = list(screen.query("#response-text"))[-1]
        reg_mid = screen.find_widget(md2).region
        await pilot.mouse_up(offset=(reg0.x + 30, y))
        await pilot.pause()
        await pilot.pause()

        # 1) 拖选途中回复控件不能被滚走
        assert reg_mid.y == reg0.y, (
            f"拖选途中控件被滚动：y {reg0.y} -> {reg_mid.y}"
        )
        # 2) 同一行拖选，选区终点必须和起点同一行
        sel = screen.selections.get(md2)
        assert sel is not None and sel.start is not None
        assert sel.start.y == row and sel.end.y == row, f"选区跨行了：{sel}"
        # 3) 选中文本应只来自拖拽行
        got = (screen.get_selected_text() or "").strip()
        exp = _cols_to_chars(strips[row].text, 20, 30).strip()
        assert got.startswith(exp), f"选中文本错位 got={got!r} exp={exp!r}"
