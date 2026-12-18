"""``asr_service.py`` 的非流式 VAD 切段逻辑（用假 VAD / 假 recognizer，不碰真实模型）。

锁定的需求行为：

- VAD 切出语音段 → ``process_audio`` 返回 ``(text, True)``（一个 ``final``）；
- 没有语音段 → ``("", False)``（不下发）；
- 一次调用里切出多段 → 文本拼接；
- ``finish_session`` flush 后把尾段也识别出来；
- 模型未加载时全部安全返回空。
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest


class FakeSegment:
    def __init__(self, samples):
        self.samples = list(samples)
        self.start = 0


class FakeVad:
    """按脚本吐语音段：``accept_waveform`` 把下一批段推进队列，``flush`` 吐出 flush 段。"""

    def __init__(self):
        self._queue: list[FakeSegment] = []
        self._to_emit: list[list[FakeSegment]] = []
        self._flush_segments: list[FakeSegment] = []
        self.flushed = 0

    def queue_on_accept(self, *segments: FakeSegment):
        self._to_emit.append(list(segments))

    def accept_waveform(self, samples):
        if self._to_emit:
            self._queue.extend(self._to_emit.pop(0))

    def flush(self):
        self.flushed += 1
        self._queue.extend(self._flush_segments)

    def empty(self):
        return not self._queue

    @property
    def front(self):
        return self._queue[0]

    def pop(self):
        self._queue.pop(0)


class FakeRecognizer:
    """每次 ``decode_stream`` 按队列吐一段文本。"""

    def __init__(self, texts):
        self._texts = list(texts)

    def create_stream(self):
        return SimpleNamespace(accept_waveform=lambda sr, s: None, result=SimpleNamespace(text=""))

    def decode_stream(self, stream):
        stream.result = SimpleNamespace(text=self._texts.pop(0) if self._texts else "")


def _make_service(voice_ext, recognizer):
    asr_service = voice_ext.module.asr_service
    svc = asr_service.ASRService()
    svc._recognizer = recognizer
    return asr_service, svc


def test_process_audio_emits_final_for_cut_segment(voice_ext):
    asr_service, svc = _make_service(voice_ext, FakeRecognizer(["你好"]))
    vad = FakeVad()
    vad.queue_on_accept(FakeSegment([0.1] * 100))
    session = asr_service.ASRSession(vad, 16000)

    text, is_final = svc.process_audio(session, [0.1] * 512)

    assert (text, is_final) == ("你好", True)


def test_process_audio_no_segment_returns_empty(voice_ext):
    asr_service, svc = _make_service(voice_ext, FakeRecognizer([]))
    vad = FakeVad()  # accept 不产出任何段
    session = asr_service.ASRSession(vad, 16000)

    assert svc.process_audio(session, [0.0] * 512) == ("", False)


def test_multiple_segments_in_one_call_are_concatenated(voice_ext):
    asr_service, svc = _make_service(voice_ext, FakeRecognizer(["你好", "世界"]))
    vad = FakeVad()
    vad.queue_on_accept(FakeSegment([0.1] * 100), FakeSegment([0.2] * 100))
    session = asr_service.ASRSession(vad, 16000)

    text, is_final = svc.process_audio(session, [0.1] * 512)

    assert is_final is True
    assert text == "你好世界"


def test_finish_session_flushes_trailing_segment(voice_ext):
    asr_service, svc = _make_service(voice_ext, FakeRecognizer(["尾句"]))
    vad = FakeVad()
    vad._flush_segments = [FakeSegment([0.3] * 100)]
    session = asr_service.ASRSession(vad, 16000)

    assert svc.finish_session(session) == "尾句"
    assert vad.flushed == 1


def test_process_audio_is_safe_when_model_not_loaded(voice_ext):
    asr_service, svc = _make_service(voice_ext, None)
    session = asr_service.ASRSession(FakeVad(), 16000)

    assert svc.process_audio(session, [0.0] * 512) == ("", False)
    assert svc.finish_session(session) == ""
