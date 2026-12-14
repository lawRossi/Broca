"""可撤销句柄 —— 插件贡献点的唯一撤销原语。

对齐 TS 契约 ``packages/features/src/extensions/contract.ts`` 的 ``ExtensionDisposable``：
每个贡献点（槽位 / component token / 主题 / chatAction …）都返回一个句柄，宿主停用
扩展时逐个 ``dispose()``，界面与副作用一起消失。

三条硬约束（对应 G3 / F2）：

1. **幂等**：``dispose()`` 调用两次不能做两遍事（停用 → 启用 → 再停用很常见）。
2. **LIFO**：:class:`DisposableGroup` 逆序撤销，与注册顺序对称（后者可能依赖前者，
   比如「先注册主题才注册用到该主题的 widget」）。
3. **不抛**：单个句柄撤销失败不能挡住其余句柄撤销 —— 否则一个坏扩展会让宿主
   停在「一半已撤销」的中间态。错误以文本形式返回给调用方记日志。

本模块属于 ``core/``：不含任何 UI 框架类型，可被 ``plugins/`` 与单测直接使用。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable, Protocol, runtime_checkable

__all__ = [
    "Disposable",
    "DisposableGroup",
    "FunctionDisposable",
    "disposable",
    "noop_disposable",
]


@runtime_checkable
class Disposable(Protocol):
    """撤销句柄协议（结构类型：任何带 ``dispose()`` 的对象都满足）。"""

    def dispose(self) -> None:
        """撤销本句柄代表的贡献；必须幂等且不抛异常。"""


@dataclass
class FunctionDisposable:
    """把「一个回调」包成 :class:`Disposable`。"""

    name: str
    _callback: Callable[[], None] | None

    def dispose(self) -> None:
        """执行回调；第二次调用是空操作。"""
        callback, self._callback = self._callback, None
        if callback is not None:
            callback()

    @property
    def disposed(self) -> bool:
        """是否已经撤销过。"""
        return self._callback is None


class _NoopDisposable:
    """什么都不做的句柄。

    **不接受、不支持的贡献点也必须返回它**，而不是抛异常：扩展写了
    ``contributions.root(...)`` 不该导致整个扩展加载失败（G3 / F8）。
    """

    __slots__ = ()

    def dispose(self) -> None:  # noqa: D102 - 协议实现
        return None

    def __repr__(self) -> str:  # pragma: no cover - 仅调试
        return "<noop-disposable>"


_NOOP = _NoopDisposable()


def noop_disposable() -> Disposable:
    """返回共享的空句柄（无状态，可安全复用）。"""
    return _NOOP


def disposable(callback: Callable[[], None], name: str = "disposable") -> Disposable:
    """把回调包成可撤销句柄。"""
    return FunctionDisposable(name=name, _callback=callback)


@dataclass
class DisposableGroup:
    """一组句柄，按注册顺序逆序（LIFO）撤销。

    Attributes:
        name: 便于日志定位（通常是扩展 id）。
    """

    name: str = ""
    _items: list[tuple[str, Disposable]] = field(default_factory=list, repr=False)
    _disposed: bool = field(default=False, repr=False)

    def add(self, item: Disposable, name: str = "") -> Disposable:
        """登记一个句柄，返回「只撤销这一项」的句柄。

        已经整体撤销过的组再 ``add`` 会**立刻**撤销新项（避免把贡献挂在已停用的
        扩展上），返回的就是那个已撤销的句柄。
        """
        if self._disposed:
            item.dispose()
            return item

        entry = (name or getattr(item, "name", "") or "item", item)
        self._items.append(entry)

        def _remove() -> None:
            try:
                self._items.remove(entry)
            except ValueError:  # pragma: no cover - 已不存在
                return None
            item.dispose()
            return None

        return disposable(_remove, name=f"remove:{entry[0]}")

    def dispose(self) -> list[str]:
        """逆序撤销全部句柄，返回失败描述（空列表 = 全部成功）。

        幂等：第二次调用直接返回空列表，不重复执行回调。
        """
        if self._disposed:
            return []
        self._disposed = True

        failures: list[str] = []
        while self._items:
            name, item = self._items.pop()  # LIFO
            try:
                item.dispose()
            except Exception as exc:  # 单个失败不阻断其余撤销
                failures.append(f"{name}: {exc}")
        return failures

    @property
    def disposed(self) -> bool:
        """是否已整体撤销。"""
        return self._disposed

    def __len__(self) -> int:
        return len(self._items)
