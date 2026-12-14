"""主题注册与切换。

职责边界：

* :mod:`broca_tui.theme.tokens` 定义「有哪些颜色/尺寸」，本模块只负责
  「把 ``Theme`` 注册进 ``App``、在当前主题之间切换、给设置屏列出可选项」。
* 不碰终端探测（:mod:`broca_tui.theme.detect`）与运行期跟随
  （:mod:`broca_tui.theme.follow`）——那两块由启动流程/设置屏接线。

与 Phase 3 插件宿主的契约（只预留，不实现）：``register_theme(theme)`` 返回一个
**撤销句柄**。插件停用时调用它，主题被注销；若被注销的主题正好是当前主题，
自动回落到默认主题（避免界面停在「已注销主题」上解析不出变量）。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Iterable

from textual.app import App
from textual.theme import Theme

from broca_tui.theme import tokens as tokens_module

__all__ = ["ThemeManager", "ThemeOption"]


@dataclass(frozen=True)
class ThemeOption:
    """设置屏里的一行主题选项。"""

    id: str
    label: str
    #: ``light`` / ``dark``，用于在设置屏里分组或标注。
    color_scheme: str


class ThemeManager:
    """把内置主题注册进 ``App`` 并负责切换。

    Args:
        app: 目标 App；为 ``None`` 时只做纯计算（单测可用，不必起 App）。
    """

    def __init__(self, app: App | None = None) -> None:
        self._app = app
        self._registered: dict[str, str] = {}  # theme name -> label

    # -- 注册 -------------------------------------------------------------

    def register_defaults(self) -> list[Theme]:
        """注册 ``broca-light`` / ``broca-dark``，返回注册的 Theme 列表。"""
        themes = tokens_module.builtin_themes()
        for theme in themes.values():
            self.register_theme(theme)
        return list(themes.values())

    def register_theme(self, theme: Theme, label: str | None = None) -> Callable[[], None]:
        """注册一个主题，返回撤销句柄（Phase 3 插件贡献点用）。

        Args:
            theme: 要注册的 ``Theme``。
            label: 设置屏展示名，默认取 ``theme.name``。

        Returns:
            幂等的撤销函数：注销该主题；若它是当前主题则回落默认主题。
        """
        if self._app is not None:
            self._app.register_theme(theme)
        self._registered[theme.name] = label or theme.name

        def _undo() -> None:
            if theme.name not in self._registered:
                return
            del self._registered[theme.name]
            if self._app is None:
                return
            if self._app.theme == theme.name:
                # 当前主题被注销：先回落到默认主题，再注销，避免界面停在未定义变量上
                self._app.theme = tokens_module.DEFAULT_THEME_NAME
            self._app.unregister_theme(theme.name)

        return _undo

    # -- 查询 -------------------------------------------------------------

    def list_themes(self) -> tuple[ThemeOption, ...]:
        """列出已注册主题（内置两个在前，插件主题按注册顺序追加）。"""
        options: list[ThemeOption] = []
        for name in self._registered:
            theme = self._lookup(name)
            options.append(
                ThemeOption(
                    id=name,
                    label=self._registered[name],
                    color_scheme="dark" if theme is not None and theme.dark else "light",
                )
            )
        return tuple(options)

    def _lookup(self, name: str) -> Theme | None:
        if self._app is not None:
            return self._app.get_theme(name)
        return tokens_module.builtin_themes().get(name)

    # -- 应用 -------------------------------------------------------------

    def apply(self, theme_name: str) -> str:
        """切换到指定主题，返回实际生效的主题名。

        未知主题名不抛异常（设置屏传错值、插件主题已被注销都可能发生），
        直接回落默认主题——启动期任何一处抛异常都会让用户看到 traceback。
        """
        available = set(self._registered)
        target = theme_name if theme_name in available else tokens_module.DEFAULT_THEME_NAME
        if self._app is not None:
            self._app.theme = target
        return target

    def apply_mode(self, mode: str | None, *, detected: str | None = None) -> str:
        """按三态语义应用主题。

        Args:
            mode: ``follow`` / ``light`` / ``dark``（见 ``core/preferences.py``）。
            detected: ``follow`` 模式下用的「终端明暗」。
        """
        if mode == "follow":
            return self.apply(tokens_module.theme_for_mode(detected or "dark"))
        return self.apply(tokens_module.theme_for_mode(mode))

    def dispose(self) -> None:
        """注销本管理器注册过的全部主题（App 关闭/测试清理用）。"""
        for name in list(self._registered):
            theme = self._lookup(name)
            self._registered.pop(name, None)
            if self._app is not None and theme is not None:
                self._app.unregister_theme(name)

    # -- 辅助 -------------------------------------------------------------

    @staticmethod
    def options_from(themes: Iterable[Theme]) -> tuple[ThemeOption, ...]:
        """把一组 ``Theme`` 转成设置屏选项（插件主题直接复用）。"""
        return tuple(
            ThemeOption(
                id=theme.name,
                label=theme.name,
                color_scheme="dark" if theme.dark else "light",
            )
            for theme in themes
        )
