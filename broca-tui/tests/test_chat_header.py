"""chat 页顶栏的**三格结构**与 widget 契约回归（计划 Task 2.1 / G1 / F4）。

两条独立的东西：

1. **三格**：左（☰ 会话入口 · 品牌 · ⚙️ 设置入口）/ 中（简洁 · 明细）/
   右（扩展 ``header-actions`` 槽 · 🔄 宿主刷新入口）。三格的**顺序、图标与
   「宿主入口放最右」**都对齐 Web ``ChatWorkspace`` 顶栏；连接状态不显示
   （Web 顶栏同样没有，之前那个 ``● connected`` 会把设置入口挤出 80 列可视区）。
2. **契约**：header/布局重写最容易顺手改掉 `#chat-input` / `#message-list` /
   `#info-sidebar` 这类 id，让 30+ 条既有交互用例集体变红而不知原因。这里把契约
   id 集合**显式枚举**一次，改 id 时立刻在这里红，而不是散落用例里随机红。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from textual.app import ComposeResult
from textual.widgets import Button

from broca_tui.screens.chat import ChatScreen
from broca_tui.widgets.common.events import (
    DisplayModeToggleRequested,
    NavigateToSessions,
    RefreshRequested,
    SettingsRequested,
)
from broca_tui.widgets.layout.chat_header import ChatHeader, display_mode_label
from tests._themed_app import ThemedApp

CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")


class HeaderApp(ThemedApp):
    """只挂 header 的宿主（不建 store、不连后端）。"""

    CSS_PATH = CSS_PATH

    def __init__(self, display_mode: str | None = None):
        super().__init__()
        self._display_mode = display_mode

    def compose(self) -> ComposeResult:
        yield ChatHeader(session_id="sess-alpha", display_mode=self._display_mode)


class ChatPageApp(ThemedApp):
    """挂整个 chat 页的宿主（契约 id 枚举用）。"""

    CSS_PATH = CSS_PATH

    def compose(self) -> ComposeResult:
        return iter(())

    def on_mount(self) -> None:
        self.push_screen(ChatScreen(session_id="sess-alpha"))


async def _settle(pilot, times: int = 4) -> None:
    for _ in range(times):
        await pilot.pause()


def _label_text(widget) -> str:
    """取 Label/Static 的纯文本。

    Textual 8 里 ``Label.render()`` 返回 rich ``Content`` 而不是 ``str``（``.renderable``
    在 ``Label`` 上不存在），因此统一走 ``.plain``。
    """
    rendered = widget.render()
    plain = getattr(rendered, "plain", None)
    return plain if isinstance(plain, str) else str(rendered)


# ---------------------------------------------------------------------------
# AC4：三格内容与位置同 Web
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_header_three_cells_match_web():
    """左/中/右三格齐备，内容与横向顺序都同 Web。"""
    app = HeaderApp()
    async with app.run_test(size=(140, 20)) as pilot:
        await _settle(pilot)
        header = app.query_one(ChatHeader)

        left = header.query_one(".header-left")
        center = header.query_one(".header-center")
        right = header.query_one(".header-right")
        # 横向顺序 left → center → right
        assert left.region.x < center.region.x < right.region.x

        # 左格：☰ 会话入口 + 品牌 + ⚙️ 设置入口（顺序同 Web 的 brand 区）
        brand = header.query_one(".header-brand")
        sessions = header.query_one("#btn-sessions", Button)
        settings = header.query_one("#btn-settings", Button)
        assert _label_text(brand) == "Broca"
        assert sessions.parent is left and settings.parent is left
        assert sessions.region.x < brand.region.x < settings.region.x
        assert sessions.region.width > 0 and settings.region.width > 0
        # 图标同 Web：☰（会话管理）/ ⚙️（设置，emoji 呈现）
        assert sessions.label.plain == "☰"
        assert settings.label.plain == "⚙️"
        # 图标替代了「← 会话列表」这样的文字标签，可读文案必须落在 tooltip 上
        assert sessions.tooltip
        assert settings.tooltip

        # 中格：简洁 / 明细按钮
        mode_button = header.query_one("#btn-display-mode", Button)
        assert mode_button.parent is center
        assert mode_button.label.plain == "简洁"

        # 右格：扩展 header-actions 槽（空占位，不含任何内建统计）+ 🔄 宿主入口在最右
        actions = header.query_one("#header-actions")
        assert actions.parent is right
        assert len(list(actions.children)) == 0
        refresh = header.query_one("#btn-refresh", Button)
        assert refresh.parent is right
        assert refresh.label.plain == "🔄"
        assert refresh.tooltip
        # 宿主入口排在扩展槽之后（同 Web 的 header-tools 落点）
        right_children = list(right.children)
        assert right_children.index(actions) < right_children.index(refresh)


@pytest.mark.asyncio
async def test_nav_icons_are_emoji_and_bold():
    """Broca 两侧的图标要「大」：设置用 emoji 呈现（``⚙️``）+ 图标按钮加粗 + 加宽留白。

    回归过的真实问题：``⚙``（U+2699，无 VS16）多数终端按**文本**字形渲染，又细又窄，
    在 3 行高的顶栏里挨着 bold 的 Broca 几乎看不见；Web 顶栏用的正是 ``⚙️``。
    终端里没法放大字号，能做的只有：换成双宽彩色 emoji 呈现、加粗、把按钮从
    「图标贴边」撑到「图标 + 左右各 2 列留白」。
    """
    app = HeaderApp()
    async with app.run_test(size=(140, 20)) as pilot:
        await _settle(pilot)
        header = app.query_one(ChatHeader)
        sessions = header.query_one("#btn-sessions", Button)
        settings = header.query_one("#btn-settings", Button)
        brand = header.query_one(".header-brand")

        # 1. 设置图标与 Web 一致，带 VS16（emoji 呈现 = 双宽彩色字形）
        assert settings.label.plain == "⚙️"
        assert settings.label.plain != "⚙", "丢了 VS16 就退回窄文本字形"
        # 2. 字形加粗（顶栏只有 3 行高，靠字重撑体量）
        for button in (sessions, settings):
            assert button.styles.text_style.bold, f"{button.id} 图标没有加粗"
        # 3. 两个图标按钮等宽（region 才是含内边距的外框宽度），
        #    且明显宽于「一个字形 + 1 列内边距」的老形态（那时是 6 列）
        assert sessions.region.width == settings.region.width
        assert sessions.region.width >= 8, (
            f"图标按钮只有 {sessions.region.width} 列，图标会贴边显得小"
        )
        # 4. 图标确实在 Broca 两侧
        assert sessions.region.right <= brand.region.x
        assert brand.region.right <= settings.region.x


@pytest.mark.asyncio
async def test_header_shows_no_connection_status():
    """顶栏不渲染任何连接状态（对齐 Web；连接信息归 agent 状态与右侧面板）。

    回归过的真实问题：``● connecting...`` 挤占左格宽度，80 列终端里把设置入口
    挤出可视区；同时连接状态在 Web 顶栏根本不存在，属于两端口径不一致。
    """
    app = HeaderApp()
    async with app.run_test(size=(140, 20)) as pilot:
        await _settle(pilot)
        header = app.query_one(ChatHeader)
        assert not header.query("#status-dot")
        assert not header.query("#status-text")
        assert not header.query(".status-dot")
        assert not header.query(".status-text")
        # reactive 也一并移除：没有任何 UI 消费它，留着只会再次被「顺手渲染出来」
        assert not hasattr(header, "connection_status")


@pytest.mark.asyncio
async def test_all_header_entries_stay_visible_at_80_cols():
    """80 列（窄档）时四个入口都仍在可视区内。

    回归过的真实问题：左格 1fr 只有 ~32 列，而
    「品牌 + 状态文字 + ← 会话列表 + 刷新 + 设置」的内禀宽度更大 →
    设置入口被裁到屏幕外，用户以为没有设置按钮（G8 的入口就断了）。
    现在左格只剩 ☰ · Broca · ⚙️，宽度压力更小，但仍然要守住这条线。
    """
    app = HeaderApp()
    async with app.run_test(size=(80, 20)) as pilot:
        await _settle(pilot)
        header = app.query_one(ChatHeader)
        assert "compact" in header.classes

        screen_width = app.size.width
        for selector in ("#btn-sessions", "#btn-refresh", "#btn-settings", "#btn-display-mode"):
            button = header.query_one(selector, Button)
            assert button.region.width > 0, f"{selector} 被压成 0 宽"
            assert button.region.right <= screen_width, f"{selector} 被裁到屏幕外"


@pytest.mark.asyncio
async def test_display_mode_button_label_follows_mode():
    """中格按钮文案显示**当前**模式（默认简洁，可被外部同步）。"""
    app = HeaderApp()
    async with app.run_test(size=(140, 20)) as pilot:
        await _settle(pilot)
        header = app.query_one(ChatHeader)

        header.set_display_mode("detail")
        await _settle(pilot, 2)
        assert header.query_one("#btn-display-mode", Button).label.plain == "明细"

        header.set_display_mode("concise")
        await _settle(pilot, 2)
        assert header.query_one("#btn-display-mode", Button).label.plain == "简洁"

        # 未知/空值回落默认文案，不出现空标签
        assert display_mode_label(None) == "简洁"
        assert display_mode_label("bogus") == "简洁"


@pytest.mark.asyncio
async def test_header_buttons_post_the_right_messages():
    """四个入口各自发出对应消息（导航 / 刷新 / 设置 / 切模式）。"""
    app = HeaderApp()
    seen: list[type] = []

    async with app.run_test(size=(140, 20)) as pilot:
        await _settle(pilot)
        header = app.query_one(ChatHeader)

        # 用 monkeypatch 拦 post_message，断言「点了按钮 → 发了哪条消息」
        original = header.post_message

        def _record(message):
            seen.append(type(message))
            return original(message)

        header.post_message = _record  # type: ignore[method-assign]
        for button_id in ("btn-sessions", "btn-refresh", "btn-settings", "btn-display-mode"):
            await pilot.click(f"#{button_id}")
            await _settle(pilot, 1)

    assert NavigateToSessions in seen
    assert RefreshRequested in seen
    assert SettingsRequested in seen
    assert DisplayModeToggleRequested in seen


# ---------------------------------------------------------------------------
# AC5：既有 chat 页 widget 契约未被破坏
# ---------------------------------------------------------------------------

#: chat 页对外契约（id/class）。既有 30+ 条用例靠它们定位 widget，
#: 任何一条消失都意味着「重构期失去回归基线」（F4）。
CHAT_PAGE_CONTRACT_IDS = (
    "#chat-header",
    "#chat-content",
    "#agent-sidebar",
    "#message-list",
    "#info-sidebar",
    "#chat-input",
    "#turn-scroll",
    "#turn-area",
    "#loading-indicator",
    "#redo-container",
    "#btn-redo",
    "#btn-sessions",
    "#btn-refresh",
    "#btn-settings",
    "#btn-display-mode",
    "#header-actions",
)

CHAT_PAGE_CONTRACT_CLASSES = (
    ".chat-screen",
    ".chat-content",
    ".main-content",
    ".sidebar",
    ".sidebar-right",
    ".message-scroll",
)


@pytest.mark.asyncio
async def test_widget_contract_ids_preserved(offline_backend):
    """chat 页的契约 id/class 一个都不能少（重写 header/布局时的防漂移闸门）。"""
    app = ChatPageApp()
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot)
        screen = app.screen
        assert isinstance(screen, ChatScreen)

        missing_ids = [selector for selector in CHAT_PAGE_CONTRACT_IDS if not screen.query(selector)]
        assert not missing_ids, f"这些契约 id 消失了：{missing_ids}"

        missing_classes = [
            selector for selector in CHAT_PAGE_CONTRACT_CLASSES if not screen.query(selector)
        ]
        assert not missing_classes, f"这些契约 class 消失了：{missing_classes}"

        # header 契约必须在 #chat-header 之内（不能飘到别的容器里）
        header = screen.query_one("#chat-header")
        for selector in ("#btn-sessions", "#btn-refresh", "#btn-settings", "#btn-display-mode"):
            assert screen.query_one(selector) in header.query("*"), (
                f"{selector} 不再属于 #chat-header"
            )
