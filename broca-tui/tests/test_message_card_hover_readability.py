"""回归：明细卡片里的折叠按钮 hover 之后，文字必须还看得见。

用户报的现象：鼠标悬停到「▶ 思考 / ▶ 参数 / ▶ 结果」这些小按钮上，
**文字整块消失**（浅色主题下只是「变淡」，深色主题下彻底看不见）。

根因是 TCSS **特异性**，不是某两个颜色的搭配：

* ``.section-toggle`` 只写了类选择器 → 特异性 ``(0,1,1)``，与 Textual 内置的
  ``Button.-style-default`` **完全相同**，而内置样式源序靠前/靠后决定了谁赢
  —— 实测内置赢，于是 base 的 ``background``（灰底）和 ``border: none`` 被吞掉；
* ``:hover`` 的 ``color`` 是 ``(0,2,1)``，反过来压过了内置的**非** hover color。

两者叠加出来的 hover 态是「内置 ``$surface-darken-1`` 的深底 + 我们的
``$broca-primary-700`` 深蓝字」：深色主题下对比度约 ``1.3:1``（正文可读线 4.5:1），
也就是用户看到的「hover 就没字了」。

所以这里用**对比度**守门，而不是锁死某个颜色值：

1. 两套主题 × base / hover 两态 × 五种卡片底色（tool / agent / user / system / error），
   折叠按钮的文字对比度都必须 ≥ 4.5:1；
2. hover 必须真的改变观感（否则用例失去意义，比如「两态同色」也算通过）；
3. hover 态的背景必须是**我们声明的半透明主色**，而不是 Textual 内置的实色
   ``$surface-darken-1`` —— 浅色主题下内置底色也能凑到 4.8:1，只查对比度抓不到复发；
4. hover 态不能凭空长出 ``tall`` 边框：``height`` 固定 1 行，多一条边框就把文字挤掉。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from textual.color import Color
from textual.containers import Vertical
from textual.widgets import Button

from broca_tui.theme import tokens as theme_tokens
from broca_tui.widgets.message.message_card import MessageCard
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio

CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")

#: 正文可读线（WCAG AA 普通字号）。
MIN_CONTRAST = 4.5
#: hover 与 base 的对比度差下限：小于它就说明「hover 没有任何视觉反馈」。
MIN_HOVER_DELTA = 0.5

THEMES = (theme_tokens.LIGHT_THEME_NAME, theme_tokens.DARK_THEME_NAME)

#: 有「思考」折叠区（agent 家族）。
REASONING_MESSAGE = {
    "message_id": "m-reasoning",
    "message_type": "agent_response",
    "data": {"content": "答案", "reasoning_content": "用户想读 README"},
}

#: 有「参数 / 结果」两个折叠区（``bash`` 两者都展示）。
TOOL_MESSAGE = {
    "message_id": "m-tool",
    "message_type": "tool_call",
    "data": {
        "tool_name": "bash",
        "arguments": {"command": "ls"},
        "result": "README.md",
    },
}

#: 带通用「查看 diff / 显示全部」折叠段的工具消息。
#: 不能再用 ``edit_file``：它走 Web ``tool-edit_file`` 专用正文（diff 直接铺开、无折叠），
#: 这里要守的是**没有专用槽**的工具的兜底 diff 分区，所以换一个工具名。
DIFF_MESSAGE = {
    "message_id": "m-diff",
    "message_type": "tool_call",
    "data": {
        "tool_name": "apply_patch",
        "arguments": {"path": "a.py", "old_text": "a", "new_text": "b"},
        "result": "ok",
    },
}

#: 超长 ``write_file`` 正文 → 出现「显示全部 N 行 / 收起」折叠按钮
#: （Web 侧是 ``max-height: 24rem`` 滚动框，TUI 折成前 N 行）。
LONG_WRITE_MESSAGE = {
    "message_id": "m-write",
    "message_type": "tool_call",
    "data": {
        "tool_name": "write_file",
        "arguments": {"path": "b.py", "content": "\n".join(f"print({i})" for i in range(30))},
        "result": "ok",
    },
}

#: 超长用户消息 → 出现「展开 ▼」折叠按钮。
LONG_USER_MESSAGE = {
    "message_id": "m-user",
    "message_type": "user_message",
    "data": {"content": "很长的用户输入。" * 60},
}


class _HoverHost(ThemedApp):
    """把五种带折叠按钮的卡片挂在同一屏（覆盖全部 ``.section-toggle``）。"""

    CSS_PATH = CSS_PATH

    def compose(self):
        yield Vertical(
            MessageCard(REASONING_MESSAGE, id="card-reasoning", undo_enabled=True),
            MessageCard(TOOL_MESSAGE, id="card-tool", undo_enabled=True),
            MessageCard(DIFF_MESSAGE, id="card-diff", undo_enabled=True),
            MessageCard(LONG_WRITE_MESSAGE, id="card-write", undo_enabled=True),
            MessageCard(LONG_USER_MESSAGE, id="card-user", undo_enabled=True),
            id="wrap",
        )


# ---------------------------------------------------------------------------
# 颜色工具（不依赖 Textual 内部渲染管线，只做纯计算）
# ---------------------------------------------------------------------------


def _linear(channel: int) -> float:
    value = channel / 255
    return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4


def _luminance(color: Color) -> float:
    return (
        0.2126 * _linear(color.r)
        + 0.7152 * _linear(color.g)
        + 0.0722 * _linear(color.b)
    )


def _contrast(foreground: Color, background: Color) -> float:
    """WCAG 对比度（1:1 ~ 21:1）。两色都必须是不带 alpha 的实色。"""
    assert foreground.a == 1 and background.a == 1, (
        f"对比度只能算实色：fg={foreground} bg={background}"
    )
    first, second = _luminance(foreground), _luminance(background)
    lighter, darker = max(first, second), min(first, second)
    return (lighter + 0.05) / (darker + 0.05)


def _backdrop(widget) -> Color:
    """widget 背景与祖先背景合成后的**实际**底色（跳过透明层）。

    ``background: $primary 12%`` 这类半透明背景最终画在祖先底色上，
    对比度必须拿合成后的颜色算，否则会高估可读性。
    """
    color = widget.styles.background
    node = widget
    while color.a < 1 and node.parent is not None:
        node = node.parent
        parent_color = node.styles.background
        if parent_color.a > 0:
            # src(color) over dst(parent_color)
            color = parent_color.blend(color, color.a, alpha=1.0)
    assert color.a == 1, f"{widget!r} 的祖先链上没有实色底色，无法判定对比度"
    return color


def _text_color(widget) -> Color:
    color = widget.styles.color
    assert color.a == 1, f"{widget!r} 的文字色是半透明的：{color}"
    return color


async def _hover(pilot, button: Button) -> None:
    """把鼠标移到按钮上，并确认它真的进了 hover 态。

    重试而不是「hover 一次就当生效」：``pilot.hover(widget)`` 用的是调用那一刻的
    ``widget.region``，布局还在重新结算时坐标是旧的，会打在别处（静默空跑）。
    """
    for _ in range(5):
        await pilot.pause()
        await pilot.hover(button)
        await pilot.pause()
        if "hover" in button.pseudo_classes:
            return
    raise AssertionError(f"#{button.id} 连悬停 5 次都没进入 hover 态（坐标一直没稳定）")


async def _unhover(pilot, app) -> None:
    """把鼠标移开，避免上一块的 hover 污染下一块。"""
    await pilot.hover(app.screen, offset=(app.size.width - 2, app.size.height - 2))
    await pilot.pause()


def _visible_chip_buttons(card: MessageCard) -> list[Button]:
    """卡片里真正可见的折叠按钮（``display`` 且占位）。"""
    return [
        button
        for button in card.query(Button)
        if button.display and button.region.width > 0 and button.region.height > 0
    ]


# ---------------------------------------------------------------------------
# 1. 主用例：base / hover × 两套主题，文字对比度都要 ≥ 4.5:1
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("theme", THEMES)
async def test_chip_button_text_readable_in_base_and_hover(theme: str):
    """折叠按钮（思考 / 参数 / 结果 / diff / 展开 / 撤销）两态都要读得清。"""
    app = _HoverHost()
    async with app.run_test(size=(110, 70)) as pilot:
        app.theme_manager.apply(theme)
        await pilot.pause()

        checked: list[str] = []
        for card in app.query(MessageCard):
            for button in _visible_chip_buttons(card):
                label = f"{theme} {card.id} #{button.id}"

                base_text, base_bg = _text_color(button), _backdrop(button)
                base_contrast = _contrast(base_text, base_bg)
                assert base_contrast >= MIN_CONTRAST, (
                    f"{label}: 静止态文字对比度只有 {base_contrast:.2f}:1"
                    f"（{base_text.hex} on {base_bg.hex}），低于 {MIN_CONTRAST}:1"
                )

                await _hover(pilot, button)

                hover_text, hover_bg = _text_color(button), _backdrop(button)
                hover_contrast = _contrast(hover_text, hover_bg)
                assert hover_contrast >= MIN_CONTRAST, (
                    f"{label}: hover 之后文字对比度只有 {hover_contrast:.2f}:1"
                    f"（{hover_text.hex} on {hover_bg.hex}）"
                    f"—— 用户报的「hover 看不到文字」就是这条失守"
                )
                assert abs(hover_contrast - base_contrast) >= MIN_HOVER_DELTA or (
                    hover_bg.hex != base_bg.hex or hover_text.hex != base_text.hex
                ), f"{label}: hover 没有任何视觉反馈（两态完全一样）"

                # hover 不能长出边框：height 固定 1 行，多一条 tall 边框就挤掉文字
                edge, _ = button.styles.border_top
                assert str(edge) in ("", "none"), (
                    f"{label}: hover 态长出了 top 边框 {edge!r}，"
                    "1 行高的按钮里会把文字挤出去（内置 Button:hover 又赢了）"
                )
                assert button.content_region.height >= 1, (
                    f"{label}: hover 之后内容区高度为 0，文字被裁掉"
                )

                checked.append(f"#{button.id}")

                await _unhover(pilot, app)

        # 前置：三类折叠按钮都真的被检查过，别让用例悄悄变成空转
        for expected in (
            "#btn-message-reasoning",
            "#btn-message-params",
            "#btn-message-result",
            "#btn-message-diff",
            "#btn-tool-custom-all",
            "#btn-message-expand",
            "#btn-message-undo",
        ):
            assert expected in checked, f"{expected} 没有被检查到，用例覆盖不全"


# ---------------------------------------------------------------------------
# 2. 机制用例：hover 底色必须来自我们自己的声明（特异性够高）
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("theme", THEMES)
async def test_chip_hover_background_comes_from_our_rule(theme: str):
    """hover 底色必须是半透明主色，而不是 Textual 内置的实色 ``$surface-darken-1``。

    只查对比度是不够的：**浅色主题**下「内置实色底 + 我们的深蓝字」也能凑到
    4.8:1（所以用户只在深色主题里看到「没字」）。半透明是我们这条规则独有的特征，
    一旦它丢了，就说明特异性又被内置样式压回去了。
    """
    app = _HoverHost()
    async with app.run_test(size=(110, 70)) as pilot:
        app.theme_manager.apply(theme)
        await pilot.pause()

        seen = 0
        for card in app.query(MessageCard):
            for button in _visible_chip_buttons(card):
                await _hover(pilot, button)
                background = button.styles.background
                assert background.a < 1, (
                    f"{theme} {card.id} #{button.id}: hover 底色是实色 "
                    f"{background.hex}，说明 `MessageCard Button...:hover` 没赢过 "
                    "Textual 内置的 `Button.-style-default:hover`"
                )
                seen += 1
                await _unhover(pilot, app)
        assert seen >= 6, f"只检查到 {seen} 个折叠按钮，覆盖不全"


# ---------------------------------------------------------------------------
# 3. 静止态：灰底 + 无边框（我们的声明必须赢，而不是内置的 $surface + tall 边框）
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("theme", THEMES)
async def test_chip_base_state_uses_chip_background(theme: str):
    """静止态是「灰底 + 无边框」的小 chip，不是 Textual 默认的 ``$surface`` 按钮。"""
    app = _HoverHost()
    async with app.run_test(size=(110, 70)) as pilot:
        app.theme_manager.apply(theme)
        await pilot.pause()

        variables = app.current_theme.variables
        expected = Color.parse(variables["broca-gray-100"])
        for card in app.query(MessageCard):
            for button in _visible_chip_buttons(card):
                background = button.styles.background
                assert background.hex == expected.hex, (
                    f"{theme} {card.id} #{button.id}: 静止态底色 {background.hex} "
                    f"≠ 期望的 $broca-gray-100 ({expected.hex})"
                )
                edge, _ = button.styles.border_top
                assert str(edge) in ("", "none"), (
                    f"{theme} {card.id} #{button.id}: 静止态还有 {edge!r} 边框，"
                    "内置 `Button.-style-default` 的 tall 边框没被覆盖掉"
                )
