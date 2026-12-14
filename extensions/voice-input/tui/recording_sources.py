"""录音采集实现层：线程化基类 + 三个实现（Task 4.2.1，从 recording.py 拆出）。

拆分的唯一原因是 ``docs/tui-coding-standards.md`` §2「任何源文件 ≤500 行」。职责边界：
**这里只放「怎么从设备/命令/文件里取帧」**，不放「探测策略」与「装配」
（那两件事在 ``recording.py``，它通过 ``load_sibling_module(__file__, "recording_sources")``
加载本模块）。

依赖方向是单向的：``recording.py`` → ``recording_sources.py``（本模块**不**反向加载
``recording``，否则两个兄弟模块会互相加载出两份副本、探测缓存各存一份）。
帧格式常量与后端名常量定义在**本模块**（它们的最底层使用者在这里），由 ``recording.py``
原样再导出，公开 API 因此保持不变。
"""

from __future__ import annotations

import logging
import platform
import queue
import shutil
import subprocess
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

# 帧格式常量（对外契约：Task 4.2.2 的 ASR 客户端按这些值切帧）
SAMPLE_RATE = 16000
CHANNELS = 1
SAMPLE_WIDTH = 2  # s16le
FRAME_MS = 100
FRAME_BYTES = SAMPLE_RATE * FRAME_MS // 1000 * SAMPLE_WIDTH  # 3200

BACKEND_SOUNDDEVICE = "sounddevice"
BACKEND_FFMPEG = "ffmpeg"
BACKEND_ARECORD = "arecord"
BACKEND_SOX = "sox"
COMMAND_BACKENDS: tuple[str, ...] = (BACKEND_FFMPEG, BACKEND_ARECORD, BACKEND_SOX)

OnFrame = Callable[[bytes], None]

_QUEUE_MAXSIZE = 256
_JOIN_TIMEOUT_S = 2.0


def _read_exact(stream: Any, size: int) -> bytes | None:
    """从 pipe 读满 ``size`` 字节；EOF 返回 ``None``（残缺尾巴补零后仍算一帧）。"""
    buffer = bytearray()
    while len(buffer) < size:
        try:
            chunk = stream.read(size - len(buffer))
        except (ValueError, OSError):  # 管道已被 stop() 关闭
            return None
        if not chunk:
            if not buffer:
                return None
            buffer.extend(b"\x00" * (size - len(buffer)))
            return bytes(buffer)
        buffer.extend(chunk)
    return bytes(buffer)


def _to_pcm16_bytes(data: Any) -> bytes:
    """把 ``sounddevice`` 回调里的 indata（numpy int16 数组）转成 s16le 字节。"""
    to_bytes = getattr(data, "tobytes", None)
    return to_bytes() if callable(to_bytes) else bytes(data)


def import_sounddevice() -> Any | None:
    """lazy import：没装可选依赖时返回 None，而不是让 TUI 启动 ImportError。"""
    try:
        import sounddevice  # noqa: PLC0415 - 可选依赖必须延迟导入
    except Exception:  # noqa: BLE001 - PortAudio 缺失/加载失败都算「不可用」
        return None
    return sounddevice


class ThreadedFrameSource:
    """把「读源」与「调调用方回调」拆成两个线程，中间用有界队列解耦。

    子类只需实现 ``_open`` / ``_produce`` / ``_finish``；``start`` / ``stop`` / 队列交接都在这里。
    """

    name = "source"

    def __init__(self, *, frame_bytes: int = FRAME_BYTES) -> None:
        self._frame_bytes = frame_bytes
        self._queue: queue.Queue[bytes | None] = queue.Queue(maxsize=_QUEUE_MAXSIZE)
        self._stop = threading.Event()
        self._lock = threading.Lock()
        self._producer: threading.Thread | None = None
        self._consumer: threading.Thread | None = None
        self._active = False
        self._error: BaseException | None = None
        self.dropped_frames = 0

    @property
    def is_active(self) -> bool:
        return self._active

    @property
    def error(self) -> BaseException | None:
        """生产者线程里最后一次未预期异常（诊断用，不参与控制流）。"""
        return self._error

    def start(self, on_frame: OnFrame) -> None:
        with self._lock:
            if self._active:
                return
            self._stop.clear()
            self._error = None
            self._open()  # 打开失败就抛给调用方（探测侧会兜住）
            self._active = True
            self._consumer = threading.Thread(
                target=self._consume, args=(on_frame,), name=f"{self.name}-consumer", daemon=True
            )
            self._producer = threading.Thread(
                target=self._run_producer, name=f"{self.name}-producer", daemon=True
            )
            self._consumer.start()
            self._producer.start()

    def stop(self) -> None:
        with self._lock:
            if not self._active and self._producer is None and self._consumer is None:
                return  # 幂等：从未启动 / 已经停过
            self._active = False
            self._stop.set()
            producer, consumer = self._producer, self._consumer
            self._producer = None
            self._consumer = None
        self._safe_finish()
        self._put_sentinel()
        current = threading.current_thread()
        for thread in (producer, consumer):
            if thread is not None and thread is not current:
                thread.join(timeout=_JOIN_TIMEOUT_S)

    # 子类钩子：_open 打不开就抛（= 该后端不可用）；_finish 必须幂等
    def _open(self) -> None: ...

    def _produce(self) -> None: ...

    def _finish(self) -> None: ...

    def _run_producer(self) -> None:
        try:
            self._produce()
        except BaseException as exc:  # noqa: BLE001 - 采集线程不能把异常泄给解释器
            self._error = exc
            if not self._stop.is_set():
                logger.warning("录音后端 %s 采集中止：%s", self.name, exc)
        finally:
            self._safe_finish()
            self._put_sentinel()

    def _safe_finish(self) -> None:
        try:
            self._finish()
        except Exception:  # noqa: BLE001 - 释放失败不影响 stop() 幂等
            logger.warning("录音后端 %s 释放失败", self.name, exc_info=True)

    def _emit(self, frame: bytes) -> bool:
        """把一帧塞进队列；``stop()`` 之后返回 False（生产者据此退出）。"""
        while not self._stop.is_set():
            try:
                self._queue.put(frame, timeout=0.05)
                return True
            except queue.Full:
                continue
        return False

    def _put_sentinel(self) -> None:
        while True:
            try:
                self._queue.put_nowait(None)
                return
            except queue.Full:
                try:  # 队列满：先丢最旧的一帧，保证哨兵一定进得去
                    self._queue.get_nowait()
                except queue.Empty:
                    logger.debug("录音队列竞态：哨兵未入队")

    def _consume(self, on_frame: OnFrame) -> None:
        while True:
            try:
                item = self._queue.get(timeout=0.1)
            except queue.Empty:
                if self._stop.is_set() and self._queue.empty():
                    return
                continue
            if item is None:
                return
            try:
                on_frame(item)
            except Exception:  # noqa: BLE001 - 单帧回调失败不能带走采集线程
                logger.warning("录音帧回调异常（已忽略，采集继续）", exc_info=True)


class SoundDeviceSource(ThreadedFrameSource):
    """PortAudio 回调线程只做累积+切帧+非阻塞入队；回调调用方发生在消费者线程。"""

    name = BACKEND_SOUNDDEVICE

    def __init__(
        self,
        module: Any = None,
        *,
        device: Any = None,
        frame_bytes: int = FRAME_BYTES,
        blocksize: int | None = None,
    ) -> None:
        super().__init__(frame_bytes=frame_bytes)
        self._module = module
        self._device = device
        self._blocksize = blocksize if blocksize is not None else SAMPLE_RATE // 20  # 50ms
        self._stream: Any = None
        self._stream_lock = threading.Lock()
        self._buffer = bytearray()

    def _require_module(self) -> Any:
        if self._module is None:
            self._module = import_sounddevice()
        if self._module is None:
            raise RuntimeError("sounddevice 未安装（可选依赖：pip install 'broca-tui[voice]'）")
        return self._module

    def _open(self) -> None:
        stream = self._require_module().InputStream(
            samplerate=SAMPLE_RATE,
            channels=CHANNELS,
            dtype="int16",
            blocksize=self._blocksize,
            device=self._device,
            callback=self._on_audio,
        )
        stream.start()
        with self._stream_lock:
            self._stream = stream

    def _on_audio(self, indata: Any, frames: int, time_info: Any, status: Any) -> None:
        if status:
            logger.debug("PortAudio 状态：%s", status)
        pending: list[bytes] = []
        with self._stream_lock:
            self._buffer.extend(_to_pcm16_bytes(indata))
            while len(self._buffer) >= self._frame_bytes:
                pending.append(bytes(self._buffer[: self._frame_bytes]))
                del self._buffer[: self._frame_bytes]
        for frame in pending:
            try:
                self._queue.put_nowait(frame)
            except queue.Full:
                self.dropped_frames += 1

    def _produce(self) -> None:
        # 帧由 PortAudio 回调线程推进来；生产者线程只需活着并响应 stop()
        while not self._stop.wait(0.05):
            pass

    def _finish(self) -> None:
        with self._stream_lock:
            stream, self._stream = self._stream, None
            self._buffer.clear()
        if stream is None:
            return
        for method_name in ("stop", "close"):
            method = getattr(stream, method_name, None)
            if callable(method):
                try:
                    method()
                except Exception:  # noqa: BLE001 - 释放流程尽力而为
                    logger.debug("stream.%s() 失败", method_name, exc_info=True)


def _ffmpeg_input_args(device: str | None) -> list[str]:
    """按平台给 ffmpeg 的输入格式；输出侧统一强制 16k/mono/s16le。"""
    system = platform.system()
    if system == "Darwin":
        return ["-f", "avfoundation", "-i", device or ":0"]
    if system == "Windows":
        return ["-f", "dshow", "-i", device or "audio=default"]
    return ["-f", "alsa", "-i", device or "default"]


class CommandSource(ThreadedFrameSource):
    """``subprocess`` + 后台读线程：命令 stdout 是 raw s16le，按帧切好交给消费者。"""

    def __init__(
        self,
        backend: str,
        *,
        executable: str | None = None,
        device: str | None = None,
        frame_bytes: int = FRAME_BYTES,
    ) -> None:
        if backend not in COMMAND_BACKENDS:
            raise ValueError(f"不支持的外部录音命令：{backend}")
        super().__init__(frame_bytes=frame_bytes)
        self.name = backend
        self.backend = backend
        self._executable = executable
        self._device = device
        self._proc: subprocess.Popen[bytes] | None = None

    def _argv(self, executable: str) -> list[str]:
        pcm_out = ["-ac", str(CHANNELS), "-ar", str(SAMPLE_RATE)]  # 输出恒 16k 单声道
        if self.backend == BACKEND_FFMPEG:
            tail = ["-f", "s16le", "-"]
            return [executable, "-hide_banner", "-nostdin", "-loglevel", "error",
                    *_ffmpeg_input_args(self._device), *pcm_out, *tail]
        if self.backend == BACKEND_ARECORD:
            return [executable, "-q", "-t", "raw", "-f", "S16_LE", *pcm_out,
                    *(["-D", self._device] if self._device else [])]
        # sox：-d = 默认录音设备，输出 raw signed 16-bit
        return [executable, "-q", "-d", "-t", "raw", "-r", str(SAMPLE_RATE),
                "-c", str(CHANNELS), "-e", "signed-integer", "-b", "16", "-"]

    def _open(self) -> None:
        executable = self._executable or shutil.which(self.backend)
        if not executable:
            raise RuntimeError(f"未找到可执行的 {self.backend}")
        self._proc = subprocess.Popen(  # noqa: S603 - argv 由本模块构造，无 shell
            self._argv(executable),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            bufsize=0,
        )

    def _produce(self) -> None:
        proc = self._proc
        if proc is None or proc.stdout is None:
            return
        while not self._stop.is_set():
            chunk = _read_exact(proc.stdout, self._frame_bytes)
            if chunk is None or not self._emit(chunk):
                return

    def _finish(self) -> None:
        proc, self._proc = self._proc, None
        if proc is None:
            return
        try:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=1.0)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=1.0)
        except Exception:  # noqa: BLE001 - 进程可能已自行退出
            logger.debug("终止 %s 子进程失败", self.backend, exc_info=True)
        finally:
            if proc.stdout is not None:
                try:
                    proc.stdout.close()
                except Exception:  # noqa: BLE001
                    logger.debug("关闭 %s stdout 失败", self.backend, exc_info=True)


class PcmFileSource(ThreadedFrameSource):
    """把 raw 16k/mono/s16le 文件当麦克风：整条 ASR 链路可在无麦克风机器上跑通。"""

    name = "file"

    def __init__(self, path: Path, *, realtime: bool = False, frame_bytes: int = FRAME_BYTES) -> None:
        super().__init__(frame_bytes=frame_bytes)
        self.path = Path(path)
        self.realtime = realtime
        self.frames_sent = 0

    def _produce(self) -> None:
        with self.path.open("rb") as handle:
            while not self._stop.is_set():
                chunk = handle.read(self._frame_bytes)
                if not chunk:
                    return
                if len(chunk) < self._frame_bytes:
                    # 末帧补静音：「每帧恒 3200 字节」这条契约不能破
                    chunk += b"\x00" * (self._frame_bytes - len(chunk))
                if not self._emit(chunk):
                    return
                self.frames_sent += 1
                if self.realtime and self._stop.wait(FRAME_MS / 1000):
                    return
