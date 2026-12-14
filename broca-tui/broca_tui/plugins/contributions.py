"""``context.contributions`` 的 TUI 实现 —— 6 个贡献点，逐个声明处理方式。

对齐 ``packages/features/src/extensions/contract.ts:ExtensionContributions``：

=================  ==========================================================
贡献点               TUI 行为
=================  ==========================================================
``slot(name, c)``   ``left`` / ``right`` / ``header-actions`` / ``dialogs`` 实现；
                    其余 5 个槽（``header`` / ``banner`` / ``message-actions`` /
                    ``turn-footer`` / ``diff-viewer``）**接受但无操作**
``component(token)`` 覆盖 ``@broca/ui`` 的同名 token（本期只有 ``AudioInput`` 有消费者）
``theme(def)``      注册一个 ``Theme``，撤销时注销并回落默认主题
``chatAction``      接受但无操作（本期没有 header 🔍 消费者）
``screen``          接受但无操作（TUI 无插件整屏能力）
``root``            不支持（无全局挂载面，见计划非目标）
=================  ==========================================================

**所有贡献点都返回可 dispose 的句柄，且都不抛异常**：扩展写了本宿主不支持的贡献点，
结果应该是「界面没变化」，不是「这个扩展加载失败」。
"""

from __future__ import annotations

from typing import Callable, Optional

from textual.widget import Widget

from broca_tui.core.disposable import Disposable, DisposableGroup, disposable, noop_disposable
from broca_tui.plugins import tokens as plugin_tokens
from broca_tui.plugins.registry import ComponentRegistry, SlotRegistry

__all__ = ["TuiContributions"]


def _as_factory(component: object) -> Callable[[], Widget]:
    """把贡献值统一成「零参工厂」。

    * 可调用（``lambda`` / 类是/函数）→ 直接当工厂：每次挂载造新 widget，支持
      界面销毁再重建（Textual 的 widget 不能重新挂载）。
    * 已经构造好的 ``Widget`` 实例 → 单次使用：只能挂一次，第二次挂载会抛错并被
      宿主隔离。这是显式的取舍，比「悄悄复用同一个 widget」可预测。
    """
    if callable(component):
        return component  # type: ignore[return-value]

    state = {"used": False}

    def _single_use() -> Widget:
        if state["used"]:
            raise RuntimeError("槽位贡献传入了 Widget 实例而不是工厂，无法二次挂载")
        state["used"] = True
        return component  # type: ignore[return-value]

    return _single_use


class TuiContributions:
    """一次扩展激活期间可用的贡献点集合。

    Args:
        extension_id: 提供方扩展 id（写进日志与撤销句柄名）。
        slots: 槽位注册表。
        components: token 注册表。
        group: 该扩展的撤销组 —— 每个贡献点自动登记进去，宿主停用时统一撤销。
        theme_manager: 主题管理器（``None`` 时 ``theme()`` 接受但不生效）。
        warnings: 收集「接受但无操作 / 不支持」的记录，宿主会写进扩展的 warnings。
    """

    def __init__(
        self,
        *,
        extension_id: str,
        slots: SlotRegistry,
        components: ComponentRegistry,
        group: DisposableGroup,
        theme_manager: Optional[object] = None,
        warnings: Optional[list[str]] = None,
        chat_actions: Optional[dict[str, Callable[[object], None]]] = None,
    ) -> None:
        self.extension_id = extension_id
        self._slots = slots
        self._components = components
        self._group = group
        self._theme_manager = theme_manager
        self._warnings = warnings if warnings is not None else []
        self._chat_actions = chat_actions if chat_actions is not None else {}

    # -- 实现 ------------------------------------------------

    def slot(self, name: str, component: object) -> Disposable:
        """往某个槽位注入 UI；不支持的槽位静默返回空句柄。"""
        if name not in plugin_tokens.IMPLEMENTED_SLOTS:
            self._warnings.append(f"{self.extension_id}: 槽位 {name!r} 本宿主不支持（已忽略）")
            return noop_disposable()
        handle = self._slots.register(
            name, _as_factory(component), owner=self.extension_id
        )
        return self._group.add(handle, name=f"slot:{name}")

    def component(self, token: str, implementation: object) -> Disposable:
        """覆盖一个 ``@broca/ui`` component token。"""
        if token not in plugin_tokens.COMPONENT_TOKENS:
            self._warnings.append(f"{self.extension_id}: component token {token!r} 不存在（已忽略）")
            return noop_disposable()
        handle = self._components.register(token, implementation, owner=self.extension_id)
        return self._group.add(handle, name=f"component:{token}")

    def theme(self, definition: object) -> Disposable:
        """注册主题；撤销时注销并（若正在用）回落默认主题。"""
        register = getattr(self._theme_manager, "register_theme", None)
        if register is None or not hasattr(definition, "name"):
            self._warnings.append(f"{self.extension_id}: 主题注册不可用（已忽略）")
            return noop_disposable()

        undo = register(definition, getattr(definition, "name", None))
        handle = disposable(undo, name=f"theme:{getattr(definition, 'name', '?')}")
        return self._group.add(handle, name="theme")

    # -- 接受但无操作 / 不支持 --------------------------------

    def chat_action(self, name: str, handler: Callable[[object], None]) -> Disposable:
        """登记一个 chat action。本期没有消费者，所以只存不派发。"""
        self._warnings.append(f"{self.extension_id}: chatAction({name!r}) 已接受，本期无消费者")
        self._chat_actions[name] = handler

        def _undo() -> None:
            self._chat_actions.pop(name, None)

        return self._group.add(disposable(_undo, name=f"chatAction:{name}"), name="chatAction")

    def screen(self, name: str, component: object) -> Disposable:
        """整屏贡献：接受但无操作（TUI 无插件整屏能力）。"""
        self._warnings.append(f"{self.extension_id}: screen({name!r}) 已接受，本宿主无整屏能力")
        return noop_disposable()

    def root(self, component: object) -> Disposable:
        """全局挂载：不支持（无全局挂载面，见计划「非目标」）。"""
        self._warnings.append(f"{self.extension_id}: root 贡献本宿主不支持（已忽略）")
        return noop_disposable()
