"""录音能力层：端口契约 + 一次性能力探测 + 装配（Task 4.2.1）。

终端没有浏览器 ``getUserMedia``，只能走 ① Python 录音库（``sounddevice`` → PortAudio）
或 ② 外部录音命令（``ffmpeg`` / ``arecord`` / ``sox``，读 stdout 的 raw PCM）。
**能导入库 ≠ 有系统授权**：macOS 权限被拒时设备照旧枚举成功、帧全是零 ——
所以探测必须真抓一小段帧并检查是否全零，而不是只枚举设备。

三条硬约束（计划 §Phase 4 / Task 4.2）：① 启动时探测一次并缓存；② 探测**永不抛异常**，
没后端就返回 ``ProbeResult(False, "", reason)``（提示方式交给调用方）；③ 采集不阻塞事件循环
（独立线程读设备/子进程 → 队列 → 消费者线程调回调，``start()`` 返回后循环立刻能转）。

本文件只负责**契约 + 探测 + 装配**；「怎么从设备/命令/文件里取帧」在兄弟模块
``recording_sources.py``（按 ``docs/tui-coding-standards.md`` §2 的 ≤500 行拆分）。
两者用 ``load_sibling_module`` 互相引用（不注入 ``sys.path``、不写静态 import 表），
依赖方向单向：本模块 → ``recording_sources``，且帧格式常量/后端名由本模块原样再导出，
**公开 API 与拆分前完全一致**（``SAMPLING_RATE``/``FRAME_BYTES``/``ProbeResult``/
``probe_backend``/``build_source``/``SoundDeviceSource``/``CommandSource``/``PcmFileSource``）。
"""

from __future__ import annotations

import logging
import shutil
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Protocol, runtime_checkable

from broca_tui.plugins.paths import load_sibling_module

logger = logging.getLogger(__name__)

_sources = load_sibling_module(__file__, "recording_sources")

# 常量与实现原样再导出（定义在 recording_sources.py：那里是它们的最底层使用者）
SAMPLE_RATE = _sources.SAMPLE_RATE
CHANNELS = _sources.CHANNELS
SAMPLE_WIDTH = _sources.SAMPLE_WIDTH
FRAME_MS = _sources.FRAME_MS
FRAME_BYTES = _sources.FRAME_BYTES

BACKEND_SOUNDDEVICE = _sources.BACKEND_SOUNDDEVICE
BACKEND_FFMPEG = _sources.BACKEND_FFMPEG
BACKEND_ARECORD = _sources.BACKEND_ARECORD
BACKEND_SOX = _sources.BACKEND_SOX
COMMAND_BACKENDS: tuple[str, ...] = _sources.COMMAND_BACKENDS

SoundDeviceSource = _sources.SoundDeviceSource
CommandSource = _sources.CommandSource
PcmFileSource = _sources.PcmFileSource
_import_sounddevice = _sources.import_sounddevice

OnFrame = Callable[[bytes], None]
ModuleLoader = Callable[[], Any]

PROBE_TIMEOUT_S = 1.5  # 探测总预算：再慢也不能让 TUI 启动卡住（硬超时）
PROBE_CAPTURE_S = 0.2  # 单次探测抓多久（够覆盖「权限被拒 → 全零帧」即可）
PROBE_STARTUP_SLACK_S = 0.5  # 冷启动余量：否则「有帧但慢」会被误判不可用


@runtime_checkable
class RecordingPort(Protocol):
    """录音端口（鸭子类型，三个实现都满足，不要求继承基类）。

    ``start(on_frame)``：开始采集，``on_frame`` 收到的永远是 16k/mono/s16le 的 ``FRAME_BYTES``
    字节帧，返回后事件循环必须立刻能转；``stop()``：释放设备/线程/子进程且**幂等**；
    ``is_active``：是否正在采集。
    """

    @property
    def is_active(self) -> bool: ...

    def start(self, on_frame: OnFrame) -> None: ...

    def stop(self) -> None: ...


@dataclass(frozen=True)
class ProbeResult:
    """探测结果；``available=False`` 时 ``backend`` 为 ``""``、``reason`` 是中文原因。"""

    available: bool
    backend: str = ""
    reason: str = ""

    def __bool__(self) -> bool:
        return self.available


_CACHE: ProbeResult | None = None
_CACHE_LOCK = threading.Lock()


def reset_probe_cache() -> None:
    """清空探测缓存（测试用，以及「插上麦克风后重试」）。

    缓存是本模块的模块级状态；测试若靠重新加载模块来重置，会与
    ``load_sibling_module`` 的 ``sys.modules`` 命中语义打架 —— 所以只认这个显式入口。
    """
    global _CACHE
    with _CACHE_LOCK:
        _CACHE = None


def _safe_call(func: Callable[..., Any], *args: Any) -> Any | None:
    """探测阶段任何异常都只降级成 None（库导入失败、PATH 异常、平台差异…）。"""
    try:
        return func(*args)
    except Exception:  # noqa: BLE001 - 探测永不抛异常
        logger.debug("探测步骤 %r 失败", func, exc_info=True)
        return None


def _probe_source(source: Any, budget: float) -> tuple[bool, str]:
    """抓 ``budget`` 秒的帧，判断「有帧且不全是零」——全零即视为没授权/没输入。"""
    frames: list[bytes] = []
    nonzero = threading.Event()

    def on_frame(frame: bytes) -> None:
        frames.append(frame)
        if any(frame):
            nonzero.set()

    try:
        source.start(on_frame)
    except Exception as exc:  # noqa: BLE001 - 启动失败就是一种「不可用」
        return False, f"打开失败：{exc}"
    try:
        deadline = time.monotonic() + budget
        while time.monotonic() < deadline:
            if nonzero.wait(0.02) or len(frames) >= 3:
                break
    finally:
        source.stop()
    if not frames:
        return False, "抓不到任何音频帧"
    if not any(any(frame) for frame in frames):
        return False, "抓到的音频全是静音（未获得麦克风授权或设备无输入）"
    return True, ""


def probe_backend(
    *,
    force: bool = False,
    module_loader: ModuleLoader | None = None,
    which: Callable[[str], str | None] | None = None,
    timeout: float | None = None,
) -> ProbeResult:
    """探测可用录音后端（启动时调一次、结果缓存；**永不抛异常**）。

    优先级 ``sounddevice`` → ``ffmpeg`` → ``arecord`` → ``sox``。``module_loader`` /
    ``which`` / ``timeout`` 只为测试注入（假库/假 PATH），生产调用请留空。
    """
    global _CACHE
    with _CACHE_LOCK:
        if _CACHE is not None and not force:
            return _CACHE
    result = _probe_all(
        module_loader=module_loader or _import_sounddevice,
        which=which or shutil.which,
        timeout=PROBE_TIMEOUT_S if timeout is None else timeout,
    )
    with _CACHE_LOCK:
        _CACHE = result
    return result


def _probe_all(
    *, module_loader: ModuleLoader, which: Callable[[str], str | None], timeout: float
) -> ProbeResult:
    deadline = time.monotonic() + max(0.0, timeout)
    reasons: list[str] = []
    per_backend = PROBE_CAPTURE_S + PROBE_STARTUP_SLACK_S

    def remaining() -> float:
        return max(0.0, deadline - time.monotonic())

    module = _safe_call(module_loader)
    if module is None:
        reasons.append("sounddevice 不可用（未安装或导入失败）")
    elif remaining() > 0.02:
        ok, reason = _probe_source(SoundDeviceSource(module), min(per_backend, remaining()))
        if ok:
            return ProbeResult(True, BACKEND_SOUNDDEVICE, "")
        reasons.append(f"sounddevice {reason}")

    for name in COMMAND_BACKENDS:
        executable = _safe_call(which, name)
        if not executable:
            reasons.append(f"未找到 {name}")
            continue
        if remaining() <= 0.02:
            reasons.append("探测超时")
            break
        ok, reason = _probe_source(CommandSource(name, executable=executable), min(per_backend, remaining()))
        if ok:
            return ProbeResult(True, name, "")
        reasons.append(f"{name} {reason}")

    detail = "；".join(dict.fromkeys(reasons)) or "未找到可用的录音后端"
    return ProbeResult(False, "", f"没有可用的录音后端：{detail}")


def build_source(
    probe: ProbeResult,
    *,
    module: Any = None,
    executable: str | None = None,
    device: Any = None,
    frame_bytes: int = FRAME_BYTES,
) -> RecordingPort:
    """按探测结果实例化端口实现；不可用时抛 ``RuntimeError``（调用方应先判 ``if probe``）。"""
    if not probe.available or not probe.backend:
        raise RuntimeError(f"录音后端不可用：{probe.reason or '未知原因'}")
    if probe.backend == BACKEND_SOUNDDEVICE:
        return SoundDeviceSource(module, device=device, frame_bytes=frame_bytes)
    if probe.backend in COMMAND_BACKENDS:
        return CommandSource(
            probe.backend,
            executable=executable,
            device=None if device is None else str(device),
            frame_bytes=frame_bytes,
        )
    raise RuntimeError(f"未知的录音后端：{probe.backend}")
