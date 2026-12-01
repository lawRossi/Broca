"""``asr_config.py`` 的行为契约：扩展配置文件是**唯一来源**。

两条判据的鉴别力：

- ``test_asr_config_from_extension_file`` —— 改文件真的改结果（迁移前读 ``configs.json``
  的 ``asr`` 分组，这条会红）。
- ``test_env_channel_removed`` —— ``BROCA_ASR_*`` 不再能劫持配置（原头注释声称 env 优先）。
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
    """两种 decoding_method 分别写进扩展配置文件后，读数跟着变。"""
    cfg_mod = _asr_config(voice_ext)

    write_extension_config({"decoding_method": "greedy_search"})
    assert cfg_mod.get_asr_config().decoding_method == "greedy_search"

    write_extension_config({"decoding_method": "modified_beam_search"})
    assert cfg_mod.get_asr_config().decoding_method == "modified_beam_search"


def test_all_documented_fields_are_read(voice_ext, write_extension_config, tmp_path):
    """7 个字段全部从文件读（迁移前只读 3 个）。"""
    model_dir = tmp_path / "models"
    write_extension_config(
        {
            "model_dir": str(model_dir),
            "model_name": "my-model",
            "num_threads": 3,
            "provider": "cpu",
            "sample_rate": 16000,
            "decoding_method": "greedy_search",
            "noise_gate_rms": 0.02,
        }
    )

    cfg = _asr_config(voice_ext).get_asr_config()

    assert cfg.model_dir == model_dir
    assert cfg.model_path == model_dir / "my-model"
    assert cfg.num_threads == 3
    assert cfg.provider == "cpu"
    assert cfg.sample_rate == 16000
    assert cfg.decoding_method == "greedy_search"
    assert cfg.noise_gate_rms == pytest.approx(0.02)


def test_configs_json_asr_group_is_ignored(voice_ext, config_dir, write_extension_config):
    """``configs.json`` 的 ``asr`` 分组不再被读取（核心不再持有 ASR 参数）。"""
    configs_path = config_dir.parent / "configs.json"
    configs_path.write_text(
        json.dumps({"asr": {"decoding_method": "greedy_search", "model_name": "hijacked"}}),
        encoding="utf-8",
    )
    write_extension_config({"decoding_method": "modified_beam_search", "model_name": "file-model"})

    cfg = _asr_config(voice_ext).get_asr_config()

    assert cfg.decoding_method == "modified_beam_search"
    assert cfg.model_name == "file-model"


def test_env_channel_removed(voice_ext, monkeypatch, config_dir, write_extension_config):
    """``BROCA_ASR_*`` 环境变量不再生效，且 ``startup()`` 会提示迁移。"""
    monkeypatch.setenv("BROCA_ASR_MODEL", "hijacked")
    monkeypatch.setenv("BROCA_ASR_DECODING", "greedy_search")
    monkeypatch.setenv("BROCA_ASR_NOISE_GATE", "0.9")
    write_extension_config({"model_name": "file-model", "decoding_method": "modified_beam_search"})

    cfg = _asr_config(voice_ext).get_asr_config()

    assert cfg.model_name == "file-model"
    assert cfg.decoding_method == "modified_beam_search"
    assert cfg.noise_gate_rms == pytest.approx(0.005)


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


def test_invalid_decoding_method_falls_back_with_warning(voice_ext, write_extension_config):
    """解码方法写错时退回默认值并 warning，而不是等到推理时才炸。"""
    write_extension_config({"decoding_method": "beam_search_v2"})
    messages: list[str] = []
    handler = logger.add(lambda m: messages.append(m.record["message"]), level="WARNING")
    try:
        cfg = _asr_config(voice_ext).get_asr_config()
    finally:
        logger.remove(handler)

    assert cfg.decoding_method == _asr_config(voice_ext).DEFAULTS["decoding_method"]
    assert any("decoding_method" in message for message in messages)


def test_config_path_points_into_extension_config_dir(voice_ext, config_dir):
    """``config_path()`` 指向扩展配置目录（status 端点回报它，便于用户定位文件）。"""
    path = Path(_asr_config(voice_ext).config_path())

    assert path == config_dir / CONFIG_FILENAME
