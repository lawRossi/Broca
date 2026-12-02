"""voice-input 的 ASR 配置 —— **唯一来源是扩展配置文件**。

迁移自 ``broca-web/backend/app/asr/config.py``，四处刻意的差异：

1. **不再读 ``configs.json`` 的 ``asr`` 分组。** ASR 参数属于扩展，跟着扩展走：
   核心设置页与系统配置里都不再有 ``asr``（见 Phase 3 Task 3.5）。
2. **不读 ``BROCA_ASR_*`` 环境变量。** 原实现的头注释声称「env > configs.json > 默认」，
   但代码里早已没有 env 读取；本次迁移把这一点**定案**：``voice-input/configs.json`` 是唯一来源，
   残留的 env 会在 ``extension.py::startup()`` 里被检测并打一条 warning 指路。
3. 默认值集合收敛到 :data:`DEFAULTS`（同时是 ``load_extension_config`` 的键白名单），
   于是 :class:`ASRConfig` 只做数据搬运，**不再自带字面量默认值** —— 默认值只有一处。
4. 所有键都从文件读（含 ``model_dir`` / ``num_threads`` / ``provider`` / ``sample_rate``），
   迁移前只读 ``model_name`` / ``decoding_method`` / ``noise_gate_rms`` 三个，改线程数得改代码。

路径：``<configs.json 同目录>/extensions/voice-input/configs.json``（首次读取时按默认值生成）。
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from app.extensions.config import extension_config_path, load_extension_config

#: 扩展 id（同时是配置文件名，也是 ``manifest.id``）
EXTENSION_ID = "voice-input"


@dataclass
class ASRConfig:
    """Configuration for the ASR service（值全部来自扩展配置文件）。"""

    #: Directory where ASR models are stored
    model_dir: Path

    #: Name of the ASR model (subdirectory under ``model_dir``)
    model_name: str

    #: Number of threads for ONNX Runtime inference
    num_threads: int

    #: ONNX Runtime execution provider
    provider: str

    #: Expected audio sample rate (fixed for the streaming model)
    sample_rate: int

    #: Decoding method: ``greedy_search`` (fast) or ``modified_beam_search`` (accurate)
    decoding_method: str

    #: RMS energy threshold for noise gating. Frames below it are replaced with silence
    #: so that background noise is not transcribed ("多字"). ``0`` disables the gate.
    noise_gate_rms: float

    @property
    def model_path(self) -> Path:
        """Full path to the model directory."""
        return Path(self.model_dir) / self.model_name

    @property
    def encoder_path(self) -> Path:
        """Path to the encoder .onnx file (first match)."""
        candidates = sorted(self.model_path.glob("encoder*.onnx"))
        if not candidates:
            raise FileNotFoundError(f"No encoder*.onnx found in {self.model_path}")
        return candidates[0]

    @property
    def decoder_path(self) -> Path:
        """Path to the decoder .onnx file (first match)."""
        candidates = sorted(self.model_path.glob("decoder*.onnx"))
        if not candidates:
            raise FileNotFoundError(f"No decoder*.onnx found in {self.model_path}")
        return candidates[0]

    @property
    def joiner_path(self) -> Path:
        """Path to the joiner .onnx file (first match)."""
        candidates = sorted(self.model_path.glob("joiner*.onnx"))
        if not candidates:
            raise FileNotFoundError(f"No joiner*.onnx found in {self.model_path}")
        return candidates[0]

    @property
    def tokens_path(self) -> Path:
        """Path to the tokens.txt file."""
        return self.model_path / "tokens.txt"

    def validate(self) -> None:
        """Check that the model files exist. Raises ``FileNotFoundError`` if not."""
        self.encoder_path
        self.decoder_path
        self.joiner_path
        if not self.tokens_path.exists():
            raise FileNotFoundError(f"tokens.txt not found in {self.model_path}")


#: 唯一真相：键集合 + 类型 + 默认值（多出来的键被丢弃，类型不符退回默认值）。
DEFAULTS: dict[str, Any] = {
    "model_dir": str(Path.home() / ".broca" / "models" / "asr"),
    "model_name": "sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30",
    "num_threads": 0,  # 0 = 按 CPU 核心数推导（resolve_num_threads）
    "provider": "cpu",
    "sample_rate": 16000,
    "decoding_method": "modified_beam_search",
    "noise_gate_rms": 0.005,
}

#: 支持的解码方法（写错时退回默认值并 warning，而不是让 WS 在推理时才炸）
VALID_DECODING_METHODS: tuple[str, ...] = ("greedy_search", "modified_beam_search")


def config_path() -> str:
    """返回配置文件的绝对路径（可能尚不存在 —— 首次读取会自动生成）。"""
    return str(extension_config_path(EXTENSION_ID))


def resolve_num_threads(value: Any) -> int:
    """``0`` / 非法值 → 按 CPU 核心数推导（与迁移前的默认值语义一致）。"""
    import os

    try:
        threads = int(value)
    except (TypeError, ValueError):
        threads = 0
    if threads > 0:
        return threads
    return os.cpu_count() or 4


_COERCERS: dict[str, Callable[[Any], Any]] = {
    "model_dir": lambda value: Path(str(value)).expanduser(),
    "num_threads": resolve_num_threads,
    "sample_rate": int,
    "noise_gate_rms": float,
}


def load_config() -> dict[str, Any]:
    """读取扩展配置（默认值 + 用户文件覆盖，永不抛异常）。

    ``decoding_method`` 写错时退回默认值并记 warning —— 只在这里做一次，理由是它是
    唯一一个「写错要等到推理时才炸」的字符串枚举。
    """
    from loguru import logger

    values = load_extension_config(EXTENSION_ID, DEFAULTS)
    decoding = str(values.get("decoding_method") or "")
    if decoding not in VALID_DECODING_METHODS:
        logger.warning(
            "voice-input/configs.json 的 decoding_method={!r} 不受支持（可选: {}），已退回 {!r}",
            decoding,
            ", ".join(VALID_DECODING_METHODS),
            DEFAULTS["decoding_method"],
        )
        values["decoding_method"] = DEFAULTS["decoding_method"]
    return values


def get_asr_config() -> ASRConfig:
    """按扩展配置文件构造 :class:`ASRConfig`（每次调用都重读文件，改参数无需重启）。"""
    values = load_config()
    kwargs: dict[str, Any] = {}
    for name in ASRConfig.__dataclass_fields__:
        if name not in values:
            continue  # pragma: no cover - DEFAULTS 与 dataclass 字段一一对应
        raw = values[name]
        coerce = _COERCERS.get(name)
        kwargs[name] = coerce(raw) if coerce is not None else str(raw)
    return ASRConfig(**kwargs)
