"""voice-input 插件的测试装备：假录音源、假 ASR 客户端、**真的**本地 WS 服务端。

为什么需要一个真的 WS 服务端：计划 Task 4.2 的 AC3 要求「整条链路（取帧 → 16k s16le 单声道
上行 + 配置消息 → partial 仅回显、final 追加进输入框）在**没有麦克风**的机器上也能跑通」。
链路的证据必须来自「对面真的收到了什么」，所以这里起一个真 aiohttp WS 服务端，绑
``127.0.0.1:0``（系统分配的临时端口，不碰生产 9000/6868），测试内断言它收到的字节。

其余假件各有分工：

- ``FakeSource``：满足 Task 4.2.1 的端口形状，可编程吐帧、记录 ``stop()`` 次数
  （「离开页面是否释放设备」的取证件）；
- ``FakeAsrClient``：可编程触发 ``partial`` / ``final`` / ``error``，让「两次识别两段文本」
  「断线回可发送态」这类时序在一秒内确定；
- ``StubHost``：只提供 ``components.get(token)``，让 ``ChatInput`` 走真实的挂载路径而
  不需要真的插件宿主。
"""

from __future__ import annotations

import asyncio
import math
import struct
from pathlib import Path
from typing import Any, Callable, Optional

from textual.app import ComposeResult

from broca_tui.plugins.paths import load_extension_module
from broca_tui.widgets.input.chat_input import ChatInput
from tests._themed_app import ThemedApp

#: 仓库根与扩展根（与生产 ``resolve_extensions_root`` 解析到同一处）。
REPO_ROOT = Path(__file__).resolve().parents[2]
EXTENSIONS_ROOT = REPO_ROOT / "extensions"
VOICE_TUI_DIR = EXTENSIONS_ROOT / "voice-input" / "tui"

CSS_PATH = str(REPO_ROOT / "broca-tui" / "broca_tui" / "theme" / "app.tcss")


def _load(name: str, filename: str) -> Any:
    """按路径加载扩展里的兄弟模块（与生产宿主同一套机制）。"""
    return load_extension_module(VOICE_TUI_DIR / f"{filename}.py", f"voice-{name}-tests")


recording = _load("recording", "recording")
audio_input = _load("audio-input", "audio_input")
asr_client = _load("asr-client", "asr_client")
extension = _load("extension", "extension")

#: ``audio_input`` / ``extension`` 内部真正使用的 recording 模块实例
#: （``load_sibling_module`` 的 ``sys.modules`` 命中语义 → 与它们共享，patch 才生效）
import sys as _sys  # noqa: E402 - 必须在 _load 之后

shared_recording = _sys.modules.get("broca_tui_ext_voice_input__recording") or recording

MicButton = audio_input.MicButton
AsrClient = asr_client.AsrClient
build_asr_url = asr_client.build_asr_url
ProbeResult = shared_recording.ProbeResult
PcmFileSource = shared_recording.PcmFileSource
FRAME_BYTES = shared_recording.FRAME_BYTES


# ---------------------------------------------------------------------------
# 假件
# ---------------------------------------------------------------------------


class FakeSource:
    """满足 ``RecordingPort`` 的假源：手动吐帧、记录 stop 次数。"""

    def __init__(self) -> None:
        self._on_frame: Optional[Callable[[bytes], None]] = None
        self.active = False
        self.start_count = 0
        self.stop_count = 0

    @property
    def is_active(self) -> bool:
        return self.active

    def start(self, on_frame: Callable[[bytes], None]) -> None:
        self._on_frame = on_frame
        self.active = True
        self.start_count += 1

    def stop(self) -> None:
        if self.active:
            self.stop_count += 1
        self.active = False

    def emit(self, frame: bytes = b"\x01" * 32) -> None:
        """吐一帧（模拟采集线程回调）。"""
        if self._on_frame is not None and self.active:
            self._on_frame(frame)


class FakeAsrClient:
    """可编程的 ASR 客户端：``emit`` 触发下行事件，``send_audio_frame`` 记录上行帧。"""

    instances: list[FakeAsrClient] = []

    def __init__(self, url: str = "") -> None:
        self.url = url
        self.frames: list[bytes] = []
        self.connected = False
        self.closed = False
        self.ready = False
        self._on_event: Optional[Callable[[Any], None]] = None
        FakeAsrClient.instances.append(self)

    async def connect(self, on_event: Callable[[Any], None]) -> None:
        self._on_event = on_event
        self.connected = True

    async def send_audio_frame(self, frame: bytes) -> bool:
        if self.closed:
            return False
        self.frames.append(frame)
        return True

    async def close(self) -> None:
        self.closed = True

    def emit(self, event_type: str, text: str = "", message: str = "", state: str = "") -> None:
        if self._on_event is None:
            return
        self._on_event(
            asr_client.AsrEvent(type=event_type, text=text, message=message, state=state)
        )

    def ready_now(self) -> None:
        self.ready = True
        self.emit("status", state="ready")


class _ComponentRegistryStub:
    """只实现 ``get(token)`` —— ``ChatInput`` 需要的全部契约。"""

    def __init__(self, mapping: dict[str, Any]) -> None:
        self._mapping = mapping

    def get(self, token: str) -> Any:
        return self._mapping.get(token)


class StubHost:
    """提供 ``components`` 的最小宿主（让 ``ChatInput`` 走真实挂载路径）。"""

    def __init__(self, mapping: dict[str, Any]) -> None:
        self.components = _ComponentRegistryStub(mapping)


class RegistryHost:
    """用**真的** ``ComponentRegistry`` 的宿主（验证订阅/撤销语义，而不是桩）。"""

    def __init__(self, registry: Any) -> None:
        self.components = registry


# ---------------------------------------------------------------------------
# App 宿主
# ---------------------------------------------------------------------------


class ChatInputApp(ThemedApp):
    """只挂一个 ``ChatInput`` 的宿主；``host`` 决定有没有麦克风。"""

    CSS_PATH = CSS_PATH

    def __init__(self, *, host: Any = None, drafts: Optional[list[tuple[str, str]]] = None) -> None:
        super().__init__()
        self.extensions = host
        self.sent: list[tuple[str, str]] = drafts if drafts is not None else []
        self._input = ChatInput(id="chat-input")
        self._input.set_on_send(
            lambda text, agent, files=None: self.sent.append((text, agent))
        )

    def compose(self) -> ComposeResult:
        yield self._input

    @property
    def chat_input(self) -> ChatInput:
        return self._input


class MicApp(ThemedApp):
    """只挂一个 ``MicButton`` 的宿主（``MicText`` 冒泡到这里）。"""

    CSS_PATH = CSS_PATH

    def __init__(self, button: Any) -> None:
        super().__init__()
        self._button = button
        self.chunks: list[str] = []

    def compose(self) -> ComposeResult:
        yield self._button

    def on_mic_text(self, event: Any) -> None:
        self.chunks.append(event.chunk)


# ---------------------------------------------------------------------------
# 真的本地 ASR WS 服务端
# ---------------------------------------------------------------------------


class FakeAsrServer:
    """``/api/asr/stream`` 的本地真实实现（临时端口，测试内断言收到的字节）。

    Args:
        script: ``(type, text)`` 序列；收到 ``trigger_after_frames`` 个二进制帧后依次下发。
        final_state: 握手后先发的 ``status``（默认 ``ready``；传 ``loading`` 模拟未就绪）。
    """

    def __init__(
        self,
        *,
        script: tuple[tuple[str, str], ...] = (("partial", "帮我看"), ("final", "帮我看一下")),
        trigger_after_frames: int = 2,
        final_state: str = "ready",
        close_after_script: bool = False,
    ) -> None:
        self.script = script
        self.trigger_after_frames = trigger_after_frames
        self.final_state = final_state
        self.close_after_script = close_after_script
        self.texts: list[str] = []
        self.frames: list[bytes] = []
        self.connections = 0
        self._runner: Any = None
        self._site: Any = None
        self.url = ""
        self._script_done = False

    async def start(self) -> "FakeAsrServer":
        from aiohttp import web

        app = web.Application()
        app.router.add_get("/api/asr/stream", self._handle)
        self._runner = web.AppRunner(app)
        await self._runner.setup()
        self._site = web.TCPSite(self._runner, "127.0.0.1", 0)
        await self._site.start()
        port = self._site._server.sockets[0].getsockname()[1]  # noqa: SLF001 - aiohttp 无公开端口
        self.url = f"http://127.0.0.1:{port}"
        return self

    async def stop(self) -> None:
        if self._runner is not None:
            await self._runner.cleanup()
            self._runner = None

    async def _handle(self, request: Any) -> Any:
        from aiohttp import web

        ws = web.WebSocketResponse()
        await ws.prepare(request)
        self.connections += 1
        await ws.send_json({"type": "status", "state": self.final_state})
        async for message in ws:
            if isinstance(message.data, str):
                self.texts.append(message.data)
                continue
            self.frames.append(message.data)
            if (
                not self._script_done
                and len(self.frames) >= self.trigger_after_frames
                and self.script
            ):
                self._script_done = True
                for event_type, text in self.script:
                    await ws.send_json({"type": event_type, "text": text})
                if self.close_after_script:
                    await ws.close()
        return ws

    # -- 断言辅助 ---------------------------------------------------------

    @property
    def asr_url(self) -> str:
        """给 ``MicButton(asr_url=...)`` 用（基址 + ``/api/asr/stream``）。"""
        return f"{self.url}/api/asr/stream"


def write_pcm_sine(path: Path, *, seconds: float = 1.0, rate: int = 16000) -> Path:
    """写一段 16k/单声道/s16le 的正弦波 PCM（当「麦克风输入」用）。"""
    frames = int(seconds * rate)
    data = bytearray()
    for i in range(frames):
        value = int(12000 * math.sin(2 * math.pi * 440 * i / rate))
        data += struct.pack("<h", value)
    path.write_bytes(bytes(data))
    return path


async def wait_until(predicate: Callable[[], bool], timeout: float = 5.0) -> bool:
    """轮询等待条件成立（不用固定 sleep）。"""
    import time

    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        await asyncio.sleep(0.01)
    return predicate()
