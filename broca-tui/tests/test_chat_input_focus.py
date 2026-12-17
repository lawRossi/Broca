"""回归：点击 chat 输入框的任一处都要拿到输入焦点（不能「点了没反应」）。

## 守的 bug

输入行（``Horizontal``）被发送按钮的 3 行高度（上下 ``tall`` 边框 + 1 行内容）撑高，
而空输入时文本域（``_ChatTextArea``）只有 1 行高。于是文本域下方那两行、以及上边框
那行，虽然**看着就是输入框**，却落在不可聚焦的容器（``Horizontal`` / ``Vertical``）上。

Textual 的 focus-on-click（``Screen._forward_event`` 里的 ``get_focusable_widget_at``）
只在点到可聚焦控件时才 ``set_focus``；点这些空白 → 什么都不发生，焦点**保持原样**
（恰恰不是 ``None``——焦点常在按钮/侧栏上）。用户看到的「有时」是：点文本行生效、
点下半部分空白不生效。

修法见 ``ChatInput.on_click``：点击落在 ChatInput 内、且沿途没有可聚焦控件（文本域
本身 / 发送 / 麦克风按钮 / 补全列表都会各自拿到焦点）时，把焦点交给文本域。

⚠️ 历史踩坑：第一版兜底用的是 ``app.focused is None`` 作为条件，结果真机复现时几乎
永不成立（点空白不会把焦点清成 ``None``），于是「点上面一行才聚焦、下面几行仍不
聚焦」。所以这里**必须先把焦点放到别的控件上**再点空白，才能守住这个回归。

## 判据

1. 焦点已在别处（发送按钮）时，点输入区**每一行**（含文本行 / 下方空白 / 上边框），
   焦点都落到文本域；
2. 直接点文本域本来就能聚焦（不能被改坏）；
3. 点发送按钮仍归按钮拿焦点（兜底不得抢按钮的焦点）。
"""

from __future__ import annotations

import pytest
from textual.events import MouseDown, MouseUp
from textual.widgets import Button

from broca_tui.widgets.input.text_area import _ChatTextArea
from tests._voice_harness import ChatInputApp

pytestmark = pytest.mark.asyncio


async def _real_click(app, pilot, x: int, y: int) -> None:
    """在屏幕坐标 (x, y) 像真终端一样点一下（MouseDown + MouseUp，合成 Click）。

    走 ``app.post_message`` 而不是 ``pilot.click``：只有 ``App.on_event`` 这条路
    才会走 ``Screen._forward_event`` 的 focus-on-click，并在同点 MouseUp 时合成
    ``Click``（``ChatInput.on_click`` 正是靠它触发）。
    """
    for event_cls in (MouseDown, MouseUp):
        app.post_message(
            event_cls(
                widget=None,
                x=x,
                y=y,
                delta_x=0,
                delta_y=0,
                button=1,
                shift=False,
                meta=False,
                ctrl=False,
                screen_x=x,
                screen_y=y,
            )
        )
        await pilot.pause(0.08)
    await pilot.pause(0.08)


async def _focus_elsewhere(app, pilot) -> Button:
    """把焦点挪到发送按钮，模拟真实使用（焦点**不在** None、也不在文本域）。"""
    send = app.chat_input.query_one("#btn-send", Button)
    send.focus()
    await pilot.pause(0.05)
    assert app.focused is send, "用例前提：点击前焦点应在别的控件上，而非 None"
    return send


async def test_clicking_every_row_of_input_area_focuses_field():
    """输入区的每一行（文本行 / 下方空白 / 上边框）被点击后都要聚焦到文本域。"""
    app = ChatInputApp(host=None)
    async with app.run_test(size=(100, 12)) as pilot:
        await pilot.pause()
        chat = app.chat_input
        field = chat.query_one("#chat-input-field", _ChatTextArea)
        region = chat.region
        # 前提：输入行比文本域高（发送按钮的 3 行把行撑起来），所以确实存在「空白行」
        assert region.height > field.region.height, (
            "用例失去意义：输入区不比文本域高，就造不出点击空白行的场景"
        )

        # 文本域那一行以外，至少还有一行空白/边框要能被点中
        blank_rows = [
            y
            for y in range(region.y, region.y + region.height)
            if not (field.region.y <= y < field.region.y + field.region.height)
        ]
        assert blank_rows, "没有空白行可点——回归场景没覆盖到"

        x = region.x + 2  # 靠左，避开发送按钮（在右端）
        for y in range(region.y, region.y + region.height):
            await _focus_elsewhere(app, pilot)
            await _real_click(app, pilot, x, y)
            assert field.has_focus, f"点击输入区第 {y} 行后焦点没落到文本域"


async def test_clicking_text_row_still_focuses_field():
    """直接点文本所在那一行仍要能聚焦（原有能力不能被兜底改坏）。"""
    app = ChatInputApp(host=None)
    async with app.run_test(size=(100, 12)) as pilot:
        await pilot.pause()
        field = app.chat_input.query_one("#chat-input-field", _ChatTextArea)
        await _focus_elsewhere(app, pilot)
        await _real_click(app, pilot, field.region.x + 1, field.region.y)
        assert field.has_focus


async def test_clicking_send_button_keeps_button_focus():
    """点发送按钮归按钮拿焦点：on_click 兜底不得把焦点抢回文本域。"""
    app = ChatInputApp(host=None)
    async with app.run_test(size=(100, 12)) as pilot:
        await pilot.pause()
        send = app.chat_input.query_one("#btn-send", Button)
        await _focus_elsewhere(app, pilot)
        await _real_click(
            app,
            pilot,
            send.region.x + send.region.width // 2,
            send.region.y + send.region.height // 2,
        )
        assert send.has_focus, "点发送按钮后焦点应归按钮，不应被 on_click 兜底抢走"
