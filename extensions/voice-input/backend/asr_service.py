"""ASR service core —— 懒加载单例，包装 **SenseVoiceSmall（offline）** + **Silero VAD**。

识别链路从「流式 zipformer」改为「非流式 SenseVoice + 轻量 VAD 端点检测」：

    mic 帧 → VoiceActivityDetector（Silero，轻量）
           → 静音达到 ``vad_min_silence_ms``（默认 350ms）→ 切出一个语音段
           → OfflineRecognizer.from_sense_voice 识别该段 → 文本
           → 逐段 ``final`` 下发，前端把文本**拼接**进输入框

为什么不用流式：SenseVoiceSmall 是**非自回归 CTC**、整段一次出字（不产生 partial），
所以每个语音段只产出一个 ``final``。VAD 负责「什么时候算一句话说完」，替代原来
transducer 的内置 endpoint 检测。

与旧实现的契约保持一致（WS 端点与三端客户端都**不用改协议**）：
  - ``ensure_loaded()`` 懒加载（首次连接时才加载模型）；
  - ``create_session()`` 每个 WebSocket 连接一个独立会话（含独立 VAD，互不干扰）；
  - ``process_audio(session, samples) -> (text, is_final)``；
  - ``finish_session(session) -> str``（flush VAD，吐出尾段文本）。

Logger 名沿用 ``broca.asr`` / ``broca.asr.ws``（后端日志配置按名字挂 handler）。
"""

from __future__ import annotations

import asyncio
import logging
import time
from typing import List, Optional, Tuple

import sherpa_onnx

from app.extensions.host import load_sibling_module

#: 兄弟模块（配置的唯一来源）。名字在 `extensions/` 内唯一（没有其它扩展有 `asr_config.py`）。
_asr_config = load_sibling_module(__file__, "asr_config")
ASRConfig = _asr_config.ASRConfig
get_asr_config = _asr_config.get_asr_config

logger = logging.getLogger("broca.asr")


class ASRSession:
    """一次 WebSocket 连接的识别会话：独立 VAD（有状态）+ 复用进程级 recognizer。

    VAD 会按 ``window_size`` 内部缓冲、累积静音时长判定端点，所以每个连接必须有自己的
    实例；recognizer 是无状态的（每次 ``create_stream()`` 新建流），可全局共享。
    """

    __slots__ = ("vad", "sample_rate", "client_vad", "_raw_samples")

    def __init__(
        self,
        vad: "sherpa_onnx.VoiceActivityDetector",
        sample_rate: int,
        client_vad: bool = False,
    ) -> None:
        self.vad = vad
        self.sample_rate = sample_rate
        #: True = 客户端已在本地做好 VAD 切段（desktop 每段单独建一次 WS）。
        #: 此时**不再**对整段二次 VAD（否则会削掉本地保留的 pre-speech 前导静音 +
        #: 叠加 Silero 检测延迟，导致首字被截），而是累积原始 PCM、``stop`` 时整段解码。
        self.client_vad = client_vad
        self._raw_samples: List[float] = []


class ASRService:
    """Process-level singleton that manages the SenseVoice recognizer + VAD factory.

    ``OfflineRecognizer`` 与 VAD 模型都在首次 ``ensure_loaded()`` 时懒加载。每个 WebSocket
    连接通过 :meth:`create_session` 拿到带独立 VAD 的会话。
    """

    _instance: Optional["ASRService"] = None
    _init_lock = asyncio.Lock()

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._recognizer: Optional[sherpa_onnx.OfflineRecognizer] = None
        self._loading = False
        self._config: Optional[ASRConfig] = None

    # ------------------------------------------------------------------
    # Singleton
    # ------------------------------------------------------------------
    @classmethod
    def get_instance(cls) -> "ASRService":
        if cls._instance is None:
            cls._instance = cls()
        return cls._instance

    # ------------------------------------------------------------------
    # Lazy loading
    # ------------------------------------------------------------------
    async def ensure_loaded(self) -> None:
        """Lazily initialise the SenseVoice recognizer.

        Safe to call from multiple coroutines concurrently — only the first call performs the
        actual (blocking) model load; others await the same lock and return once loaded.
        """
        if self._recognizer is not None:
            return

        async with self._lock:
            if self._recognizer is not None:
                return

            self._loading = True
            self._config = get_asr_config()
            cfg = self._config
            logger.info("ASR: loading SenseVoice model '%s' …", cfg.model_name)

            try:
                t0 = time.monotonic()
                # 阻塞式加载（~1-3s），放到线程里，别卡事件循环。
                self._recognizer = await asyncio.to_thread(_build_recognizer, cfg)
                elapsed = time.monotonic() - t0
                logger.info("ASR: model '%s' loaded in %.2fs", cfg.model_name, elapsed)
            except Exception:
                logger.exception("ASR: failed to load model")
                self._recognizer = None
                raise
            finally:
                self._loading = False

    def is_loaded(self) -> bool:
        return self._recognizer is not None

    # ------------------------------------------------------------------
    # Session management
    # ------------------------------------------------------------------
    def create_session(self) -> ASRSession:
        """Create an independent VAD-backed session for a WebSocket connection."""
        if self._recognizer is None:
            raise RuntimeError("ASR model not loaded. Call ensure_loaded() first.")
        cfg = self._config or get_asr_config()
        vad = _build_vad(cfg)
        return ASRSession(vad, cfg.sample_rate)

    # ------------------------------------------------------------------
    # Audio processing
    # ------------------------------------------------------------------
    def process_audio(
        self,
        session: ASRSession,
        samples: List[float],
    ) -> Tuple[str, bool]:
        """Feed audio samples into the session's VAD and recognise any completed segment(s).

        Returns:
            (text, is_final)
            - ``text``: 本帧内切出的语音段识别文本（多段则拼接），没有则为 ``""``；
            - ``is_final``: True 表示这是一个已切断的完整语音段（应作为 ``final`` 下发）。
        """
        if self._recognizer is None:
            return ("", False)

        if session.client_vad:
            # 客户端已切好整段：不跑 VAD，只累积原始 PCM，等 stop 时整段解码。
            session._raw_samples.extend(samples)
            return ("", False)

        session.vad.accept_waveform(samples)
        text = self._drain_segments(session)
        if text:
            if logger.isEnabledFor(logging.DEBUG):
                logger.debug("ASR: segment cut → final=%r", text)
            return (text, True)
        return ("", False)

    # ------------------------------------------------------------------
    # Session teardown / flush
    # ------------------------------------------------------------------
    def finish_session(self, session: ASRSession) -> str:
        """Flush remaining audio (VAD), recognise the trailing segment, return its text."""
        if self._recognizer is None:
            return ""
        if session.client_vad:
            samples = session._raw_samples
            session._raw_samples = []
            if not samples:
                return ""
            return _dedup_consecutive(self._decode(samples, session.sample_rate))
        session.vad.flush()
        return self._drain_segments(session)

    # ------------------------------------------------------------------
    # Internal
    # ------------------------------------------------------------------
    def _drain_segments(self, session: ASRSession) -> str:
        """把 VAD 里已完成的语音段全部识别出来，拼成一段文本。"""
        texts: List[str] = []
        vad = session.vad
        while not vad.empty():
            segment = vad.front  # 引用在下一次调用前有效
            seg_samples = list(segment.samples)
            vad.pop()
            if not seg_samples:
                continue
            text = _dedup_consecutive(self._decode(seg_samples, session.sample_rate))
            if text:
                texts.append(text)
        return "".join(texts)

    def _decode(self, samples: List[float], sample_rate: int) -> str:
        """Run the offline recognizer on a single speech segment."""
        rec = self._recognizer
        if rec is None:
            return ""
        stream = rec.create_stream()
        stream.accept_waveform(sample_rate, samples)
        rec.decode_stream(stream)
        return stream.result.text


def _build_recognizer(cfg: ASRConfig) -> sherpa_onnx.OfflineRecognizer:
    """Blocking helper that creates the SenseVoice OfflineRecognizer (runs in a thread)."""
    logger.info(
        "ASR: sense_voice model=%s language=%s use_itn=%s num_threads=%s provider=%s",
        cfg.model_onnx_path,
        cfg.language,
        cfg.use_itn,
        cfg.num_threads,
        cfg.provider,
    )
    return sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=str(cfg.model_onnx_path),
        tokens=str(cfg.tokens_path),
        num_threads=cfg.num_threads,
        sample_rate=cfg.sample_rate,
        language=cfg.language,
        use_itn=cfg.use_itn,
        provider=cfg.provider,
        debug=False,
    )


def _build_vad(cfg: ASRConfig) -> sherpa_onnx.VoiceActivityDetector:
    """Create a Silero VoiceActivityDetector for one session."""
    silero = sherpa_onnx.SileroVadModelConfig(
        model=str(cfg.vad_model_path),
        threshold=cfg.vad_threshold,
        min_silence_duration=cfg.vad_min_silence_ms / 1000.0,
        min_speech_duration=cfg.vad_min_speech_ms / 1000.0,
        window_size=512,
        max_speech_duration=cfg.vad_max_speech_s,
    )
    vad_config = sherpa_onnx.VadModelConfig(
        silero_vad=silero,
        sample_rate=cfg.sample_rate,
        num_threads=1,
        provider=cfg.provider,
        debug=False,
    )
    return sherpa_onnx.VoiceActivityDetector(vad_config, buffer_size_in_seconds=30)


#: 连续重复字符的最大允许次数（超过则截断）。
#: 中文里同一字连续出现 5 次以上几乎不可能是真实语音，作为兜底防解码「卡住」。
_MAX_CONSECUTIVE_REP = 4


def _dedup_consecutive(text: str) -> str:
    """截断连续重复字符，防止解码卡住导致 '哈' x N 的情况。"""
    if not text:
        return text
    result: list[str] = []
    run_char = ""
    run_count = 0
    for ch in text:
        if ch == run_char:
            run_count += 1
            if run_count > _MAX_CONSECUTIVE_REP:
                continue  # 丢弃超出的重复
        else:
            run_char = ch
            run_count = 1
        result.append(ch)
    return "".join(result)
