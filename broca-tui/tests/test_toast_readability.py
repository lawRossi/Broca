"""回归：toast（右上角通知）的文字必须看得清。

用户报的现象：TUI 里 toast 一弹出来**文字看不清**（浅色主题下是「白底浅灰字」，
深色主题下是「深底深字」，等于没字）。

根因是两条颜色被凑成了对：

* ``background: $broca-gray-100``（浅色主题 #f1f5f9 / 深色主题 #1e293b）；
* ``color: $broca-on-accent``（浅色主题 #ffffff / 深色主题 #0f172a）——
  这是「主色底上的强调字」，跟灰阶底毫无关系。

实测对比度 light ``1.10:1`` / dark ``1.22:1``，而正文可读线是 ``4.5:1``。

所以这里用**对比度**守门（不锁死具体颜色值），三件事：

1. toast 正文（``Toast.styles.color`` on ``Toast.styles.background``）两套主题、
   三种严重度都 ≥ 4.5:1；
2. 标题（Textual 内置组件类 ``.toast--title``，走 ``$text-*``）同样 ≥ 4.5:1 ——
   它由另一条规则着色，只查正文会漏掉「标题又是浅底浅字」的复发；
3. 底色必须是**主题语义色 surface**（对齐 Web ``UiToast.vue`` 的
   ``background: var(--broca-color-surface)``）：换成任意灰阶常量就会再次与
   ``$foreground`` 脱钩，这条断言直接把它钉死。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from textual.color import Color
from textual.notifications import Notification
from textual.widgets._toast import Toast

from broca_tui.theme import tokens as theme_tokens
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio

CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")

#: 正文可读线（WCAG AA 普通字号）。
MIN_CONTRAST = 4.5
THEMES = (theme_tokens.LIGHT_THEME_NAME, theme_tokens.DARK_THEME_NAME)
SEVERITIES = ("information", "warning", "error")


def _linear(channel: int) -> float:
    value = channel / 255
    return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4


def _luminance(color: Color) -> float:
    return 0.2126 * _linear(color.r) + 0.7152 * _linear(color.g) + 0.0722 * _linear(color.b)


def _contrast(foreground: Color, background: Color) -> float:
    """WCAG 对比度（1:1 ~ 21:1）。"""
    assert foreground.a == 1 and background.a == 1, (
        f"对比度只能算实色：fg={foreground} bg={background}"
    )
    first, second = _luminance(foreground), _luminance(background)
    lighter, darker = max(first, second), min(first, second)
    return (lighter + 0.05) / (darker + 0.05)


class _ToastHost(ThemedApp):
    """三种严重度各一张 toast（``Toast.__init__`` 只接受 Notification，故手工构造）。"""

    CSS_PATH = CSS_PATH

    def compose(self):
        for severity in SEVERITIES:
            yield Toast(Notification("保存失败：连接超时", title="出错了", severity=severity))


def _toasts(app) -> list[Toast]:
    toasts = list(app.query(Toast))
    assert len(toasts) == len(SEVERITIES), f"toast 数量应为 {len(SEVERITIES)}，实际 {len(toasts)}"
    return toasts


@pytest.mark.parametrize("theme", THEMES)
async def test_toast_body_and_title_are_readable(theme: str):
    """正文与标题在两种主题、三种严重度下都要 ≥ 4.5:1。"""
    app = _ToastHost()
    async with app.run_test(size=(120, 40)) as pilot:
        app.theme_manager.apply(theme)
        await pilot.pause()

        for toast in _toasts(app):
            background = toast.styles.background
            body = toast.styles.color
            body_contrast = _contrast(body, background)
            assert body_contrast >= MIN_CONTRAST, (
                f"{theme} {sorted(toast.classes)}: toast 正文对比度只有 "
                f"{body_contrast:.2f}:1（{body.hex} on {background.hex}）"
                f"—— 用户报的「toast 看不清文字」就是这条失守"
            )

            title = toast.get_component_styles("toast--title").color
            title_contrast = _contrast(title, background)
            assert title_contrast >= MIN_CONTRAST, (
                f"{theme} {sorted(toast.classes)}: toast 标题对比度只有 "
                f"{title_contrast:.2f}:1（{title.hex} on {background.hex}）"
            )


@pytest.mark.parametrize("theme", THEMES)
async def test_toast_background_is_theme_surface(theme: str):
    """底色必须取主题的 ``surface``（与 ``foreground`` 成对），不能用灰阶常量。"""
    app = _ToastHost()
    async with app.run_test(size=(120, 40)) as pilot:
        app.theme_manager.apply(theme)
        await pilot.pause()

        expected = app.current_theme.to_color_system().generate()["surface"]
        for toast in _toasts(app):
            assert toast.styles.background == Color.parse(str(expected)), (
                f"{theme}: toast 底色应为 $surface（{expected}），"
                f"实际 {toast.styles.background.hex}"
            )
            assert toast.styles.color == Color.parse(str(app.current_theme.foreground)), (
                f"{theme}: toast 文字色应为 $foreground，实际 {toast.styles.color.hex}"
            )
