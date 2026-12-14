"""测试用的主题化 App 基类。

背景：``theme/app.tcss`` 自 Task 1.2 起只**引用**变量（``$broca-*`` 由
``Theme(variables=...)`` 注入），不再自带 ``$name: value;`` 声明。因此任何
「自己 new 一个 App 挂 app.tcss」的 headless 测试都必须先注册 ``broca-light`` /
``broca-dark`` 主题，否则会抛 ``UnresolvedVariableError: $broca-gray-50``。

约定（写进 docs/tui-coding-standards.md §5）：host App 一律继承 :class:`ThemedApp`，
不要直接继承 ``textual.app.App``。这样测试与生产走同一套主题装配，
不会出现「生产能跑、测试报未定义变量」或反过来的假绿。
"""

from __future__ import annotations

from textual.app import App

from broca_tui.theme import tokens as theme_tokens
from broca_tui.theme.manager import ThemeManager


class ThemedApp(App):
    """注册了 broca 主题的 ``App``（headless 测试专用基类）。"""

    def __init__(self, **kwargs) -> None:
        super().__init__(**kwargs)
        self.theme_manager = ThemeManager(self)
        self.theme_manager.register_defaults()
        # 默认用 light：与 conftest 的 fake HOME（无偏好文件 → follow + dark）解耦，
        # 测试要断言暗色时自己 apply(DARK_THEME_NAME)。
        self.theme_manager.apply(theme_tokens.LIGHT_THEME_NAME)

    def get_theme_variable_defaults(self) -> dict[str, str]:
        """``$broca-*`` 兜底（与生产 ``BrocaTUIApp`` 同一份实现）。"""
        return theme_tokens.default_variable_defaults()
