"""ChatHeader Widget —— chat 页顶栏，与 Web ``ChatWorkspace`` 的 header **三格**同构。

::

    ┌───────────────────────────┬──────────────────┬───────────────────────────┐
    │ .header-left              │ .header-center   │ .header-right             │
    │ ☰ 会话入口 · Broca · ⚙️ 设置│ 简洁 / 明细      │ #header-actions · 🔄 刷新 │
    └───────────────────────────┴──────────────────┴───────────────────────────┘

三格的落点与 Web 顶栏逐项对齐（``packages/features/src/screens/ChatWorkspace.vue``）：

* 左格 = ☰（会话管理）+ 品牌 + ⚙️（设置），**顺序与图标同 Web**（Web 是
  ``collapse / logo / icon-button`` 三件套）；
* 中格 = 简洁 / 明细按钮；
* 右格 = 扩展 ``header-actions`` 槽 + 宿主工具入口（🔄 刷新，落在最右侧）。
  Web 端同样把「宿主专属入口」放在扩展槽之后（VS Code 通过 ``header-tools`` 槽注入
  的 🔄），TUI 没有 ``header-tools`` 槽，所以这个宿主入口在这里直接渲染。

**连接状态不显示**：Web 顶栏没有连接状态（连接信息由右侧 info 面板与 agent 状态承载），
TUI 原本的 ``● connected`` 点 + 文字会挤占左格宽度、把设置入口挤出 80 列可视区，
因此一并移除；``connection_status`` reactive 也删掉了（``ChatConnectionMixin`` 不再写它）。

本 widget **只发消息、不做业务**：导航/刷新/设置/切模式由 ChatScreen 的 handler 处理，
这样 header 可以在没有 store、没有后端的情况下单独挂载与断言。
"""

from __future__ import annotations

from typing import Optional

from textual import events
from textual.app import ComposeResult
from textual.containers import Horizontal
from textual.reactive import reactive
from textual.widget import Widget
from textual.widgets import Button, Label

from broca_tui.config import get_preferences
from broca_tui.theme.tokens import LAYOUT_BREAKPOINTS
from broca_tui.widgets.common.events import (
    DisplayModeToggleRequested,
    NavigateToSessions,
    RefreshRequested,
    SettingsRequested,
)
from broca_tui.widgets.common.slots import attach_extension_slot, detach_extension_slot

#: header 中格按钮在两种模式下的文案（显示**当前**模式，对齐 Web 的 `displayMode`）。
DISPLAY_MODE_LABELS: dict[str, str] = {
    "concise": "简洁",
    "detail": "明细",
}


def display_mode_label(mode: str | None) -> str:
    """把显示模式映射成按钮文案；未知值回落「简洁」（默认模式）。"""
    return DISPLAY_MODE_LABELS.get(mode or "", DISPLAY_MODE_LABELS["concise"])


class ChatHeader(Widget):
    """Top navigation bar for the chat screen (three cells, Web-aligned)."""

    #: 会话类别（agent-orchestration 时用于隐藏部分入口）；与显示无关。
    is_agent_orchestration = reactive(False)
    session_category = reactive("normal")
    #: 当前显示模式（``concise`` / ``detail``），驱动中格按钮文案。
    display_mode = reactive("concise")

    BINDINGS = [
        ("ctrl+s", "go_to_sessions", "会话列表"),
    ]

    # 消息定义集中在 widgets/common/events.py（namespace= 保住 on_chat_header_* handler 名）
    NavigateToSessions = NavigateToSessions
    RefreshRequested = RefreshRequested
    SettingsRequested = SettingsRequested
    DisplayModeToggleRequested = DisplayModeToggleRequested

    def __init__(
        self,
        session_id: str = "",
        display_mode: str | None = None,
        **kwargs,
    ):
        """Initialize ChatHeader.

        Args:
            session_id: Current session ID (for navigation)
            display_mode: 初始显示模式；``None`` 时读偏好（``tui.json``），
                读不到就用默认 ``concise``。
        """
        super().__init__(**kwargs)
        self._session_id = session_id
        self._display_mode = display_mode or self._read_display_mode()

    # ------------------------------------------------------------------
    # 显示模式
    # ------------------------------------------------------------------

    @staticmethod
    def _read_display_mode() -> str:
        """从偏好读显示模式（任何异常都回落默认，绝不阻断头部渲染）。"""
        try:
            return get_preferences().display_mode
        except Exception:
            return "concise"

    def on_mount(self) -> None:
        """Initial setup after mount + expose the extension ``header-actions`` slot."""
        self.watch_display_mode(self._display_mode)
        self._apply_compact(self.size.width)
        attach_extension_slot(self, "header-actions", "#header-actions")

    def on_unmount(self) -> None:
        """屏幕退出：摘掉 header-actions 槽的容器登记。"""
        detach_extension_slot(self, "header-actions")

    def on_resize(self, event: events.Resize) -> None:
        """窄屏时进入紧凑形态（断点与三栏布局同一来源）。

        紧凑形态收窄按钮内边距：左格（☰ · Broca · ⚙️）在 80 列终端里必须
        和右侧的 🔄 / 中格的显示模式按钮一起留在可视区内。
        """
        self._apply_compact(event.size.width)

    def _apply_compact(self, columns: int) -> None:
        """列数 < 中档断点时切到紧凑形态。"""
        if columns <= 0:
            return
        self.set_class(columns < LAYOUT_BREAKPOINTS.medium, "compact")

    def watch_display_mode(self, mode: str) -> None:
        """中格按钮文案跟随当前模式（G2：按钮显示**当前**模式）。"""
        self._display_mode = mode
        try:
            button = self.query_one("#btn-display-mode", Button)
        except Exception:
            return
        button.label = display_mode_label(mode)

    def set_display_mode(self, mode: str) -> None:
        """外部（ChatScreen）同步当前显示模式到 header。"""
        self.display_mode = mode

    # ------------------------------------------------------------------

    def compose(self) -> ComposeResult:
        """Create the header layout — 三格（左 / 中 / 右），图标与顺序同 Web。"""
        with Horizontal(classes="chat-header"):
            # ===== 左格：☰ 会话入口 + 品牌 + ⚙️ 设置入口（同 Web 的 brand 区）=====
            with Horizontal(classes="header-left"):
                # 图标按钮用 tooltip 补回被图标替代掉的可读文案（鼠标悬停可见）。
                yield Button(
                    "☰",
                    id="btn-sessions",
                    classes="nav-button icon-button",
                    tooltip="会话列表 (ctrl+s)",
                )
                yield Label("Broca", classes="header-brand")
                # 设置图标与 Web 一样用 **emoji 呈现**（``⚙️`` 带 VS16）：终端里
                # 单字符文本字形（``⚙``）又细又窄，在 3 行高的顶栏里几乎看不见，
                # 而 ``⚙️`` 多数终端按双宽彩色 emoji 渲染，与 ☰ / 🔄 的体量相当。
                yield Button(
                    "⚙️",
                    id="btn-settings",
                    classes="nav-button icon-button",
                    tooltip="设置 (ctrl+,)",
                )

            # ===== 中格：简洁 / 明细（显示模式）=====
            with Horizontal(classes="header-center"):
                yield Button(
                    display_mode_label(self._display_mode),
                    id="btn-display-mode",
                    classes="nav-button display-mode-button",
                )

            # ===== 右格：扩展 `header-actions` 槽 + 宿主工具入口（🔄，最右）=====
            with Horizontal(classes="header-right"):
                with Horizontal(id="header-actions", classes="header-actions"):
                    pass
                yield Button(
                    "🔄",
                    id="btn-refresh",
                    classes="nav-button icon-button",
                    tooltip="刷新（重连并重载）",
                )

    def set_session_id(self, session_id: str) -> None:
        """Set the current session ID.

        Args:
            session_id: Session ID
        """
        self._session_id = session_id

    def set_execution_filter(self, execution_id: Optional[str] = None) -> None:
        """Set execution filter (no-op, no longer displayed in header).

        Args:
            execution_id: Optional execution ID being filtered
        """
        pass

    # ------------------------------------------------------------------
    # 动作
    # ------------------------------------------------------------------

    def action_go_to_sessions(self) -> None:
        """Navigate back to session list."""
        self.post_message(self.NavigateToSessions())

    def action_refresh(self) -> None:
        """Trigger page refresh."""
        self.post_message(self.RefreshRequested())

    def action_open_settings(self) -> None:
        """请求打开设置屏（与 `ctrl+,` 同一个目的地）。"""
        self.post_message(self.SettingsRequested())

    def action_toggle_display_mode(self) -> None:
        """请求切换「简洁 ⇄ 明细」。"""
        self.post_message(self.DisplayModeToggleRequested())

    def on_button_pressed(self, event: Button.Pressed) -> None:
        """Handle button presses.

        Args:
            event: Button pressed event
        """
        button_id = event.button.id
        if button_id == "btn-sessions":
            self.action_go_to_sessions()
        elif button_id == "btn-refresh":
            self.action_refresh()
        elif button_id == "btn-settings":
            self.action_open_settings()
        elif button_id == "btn-display-mode":
            self.action_toggle_display_mode()
