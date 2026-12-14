"""录音能力层测试（Task 4.2.1）。

设计原则：**绝不访问真实设备/真实网络/真实 ``~/.broca/``**。

- ``recording.py`` 不在任何包的导入路径上（它在 extensions 目录下），因此按**文件路径**加载，
  加载后与 ``broca_tui`` 无任何耦合（本文件不 import ``broca_tui``）。
- 三个后端全部用假实现：``sounddevice`` → 只实现 ``InputStream(...)`` 的假模块（假流从假线程
  回调假 PCM）；``ffmpeg`` / ``arecord`` / ``sox`` → ``tmp_path`` 里造的**可执行 Python 脚本**，
  按帧往 stdout 吐 raw s16le（shebang 用绝对解释器路径，PATH 被清空也能跑）；
  ``PcmFileSource`` → ``tmp_path`` 里的 16k 单声道 PCM 文件。
- 「没有任何后端」的场景必须自己用**假 PATH（空目录）**造：本机装着
  ``/opt/homebrew/bin/ffmpeg``，天然不缺后端，靠本机环境是测不出降级的。
"""

from __future__ import annotations

import array
import asyncio
import importlib.util
import math
import sys
import threading
import time
import types
from pathlib import Path
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[2]
RECORDING_PATH = ROOT / "extensions" / "voice-input" / "tui" / "recording.py"


def _load_recording_module() -> types.ModuleType:
    """按路径加载 ``extensions/voice-input/tui/recording.py``（单文件，无包依赖）。"""
    assert RECORDING_PATH.is_file(), f"缺少被测模块：{RECORDING_PATH}"
    spec = importlib.util.spec_from_file_location("voice_input_tui_recording", RECORDING_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


rec = _load_recording_module()


# ---------------------------------------------------------------------------
# 假 sounddevice
# ---------------------------------------------------------------------------


class FakeIndata:
    """模拟 ``sounddevice`` 回调里的 ``indata``：只要求 ``.tobytes()``。"""

    def __init__(self, payload: bytes) -> None:
        self._payload = payload

    def tobytes(self) -> bytes:
        return self._payload


class FakeStream:
    """模拟 ``sd.InputStream``：``start()`` 后由独立线程按固定 payload 反复回调。"""

    def __init__(self, module: FakeSoundDevice, **kwargs: Any) -> None:
        self._module = module
        self._callback = kwargs["callback"]
        self._block_frames = int(kwargs.get("blocksize") or 800)
        self.closed = False
        self._stopped = threading.Event()
        self._thread: threading.Thread | None = None
        module.streams.append(self)
        if module.fail_on_open:
            raise RuntimeError("PortAudio: device busy")

    def start(self) -> None:
        if self._module.fail_on_start:
            raise RuntimeError("PortAudio: permission denied")
        self._thread = threading.Thread(target=self._pump, name="fake-portaudio", daemon=True)
        self._thread.start()

    def _pump(self) -> None:
        while not self._stopped.wait(0.01):
            payload = self._module.payload(self._block_frames)
            self._callback(FakeIndata(payload), self._block_frames, None, None)

    def stop(self) -> None:
        self._stopped.set()
        if self._thread is not None:
            self._thread.join(timeout=1.0)

    def close(self) -> None:
        if self.closed:
            return
        self.closed = True
        self._module.closed_streams += 1


class FakeSoundDevice:
    """假 ``sounddevice`` 模块（只提供录音层真正会用到的 ``InputStream``）。"""

    def __init__(
        self,
        *,
        silent: bool = False,
        fail_on_open: bool = False,
        fail_on_start: bool = False,
    ) -> None:
        self.silent = silent
        self.fail_on_open = fail_on_open
        self.fail_on_start = fail_on_start
        self.streams: list[FakeStream] = []
        self.opened = 0
        self.closed_streams = 0

    def payload(self, frames: int) -> bytes:
        """非静音：全 0x01；静音：全 0x00（macOS 权限被拒的形态）。"""
        return bytes(frames * rec.SAMPLE_WIDTH) if self.silent else bytes([1]) * (frames * rec.SAMPLE_WIDTH)

    def InputStream(self, **kwargs: Any) -> FakeStream:  # noqa: N802 - 对齐 sounddevice 的驼峰 API
        self.opened += 1
        return FakeStream(self, **kwargs)

    def open_streams(self) -> int:
        return sum(1 for stream in self.streams if not stream.closed)


def _raising_loader() -> Any:
    raise RuntimeError("模拟 PortAudio 加载失败")


# ---------------------------------------------------------------------------
# 假外部命令（可执行 Python 脚本，shebang 用绝对解释器路径）
# ---------------------------------------------------------------------------


def _write_fake_command(
    directory: Path,
    name: str,
    *,
    frame_fill: int = 1,
    frame_bytes: int = rec.FRAME_BYTES,
    interval: float = 0.02,
    hang: bool = False,
    exit_code: int | None = None,
) -> Path:
    """假录音命令：默认无限按帧吐 raw s16le；``hang`` 则什么都不吐、直接睡。"""
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / name
    if hang:
        body = "import time\ntime.sleep(30)\n"
    elif exit_code is not None:
        body = f"raise SystemExit({exit_code})\n"
    else:
        body = (
            "import sys, time\n"
            f"frame = bytes([{frame_fill}]) * {frame_bytes}\n"
            "while True:\n"
            "    sys.stdout.buffer.write(frame)\n"
            "    sys.stdout.buffer.flush()\n"
            f"    time.sleep({interval})\n"
        )
    path.write_text(f"#!{sys.executable}\n{body}", encoding="utf-8")
    path.chmod(0o755)
    return path


def _tone(seconds: float, *, frequency: float = 440.0, amplitude: int = 6000) -> bytes:
    """生成 ``seconds`` 秒 16k/单声道/s16le 正弦音（不依赖 numpy，便于无 numpy 环境跑）。"""
    total = int(rec.SAMPLE_RATE * seconds)
    samples = array.array(
        "h",
        (
            int(amplitude * math.sin(2 * math.pi * frequency * index / rec.SAMPLE_RATE))
            for index in range(total)
        ),
    )
    return samples.tobytes()


def _wait_for(predicate: Any, *, timeout: float = 3.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.01)
    return predicate()


@pytest.fixture(autouse=True)
def _clean_probe_cache() -> Any:
    """每个用例都从「未探过」开始：缓存是模块级单例。"""
    rec.reset_probe_cache()
    yield
    rec.reset_probe_cache()


# ---------------------------------------------------------------------------
# AC 1：端口 + 多实现 + 启动时探测一次并缓存
# ---------------------------------------------------------------------------


def test_probe_prefers_python_library() -> None:
    fake = FakeSoundDevice()
    consulted: list[str] = []

    def which(name: str) -> str | None:
        consulted.append(name)
        return None

    result = rec.probe_backend(force=True, module_loader=lambda: fake, which=which)

    assert result.available is True
    assert result.backend == "sounddevice"
    assert result.reason == ""
    assert bool(result) is True
    assert fake.opened == 1, "探测应该真的打开一次设备抓帧，而不是只枚举设备"
    assert consulted == [], "Python 录音库可用时不该去 which 外部命令"


def test_probe_falls_back_to_external_command(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    bin_dir = tmp_path / "bin"
    _write_fake_command(bin_dir, "ffmpeg")
    monkeypatch.setenv("PATH", str(bin_dir))

    result = rec.probe_backend(force=True, module_loader=lambda: None)

    assert result.available is True
    assert result.backend == "ffmpeg"
    assert result.reason == ""


def test_probe_falls_back_in_priority_order(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """ffmpeg 缺失时按 arecord → sox 的顺序取第一个可用的。"""
    bin_dir = tmp_path / "bin"
    _write_fake_command(bin_dir, "arecord")
    _write_fake_command(bin_dir, "sox")
    monkeypatch.setenv("PATH", str(bin_dir))

    result = rec.probe_backend(force=True, module_loader=lambda: None)

    assert result.available is True
    assert result.backend == "arecord"


def test_probe_caches_backend_choice() -> None:
    fake = FakeSoundDevice()

    first = rec.probe_backend(force=True, module_loader=lambda: fake, which=lambda name: None)

    def explode(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("探测结果已缓存，不应再次加载后端或抓设备")

    second = rec.probe_backend(module_loader=explode, which=explode, timeout=5.0)

    assert second == first
    assert fake.opened == 1, "第二次 probe_backend() 不该再打开设备"


# ---------------------------------------------------------------------------
# AC 2：16k PCM 文件源，帧恒为 16000Hz/单声道/s16le/3200 字节
# ---------------------------------------------------------------------------


def test_pcm_file_source_emits_16k_mono_s16_frames_100ms(tmp_path: Path) -> None:
    source_pcm = _tone(1.0)  # 16000 样本 × 2 字节 = 32000 字节 = 10 帧
    assert len(source_pcm) == rec.SAMPLE_RATE * rec.SAMPLE_WIDTH
    pcm_path = tmp_path / "one-second.pcm"
    pcm_path.write_bytes(source_pcm)

    frames: list[bytes] = []
    source = rec.PcmFileSource(pcm_path)
    source.start(frames.append)
    try:
        assert _wait_for(lambda: len(frames) >= 10), f"只收到 {len(frames)} 帧"
    finally:
        source.stop()

    assert len(frames) == 10
    assert {len(frame) for frame in frames} == {rec.FRAME_BYTES} == {3200}
    decoded = b"".join(frames)
    assert decoded == source_pcm, "重组后的字节必须与源 PCM 逐字节一致（没有重采样/丢样）"
    samples = array.array("h")
    samples.frombytes(decoded)
    assert len(samples) == rec.SAMPLE_RATE, "解码后样本数必须等于源（16000）"


def test_pcm_file_source_pads_last_partial_frame(tmp_path: Path) -> None:
    """不足一帧的尾巴补静音，保证「每帧恒 3200 字节」。"""
    pcm_path = tmp_path / "short.pcm"
    pcm_path.write_bytes(_tone(0.15))  # 1.5 帧

    frames: list[bytes] = []
    source = rec.PcmFileSource(pcm_path)
    source.start(frames.append)
    try:
        assert _wait_for(lambda: len(frames) >= 2)
    finally:
        source.stop()

    assert len(frames) == 2
    assert all(len(frame) == rec.FRAME_BYTES for frame in frames)
    assert frames[1][-100:] == b"\x00" * 100


# ---------------------------------------------------------------------------
# AC 3：不阻塞事件循环 + stop() 释放设备且幂等
# ---------------------------------------------------------------------------


def test_capture_does_not_block_event_loop(tmp_path: Path) -> None:
    pcm_path = tmp_path / "three-frames.pcm"
    pcm_path.write_bytes(_tone(0.3))

    frames: list[bytes] = []
    source = rec.PcmFileSource(pcm_path, realtime=True)

    started = time.monotonic()
    source.start(frames.append)
    start_elapsed = time.monotonic() - started
    assert start_elapsed < 0.1, f"start() 阻塞了调用方 {start_elapsed:.3f}s（采集必须在独立线程）"

    beats = 0

    async def heartbeat() -> None:
        nonlocal beats
        deadline = time.monotonic() + 0.3
        while time.monotonic() < deadline:
            beats += 1
            await asyncio.sleep(0.01)

    try:
        asyncio.run(heartbeat())
        during = len(frames)
    finally:
        source.stop()

    assert beats >= 20, f"事件循环被阻塞：300ms 内只跳了 {beats} 次（期望 ≥20）"
    assert during >= 2, f"心跳期间只收到 {during} 帧：帧没有经队列交到调用方"


def test_stop_releases_device_and_is_idempotent() -> None:
    fake = FakeSoundDevice()
    frames: list[bytes] = []
    source = rec.SoundDeviceSource(fake)

    source.start(frames.append)
    assert source.is_active is True
    assert _wait_for(lambda: len(frames) >= 1), "假设备没送来任何帧"

    source.stop()
    source.stop()  # 幂等：第二次不抛、不重复释放

    assert source.is_active is False
    assert fake.opened == 1
    assert fake.open_streams() == 0, "stop() 后设备句柄计数必须归零"
    assert fake.closed_streams == 1, "设备只该被 close() 一次"

    settled = len(frames)
    time.sleep(0.15)
    assert len(frames) == settled, "stop() 之后不应再有帧回调进来"


def test_command_source_stop_releases_subprocess(tmp_path: Path) -> None:
    script = _write_fake_command(tmp_path / "bin", "ffmpeg")
    frames: list[bytes] = []
    source = rec.CommandSource("ffmpeg", executable=str(script))

    source.start(frames.append)
    try:
        assert _wait_for(lambda: len(frames) >= 2), "假命令没送来任何帧"
        assert all(len(frame) == rec.FRAME_BYTES for frame in frames)
    finally:
        source.stop()
        source.stop()

    assert source.is_active is False
    settled = len(frames)
    time.sleep(0.15)
    assert len(frames) == settled, "stop() 之后子进程不应继续送帧"


# ---------------------------------------------------------------------------
# AC 4：探测覆盖授权层（全零帧 = 不可用）+ 永不抛异常
# ---------------------------------------------------------------------------


def test_all_zero_frames_treated_as_unavailable() -> None:
    silent = FakeSoundDevice(silent=True)

    result = rec.probe_backend(force=True, module_loader=lambda: silent, which=lambda name: None)

    assert result.available is False
    assert result.backend == ""
    assert bool(result) is False
    assert "授权" in result.reason or "无输入" in result.reason, result.reason
    assert silent.opened == 1, "设备枚举/打开成功也必须真的抓帧才能判不可用"


def test_all_zero_frames_from_command_treated_as_unavailable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bin_dir = tmp_path / "bin"
    _write_fake_command(bin_dir, "ffmpeg", frame_fill=0)
    monkeypatch.setenv("PATH", str(bin_dir))

    result = rec.probe_backend(force=True, module_loader=lambda: None)

    assert result.available is False
    assert "授权" in result.reason or "无输入" in result.reason, result.reason


def test_no_backend_returns_reason_without_raising(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    empty_dir = tmp_path / "empty-bin"
    empty_dir.mkdir()
    monkeypatch.setenv("PATH", str(empty_dir))  # 空目录 = 本机假装没有 ffmpeg/arecord/sox

    result = rec.probe_backend(force=True, module_loader=lambda: None)

    assert result.available is False
    assert result.backend == ""
    assert result.reason, "不可用时必须给出可读原因（调用方据此提示一次）"
    assert bool(result) is False


def test_probe_never_raises_on_backend_crash() -> None:
    """假后端「启动即抛」两种形态：库导入抛、设备打开抛。"""
    crashed_open = FakeSoundDevice(fail_on_open=True)
    from_open = rec.probe_backend(force=True, module_loader=lambda: crashed_open, which=lambda name: None)
    assert from_open.available is False
    assert from_open.reason

    from_import = rec.probe_backend(force=True, module_loader=_raising_loader, which=lambda name: None)
    assert from_import.available is False
    assert from_import.reason


def test_probe_respects_hard_timeout(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """后端既不吐帧也不退出时，探测必须自己收手（不能把 TUI 启动挂住）。"""
    bin_dir = tmp_path / "bin"
    _write_fake_command(bin_dir, "ffmpeg", hang=True)
    monkeypatch.setenv("PATH", str(bin_dir))

    started = time.monotonic()
    result = rec.probe_backend(force=True, module_loader=lambda: None, timeout=1.5)
    elapsed = time.monotonic() - started

    assert result.available is False
    assert elapsed < 2.0, f"探测耗时 {elapsed:.2f}s，超出硬超时预算"


# ---------------------------------------------------------------------------
# AC 5：可选依赖（sounddevice）缺失时按「不可用」降级而不是 ImportError
# ---------------------------------------------------------------------------


def test_probe_works_without_optional_dependency_installed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``sounddevice`` 不在（可选依赖未装）→ 走外部命令，而不是 ImportError。"""
    bin_dir = tmp_path / "bin"
    _write_fake_command(bin_dir, "ffmpeg")
    monkeypatch.setenv("PATH", str(bin_dir))

    # module_loader 返回 None = 「可选依赖未安装」；probe 必须继续往下探测
    result = rec.probe_backend(force=True, module_loader=lambda: None)

    assert result.available is True
    assert result.backend == "ffmpeg"


def test_lazy_import_of_missing_library_is_silent(monkeypatch: pytest.MonkeyPatch) -> None:
    """真 import 路径：把 sounddevice 从 sys.modules 摘掉并让 import 失败，结果只能是 None。"""
    monkeypatch.setitem(sys.modules, "sounddevice", None)

    assert rec._import_sounddevice() is None  # noqa: SLF001 - 直接验 lazy import 的降级

    result = rec.probe_backend(force=True, module_loader=rec._import_sounddevice, which=lambda name: None)
    assert result.available is False
    assert "sounddevice" in result.reason


# ---------------------------------------------------------------------------
# build_source：按探测结果造实现
# ---------------------------------------------------------------------------


def test_build_source_maps_backend_to_implementation(tmp_path: Path) -> None:
    script = _write_fake_command(tmp_path / "bin", "ffmpeg")

    library = rec.build_source(rec.ProbeResult(True, "sounddevice", ""), module=FakeSoundDevice())
    assert isinstance(library, rec.SoundDeviceSource)
    assert library.is_active is False

    command = rec.build_source(rec.ProbeResult(True, "ffmpeg", ""), executable=str(script))
    assert isinstance(command, rec.CommandSource)

    with pytest.raises(RuntimeError, match="不可用"):
        rec.build_source(rec.ProbeResult(False, "", "没有可用的录音后端：未找到 ffmpeg"))
