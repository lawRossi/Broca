"""message-stats 的 TUI 实现入口（``extensions/message-stats/tui/extension.py``）。

宿主用「目录扫描 + ``spec_from_file_location``」加载本文件，因此这里**不需要**任何登记表，
也不需要 ``broca_tui/`` 知道 ``message-stats`` 这个名字（计划 G3 / F7）。激活只做一件事：

    把统计卡片工厂挂到 ``right`` 槽

为什么是工厂而不是实例：Textual 的 widget **不能重新挂载**，而用户会从 chat 切到别的屏
再切回来（容器是新对象）。``SlotRegistry`` 因此存零参工厂，每次挂载造新 widget
（见 ``broca_tui/plugins/registry.py`` 的模块注释）。

卡片需要「当前会话 id / runner 是否在跑 / 刷新计数」三个输入，它们来自宿主作用域
（``context.scope``），不是从卡片里反向读宿主的 store —— 这条边界让停用插件后不留
「半个 store 依赖」（对齐 Web 卡片的 props 契约）。
"""

from __future__ import annotations

from typing import Any

from broca_tui.plugins.paths import load_sibling_module

#: 兄弟模块：卡片 widget（懒加载，避免 import 期就构造 Textual widget 类以外的副作用）
_stats_card = load_sibling_module(__file__, "stats_card")

MessageStatsCard = _stats_card.MessageStatsCard

__all__ = ["MessageStatsCard", "activate"]


def activate(context: Any) -> None:
    """把统计卡片挂到右栏 ``right`` 槽（Runner Status 之后）。

    Args:
        context: :class:`broca_tui.plugins.context.TuiExtensionContext`。
    """

    def _factory() -> Any:
        """每次挂载造一张新卡片（作用域与 HTTP 端口都从 context 取）。"""
        return MessageStatsCard(context=context)

    context.contributions.slot("right", _factory)
