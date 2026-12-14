"""设置屏「客户端」分区：主题三态 + 显示模式。

分区顺序对齐 Web（``panels.ts``：general → llm → toolPermission → mcp → **client** →
extensions），文案对齐 Web 设置页「客户端」tab。

两条硬约束：

* **不做第二份状态判断**：主题三态读 :class:`ThemeRuntime`，显示模式读
  ``~/.broca/configs/tui.json``（:func:`broca_tui.config.get_preferences`），切换走
  与 header 按钮**同一条路径**（``ChatScreen.set_display_mode``）。设置屏自己拼一份
  「现在是什么模式」就说明分层漏了（G7 / F7、G2）。
* **不假设鼠标**：全部是 RadioSet/RadioButton，键盘可达（↑↓ 选择、Enter 生效）。
"""

from __future__ import annotations

from textual import on
from textual.app import ComposeResult
from textual.containers import Vertical
from textual.widgets import Label, RadioButton, RadioSet, Static

from broca_tui.config import get_preferences, update_preferences
from broca_tui.core.preferences import DISPLAY_MODE_CONCISE, DISPLAY_MODE_DETAIL
from broca_tui.screens.settings import (
    THEME_MODE_CHOICES,
    SettingsPanel,
    SettingsScreen,
    register_panel,
)

__all__ = ["ClientPanel", "DISPLAY_MODE_CHOICES", "register"]

#: 显示模式（与 Web ``broca_display_mode`` 同取值域）。
DISPLAY_MODE_CHOICES: tuple[tuple[str, str], ...] = (
    (DISPLAY_MODE_CONCISE, "简洁（轮次摘要）"),
    (DISPLAY_MODE_DETAIL, "明细（完整消息）"),
)

#: 两种显示模式的差别（与 Web ``ClientConfigPanel.vue`` 的 hint 同一句话）。
DISPLAY_MODE_HINT = "明细显示每一步，简洁只显示轮次摘要"

_THEME_MODE_BUTTON_PREFIX = "theme-mode-"
_DISPLAY_MODE_BUTTON_PREFIX = "display-mode-"


class ClientPanel(Vertical):
    """「客户端」分区内容。"""

    def compose(self) -> ComposeResult:
        runtime = self._runtime
        theme_mode = runtime.preferences.theme_mode if runtime is not None else "follow"
        display_mode = get_preferences().display_mode

        yield Label("客户端", classes="settings-section-title")
        yield Static(
            "主题与显示模式保存在本机偏好里（~/.broca/configs/tui.json），"
            "与服务端 configs.json 无关，切换即时生效。",
            classes="settings-section-hint",
        )

        # 「外观」区块：对齐 Web ClientConfigPanel 的 section 分组（主题 + 显示模式同属外观）
        yield Label("外观", classes="settings-block-title")
        yield Label("主题", classes="settings-field-title")
        yield RadioSet(
            *(
                RadioButton(
                    label,
                    value=(mode == theme_mode),
                    id=f"{_THEME_MODE_BUTTON_PREFIX}{mode}",
                )
                for mode, label in THEME_MODE_CHOICES
            ),
            id="theme-mode-set",
        )
        yield Static(
            "切换即时生效，无需保存（保存在本机 tui.json）",
            id="theme-save-hint",
            classes="settings-hint",
        )
        yield Static("", id="theme-mode-hint", classes="settings-hint")
        yield Static("", id="theme-detect-hint", classes="settings-hint")
        yield Static("", id="theme-follow-hint", classes="settings-hint")

        yield Label("显示模式", classes="settings-field-title")
        yield RadioSet(
            *(
                RadioButton(
                    label,
                    value=(mode == display_mode),
                    id=f"{_DISPLAY_MODE_BUTTON_PREFIX}{mode}",
                )
                for mode, label in DISPLAY_MODE_CHOICES
            ),
            id="display-mode-set",
        )
        yield Static("", id="display-mode-hint", classes="settings-hint")

    # -- 状态 -------------------------------------------------------------

    @property
    def _runtime(self):
        """主题运行时（宿主未接入时 ``None``）。"""
        return getattr(self.app, "theme_runtime", None)

    def on_mount(self) -> None:
        self.refresh_state()

    def refresh_state(self) -> None:
        """把运行时/偏好状态渲染成提示文案（唯一渲染入口）。"""
        runtime = self._runtime
        if runtime is None:
            self._set_text("theme-mode-hint", "未接入主题运行时，无法切换主题")
            self._set_text("theme-detect-hint", "")
            self._set_text("theme-follow-hint", "")
        else:
            state = runtime.state()
            self._set_text("theme-mode-hint", SettingsScreen.mode_hint(state))
            self._set_text("theme-detect-hint", SettingsScreen.detect_hint(state))
            self._set_text("theme-follow-hint", SettingsScreen.follow_hint(state))
        self._set_text("display-mode-hint", self.display_mode_hint(get_preferences().display_mode))

    @staticmethod
    def display_mode_hint(mode: str) -> str:
        """显示模式提示：先说 Web 那句「两种模式差别」，再说「切了不丢数据」。"""
        if mode == DISPLAY_MODE_DETAIL:
            return (
                f"{DISPLAY_MODE_HINT} · 当前生效：明细模式（完整消息，走 /messages）"
                " · 与 header「明细」按钮同一份偏好，切换不丢流式内容"
            )
        return (
            f"{DISPLAY_MODE_HINT} · 当前生效：简洁模式（轮次摘要，走 /turns）"
            " · 与 header「简洁」按钮同一份偏好，切换不丢流式内容"
        )

    # -- 交互 -------------------------------------------------------------

    @on(RadioSet.Changed, "#theme-mode-set")
    def _theme_mode_changed(self, event: RadioSet.Changed) -> None:
        runtime = self._runtime
        if runtime is None:
            return
        button_id = event.pressed.id or ""
        if not button_id.startswith(_THEME_MODE_BUTTON_PREFIX):
            return
        runtime.select_mode(button_id[len(_THEME_MODE_BUTTON_PREFIX) :])
        self.refresh_state()

    @on(RadioSet.Changed, "#display-mode-set")
    def _display_mode_changed(self, event: RadioSet.Changed) -> None:
        button_id = event.pressed.id or ""
        if not button_id.startswith(_DISPLAY_MODE_BUTTON_PREFIX):
            return
        self.apply_display_mode(button_id[len(_DISPLAY_MODE_BUTTON_PREFIX) :])

    def apply_display_mode(self, mode: str) -> None:
        """切换显示模式：优先交给聊天屏（store + header + 落盘一条路径）。"""
        chat = self._chat_screen()
        if chat is not None:
            chat.set_display_mode(mode)
        else:
            update_preferences(display_mode=mode)
        self.refresh_state()

    def _chat_screen(self):
        """栈里最近的聊天屏（设置屏可能从会话列表打开，那时没有它）。"""
        for screen in reversed(getattr(self.app, "screen_stack", ())):
            if hasattr(screen, "set_display_mode"):
                return screen
        return None

    def _set_text(self, widget_id: str, text: str) -> None:
        try:
            self.query_one(f"#{widget_id}", Static).update(text)
        except Exception:  # pragma: no cover - 未挂载/未 compose 的边界
            pass


def register() -> None:
    """把「客户端」分区注册进设置屏分区表（位置即 Web 顺序里的 client）。"""
    register_panel(
        SettingsPanel(
            id="client",
            label="客户端",
            factory=lambda: ClientPanel(id="settings-panel-client", classes="settings-client"),
        )
    )
