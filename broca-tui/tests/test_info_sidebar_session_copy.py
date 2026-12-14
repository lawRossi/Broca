"""右栏 Session Info：缩进契约 + Session ID 复制功能。

两条独立判据（都来自用户反馈「session id / workspace 缩进太多、session ID 要能复制」）：

1. **缩进**：``Session ID:`` / ``Workspace:`` 的标签文本与分区标题（``Session Info``）
   落在同一列——距面板边框 2 字符；值相对标签文本再缩进 2 字符且左对齐
   （原来是「标签缩 4 格 + 值右对齐」，长 ID 会飘到边框上，看不出属于哪个标签）。
2. **复制**：点 📋 把**完整**（未截断的）Session ID 写进剪贴板，按钮短暂变 ✓；
   没有会话时不污染剪贴板。

为什么断言「列坐标」而不是快照：右栏宽度随终端变化（20% 宽 + min-width），
唯一稳定的契约是**同一分区内标签的相对列**，这也正是用户看到的「缩进」。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from textual.widgets import Button, Label

from broca_tui.core import clipboard as clipboard_module
from broca_tui.screens.chat import ChatScreen
from broca_tui.widgets.layout.info_sidebar import InfoSidebar
from tests._themed_app import ThemedApp

CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")

#: 长到一定会被 UI 截断（> 20 字符），用来验证「复制的是完整值，不是省略后的」
LONG_SESSION_ID = "sess-0123456789abcdef0123456789abcdef"
WORKSPACE = "/tmp/ws-alpha"


class InfoSidebarApp(ThemedApp):
    CSS_PATH = CSS_PATH

    def __init__(self, session_id: str = "sess-alpha"):
        super().__init__()
        self._session_id = session_id

    def compose(self):
        yield InfoSidebar(session_id=self._session_id, id="info-sidebar")


async def _settle(pilot, times: int = 6) -> None:
    for _ in range(times):
        await pilot.pause()


def _text(widget) -> str:
    rendered = widget.render()
    plain = getattr(rendered, "plain", None)
    return plain if isinstance(plain, str) else str(rendered)


def _glyph_column(label: Label) -> int:
    """标签**文本**所在的绝对列（区域左边界 + Label 自身左内边距）。"""
    return label.region.x + label.styles.padding.left


@pytest.fixture
def native_copy_calls(monkeypatch):
    """拦截原生命令拷贝：既不让测试真的清空开发机剪贴板，又能断言被调用过。"""
    calls: list[str] = []

    def _fake_native_copy(text: str) -> bool:
        calls.append(text)
        return True

    monkeypatch.setattr(clipboard_module, "_native_copy", _fake_native_copy)
    return calls


# ---------------------------------------------------------------------------
# AC1：缩进
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_session_info_labels_align_with_section_title(offline_backend):
    """Session ID / Workspace 标签与分区标题同列，且距面板边框恰好 2 字符。"""
    app = InfoSidebarApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        sidebar = app.query_one("#info-sidebar", InfoSidebar)
        sidebar.set_session(LONG_SESSION_ID, workspace=WORKSPACE)
        await _settle(pilot)

        section = sidebar.query_one(".info-section")
        title = section.query_one(".section-title")
        title_column = _glyph_column(title)
        # 缩进按「边框与文字之间有几个空格」计：面板边框占 1 列，其后再空 2 列。
        blank_columns = title_column - section.region.x - 1
        assert blank_columns == 2, (
            f"分区标题缩进应为 2 字符，实际 {blank_columns}（原来是 3）"
        )

        for selector, text in (
            ("#info-session-id", "Session ID:"),
            ("#info-workspace", "Workspace:"),
        ):
            # 值 Label 的父块 → 块内第一行的标签
            block = sidebar.query_one(selector).parent
            label = block.query_one(".info-label")
            assert _text(label) == text
            assert _glyph_column(label) == title_column, (
                f"{text} 标签缩进与分区标题不一致："
                f"{_glyph_column(label)} != {title_column}（原来多缩了 1 格）"
            )


@pytest.mark.asyncio
async def test_block_values_indent_two_chars_under_label(offline_backend):
    """值左对齐，并相对标签文本缩进 2 字符。"""
    app = InfoSidebarApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        sidebar = app.query_one("#info-sidebar", InfoSidebar)
        sidebar.set_session(LONG_SESSION_ID, workspace=WORKSPACE)
        await _settle(pilot)

        for value_selector in ("#info-session-id", "#info-workspace"):
            value = sidebar.query_one(value_selector, Label)
            label = value.parent.query_one(".info-label")
            assert value.styles.text_align == "left", "值应左对齐（右对齐会让长 ID 飘到边框上）"
            assert _glyph_column(value) - _glyph_column(label) == 2, (
                f"{value_selector} 的值相对标签应缩进 2 字符"
            )


# ---------------------------------------------------------------------------
# AC2：Session ID 复制
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_click_copy_button_copies_full_session_id(offline_backend, native_copy_calls):
    """点 📋 → 剪贴板拿到完整（未截断）Session ID，按钮短暂变成 ✓。"""
    app = InfoSidebarApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        sidebar = app.query_one("#info-sidebar", InfoSidebar)
        sidebar.set_session(LONG_SESSION_ID, workspace=WORKSPACE)
        await _settle(pilot)

        # 界面上是截断的，剪贴板里必须是完整的
        shown = _text(sidebar.query_one("#info-session-id", Label))
        assert shown != LONG_SESSION_ID and shown.endswith("..."), shown

        button = sidebar.query_one(f"#{InfoSidebar.COPY_SESSION_ID_BTN}", Button)
        assert str(button.label) == InfoSidebar.COPY_ICON

        await pilot.click(f"#{InfoSidebar.COPY_SESSION_ID_BTN}")
        await _settle(pilot, 3)

        assert app.clipboard == LONG_SESSION_ID, "剪贴板应当是完整 Session ID"
        assert native_copy_calls == [LONG_SESSION_ID], "没有走系统剪贴板命令"
        assert str(button.label) == InfoSidebar.COPIED_ICON, "复制后应短暂显示 ✓"


@pytest.mark.asyncio
async def test_copy_icon_restores_after_feedback(offline_backend, native_copy_calls):
    """✓ 反馈会在 1.2s 后自动回落到 📋（不会永久变成对勾）。"""
    app = InfoSidebarApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        sidebar = app.query_one("#info-sidebar", InfoSidebar)
        sidebar.set_session("sess-alpha", workspace=WORKSPACE)
        await _settle(pilot)

        button = sidebar.query_one(f"#{InfoSidebar.COPY_SESSION_ID_BTN}", Button)
        await pilot.click(f"#{InfoSidebar.COPY_SESSION_ID_BTN}")
        await _settle(pilot, 3)
        assert str(button.label) == InfoSidebar.COPIED_ICON

        # 直接推进反馈定时器对应的睡眠，而不是等真实的 1.2s
        sidebar._restore_copy_icon(button)
        await _settle(pilot, 2)
        assert str(button.label) == InfoSidebar.COPY_ICON


@pytest.mark.asyncio
async def test_copy_without_session_does_not_touch_clipboard(
    offline_backend, native_copy_calls
):
    """空态侧栏（无会话）点复制：不动剪贴板，只提示一句。"""
    app = InfoSidebarApp(session_id="")
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        sidebar = app.query_one("#info-sidebar", InfoSidebar)
        assert sidebar._session_id == "", "本用例前提：空态侧栏"

        await pilot.click(f"#{InfoSidebar.COPY_SESSION_ID_BTN}")
        await _settle(pilot, 3)

        assert app.clipboard == "", "没有会话时不应写剪贴板"
        assert native_copy_calls == []


# ---------------------------------------------------------------------------
# AC3：最窄档位不被裁掉（回归：📋 曾经溢出面板边界 → Textual 直接裁掉 → 按钮"消失"）
# ---------------------------------------------------------------------------


class ChatApp(ThemedApp):
    """把 ``ChatScreen`` 压栈的最小宿主（右栏宽度由三栏布局决定，28 / 24 列）。"""

    CSS_PATH = CSS_PATH

    def compose(self):
        return iter(())

    def on_mount(self) -> None:
        self.push_screen(ChatScreen(session_id=LONG_SESSION_ID))


@pytest.mark.asyncio
async def test_copy_button_stays_inside_panel_at_minimum_sidebar_width(offline_backend):
    """120 列（wide 档下限 → 右栏只有 24 列）时 📋 仍在面板内、可点、能复制。

    这条用例守的是一个**具体翻车点**：`.info-block` 的左右内边距 + 全局 Button 的
    3 行高/2 列内边距叠加后，标签行比可用宽度宽 1~4 列，Textual 会把溢出的按钮
    整个裁掉——界面上"没有复制按钮"，但代码里按钮明明存在（假绿）。
    """
    app = ChatApp()
    async with app.run_test(size=(120, 34)) as pilot:
        await _settle(pilot, 8)
        sidebar = app.screen.query_one("#info-sidebar", InfoSidebar)
        assert sidebar.display is True and sidebar.region.width > 0, "wide 档右栏应可见"

        label = sidebar.query_one("#info-session-id").parent.query_one(".info-label")
        assert label.region.height == 1, "最窄侧栏里标签也不能折行"
        assert _text(label) == "Session ID:"

        button = sidebar.query_one(f"#{InfoSidebar.COPY_SESSION_ID_BTN}", Button)
        assert button.region.width > 0, "复制按钮被压成了 0 宽"
        # 关键：Textual 按**父容器**裁剪渲染。按钮只要越出父行（label 行）的右边界，
        # 就会被整块裁掉 —— 组件还在、盘面看不见。
        head = button.parent
        assert head.region.contains_region(button.region), (
            f"复制按钮溢出标签行（{button.region} 不在 {head.region} 内）——会被裁掉"
        )
        assert sidebar.region.contains_region(button.region), (
            f"复制按钮必须完整落在右栏内（{button.region} vs {sidebar.region}）"
        )
