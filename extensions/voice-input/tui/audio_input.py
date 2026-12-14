"""麦克风按钮 widget —— ``extensions/voice-input/src/frontend/AudioInput.vue`` 的 TUI 等价物。

契约（与 Web 侧逐条对齐，计划 Task 4.2 的关键决策）：

1. **只有被注册时才存在**：``activate()`` 在探测失败时**不注册** ``AudioInput`` 贡献，
   于是输入框渲染成「没有麦克风」——停用扩展 = 麦克风消失，核心不需要开关。
2. **录制不阻塞事件循环**：帧由 Task 4.2.1 的端口在**独立线程/子进程**采集，回调里
   只用 ``loop.call_soon_threadsafe`` 把帧塞进有界队列，再由事件循环里的发送任务
   ``await ws.send_bytes()``。队列满就丢帧（实时音频宁可丢也不要积压）。
3. **``partial`` 只做状态条回显，``final`` 才追加进草稿**（Web 的 ``appendText``／
   ``flushPartial`` 语义），且发完 final 立刻清空 partial，避免同一句重复插入。
4. **失败回可发送态**：ASR 断开/未就绪/送帧失败 → 停采集、清 partial、状态条给出原因，
   界面不停在「录音中」（G4 / F3 / F7）。
5. **卸载/发送前收尾**：``commit_and_stop()`` 先落残句再释放；``stop()`` 只释放采集。
   订阅（``connect``）的生命周期 = 一次录音会话，卸载时一起关掉 —— Web 上「把 detach
   写在 stop 里导致第二次录音永远识别不出字」的坑，在 TUI 用「每次 start 新建客户端」规避。
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Callable, Optional

from textual.app import ComposeResult
from textual.containers import Horizontal
from textual.message import Message
from textual.widgets import Button, Label

from broca_tui.plugins.paths import load_sibling_module

logger = logging.getLogger(__name__)

_asr = load_sibling_module(__file__, "asr_client")
_recording = load_sibling_module(__file__, "recording")

AsrEvent = _asr.AsrEvent
AsrClient = _asr.AsrClient
build_asr_url = _asr.build_asr_url
ProbeResult = _recording.ProbeResult
probe_backend = _recording.probe_backend
build_source = _recording.build_source
reset_probe_cache = _recording.reset_probe_cache

__all__ = ["MicButton", "MicText"]

#: 上行队列上限（约 5 秒音频）：满了丢帧，不积压 —— 实时语音要的是「最新」。
MAX_QUEUED_FRAMES = 50


class MicText(Message):
    """一段已确定的识别文本（父组件负责追加到草稿末尾）。"""

    def __init__(self, chunk: str) -> None:
        """Args: ``chunk`` 为 ``final``（或收尾时的残句）文本。"""
        super().__init__()
        self.chunk = chunk


class MicButton(Horizontal):
    """麦克风按钮 + 状态条。

    Args:
        probe: ``() -> ProbeResult``；默认 Task 4.2.1 的一次性探测（测试可注入）。
        source_factory: ``(ProbeResult) -> RecordingPort``；默认按探测结果装配。
        client_factory: ``(url) -> AsrClient``；默认用 ``aiohttp`` 连真实服务。
        asr_url: ASR WebSocket 地址（宿主的服务基址拼出来）。
        notify: 降级/错误提示端口（``(message, severity) -> None``）。
    """

    DEFAULT_CSS = """
    MicButton {
        height: auto;
        width: auto;
    }
    MicButton #voice-button {
        min-width: 8;
        border: none;
        background: $broca-gray-100;
    }
    MicButton #voice-button.recording {
        color: $error;
    }
    MicButton #voice-status {
        color: $broca-gray-600;
    }
    MicButton #voice-status.error {
        color: $error;
    }
    """

    def __init__(
        self,
        *,
        probe: Optional[Callable[[], Any]] = None,
        source_factory: Optional[Callable[[Any], Any]] = None,
        client_factory: Optional[Callable[[str], Any]] = None,
        asr_url: str = "",
        notify: Optional[Callable[..., None]] = None,
        **kwargs: Any,
    ) -> None:
        kwargs.setdefault("id", "audio-input")
        super().__init__(**kwargs)
        # 默认值用「调用时再取模块属性」的 lambda：测试 patch 兄弟模块的
        # ``probe_backend`` 就能换掉探测，不需要再 patch 本模块的别名。
        self._probe = probe or (lambda: _recording.probe_backend())
        self._source_factory = source_factory or (lambda result: _recording.build_source(result))
        self._client_factory = client_factory
        self._asr_url = asr_url
        self._notify = notify
        self._source: Any = None
        self._client: Any = None
        self._frames: Optional[asyncio.Queue] = None
        self._pump_task: Optional[asyncio.Task] = None
        self._loop: Any = None
        self._partial = ""
        self._error = ""
        self._recording = False
        self._starting = False
        #: 采集/上行是否仍在进行（``stop()`` 幂等的唯一判据）
        self._capture_active = False

    # -- 渲染 -------------------------------------------------------------

    def compose(self) -> ComposeResult:
        yield Button("🎤", id="voice-button", classes="voice-button")
        status = Label("", id="voice-status")
        status.display = False
        yield status

    def on_mount(self) -> None:
        self._loop = asyncio.get_running_loop()

    def on_unmount(self) -> None:
        """离开页面：**同步**释放采集，再排一个任务关连接。

        为什么不直接 ``run_worker(self.stop())``：widget 卸载后 ``run_worker`` 可能被拒
        （实测报 ``coroutine 'MicButton.stop' was never awaited``），于是设备一直开着 ——
        麦克风常亮正是要防的那个 bug。所以「停设备」必须同步做完，只有 ``close()``
        这种异步收尾才排任务。
        """
        self._recording = False
        self._partial = ""
        self._capture_active = False
        source, self._source = self._source, None
        if source is not None:
            try:
                source.stop()
            except Exception:  # pragma: no cover - 释放失败不能阻止卸载
                logger.debug("卸载时停止录音源失败", exc_info=True)
        pump, self._pump_task = self._pump_task, None
        if pump is not None:
            pump.cancel()
        client, self._client = self._client, None
        if client is not None and self._loop is not None:
            try:
                self._loop.create_task(client.close())
            except Exception:  # pragma: no cover - 事件循环已关闭
                pass

    # -- 只读视图（测试/父组件） -----------------------------------------

    @property
    def is_recording(self) -> bool:
        """是否正在采集（父组件据此决定发送前是否要收尾）。"""
        return self._recording

    @property
    def partial_text(self) -> str:
        """当前 partial 回显文本（不写进草稿）。"""
        return self._partial

    @property
    def error_text(self) -> str:
        """当前错误文案（空串 = 无错误）。"""
        return self._error

    # -- 交互 -------------------------------------------------------------

    def on_button_pressed(self, event: Button.Pressed) -> None:
        if event.button.id == "voice-button":
            event.stop()
            self.run_worker(self.toggle())

    async def toggle(self) -> None:
        """点一下开始、再点一下收尾（与 Web 的 ``toggle`` 一致）。"""
        if self._recording:
            await self.commit_and_stop()
            return
        if self._starting:
            return
        self._starting = True
        try:
            await self.start()
        finally:
            self._starting = False

    async def start(self) -> None:
        """开始录音；不可用时只提示一次，不抛异常。"""
        self._error = ""
        self._set_status()
        result = await self._call(self._probe)
        if not getattr(result, "available", False):
            reason = str(getattr(result, "reason", "") or "没有可用的录音后端")
            self._fail(f"语音输入不可用：{reason}", notify=True)
            return

        try:
            self._client = await self._connect_client()
            source = self._source_factory(result)
            source.start(self._on_frame)
        except Exception as exc:
            await self._teardown()
            self._fail(f"语音输入启动失败：{exc}", notify=True)
            return

        self._source = source
        self._capture_active = True
        self._recording = True
        self._set_status()
        self._pump_task = asyncio.create_task(self._pump_frames())

    async def stop(self) -> None:
        """只释放采集与连接（幂等）；不落残句。"""
        self._recording = False
        self._partial = ""
        if not self._capture_active and self._client is None:
            self._set_status()
            return
        self._capture_active = False
        await self._teardown()
        self._set_status()

    async def commit_and_stop(self) -> str:
        """先落残句再释放采集（发送前 / 卸载前调用），返回被落下的残句。

        返回文本而不是自己 post 消息：父组件（``ChatInput``）要**在发送前**把残句拼进
        草稿，而 ``post_message`` 是异步投递，发完立刻读草稿会读到旧值。
        """
        chunk = self._take_partial()
        await self.stop()
        return chunk

    # -- 内部 -------------------------------------------------------------

    async def _call(self, func: Callable[..., Any]) -> Any:
        """同步探测放到线程里跑（探测最长 1.5s，不能卡界面）。"""
        if asyncio.iscoroutinefunction(func):
            return await func()
        return await asyncio.get_running_loop().run_in_executor(None, func)

    async def _connect_client(self) -> Any:
        url = self._asr_url
        if self._client_factory is not None:
            client = self._client_factory(url)
            await self._await_maybe(client.connect(self._on_asr_event))
            return client
        client = AsrClient(url)
        await client.connect(self._on_asr_event)
        return client

    async def _await_maybe(self, value: Any) -> None:
        if asyncio.iscoroutine(value):
            await value

    def _on_frame(self, frame: bytes) -> None:
        """**采集线程**里的回调：只做一次线程安全的入队，绝不做 IO。"""
        loop = self._loop
        if loop is None or not self._capture_active:
            return
        try:
            loop.call_soon_threadsafe(self._enqueue_frame, frame)
        except RuntimeError:  # 事件循环已关闭（卸载竞态）
            pass

    def _enqueue_frame(self, frame: bytes) -> None:
        queue = self._frames
        if queue is None:
            queue = self._frames = asyncio.Queue(maxsize=MAX_QUEUED_FRAMES)
        try:
            queue.put_nowait(frame)
        except asyncio.QueueFull:
            logger.debug("ASR 上行队列满，丢帧（实时音频宁可丢也不要积压）")

    async def _pump_frames(self) -> None:
        """把队列里的帧送给 ASR（事件循环里唯一的上行出口）。"""
        while self._capture_active:
            queue = self._frames
            if queue is None:
                await asyncio.sleep(0.01)
                continue
            try:
                frame = await asyncio.wait_for(queue.get(), timeout=0.1)
            except asyncio.TimeoutError:
                continue
            client = self._client
            if client is None:
                continue
            try:
                await client.send_audio_frame(frame)
            except Exception as exc:  # 上行失败：退回可发送态
                self._handle_error(f"音频上行失败：{exc}")
                return

    def _on_asr_event(self, event: Any) -> None:
        """ASR 下行事件（在事件循环里被调用）。"""
        event_type = getattr(event, "type", "")
        if event_type == "partial":
            self._partial = str(getattr(event, "text", "") or "")
            self._set_status()
        elif event_type == "final":
            self._partial = ""
            self._set_status()
            chunk = str(getattr(event, "text", "") or "")
            if chunk:
                self.post_message(MicText(chunk))
        elif event_type == "error":
            self._handle_error(str(getattr(event, "message", "") or "语音识别错误"))

    def _handle_error(self, message: str) -> None:
        """链路出错：停采集、清 partial、给出原因（不停在「录音中」）。"""
        self._fail(message)
        self.run_worker(self.stop())

    def _fail(self, message: str, *, notify: bool = False) -> None:
        self._error = message
        self._set_status()
        if notify:
            self._send_notice(message)

    def _send_notice(self, message: str) -> None:
        handler = self._notify
        if handler is None:
            return
        try:
            handler(message, "warning")
        except Exception:  # pragma: no cover - 提示通道异常不外溢
            pass

    def _take_partial(self) -> str:
        """取走并清空残句（``commit_and_stop`` 的第一半）。"""
        chunk, self._partial = self._partial, ""
        self._set_status()
        return chunk

    async def _teardown(self) -> None:
        """停采集 / 停上行任务 / 关连接（三者都可重入）。"""
        source, self._source = self._source, None
        if source is not None:
            try:
                source.stop()
            except Exception:  # pragma: no cover - 释放失败不影响后续
                logger.debug("停止录音源失败", exc_info=True)

        pump, self._pump_task = self._pump_task, None
        if pump is not None:
            pump.cancel()
            try:
                await pump
            except (asyncio.CancelledError, Exception):  # noqa: BLE001 - 取消路径不抛
                pass

        client, self._client = self._client, None
        if client is not None:
            try:
                await client.close()
            except Exception:  # pragma: no cover - 已断开
                pass
        self._frames = None

    def _set_status(self) -> None:
        """状态条：错误 > 录音中（partial 或「正在聆听」）> 隐藏。"""
        try:
            status = self.query_one("#voice-status", Label)
            button = self.query_one("#voice-button", Button)
        except Exception:  # pragma: no cover - 尚未挂载
            return
        button.set_class(self._recording, "recording")
        button.label = "⏹" if self._recording else "🎤"
        if self._error:
            status.update(f"⚠️ {self._error}")
            status.set_class(True, "error")
            status.display = True
        elif self._recording:
            status.update(self._partial or "正在聆听...")
            status.set_class(False, "error")
            status.display = True
        else:
            status.update("")
            status.set_class(False, "error")
            status.display = False
