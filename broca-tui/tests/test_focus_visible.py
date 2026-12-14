"""回归：鼠标点击按钮后不得留下「hover 沾粘」式的焦点残影。

## 守的是什么 bug

Textual 只有 ``:focus`` 一个焦点伪类，而**鼠标点击也会给按钮焦点**
（``Screen`` 收到 ``MouseDown`` 就 ``set_focus``）。因此只要某条 ``:focus``
规则画得跟 ``:hover`` 一样（``.nav-button`` 曾经就是：两者都是
``background: #0369a1``），点击之后那块高亮就永久留在按钮上，鼠标移开也不消失
——这就是用户报的「TUI 按钮点击后基本都有 hover 沾粘」。

修法见 ``broca_tui/widgets/common/focus_origin.py``：用 App 标记类
``-kbd-nav`` 模拟 CSS 的 ``:focus-visible``（键盘输入挂上、指针按下摘掉），
样式侧把「像 hover 的焦点高亮」挂在该标记下；Textual 内置的 focus 反色
（``$button-focus-text-style``）也在 ``theme/app.tcss`` 里按静止态写回。

## 三条判据

1. 鼠标点击 + 鼠标移开之后，按钮**全部可见样式**与「从未交互」一致
   （背景 / 前景 / 字体样式 / tint / 四边边框）；
2. 键盘操作时焦点高亮**仍然存在**——修残影不能把键盘可达性一起修没；
3. 焦点来源标记只由「键盘 / 指针按下」决定，其它输入事件不改变它。
"""

from __future__ import annotations

import pytest
from textual.color import Color
from textual.events import Key, MouseDown, MouseMove, MouseUp, Resize
from textual.widgets import Button

from broca_tui.app import BrocaTUIApp
from broca_tui.screens.chat import ChatScreen
from broca_tui.screens.crew_executions import CrewExecutionsScreen
from broca_tui.screens.session_list import SessionListScreen
from broca_tui.theme import tokens as theme_tokens
from broca_tui.widgets.common.focus_origin import KEYBOARD_FOCUS_CLASS, FocusOrigin

pytestmark = pytest.mark.asyncio

#: ``.nav-button`` 的 hover / 键盘焦点填充色（点击后绝不能留这个颜色）。
NAV_HIGHLIGHT = Color.parse(theme_tokens.default_variable_defaults()["broca-primary-700"])


# ---------------------------------------------------------------------------
# 单元：焦点来源判定
# ---------------------------------------------------------------------------


def _mouse(cls, button: int = 1):
    return cls(
        widget=None,
        x=1,
        y=1,
        delta_x=0,
        delta_y=0,
        button=button,
        shift=False,
        meta=False,
        ctrl=False,
    )


def test_focus_origin_starts_without_keyboard_marker():
    """首帧不算键盘焦点：否则页面还没交互就先画出焦点高亮。"""
    assert FocusOrigin().keyboard is False


def test_focus_origin_tracks_keyboard_and_pointer():
    """键盘输入 → 挂标记；指针按下 → 摘标记。"""
    origin = FocusOrigin()
    assert origin.feed(Key("a", None)) is True
    assert origin.keyboard is True
    assert origin.feed(_mouse(MouseDown)) is False
    assert origin.keyboard is False
    # 同向重复输入不产生「状态变化」，避免每帧都去动 DOM 类
    assert origin.feed(_mouse(MouseDown)) is None


def test_focus_origin_ignores_non_commit_events():
    """移动 / 抬起 / 尺寸变化不改变焦点来源（只认「第一次」的输入事件）。"""
    origin = FocusOrigin()
    for event in (_mouse(MouseMove, button=0), _mouse(MouseUp), Resize(80, 24)):
        assert origin.feed(event) is None
    assert origin.keyboard is False


def test_focus_origin_ignores_forwarded_events():
    """控件冒泡回来的同一事件已经带 forwarded 标记，不应重复记账。"""
    origin = FocusOrigin()
    event = Key("tab", None)
    event._forwarded = True
    assert origin.feed(event) is None


# ---------------------------------------------------------------------------
# 集成：真的点一下，再看按钮画成什么样
# ---------------------------------------------------------------------------


def _visual(widget) -> tuple:
    """按钮的全部可见样式；任一属性变化都会让断言变红。"""
    styles = widget.styles
    return (
        styles.background,
        styles.color,
        styles.text_style,
        styles.background_tint,
        styles.border_top,
        styles.border_bottom,
        styles.border_left,
        styles.border_right,
    )


async def _settle(pilot, predicate=None, attempts=60):
    for _ in range(attempts):
        if predicate is None or predicate():
            break
        await pilot.pause(0.05)
    await pilot.pause(0.2)
    await pilot.pause(0.2)


async def _real_click(app, pilot, target: Button) -> None:
    """像真终端那样点一下：事件走 ``App.on_event``，而不是 Pilot 的旁路。

    ``Pilot.click()`` 的文档明说「bypasses the normal event processing in
    ``App.on_event``」——而焦点门禁正是在 ``App.on_event`` 里维护的，
    所以回归用例必须走真实路径，否则永远测不到门禁有没有被摘掉。
    """
    region = target.region
    x = region.x + region.width // 2
    y = region.y + region.height // 2
    for event_cls in (MouseDown, MouseUp):
        app.post_message(
            event_cls(
                widget=target,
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
        await pilot.pause(0.1)
    await _settle(pilot)


async def _park_mouse(pilot, app) -> None:
    """把鼠标挪到屏幕右下角（那里没有按钮），模拟「鼠标移开」。"""
    await pilot.hover(app.screen, offset=(app.size.width - 2, app.size.height - 2))
    await _settle(pilot)


async def _assert_no_residue(app, pilot, target: Button) -> None:
    """点一下 target，再把鼠标移开，断言它回到静止态。"""
    label = target.id or ".".join(sorted(target.classes))
    before_hover = _visual(target)

    await pilot.hover(target)
    await _settle(pilot)
    assert _visual(target) != before_hover, f"{label}: 悬停没有任何视觉反馈，用例失去意义"

    await _real_click(app, pilot, target)
    if not target.is_attached:
        return  # 点击导致换屏，原按钮已不在 DOM：没有残影可言
    await _park_mouse(pilot, app)

    assert target.has_focus, f"{label}: 点击应给按钮焦点（本用例的前提）"
    assert "hover" not in target.pseudo_classes, f"{label}: 鼠标已移开但仍是 hover 态"
    assert _visual(target) == before_hover, (
        f"{label}: 点击后留下了焦点残影（hover 沾粘）\n"
        f"  静止态 = {before_hover}\n"
        f"  点击后 = {_visual(target)}"
    )


async def test_chat_header_buttons_leave_no_focus_residue(offline_backend):
    """聊天页头部四个按钮（☰ ⚙ 简洁 🔄）：点击 + 移开鼠标后必须回到静止态。"""
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        await _settle(
            pilot,
            lambda: isinstance(app.screen, ChatScreen)
            and len(app.screen.query("#turn-area")) > 0,
        )
        for selector in (
            "#btn-display-mode",
            "#btn-refresh",
            "#btn-settings",
            "#btn-sessions",
        ):
            await _assert_no_residue(app, pilot, app.screen.query_one(selector, Button))
            if not isinstance(app.screen, ChatScreen):
                return  # ☰ 会切到会话列表，后面几个按钮就不在当前屏了


async def test_session_list_buttons_leave_no_focus_residue(offline_backend):
    """会话列表页：普通按钮 / 图标按钮 / 删除按钮都不能留残影。"""
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        await _settle(pilot, lambda: isinstance(app.screen, ChatScreen))
        app.push_screen(SessionListScreen())

        async def ready():
            await _settle(
                pilot,
                lambda: isinstance(app.screen, SessionListScreen)
                and len(app.screen.query(".session-card")) > 0,
            )

        await ready()
        for selector in (
            ".icon-button",  # 🎛️ 过滤
            ".del-session-btn",
            ".refresh-btn-header",
            ".create-btn",
        ):
            found = app.screen.query(selector)
            if not found:
                continue
            await _assert_no_residue(app, pilot, found.first(Button))
            await ready()


async def test_crew_tab_click_leaves_no_focus_residue(offline_backend):
    """crew 页签（静止态是 ``text-style: none`` + 下划线）：点完不能变粗体块。"""
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        await _settle(pilot, lambda: isinstance(app.screen, ChatScreen))
        app.push_screen(CrewExecutionsScreen(session_id="sess-alpha"))

        async def ready():
            await _settle(
                pilot,
                lambda: isinstance(app.screen, CrewExecutionsScreen)
                and len([t for t in app.screen.query(".crew-tab") if t.display]) > 0,
            )

        await ready()
        tabs = [t for t in app.screen.query(".crew-tab") if t.display]
        assert tabs, "crew 页签没渲染出来"
        await _assert_no_residue(app, pilot, tabs[0])


async def test_keyboard_focus_keeps_highlight(offline_backend):
    """键盘焦点仍然要看得见（不能为了消残影把键盘可达性一起修没）。"""
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        await _settle(
            pilot,
            lambda: isinstance(app.screen, ChatScreen)
            and len(app.screen.query("#turn-area")) > 0,
        )
        target = app.screen.query_one("#btn-display-mode", Button)
        assert target.styles.background != NAV_HIGHLIGHT

        # 一次键盘输入 → 打开键盘门禁；随后把焦点给它（等价于 Tab 走过去）
        await pilot.press("tab")
        await pilot.pause(0.2)
        assert app.has_class(KEYBOARD_FOCUS_CLASS), "键盘输入没有打开焦点门禁"
        target.focus()
        await _settle(pilot)

        assert target.styles.background == NAV_HIGHLIGHT, "键盘焦点的高亮丢了"


async def test_pointer_click_closes_keyboard_gate(offline_backend):
    """点一下就把门禁摘掉：之后的焦点（哪怕是同一个按钮）都不该再画键盘高亮。"""
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        await _settle(
            pilot,
            lambda: isinstance(app.screen, ChatScreen)
            and len(app.screen.query("#turn-area")) > 0,
        )
        await pilot.press("tab")
        await pilot.pause(0.2)
        assert app.has_class(KEYBOARD_FOCUS_CLASS)

        target = app.screen.query_one("#btn-refresh", Button)
        await _real_click(app, pilot, target)

        assert not app.has_class(KEYBOARD_FOCUS_CLASS), "指针点击后焦点门禁应该摘掉"
        assert target.styles.background != NAV_HIGHLIGHT, "点击后按钮不该带键盘焦点高亮"


async def test_keyboard_focus_class_name_is_a_css_contract():
    """标记类名写死在 app.tcss 的 `App.-kbd-nav` 里，改名必须同步改样式。"""
    assert KEYBOARD_FOCUS_CLASS == "-kbd-nav"
