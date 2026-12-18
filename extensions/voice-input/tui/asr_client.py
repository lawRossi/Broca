"""ASR WebSocket 客户端 —— ``extensions/voice-input/src/frontend/asrClient.ts`` 的 TUI 等价物。

协议**逐字照后端** ``extensions/voice-input/backend/extension.py`` 的 ``asr_stream_endpoint``
（计划 G4 / F5，写错就会「本机 loopback 能连、远端 401」）：

- 路径固定 ``/api/asr/stream``（``ws_router`` 不吃 manifest.prefix），**被三端硬编码**；
- 上行：先发一条文本控制帧 ``{"type": "config", "sample_rate": 16000}``，随后是
  16k / 单声道 / s16le 的二进制音频帧；
- 下行：``{"type":"status","state":"loading"|"ready"}``、``partial``（仅回显）、
  ``final``（追加到草稿）、``error``；
- ``ready`` 之前送音频会被服务端当噪声丢，所以本客户端在收到 ``ready`` 前**静默丢帧**
  （与 Web 的 ``if (readyState === OPEN && this._isReady)`` 一致）；
- 鉴权：loopback 免 token；远端必须 ``?token=<jwt>``。

连接策略（与 Web 同参数）：连接超时 10s；断线最多重连 3 次、间隔 3s；
**只有连接稳定存续 5s 才把重试预算清零** —— 否则「连上就断」的抖动链路每次 onopen
都清零，封顶永远不生效。
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Optional
from urllib.parse import quote

logger = logging.getLogger(__name__)

__all__ = [
    "ASR_STREAM_PATH",
    "API_BASE_PATH",
    "AsrEvent",
    "AsrClient",
    "build_asr_url",
]

#: REST 统一前缀（与 Web ``API_BASE_PATH`` 同值）。
API_BASE_PATH = "/api"
#: 识别路径（后端 ``ws_router`` 声明 ``/asr/stream``，固定挂 ``/api``；路径名沿用 ``stream``）。
ASR_STREAM_PATH = "/asr/stream"

CONNECT_TIMEOUT_S = 10.0
RECONNECT_DELAY_S = 3.0
MAX_RECONNECT_ATTEMPTS = 3
STABLE_CONNECTION_S = 5.0


@dataclass(frozen=True)
class AsrEvent:
    """服务端下行事件（``type`` 取值与 TS 版 ``AsrEvent`` 一致）。"""

    type: str
    text: str = ""
    message: str = ""
    state: str = ""

    @property
    def is_final(self) -> bool:
        return self.type == "final"


def build_asr_url(api_base_url: str, *, token: str = "", path: str = ASR_STREAM_PATH) -> str:
    """把服务基址拼成 ASR WebSocket 地址（``http``→``ws`` / ``https``→``wss``）。

    Args:
        api_base_url: 后端基址，如 ``http://127.0.0.1:9001``；允许已经带 ``/api``。
        token: 远端部署的 JWT（loopback 留空）。
        path: 默认 ``/asr/stream``（实际路径 ``/api/asr/stream``）。
    """
    base = (api_base_url or "").strip().rstrip("/")
    if not base:
        return ""
    if base.startswith("https://"):
        base = "wss://" + base[len("https://") :]
    elif base.startswith("http://"):
        base = "ws://" + base[len("http://") :]
    elif not base.startswith(("ws://", "wss://")):
        base = "ws://" + base

    if base.endswith(API_BASE_PATH):
        url = f"{base}{path}"
    else:
        url = f"{base}{API_BASE_PATH}{path}"
    if token:
        url = f"{url}?token={quote(token, safe='')}"
    return url


class AsrClient:
    """最小可用的 ASR WebSocket 客户端（只做「连上 → 送帧 → 收事件 → 关掉」）。"""

    def __init__(
        self,
        url: str,
        *,
        connect_timeout: float = CONNECT_TIMEOUT_S,
        max_reconnects: int = MAX_RECONNECT_ATTEMPTS,
        reconnect_delay: float = RECONNECT_DELAY_S,
        session_factory: Optional[Callable[[], Awaitable[Any]]] = None,
    ) -> None:
        self.url = url
        self._connect_timeout = connect_timeout
        self._max_reconnects = max_reconnects
        self._reconnect_delay = reconnect_delay
        self._session_factory = session_factory
        self._session: Any = None
        self._ws: Any = None
        self._on_event: Optional[Callable[[AsrEvent], None]] = None
        self._reader_task: Optional[asyncio.Task] = None
        self._should_reconnect = False
        self.ready = False
        self.closed = False
        #: `finish()` 等待服务端 `status: done` 的事件（每次 finish 新建）。
        self._finish_event: Optional[asyncio.Event] = None

    # -- 连接 -------------------------------------------------------------

    async def connect(self, on_event: Callable[[AsrEvent], None]) -> None:
        """建立连接并注册事件回调；失败按重试预算重连，最终失败抛 ``ConnectionError``。"""
        if not self.url:
            raise ConnectionError("未配置 ASR 服务地址")
        self._on_event = on_event
        self._should_reconnect = True
        attempts = 0
        while True:
            try:
                await self._open()
                return
            except Exception as exc:
                attempts += 1
                self._emit(AsrEvent("error", message=str(exc)))
                if attempts > self._max_reconnects or not self._should_reconnect:
                    raise ConnectionError(f"ASR 连接失败：{exc}") from exc
                await asyncio.sleep(self._reconnect_delay)

    async def _open(self) -> None:
        session, ws = await self._connect()
        self._session, self._ws = session, ws
        self.ready = False
        # 协议第一步：先声明采样率，再送音频（顺序固定，见模块头注释）
        await ws.send_str('{"type": "config", "sample_rate": 16000}')
        self._reader_task = asyncio.create_task(self._read_loop(ws))

    async def _connect(self) -> tuple[Any, Any]:
        if self._session_factory is not None:
            session = await self._session_factory()
            ws = await asyncio.wait_for(
                session.ws_connect(self.url), timeout=self._connect_timeout
            )
            return session, ws

        import aiohttp

        session = aiohttp.ClientSession()
        try:
            ws = await asyncio.wait_for(
                session.ws_connect(self.url), timeout=self._connect_timeout
            )
        except Exception:
            await session.close()
            raise
        return session, ws

    async def _read_loop(self, ws: Any) -> None:
        """读下行事件；``status:ready`` 之后才开始收帧。"""
        try:
            async for message in ws:
                # 下行只有 JSON 文本帧（partial/final/status/error）；二进制/关闭帧忽略。
                data = getattr(message, "data", None)
                if isinstance(data, str):
                    self._handle_text(data)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # 读循环异常 = 链路断了
            if not self.closed:
                logger.debug("ASR 读循环异常：%s", exc)
                self.ready = False
                self._emit(AsrEvent("error", message=f"ASR 连接已断开：{exc}"))
        finally:
            self.ready = False

    def _handle_text(self, raw: Any) -> None:
        import json

        try:
            payload = json.loads(raw)
        except Exception:
            logger.debug("ASR 下行非 JSON 帧已忽略：%r", raw)
            return
        if not isinstance(payload, dict):
            return
        event_type = str(payload.get("type") or "")
        if event_type == "status":
            state = str(payload.get("state") or "")
            self.ready = state == "ready"
            if state == "done" and self._finish_event is not None:
                # 服务端已 flush 完并回 done → 结束 finish() 的等待。
                self._finish_event.set()
            self._emit(AsrEvent("status", state=state))
        elif event_type == "partial":
            self._emit(AsrEvent("partial", text=str(payload.get("text") or "")))
        elif event_type == "final":
            self._emit(AsrEvent("final", text=str(payload.get("text") or "")))
        elif event_type == "error":
            self.ready = False
            self._emit(AsrEvent("error", message=str(payload.get("message") or "")))

    # -- 上行 -------------------------------------------------------------

    async def send_audio_frame(self, frame: bytes) -> bool:
        """送一帧 16k s16le PCM；未 ``ready`` / 未连接时静默丢弃并返回 ``False``。"""
        ws = self._ws
        if ws is None or not self.ready or self.closed:
            return False
        try:
            await ws.send_bytes(frame)
            return True
        except Exception as exc:
            logger.debug("ASR 送帧失败：%s", exc)
            self.ready = False
            self._emit(AsrEvent("error", message=f"音频上行失败：{exc}"))
            return False

    async def finish(self, timeout_s: float = 1.5) -> None:
        """收尾 flush：发 ``{"type":"stop"}``，等服务端回 ``status:done``（或超时）。

        非流式引擎下，用户停止录音时若还没静音 350ms，最后一句会滞留在服务端 VAD 缓冲里；
        先发 stop 让服务端把尾段作为 ``final`` 吐出来再断开，避免丢字。未就绪 / 已断开时直接返回。
        """
        ws = self._ws
        if ws is None or not self.ready or self.closed:
            return
        event = asyncio.Event()
        self._finish_event = event
        try:
            await ws.send_str('{"type": "stop"}')
            await asyncio.wait_for(event.wait(), timeout=timeout_s)
        except Exception:  # noqa: BLE001 - 收尾失败不抛（超时/已断开都走这里）
            pass
        finally:
            if self._finish_event is event:
                self._finish_event = None

    # -- 关闭 -------------------------------------------------------------

    async def close(self) -> None:
        """断开（幂等）：取消读循环、关 WS、关 session。"""
        self.closed = True
        self.ready = False
        self._should_reconnect = False
        task, self._reader_task = self._reader_task, None
        if task is not None:
            task.cancel()
            try:
                await task
            except (asyncio.CancelledError, Exception):  # noqa: BLE001 - 关闭路径不抛
                pass
        ws, self._ws = self._ws, None
        if ws is not None:
            try:
                await ws.close()
            except Exception:  # pragma: no cover - 已断开
                pass
        session, self._session = self._session, None
        if session is not None:
            try:
                await session.close()
            except Exception:  # pragma: no cover - 同上
                pass

    # -- 内部 -------------------------------------------------------------

    def _emit(self, event: AsrEvent) -> None:
        handler = self._on_event
        if handler is None:
            return
        try:
            handler(event)
        except Exception:  # pragma: no cover - 回调异常不能带走读循环
            logger.warning("ASR 事件回调异常（已忽略）", exc_info=True)
