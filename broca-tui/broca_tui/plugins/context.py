"""``activate(context)`` 收到的上下文（TUI 版 ``ExtensionContext``）。

对齐 TS 的 ``ExtensionContext``（``contract.ts:105-127``），逐项说明 TUI 的等价物：

============================  ==================================================
TS                            TUI
============================  ==================================================
``manifest`` / ``extensionId`` 同名同义
``host``                      恒为 ``"tui"``（``TuiExtensionContext.HOST``）
``vue`` / ``ui`` / ``features`` 无等价物：终端没有组件运行时，扩展直接用 Textual widget
``platform``                  拆成 ``http``（REST 端口）+ ``notify``（提示）
``navigation``                不支持（插件不能接管屏幕跳转）
``contributions``             同名同义（:class:`TuiContributions`）
``onDispose(fn)``             同名同义（LIFO 注册，停用时执行）
============================  ==================================================

**扩展只通过这里拿到能力**：不读全局、不 import 宿主的私有模块，因此宿主换实现
不需要改扩展（G3 / F7）。
"""

from __future__ import annotations

from typing import Any, Callable, Optional

from broca_tui.core.disposable import Disposable, DisposableGroup, disposable, noop_disposable

__all__ = ["TuiExtensionContext"]


class TuiExtensionContext:
    """一个扩展激活期间的能力集合。

    Args:
        manifest: 该扩展的清单。
        contributions: 贡献点集合。
        group: 该扩展的撤销组。
        http: ``async (method, path, params=..., data=...) -> Any`` 的 REST 端口
            （由宿主注入，扩展不要自己 new ``APIClient``）。
        notify: ``(message, severity="info") -> None`` 的提示端口。
        app: Textual ``App``（只为 ``set_interval`` 提供定时器；扩展不应直接用它改 UI ——
            改 UI 一律走贡献点）。
        timer_factory: ``(seconds, callback) -> Timer``，测试可注入假定时器。
    """

    #: 本宿主标识（与 ``extension.json`` 的 hosts 取值一致）。
    HOST = "tui"

    def __init__(
        self,
        *,
        manifest: object,
        contributions: object,
        group: DisposableGroup,
        http: Optional[Callable[..., Any]] = None,
        notify: Optional[Callable[..., None]] = None,
        app: Any = None,
        timer_factory: Optional[Callable[[float, Callable[[], None]], Any]] = None,
        scope: Any = None,
        api_base_url: str = "",
        auth_token: str = "",
    ) -> None:
        self.manifest = manifest
        self.extension_id = str(getattr(manifest, "id", ""))
        self.host = self.HOST
        self.contributions = contributions
        #: 槽位作用域（``SlotScope``）：会话 id / runner 存活 / 刷新计数，只读 + 订阅。
        #: 宿主未注入时保持 ``None`` —— 扩展必须按「拿不到就不显示」处理。
        self.scope = scope
        #: 服务基址（如 ``http://127.0.0.1:9001``）与可选令牌 —— 扩展据此拼 WebSocket 地址
        #: （REST 走 :meth:`http_request`，但 ASR 是 WS，``http`` 端口表达不了）。
        self.api_base_url = str(api_base_url or "")
        self.auth_token = str(auth_token or "")
        self._group = group
        self._http = http
        self._notify = notify
        self._app = app
        self._timer_factory = timer_factory

    # -- 能力端口 ---------------------------------------------------------

    async def http_request(
        self,
        method: str,
        path: str,
        *,
        params: Optional[dict[str, Any]] = None,
        data: Any = None,
    ) -> Any:
        """发一次 REST 请求（走宿主注入的端口，不在扩展里新建客户端）。

        Raises:
            RuntimeError: 宿主没有提供 HTTP 端口（离线/未装配）。
        """
        if self._http is None:
            raise RuntimeError("宿主未提供 HTTP 端口")
        return await self._http(method, path, params=params, data=data)

    def notify(self, message: str, severity: str = "info") -> None:
        """提示用户（无端口时静默 —— 提示失败不该影响功能）。"""
        if self._notify is None:
            return
        try:
            self._notify(message, severity)
        except Exception:  # pragma: no cover - 提示通道的异常不能外溢
            pass

    # -- 生命周期 ---------------------------------------------------------

    def on_dispose(self, callback: Callable[[], None]) -> None:
        """登记一个停用回调（LIFO 执行；回调异常由宿主捕获）。"""
        self._group.add(disposable(callback, name=f"on_dispose:{self.extension_id}"), name="on_dispose")

    def set_interval(self, seconds: float, callback: Callable[[], None]) -> Disposable:
        """注册一个周期回调，返回撤销句柄（停用扩展时定时器必须一起停）。

        这是「轮询不得泄漏」的唯一入口：扩展不自己 ``threading.Timer``，
        否则停用后线程还在跑（G3 / F2）。
        """
        factory = self._timer_factory
        if factory is None and self._app is not None:
            def factory(interval: float, fn: Callable[[], None]) -> Any:  # noqa: ANN401
                return self._app.set_interval(interval, fn)

        if factory is None:
            return noop_disposable()

        timer = factory(seconds, callback)

        def _stop() -> None:
            try:
                timer.stop()
            except Exception:  # pragma: no cover - 定时器已停止/已销毁
                pass

        return self._group.add(disposable(_stop, name=f"interval:{self.extension_id}"), name="interval")
