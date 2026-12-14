"""设置屏外壳：左侧有序分区导航 + 右侧分区内容。

设计要点：

* **分区是有序注册表**（:class:`SettingsPanel` + :func:`register_panel`），不是 if/elif。
  顺序即 Web 设置页顺序（``packages/features/src/components/settings/panels.ts`` 的
  ``SettingsPanel`` 顺序：general → llm → toolPermission → mcp → client → extensions），
  新增分区只注册不改编排代码（Phase 3 的 Task 3.3 加「客户端 / 扩展」，Task 3.4 用
  ``before="client"`` 插入 4 个服务端分区）。
* **本屏只做展示与转发**：三态主题语义、落盘、探测/跟随能力判定在
  :class:`broca_tui.theme.runtime.ThemeRuntime`；扩展的状态机、缓存、贡献撤销在
  :class:`broca_tui.plugins.host.TuiExtensionHost`。屏里出现第二份「是不是跟随模式」
  或「这个扩展激活了没有」的判断，就说明分层漏了（G7 / F7、G3）。
* **``ctrl+,`` 是唯一入口也是出口**（G8 / F5）：不假设鼠标、不依赖 header 的按钮。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Callable, Iterable, Optional

from textual import on
from textual.app import ComposeResult
from textual.containers import Horizontal, ScrollableContainer, Vertical
from textual.screen import Screen
from textual.widgets import Button, Label, Static

if TYPE_CHECKING:  # pragma: no cover - 仅类型标注
    from textual.widget import Widget

    from broca_tui.theme.runtime import ThemeRuntime, ThemeState

__all__ = [
    "PANELS",
    "SettingsPanel",
    "SettingsScreen",
    "available_panels",
    "register_panel",
]

#: 三态顺序与 Web 一致：跟随（默认）→ 浅色 → 深色。
THEME_MODE_CHOICES: tuple[tuple[str, str], ...] = (
    ("follow", "跟随终端"),
    ("light", "浅色"),
    ("dark", "深色"),
)

#: 打开设置屏时的默认分区（``ctrl+,`` 的既有落点）。
DEFAULT_PANEL_ID = "client"

#: 导航项 id 前缀（``settings-nav-<panel_id>``）。
NAV_ID_PREFIX = "settings-nav-"

#: 导航项的 CSS 类（``.is-current`` 标记当前分区）。
NAV_CLASS = "settings-nav-item"


@dataclass(frozen=True)
class SettingsPanel:
    """一个设置分区。

    Attributes:
        id: 分区 id（与 Web ``panels.ts`` 的 key 同名，便于对照）。
        label: 导航项文案（与 Web 中文字面量一致）。
        factory: 造内容 widget 的工厂 —— 分区切走再切回时重建，避免把上一次的
            陈旧状态（例如扩展行、表单草稿）留在界面上。
    """

    id: str
    label: str
    factory: Callable[[], "Widget"]


#: 已注册分区（**顺序即界面顺序**）。
PANELS: list[SettingsPanel] = []

_BUILTINS_REGISTERED = False


def register_panel(panel: SettingsPanel, *, before: Optional[str] = None) -> None:
    """注册一个分区；``before`` 指定插到哪个分区之前（缺省追加到末尾）。

    同 id 重复注册视为**替换**（热重载 / 测试里改工厂时不会叠出两份导航项）。
    """
    for index, existing in enumerate(PANELS):
        if existing.id == panel.id:
            PANELS[index] = panel
            return
    position = len(PANELS)
    if before is not None:
        for index, existing in enumerate(PANELS):
            if existing.id == before:
                position = index
                break
    PANELS.insert(position, panel)


def available_panels() -> tuple[SettingsPanel, ...]:
    """当前可用的分区（首次调用时装配内置分区）。"""
    _ensure_builtin_panels()
    return tuple(PANELS)


def _ensure_builtin_panels() -> None:
    """装配本屏自带的分区（延迟 import：分区模块反过来要用本模块的注册表）。"""
    global _BUILTINS_REGISTERED
    if _BUILTINS_REGISTERED:
        return
    _BUILTINS_REGISTERED = True
    from broca_tui.screens import settings_client, settings_extensions
    from broca_tui.widgets.dialogs import settings_panels

    settings_client.register()      # 客户端
    settings_extensions.register()  # 扩展
    settings_panels.register()      # 4 个服务端分区（插到「客户端」之前 → Web 顺序）


class SettingsScreen(Screen):
    """设置屏：左侧分区导航 + 右侧当前分区内容。"""

    BINDINGS = [
        ("escape", "close_settings", "关闭"),
    ]

    def __init__(self, panel_id: Optional[str] = None, **kwargs: object) -> None:
        """Args: ``panel_id`` 指定打开时选中的分区（缺省第一个）。"""
        super().__init__(**kwargs)
        self._requested_panel_id = panel_id
        self._current_panel_id = ""

    # -- 组合 -------------------------------------------------------------

    def compose(self) -> ComposeResult:
        panels = available_panels()
        current = self._initial_panel_id(panels)
        with Vertical(id="settings-screen"):
            with Horizontal(id="settings-header"):
                yield Label("设置", id="settings-title")
                yield Static("", classes="header-spacer")
                yield Button("关闭 (Esc)", id="btn-settings-close", classes="nav-button")

            with Horizontal(id="settings-body"):
                with Vertical(id="settings-nav"):
                    for panel in panels:
                        yield Button(
                            panel.label,
                            id=f"{NAV_ID_PREFIX}{panel.id}",
                            classes=self._nav_classes(panel.id, current),
                        )
                with ScrollableContainer(id="settings-panel"):
                    yield from self._panel_widgets(current)

    def _initial_panel_id(self, panels: Iterable[SettingsPanel]) -> str:
        """打开时选中的分区：显式请求 > ``client``（Phase 1 的既有落点）> 第一个。

        为什么默认不是「第一个分区」：``ctrl+,`` 在 Phase 1/2 打开的就是「客户端」，
        多端用户已经形成肌肉记忆；分区顺序仍按 Web 排（``panels.ts``），两者不冲突。
        """
        panels = tuple(panels)
        if self._requested_panel_id and any(
            panel.id == self._requested_panel_id for panel in panels
        ):
            return self._requested_panel_id
        if any(panel.id == DEFAULT_PANEL_ID for panel in panels):
            return DEFAULT_PANEL_ID
        return panels[0].id if panels else ""

    def _panel_widgets(self, panel_id: str) -> list["Widget"]:
        for panel in self._panels():
            if panel.id == panel_id:
                return [panel.factory()]
        return []

    def _panels(self) -> tuple[SettingsPanel, ...]:
        return available_panels()

    @classmethod
    def _nav_classes(cls, panel_id: str, current_id: str) -> str:
        return f"{NAV_CLASS} is-current" if panel_id == current_id else NAV_CLASS

    # -- 生命周期 ---------------------------------------------------------

    @property
    def current_panel_id(self) -> str:
        """当前分区 id（未切换过时为空串）。"""
        return self._current_panel_id

    @property
    def _runtime(self) -> "ThemeRuntime | None":
        """主题运行时；宿主 App 没接入时返回 ``None``（本屏仍可单独渲染）。"""
        return getattr(self.app, "theme_runtime", None)

    def on_mount(self) -> None:
        self._current_panel_id = self._initial_panel_id(self._panels())

    # -- 分区切换 ---------------------------------------------------------

    @on(Button.Pressed, f".{NAV_CLASS}")
    def _nav_pressed(self, event: Button.Pressed) -> None:
        event.stop()
        panel_id = (event.button.id or "")[len(NAV_ID_PREFIX) :]
        self.select_panel(panel_id)

    def select_panel(self, panel_id: str) -> None:
        """切到指定分区（幂等；同分区重复点不重建内容）。"""
        if not panel_id or panel_id == self._current_panel_id:
            return
        if not any(panel.id == panel_id for panel in self._panels()):
            return
        self._current_panel_id = panel_id
        self.run_worker(self._show_panel(panel_id), group="settings-panel", exclusive=True)

    async def _show_panel(self, panel_id: str) -> None:
        try:
            container = self.query_one("#settings-panel")
        except Exception:  # pragma: no cover - 屏已弹出
            return
        await container.remove_children()
        widgets = self._panel_widgets(panel_id)
        if widgets:
            await container.mount(*widgets)
        self._mark_current(panel_id)

    def _mark_current(self, panel_id: str) -> None:
        for button in self.query(f".{NAV_CLASS}"):
            classes = self._nav_classes(
                (button.id or "")[len(NAV_ID_PREFIX) :], panel_id
            )
            button.set_classes(classes)

    # -- 交互 -------------------------------------------------------------

    def on_button_pressed(self, event: Button.Pressed) -> None:
        if event.button.id == "btn-settings-close":
            self.action_close_settings()

    def action_close_settings(self) -> None:
        if self.is_current:
            self.app.pop_screen()

    # -- 主题提示（纯函数渲染器，脱屏可测）--------------------------------

    @staticmethod
    def _describe(theme: str) -> str:
        return "浅色" if theme == "light" else "深色"

    @staticmethod
    def mode_hint(state: "ThemeState") -> str:
        """三态提示：跟随 / 手动。"""
        describe = SettingsScreen._describe
        if state.is_following:
            return f"当前生效：{describe(state.effective_theme)}（跟随终端，探测结果）"
        return f"当前生效：{describe(state.effective_theme)}（手动选择，不随终端变化）"

    @staticmethod
    def detect_hint(state: "ThemeState") -> str:
        """启动探测提示（降级时必须明说按哪个主题渲染）。"""
        source = {
            "skipped": "已跳过",
            "pending": "未探测",
        }.get(state.probe_source, state.probe_source)
        if state.degraded:
            return (
                f"启动探测：{source} · {state.probe_reason}"
                f" → 按上次主题 {SettingsScreen._describe(state.detected_theme)} 渲染"
            )
        return f"启动探测：{source} · {state.probe_reason}"

    @staticmethod
    def follow_hint(state: "ThemeState") -> str:
        """实时跟随能力提示（不支持时给出可执行的替代动作）。"""
        if state.live_follow_status == "ok":
            return "实时跟随：可用（终端切换配色后 2 秒内自动跟随）"
        if state.live_follow_status == "failed":
            return (
                f"实时跟随：当前终端不支持（{state.live_follow_reason}）"
                " → 请在上方手动切换；切换后 Ctrl+, 回来即可复核"
            )
        return f"实时跟随：未启用（{state.live_follow_reason}） → 可手动切换"
