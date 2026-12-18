"""voice-input 的 ASR 配置 —— **唯一来源是扩展配置文件**。

识别引擎固定为 **SenseVoiceSmall（非流式 / offline ONNX）**，配 **Silero VAD（轻量模型）**
做端点检测：默认静音 350ms 就切断当前语音段送 ASR，识别文本仍然逐段拼接进输入框。

四处刻意的约束（沿用迁移时的定案）：

1. **不读 ``configs.json`` 的 ``asr`` 分组。** ASR 参数属于扩展，跟着扩展走。
2. **不读 ``BROCA_ASR_*`` 环境变量。** ``voice-input/configs.json`` 是唯一来源，残留的 env
   会在 ``extension.py::startup()`` 里被检测并打一条 warning 指路。
3. 默认值集合收敛到 :data:`DEFAULTS`（同时是 ``load_extension_config`` 的键白名单），
   于是 :class:`ASRConfig` 只做数据搬运，**不再自带字面量默认值** —— 默认值只有一处。
4. 所有键都从文件读（含 ``model_dir`` / ``num_threads`` / ``provider`` / ``sample_rate``），
   改线程数不用改代码。

路径：``<configs.json 同目录>/extensions/voice-input/configs.json``（首次读取时按默认值生成）。
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from app.extensions.config import extension_config_path, load_extension_config

#: 扩展 id（同时是配置文件名，也是 ``manifest.id``）
EXTENSION_ID = "voice-input"

#: SenseVoiceSmall 支持的语言（写错退回 ``auto`` 并 warning）。
VALID_LANGUAGES: tuple[str, ...] = ("auto", "zh", "en", "ja", "ko", "yue")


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

    #: Expected audio sample rate (fixed at 16 kHz)
    sample_rate: int

    #: SenseVoice 语言提示：``auto`` / ``zh`` / ``en`` / ``ja`` / ``ko`` / ``yue``
    language: str

    #: SenseVoice 逆文本正则化（加标点 / 数字规整）
    use_itn: bool

    #: VAD 模型文件路径（留空 = ``<model_dir>/silero_vad.onnx``）
    vad_model: str

    #: VAD 语音概率阈值（越高越保守）
    vad_threshold: float

    #: 静音多久判定「一句话说完」并切断送 ASR（毫秒）—— 需求默认 350ms
    vad_min_silence_ms: int

    #: 语音最短时长，短于它判为噪声丢弃（毫秒）
    vad_min_speech_ms: int

    #: 单个语音段最长时长（秒），超过强制切断
    vad_max_speech_s: float

    @property
    def model_path(self) -> Path:
        """Full path to the model directory."""
        return Path(self.model_dir) / self.model_name

    @property
    def model_onnx_path(self) -> Path:
        """SenseVoice 的 onnx 模型文件（优先 int8 量化版，其次全量，最后任意 ``model*.onnx``）。"""
        int8 = self.model_path / "model.int8.onnx"
        if int8.exists():
            return int8
        full = self.model_path / "model.onnx"
        if full.exists():
            return full
        candidates = sorted(self.model_path.glob("model*.onnx"))
        if not candidates:
            raise FileNotFoundError(f"No model*.onnx found in {self.model_path}")
        return candidates[0]

    @property
    def tokens_path(self) -> Path:
        """Path to the tokens.txt file."""
        return self.model_path / "tokens.txt"

    @property
    def vad_model_path(self) -> Path:
        """VAD 模型文件（``vad_model`` 留空时回退到 ``<model_dir>/silero_vad.onnx``）。"""
        if self.vad_model:
            return Path(self.vad_model).expanduser()
        return Path(self.model_dir) / "silero_vad.onnx"

    def validate(self) -> None:
        """Check that the model + VAD files exist. Raises ``FileNotFoundError`` if not."""
        self.model_onnx_path
        if not self.tokens_path.exists():
            raise FileNotFoundError(f"tokens.txt not found in {self.model_path}")
        if not self.vad_model_path.is_file():
            raise FileNotFoundError(f"VAD model not found: {self.vad_model_path}")


#: 唯一真相：键集合 + 类型 + 默认值（多出来的键被丢弃，类型不符退回默认值）。
DEFAULTS: dict[str, Any] = {
    "model_dir": str(Path.home() / ".broca" / "models" / "asr"),
    "model_name": "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17",
    "num_threads": 0,  # 0 = 按 CPU 核心数推导（resolve_num_threads）
    "provider": "cpu",
    "sample_rate": 16000,
    "language": "auto",
    "use_itn": True,
    "vad_model": "",  # 空 = <model_dir>/silero_vad.onnx
    "vad_threshold": 0.5,
    "vad_min_silence_ms": 350,  # 默认静音 350ms 切断送 ASR
    "vad_min_speech_ms": 250,
    "vad_max_speech_s": 20.0,
}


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


def _coerce_bool(value: Any) -> bool:
    """JSON 真值直传；字符串 ``"false"`` / ``"0"`` / ``"no"`` 视为 False（容忍手写）。"""
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() not in ("", "0", "false", "no", "off")
    return bool(value)


_COERCERS: dict[str, Callable[[Any], Any]] = {
    "model_dir": lambda value: Path(str(value)).expanduser(),
    "num_threads": resolve_num_threads,
    "sample_rate": int,
    "use_itn": _coerce_bool,
    "vad_threshold": float,
    "vad_min_silence_ms": int,
    "vad_min_speech_ms": int,
    "vad_max_speech_s": float,
}


def load_config() -> dict[str, Any]:
    """读取扩展配置（默认值 + 用户文件覆盖，永不抛异常）。

    ``language`` 写错时退回默认值并记 warning —— 它是唯一一个「写错要等到推理时才炸」
    的字符串枚举。
    """
    from loguru import logger

    values = load_extension_config(EXTENSION_ID, DEFAULTS)
    language = str(values.get("language") or "")
    if language not in VALID_LANGUAGES:
        logger.warning(
            "voice-input/configs.json 的 language={!r} 不受支持（可选: {}），已退回 {!r}",
            language,
            ", ".join(VALID_LANGUAGES),
            DEFAULTS["language"],
        )
        values["language"] = DEFAULTS["language"]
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
