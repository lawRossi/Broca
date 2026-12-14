"""插件测试的宿主 App（headless）。

为什么单独一个文件：三个测试文件（生命周期 / 状态 / 发现）都要「一个 App + 一个宿主
+ 一个 right 槽容器」这三件套。抄三份的话，某天槽位选择器改了只改一处就会假绿。

约定（与 ``_themed_app.py`` 同一理由）：继承 :class:`ThemedApp` —— ``app.tcss`` 只引用
``$broca-*`` 主题变量，裸 ``App`` 会因为变量未定义而渲染失败。
"""

from __future__ import annotations

from textual.app import ComposeResult
from textual.containers import Vertical

from broca_tui.plugins import TuiExtensionHost

from ._themed_app import ThemedApp


class PluginHarnessApp(ThemedApp):
    """挂了插件宿主的 App：暴露 ``right`` 槽容器，on_mount 时登记挂载点。"""

    def __init__(self, **host_kwargs) -> None:
        """Args: ``host_kwargs`` 原样透传给 :class:`TuiExtensionHost`（除 ``app``）。"""
        super().__init__()
        self.extensions = TuiExtensionHost(self, theme_manager=self.theme_manager, **host_kwargs)

    def compose(self) -> ComposeResult:
        yield Vertical(id="right-slot")

    def on_mount(self) -> None:
        """登记 right 槽的挂载点（与生产 ``InfoSidebar.on_mount`` 同一动作）。"""
        self.extensions.mount_target("right", self.query_one("#right-slot"))

    def right_widgets(self) -> list:
        """``#right-slot`` 里当前的子 widget（验收断言用）。"""
        return list(self.query_one("#right-slot").children)
