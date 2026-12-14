"""宿主发请求的唯一出口（薄封装，不含重试/缓存 —— 那些是宿主与服务的职责）。

为什么要单独一个模块：``plugins`` 层不允许 import ``broca_tui.api``（架构守卫），HTTP
客户端由组合根以工厂形式注入。把「用什么方法、怎么关连接」收在这里，宿主就只需要
关心状态机，单测也能用 30 行的假客户端替掉整个网络层。
"""

from __future__ import annotations

from typing import Any, Callable, Mapping, Optional

__all__ = ["request_via"]


async def request_via(
    factory: Optional[Callable[[], Any]],
    method: str,
    path: str,
    *,
    params: Optional[Mapping[str, Any]] = None,
    data: Any = None,
) -> Any:
    """用注入的工厂发一次请求，**每次新建 + 关闭**客户端（避免连接泄漏）。

    Raises:
        RuntimeError: 宿主没有 HTTP 通道（组合根漏注入）。
        ValueError: 方法不在白名单里。
    """
    if factory is None:
        raise RuntimeError("宿主未配置 HTTP 工厂")
    client = factory()
    try:
        verb = method.upper()
        if verb == "GET":
            return await client.get(path, params=params)
        if verb == "PUT":
            return await client.put(path, data=data)
        if verb == "POST":
            return await client.post(path, data=data)
        if verb == "DELETE":
            return await client.delete(path, data=data)
        raise ValueError(f"不支持的 HTTP 方法: {method}")
    finally:
        close = getattr(client, "close", None)
        if callable(close):
            try:
                await close()
            except Exception:  # pragma: no cover - 关闭失败无害
                pass
