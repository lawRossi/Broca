"""把扩展的提示转发给宿主 App（``plugins`` 层唯一的「说话」出口）。

**为什么单独成模块**：与 ``status.py`` / ``http.py`` 同一理由 —— 宿主文件的行数预算
（``docs/tui-coding-standards.md`` §2 的 ≤500 行）不该逼着人删注释，而「怎么把一条中文
提示交给 Textual」既不属于扩展生命周期，也不属于状态机，抽出来还能单测。

两条语义：

1. 组合根若注入了 ``notify`` 回调（测试/嵌入场景），**只用它** —— 不要把提示既
   送给回调又弹 ``App.notify``，否则用户会看到两遍；
2. ``severity`` 只做一次映射：``plugins`` 层用 ``info`` / ``warning`` / ``error``，
   Textual 的 ``App.notify`` 没有 ``error`` 一档（``severity`` 只有
   ``information`` / ``warning`` / ``error``）—— 这里统一成它认识的取值。
"""

from __future__ import annotations

from typing import Any, Callable, Optional

__all__ = ["notify_user"]

#: plugins 层 severity → Textual ``App.notify`` 的 severity。
_SEVERITY_MAP = {
    "info": "information",
    "information": "information",
    "warning": "warning",
    "warn": "warning",
    "error": "error",
    "success": "information",
}


def notify_user(
    message: str,
    severity: str = "info",
    *,
    notify: Optional[Callable[..., None]] = None,
    app: Any = None,
) -> None:
    """把一条提示交给用户（没有通道时静默 —— 提示失败不能影响功能）。"""
    if notify is not None:
        try:
            notify(message, severity)
        except Exception:  # pragma: no cover - 提示通道异常不外溢
            pass
        return

    handler = getattr(app, "notify", None)
    if not callable(handler):
        return
    try:
        handler(message, severity=_SEVERITY_MAP.get(severity, "information"))
    except Exception:  # pragma: no cover - 同上
        pass
