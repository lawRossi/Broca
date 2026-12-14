"""把界面的槽位容器接到插件宿主上（``widgets/`` 侧的接线原语）。

**为什么用鸭子类型而不是 import 宿主**：依赖方向是
``widgets → stores → api → core``，而 ``plugins`` 只依赖 ``core`` + ``widgets/common``。
若 ``widgets/common`` 反过来 import ``plugins``，就形成环。因此这里只认
``app.extensions.mount_target`` 这个**方法名**（即宿主公开的最小契约），
宿主不存在（单测里裸 widget）时安静返回 ``None``。

用法（三个界面各一行，避免三份复制）::

    def on_mount(self):
        attach_extension_slot(self, "right", "#right-slot")

    def on_unmount(self):
        detach_extension_slot(self, "right")

作用域同理：界面把「当前会话态」（``session_id`` / ``runner_alive`` / 刷新计数）上报给
``host.scope``，插件 widget 从 ``context.scope`` 读；本模块只做鸭子类型的转发，
``publish_slot_scope`` / ``bump_slot_refresh`` 在宿主未接入时安静返回 ``False``。
"""

from __future__ import annotations

from typing import Any, Optional

from textual.widget import Widget

__all__ = [
    "attach_extension_slot",
    "bump_slot_refresh",
    "detach_extension_slot",
    "publish_slot_scope",
]

#: 挂在界面对象上的句柄属性前缀（避免命名冲突）。
_HANDLE_PREFIX = "_extension_slot_"


def _handle_attr(slot: str) -> str:
    return f"{_HANDLE_PREFIX}{slot}"


def attach_extension_slot(owner: Widget, slot: str, selector: str) -> Optional[Any]:
    """查询 ``selector`` 容器并登记为 ``slot`` 的挂载点；返回撤销句柄（可能为 ``None``）。

    失败方向一律安全：宿主没接入 / 容器不存在 → 返回 ``None``，界面照常渲染。
    """
    host = getattr(getattr(owner, "app", None), "extensions", None)
    mount_target = getattr(host, "mount_target", None)
    if not callable(mount_target):
        return None
    try:
        container = owner.query_one(selector)
    except Exception:  # 容器还没 compose 出来 / selector 写错
        return None

    handle = mount_target(slot, container)
    setattr(owner, _handle_attr(slot), handle)
    return handle


def detach_extension_slot(owner: Widget, slot: str) -> None:
    """撤销 :func:`attach_extension_slot` 的容器登记（幂等，异常外吞）。"""
    handle = getattr(owner, _handle_attr(slot), None)
    if handle is None:
        return
    setattr(owner, _handle_attr(slot), None)
    try:
        handle.dispose()
    except Exception:  # pragma: no cover - 容器已随屏幕销毁
        pass


def _scope_of(owner: Widget) -> Optional[Any]:
    """取 ``app.extensions.scope``（宿主未接入 / 没有作用域时为 ``None``）。"""
    host = getattr(getattr(owner, "app", None), "extensions", None)
    return getattr(host, "scope", None)


def publish_slot_scope(owner: Widget, **values: Any) -> bool:
    """把会话态写进宿主作用域（``session_id`` / ``runner_alive`` / ``refresh_tick``）。

    Args:
        owner: 界面对象（只需要 ``self.app``）。
        **values: 透传给 ``SlotScope.update`` 的字段。

    Returns:
        是否真的写成功（宿主未接入 / 作用域缺失 → ``False``，界面照常渲染）。
    """
    update = getattr(_scope_of(owner), "update", None)
    if not callable(update):
        return False
    try:
        update(**values)
        return True
    except Exception:  # pragma: no cover - 作用域实现异常不能影响界面
        return False


def bump_slot_refresh(owner: Widget) -> bool:
    """刷新计数 +1（宿主「刷新」按钮 → 插件重拉一次）。"""
    bump = getattr(_scope_of(owner), "bump_refresh", None)
    if not callable(bump):
        return False
    try:
        bump()
        return True
    except Exception:  # pragma: no cover - 同上
        return False
