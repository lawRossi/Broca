"""``asr_config.py`` 的行为契约：扩展配置文件是**唯一来源**。

识别引擎固定为 SenseVoiceSmall（offline ONNX）+ Silero VAD，默认静音 350ms 切断。

关键判据：

- ``test_asr_config_from_extension_file`` —— 改文件真的改结果；
- ``test_default_vad_min_silence_is_350ms`` —— 需求默认 350ms；
- ``test_env_channel_removed`` —— ``BROCA_ASR_*`` 不再能劫持配置。
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from loguru import logger

from conftest import CONFIG_FILENAME


def _asr_config(voice_ext):
    """扩展入口里缓存的那个 ``asr_config`` 兄弟模块。"""
    return voice_ext.module.asr_config


def test_asr_config_from_extension_file(voice_ext, write_extension_config):
    """两种 language 分别写进扩展配置文件后，读数跟着变。"""
    cfg_mod = _asr_config(voice_ext)

    write_extension_config({"language": "zh"})
    assert cfg_mod.get_asr_config().language == "zh"

    write_extension_config({"language": "en"})
    assert cfg_mod.get_asr_config().language == "en"


def test_all_documented_fields_are_read(voice_ext, write_extension_config, tmp_path):
    """全部字段都从文件读。"""
    model_dir = tmp_path / "models"
    write_extension_config(
        {
            "model_dir": str(model_dir),
            "model_name": "my-sensevoice",
            "num_threads": 3,
            "provider": "cpu",
            "sample_rate": 16000,
            "language": "zh",
            "use_itn": False,
            "vad_model": str(tmp_path / "vad.onnx"),
            "vad_threshold": 0.7,
            "vad_min_silence_ms": 500,
            "vad_min_speech_ms": 200,
            "vad_max_speech_s": 15.0,
        }
    )

    cfg = _asr_config(voice_ext).get_asr_config()

    assert cfg.model_dir == model_dir
    assert cfg.model_path == model_dir / "my-sensevoice"
    assert cfg.num_threads == 3
    assert cfg.provider == "cpu"
    assert cfg.sample_rate == 16000
    assert cfg.language == "zh"
    assert cfg.use_itn is False
    assert cfg.vad_model_path == tmp_path / "vad.onnx"
    assert cfg.vad_threshold == pytest.approx(0.7)
    assert cfg.vad_min_silence_ms == 500
    assert cfg.vad_min_speech_ms == 200
    assert cfg.vad_max_speech_s == pytest.approx(15.0)


def test_default_vad_min_silence_is_350ms(voice_ext, config_dir):
    """需求：默认静音 350ms 切断送 ASR。"""
    cfg = _asr_config(voice_ext).get_asr_config()
    assert cfg.vad_min_silence_ms == 350


def test_default_model_is_sensevoice(voice_ext, config_dir):
    """默认模型固定为 SenseVoiceSmall（offline ONNX）。"""
    cfg = _asr_config(voice_ext).get_asr_config()
    assert cfg.model_name == "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"


def test_configs_json_asr_group_is_ignored(voice_ext, config_dir, write_extension_config):
    """``configs.json`` 的 ``asr`` 分组不再被读取（核心不再持有 ASR 参数）。"""
    configs_path = config_dir.parent / "configs.json"
    configs_path.write_text(
        json.dumps({"asr": {"language": "en", "model_name": "hijacked"}}),
        encoding="utf-8",
    )
    write_extension_config({"language": "zh", "model_name": "file-model"})

    cfg = _asr_config(voice_ext).get_asr_config()

    assert cfg.language == "zh"
    assert cfg.model_name == "file-model"


def test_env_channel_removed(voice_ext, monkeypatch, config_dir, write_extension_config):
    """``BROCA_ASR_*`` 环境变量不再生效。"""
    monkeypatch.setenv("BROCA_ASR_MODEL", "hijacked")
    monkeypatch.setenv("BROCA_ASR_DECODING", "greedy_search")
    monkeypatch.setenv("BROCA_ASR_NOISE_GATE", "0.9")
    write_extension_config({"model_name": "file-model", "language": "zh"})

    cfg = _asr_config(voice_ext).get_asr_config()

    assert cfg.model_name == "file-model"
    assert cfg.language == "zh"


def test_default_config_written_on_first_read(voice_ext, config_dir):
    """文件不存在时按默认值生成一份可编辑的文件，并把默认值返回。"""
    path = config_dir / CONFIG_FILENAME
    assert not path.exists()

    cfg = _asr_config(voice_ext).get_asr_config()

    assert path.is_file()
    written = json.loads(path.read_text(encoding="utf-8"))
    assert set(written) == set(_asr_config(voice_ext).DEFAULTS)
    assert cfg.model_name == written["model_name"]
    assert cfg.model_dir == Path(written["model_dir"])


def test_num_threads_zero_falls_back_to_cpu_count(voice_ext, write_extension_config):
    """``num_threads = 0`` 是「按 CPU 核心数推导」，不是一个真的 0 线程。"""
    write_extension_config({"num_threads": 0})

    assert _asr_config(voice_ext).get_asr_config().num_threads >= 1


def test_bad_type_and_unknown_key_are_tolerated(voice_ext, write_extension_config):
    """类型不符退回默认值、未知键被丢弃 —— 配置写错不许炸。"""
    write_extension_config({"num_threads": "many", "who_knows": 1})

    cfg = _asr_config(voice_ext).get_asr_config()

    assert cfg.num_threads >= 1  # 默认值 0 → 推导成核心数


def test_invalid_language_falls_back_with_warning(voice_ext, write_extension_config):
    """语言写错时退回默认值并 warning，而不是等到推理时才炸。"""
    write_extension_config({"language": "klingon"})
    messages: list[str] = []
    handler = logger.add(lambda m: messages.append(m.record["message"]), level="WARNING")
    try:
        cfg = _asr_config(voice_ext).get_asr_config()
    finally:
        logger.remove(handler)

    assert cfg.language == _asr_config(voice_ext).DEFAULTS["language"]
    assert any("language" in message for message in messages)


def test_config_path_points_into_extension_config_dir(voice_ext, config_dir):
    """``config_path()`` 指向扩展配置目录（status 端点回报它，便于用户定位文件）。"""
    path = Path(_asr_config(voice_ext).config_path())

    assert path == config_dir / CONFIG_FILENAME


def test_model_and_vad_paths_resolve(voice_ext, write_extension_config, tmp_path):
    """``model_onnx_path`` / ``tokens_path`` / ``vad_model_path`` 的解析规则。"""
    model_dir = tmp_path / "models"
    cfg_mod = _asr_config(voice_ext)

    # 1. 只有全量 model.onnx
    write_extension_config({"model_dir": str(model_dir), "model_name": "sv"})
    model_path = model_dir / "sv"
    model_path.mkdir(parents=True)
    (model_path / "model.onnx").write_bytes(b"x")
    cfg = cfg_mod.get_asr_config()
    assert cfg.model_onnx_path == model_path / "model.onnx"
    assert cfg.tokens_path == model_path / "tokens.txt"
    # vad_model 留空 → <model_dir>/silero_vad.onnx
    assert cfg.vad_model_path == model_dir / "silero_vad.onnx"

    # 2. int8 与全量并存 → 优先 int8
    (model_path / "model.int8.onnx").write_bytes(b"x")
    cfg = cfg_mod.get_asr_config()
    assert cfg.model_onnx_path == model_path / "model.int8.onnx"


def test_validate_requires_model_tokens_and_vad(voice_ext, write_extension_config, tmp_path):
    """``validate()`` 缺文件时抛 ``FileNotFoundError``。"""
    model_dir = tmp_path / "models"
    write_extension_config({"model_dir": str(model_dir), "model_name": "sv"})
    cfg = _asr_config(voice_ext).get_asr_config()

    with pytest.raises(FileNotFoundError):
        cfg.validate()

    model_path = model_dir / "sv"
    model_path.mkdir(parents=True)
    (model_path / "model.int8.onnx").write_bytes(b"x")
    (model_path / "tokens.txt").write_text("x", encoding="utf-8")
    (model_dir / "silero_vad.onnx").write_bytes(b"x")
    cfg.validate()  # 不抛
