"""widget 生命周期收尾：异步资源（``APIClient`` / aiohttp session）的关闭。

## 为什么需要

``broca_tui.api.*`` 的每个门面都持有一个 ``aiohttp.ClientSession``（`APIClient`）。
widget 里 ``self._api = api or XxxAPI()`` 这种「随 widget 新建」的写法，如果卸载时
不关，session 只能等 GC —— aiohttp 会通过 asyncio logger 报：

    Unclosed client session
    client_session: <aiohttp.client.ClientSession object at 0x...>

这条是 ``logger.error``，在 TUI 里既污染日志、又（修复前）会糊在界面上
（见 :mod:`broca_tui.core.terminal_logs`）。所以**自建的 API 必须在 ``on_unmount``
里关掉**；调用方注入的 API 归调用方管，别在这里关（会打断调用方后续使用）。

## 为什么不能直接 ``await self._api.close()``

``on_unmount`` 是同步钩子（Textual 卸载时不等待协程），而且卸载可能发生在
应用退出、事件循环即将关闭的时刻。这里统一用「提交到当前循环、提交不了就丢弃」：

* 有运行中的循环 → ``asyncio.ensure_future(close())``，不阻塞卸载；
* 循环已关闭（解释器退出）→ 丢弃协程并 ``close()`` 掉它，避免
  ``coroutine was never awaited`` 的 RuntimeWarning。
"""

from __future__ import annotations

import asyncio
import inspect
from typing import Any

__all__ = ["close_api_soon"]


def close_api_soon(api: Any) -> bool:
    """把 ``api.close()`` 提交到当前事件循环；返回是否真的发起了关闭。

    参数可以是任何带 ``close()`` 的对象（``APIClient`` / ``SessionAPI`` / 测试替身）。
    没有 ``close()``（比如只读替身）时安静返回 ``False``，绝不抛异常 ——
    卸载路径上的异常会打断 Textual 的清理流程。
    """
    close = getattr(api, "close", None)
    if not callable(close):
        return False

    try:
        result = close()
    except Exception:
        return False

    if not inspect.isawaitable(result):
        return True

    try:
        asyncio.ensure_future(result)
    except RuntimeError:
        # 没有运行中的事件循环：丢弃这个协程（否则会报 "never awaited"）
        discard = getattr(result, "close", None)
        if callable(discard):
            discard()
        return False
    return True
