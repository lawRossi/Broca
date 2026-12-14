"""槽位注册表与 component token 注册表（TUI 侧的 ``@broca/ui`` registry 等价物）。

一句话分工：**registry 只负责「谁该出现在哪」，不知道任何具体扩展的名字**。
宿主（``host.py``）负责生命周期，扩展（``contributions.py``）负责表达意图。

槽位挂载的两个真实时序问题，本模块必须解决：

1. **激活早于界面**：扩展在 App 启动时就激活，而 ``#right-slot`` 要等 chat 屏挂载后才
   存在。因此 :meth:`SlotRegistry.attach_target` 会把「已登记但还没挂的贡献」补挂上。
2. **界面早退晚回**：用户从 chat 切到会话列表再切回来，容器是**新对象**（旧 widget
   已被销毁，Textual 的 widget 不能重新挂载）。因此登记的是**工厂**而不是实例：
   每次 attach 都造一个新的 widget，detach 时把旧的一起销毁。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable, Iterable

from textual.widget import Widget

from broca_tui.core.disposable import Disposable, disposable, noop_disposable

__all__ = ["ComponentRegistry", "SlotRegistry"]


@dataclass
class _SlotEntry:
    """一条槽位贡献（工厂 + 当前已挂载的实例）。"""

    slot: str
    owner: str
    factory: Callable[[], Widget]
    #: ``id(target) -> widget``；容器被销毁后由 detach 清掉。
    mounted: dict[int, Widget] = field(default_factory=dict)


class SlotRegistry:
    """把「槽位贡献」挂到当前存在的容器上，并在撤销时移除。"""

    def __init__(self) -> None:
        self._entries: dict[str, list[_SlotEntry]] = {}
        self._targets: dict[str, list[Widget]] = {}

    # -- 贡献 -------------------------------------------------------------

    def register(self, slot: str, factory: Callable[[], Widget], *, owner: str) -> Disposable:
        """登记一条槽位贡献；已有容器则立即挂载。返回撤销句柄。"""
        entry = _SlotEntry(slot=slot, owner=owner, factory=factory)
        self._entries.setdefault(slot, []).append(entry)
        for container in self._targets.get(slot, ()):
            self._mount(entry, container)

        def _undo() -> None:
            self._unmount_entry(entry)
            bucket = self._entries.get(slot, [])
            if entry in bucket:
                bucket.remove(entry)

        return disposable(_undo, name=f"slot:{slot}:{owner}")

    def entries(self, slot: str) -> tuple[_SlotEntry, ...]:
        """某槽位当前登记的贡献（顺序 = 注册顺序）。"""
        return tuple(self._entries.get(slot, ()))

    def count(self, slot: str, owner: str | None = None) -> int:
        """某槽位当前**已挂载**的 widget 数（可选按 owner 过滤）。"""
        total = 0
        for entry in self._entries.get(slot, ()):
            if owner is not None and entry.owner != owner:
                continue
            total += len(entry.mounted)
        return total

    def mounted_widgets(self, slot: str) -> list[Widget]:
        """某槽位当前已挂载的所有 widget（测试与调试用）。"""
        widgets: list[Widget] = []
        for entry in self._entries.get(slot, ()):
            widgets.extend(entry.mounted.values())
        return widgets

    # -- 容器 -------------------------------------------------------------

    def attach_target(self, slot: str, container: Widget) -> Disposable:
        """登记一个真实容器，并把该槽位已登记的贡献补挂上。

        返回句柄：dispose 时把容器从注册表摘掉（不销毁容器本身 —— 容器归界面所有）。
        """
        targets = self._targets.setdefault(slot, [])
        if container not in targets:
            targets.append(container)
        for entry in self._entries.get(slot, ()):
            self._mount(entry, container)

        def _undo() -> None:
            bucket = self._targets.get(slot, [])
            if container in bucket:
                bucket.remove(container)
            for entry in self._entries.get(slot, ()):
                widget = entry.mounted.pop(id(container), None)
                _safe_remove(widget)

        return disposable(_undo, name=f"target:{slot}")

    def detach_target(self, slot: str, container: Widget) -> None:
        """容器即将销毁：移除它的挂载记录（贡献本身仍然登记着，下次 attach 重建）。"""
        bucket = self._targets.get(slot, [])
        if container in bucket:
            bucket.remove(container)
        for entry in self._entries.get(slot, ()):
            entry.mounted.pop(id(container), None)

    def dispose(self) -> None:
        """撤销全部贡献与容器登记（App 退出 / 测试清理）。"""
        for slot, entries in list(self._entries.items()):
            for entry in list(entries):
                self._unmount_entry(entry)
            self._entries[slot] = []
        self._targets.clear()

    # -- 内部 -------------------------------------------------------------

    def _mount(self, entry: _SlotEntry, container: Widget) -> None:
        if id(container) in entry.mounted:
            return
        widget = entry.factory()
        entry.mounted[id(container)] = widget
        try:
            container.mount(widget)
        except Exception:
            # 挂载失败（容器已销毁等）不能拖垮宿主：摘掉记录，交给下次 attach
            entry.mounted.pop(id(container), None)
            raise

    def _unmount_entry(self, entry: _SlotEntry) -> None:
        for key, widget in list(entry.mounted.items()):
            entry.mounted.pop(key, None)
            _safe_remove(widget)


def _safe_remove(widget: Widget | None) -> None:
    """从界面摘掉 widget，任何异常都吞掉（它可能已经随父容器一起被销毁）。"""
    if widget is None:
        return
    try:
        widget.remove()
    except Exception:  # pragma: no cover - 容器已销毁 / 未挂载
        pass


class ComponentRegistry:
    """``component(token)`` 贡献：覆盖某个 token 的实现，撤销时回落到上一份。

    与 :class:`SlotRegistry` 的 ``attach_target`` 同义，这里也有 :meth:`subscribe`：
    **界面可能先挂载、扩展后激活**（启动期 sync 是异步 worker），所以消费者不能只在
    ``on_mount`` 里取一次实现 —— 否则「扩展晚到」就成了「麦克风永远不出现」。
    """

    def __init__(self) -> None:
        self._implementations: dict[str, tuple[str, object]] = {}
        self._subscribers: dict[str, list[Callable[[object | None], None]]] = {}

    def register(self, token: str, implementation: object, *, owner: str) -> Disposable:
        """登记（或覆盖）一个 token 的实现，返回撤销句柄（回落到被覆盖的上一份）。"""
        previous = self._implementations.get(token)
        self._implementations[token] = (owner, implementation)
        self._notify(token)

        def _undo() -> None:
            current = self._implementations.get(token)
            if current is None or current[0] != owner:
                return  # 被更晚的扩展覆盖了，撤销自己不该抹掉别人的实现
            if previous is None:
                self._implementations.pop(token, None)
            else:
                self._implementations[token] = previous
            self._notify(token)

        return disposable(_undo, name=f"component:{token}:{owner}")

    def subscribe(self, token: str, callback: Callable[[object | None], None]) -> Disposable:
        """订阅某个 token 的实现变化，并**立即用当前实现回调一次**（可能是 ``None``）。

        「立即回放」不是贴心小功能，而是生产时序的硬要求：扩展激活发生在 App 启动的
        异步 worker 里，而输入框是**用户进会话后**才挂载的 —— 也就是说最常见的顺序是
        「先激活、后挂载」。若订阅只等未来的变化，消费者就会永远停在「没有实现」。
        语义与 :meth:`SlotRegistry.attach_target`（已登记的贡献立即补挂）保持一致。
        """
        self._subscribers.setdefault(token, []).append(callback)
        state = {"active": True}

        def _undo() -> None:
            if not state["active"]:
                return
            state["active"] = False
            bucket = self._subscribers.get(token, [])
            if callback in bucket:
                bucket.remove(callback)

        # 回放当前实现：订阅者无需再单独 get() 一次，也就不可能漏掉「已经到位的扩展」。
        try:
            callback(self.get(token))
        except Exception:  # pragma: no cover - 订阅者异常不能拖垮注册表
            pass

        return disposable(_undo, name=f"component-sub:{token}")

    def subscriber_count(self, token: str) -> int:
        """某 token 当前订阅者数量（「卸载后订阅是否泄漏」的取证件）。"""
        return len(self._subscribers.get(token, ()))

    def _notify(self, token: str) -> None:
        current = self.get(token)
        for callback in list(self._subscribers.get(token, ())):
            try:
                callback(current)
            except Exception:  # pragma: no cover - 订阅者异常不能拖垮注册表
                continue

    def get(self, token: str) -> object | None:
        """取某个 token 当前生效的实现（没有则 ``None``）。"""
        entry = self._implementations.get(token)
        return None if entry is None else entry[1]

    def owner_of(self, token: str) -> str | None:
        """取某个 token 当前实现的提供者扩展 id。"""
        entry = self._implementations.get(token)
        return None if entry is None else entry[0]

    def tokens(self) -> Iterable[str]:
        """当前被覆盖的 token 名。"""
        return tuple(self._implementations)


def noop_contribution() -> Disposable:
    """给「接受但不生效」的贡献点用的空句柄（语义显式，避免调用方自己写 lambda）。"""
    return noop_disposable()
