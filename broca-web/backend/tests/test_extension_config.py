"""Task 1.1 — 扩展级配置文件读写（``app/extensions/config.py``）。

核心主张：**扩展只需给一份 ``DEFAULTS``**，就能拿到「默认值 + 用户覆盖」的配置，
且在文件缺失 / 损坏 / 多键 / 类型不符时都退化为可用状态而不是抛异常。

隔离约定：全部用例只触碰 ``tmp_path``（``monkeypatch`` 把 ``settings.broca_config``
指向临时 ``configs.json``），绝不读写真实用户配置目录。
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from loguru import logger

from app.extensions import config as ext_config
from app.extensions.config import (
    extension_config_dir,
    extension_config_path,
    load_extension_config,
    load_extension_config_checked,
    save_extension_config,
)


@pytest.fixture
def fake_configs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """把「configs.json 位置」指到 tmp_path，顺带重置日志去重集合。"""
    from app.core.config import settings

    config_path = tmp_path / "configs.json"
    config_path.write_text("{}", encoding="utf-8")
    monkeypatch.setattr(settings, "broca_config", str(config_path))
    monkeypatch.setattr(ext_config, "_logged_paths", set())
    return config_path


@pytest.fixture
def warning_logs() -> Iterator[list[str]]:
    """捕获 loguru 的 warning 及以上（caplog 抓不到 loguru）。"""
    messages: list[str] = []

    def sink(message: Any) -> None:
        messages.append(message.record["message"])

    handler_id = logger.add(sink, level="WARNING")
    try:
        yield messages
    finally:
        logger.remove(handler_id)


# --- AC1: 缺失时按默认值落盘 ---------------------------------------------------


def test_config_file_created_with_defaults(fake_configs: Path):
    expected_path = fake_configs.parent / "extensions" / "demo.json"
    assert extension_config_dir() == fake_configs.parent / "extensions"
    assert extension_config_path("demo") == expected_path
    assert not expected_path.exists()

    loaded = load_extension_config("demo", {"a": 1})

    assert loaded == {"a": 1}
    assert expected_path.exists()
    assert json.loads(expected_path.read_text(encoding="utf-8")) == {"a": 1}
    # 落盘是原子写：不得留下 .tmp 残骸
    assert not expected_path.with_name(expected_path.name + ".tmp").exists()


def test_second_load_does_not_rewrite_file(fake_configs: Path):
    load_extension_config("demo", {"a": 1})
    path = extension_config_path("demo")
    path.write_text(json.dumps({"a": 7}), encoding="utf-8")

    assert load_extension_config("demo", {"a": 1}) == {"a": 7}  # 不覆盖用户文件


# --- AC2: 覆盖合并 + 未知键丢弃 -------------------------------------------------


def test_overrides_merge_and_unknown_keys_dropped(fake_configs: Path, warning_logs: list[str]):
    path = extension_config_path("demo")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"a": 2, "zzz": 9}), encoding="utf-8")

    assert load_extension_config("demo", {"a": 1, "b": "x"}) == {"a": 2, "b": "x"}
    assert any("zzz" in message for message in warning_logs)


# --- AC3: 损坏文件回退默认值 ---------------------------------------------------


@pytest.mark.parametrize(
    "content",
    ["not json", "", "[]", '"a string"', "null"],
)
def test_corrupt_file_falls_back_to_defaults(fake_configs: Path, warning_logs: list[str], content: str):
    path = extension_config_path("demo")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")

    assert load_extension_config("demo", {"a": 1}) == {"a": 1}  # 不抛
    assert warning_logs  # 至少一条 warning 指路


# --- 类型不符 → 用默认值 -------------------------------------------------------


@pytest.mark.parametrize(
    ("default", "bad_value", "good_value"),
    [
        (1, "5", 5),
        (True, "true", False),
        ("s", 5, "ok"),
        (0.5, "0.5", 1),  # int 可当 float 用
        ([], "x", ["a"]),
        ({}, [], {"k": 1}),
    ],
)
def test_type_mismatch_uses_default(fake_configs: Path, warning_logs: list[str], default, bad_value, good_value):
    path = extension_config_path("demo")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"k": bad_value}), encoding="utf-8")
    assert load_extension_config("demo", {"k": default}) == {"k": default}
    assert any("类型不符" in message for message in warning_logs)

    # 类型正确时覆盖生效
    path.write_text(json.dumps({"k": good_value}), encoding="utf-8")
    assert load_extension_config("demo", {"k": default}) == {"k": good_value}


def test_bool_is_not_accepted_for_int_default(fake_configs: Path):
    path = extension_config_path("demo")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"k": True}), encoding="utf-8")
    assert load_extension_config("demo", {"k": 0}) == {"k": 0}


def test_none_default_accepts_any_type(fake_configs: Path):
    path = extension_config_path("demo")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"k": ["anything"]}), encoding="utf-8")
    assert load_extension_config("demo", {"k": None}) == {"k": ["anything"]}


# --- save_extension_config ----------------------------------------------------


def test_save_extension_config_roundtrip(fake_configs: Path):
    written = save_extension_config("other", {"a": 3, "中文": "值"})
    assert written == fake_configs.parent / "extensions" / "other.json"
    assert load_extension_config("other", {"a": 1, "中文": ""}) == {"a": 3, "中文": "值"}


def test_returned_dict_does_not_alias_defaults(fake_configs: Path):
    defaults = {"a": 1, "nested": {"x": 1}}
    loaded = load_extension_config("demo", defaults)
    loaded["a"] = 99
    loaded["nested"]["x"] = 99
    assert defaults["a"] == 1
    # 注意：只做浅拷贝，嵌套结构仍共享 —— 这里锁定"顶层不共享"的既有语义即可
    assert load_extension_config("demo", {"a": 1, "nested": {"x": 1}})["a"] == 1


# --- 文件级错误必须能被调用方看见（否则现场只能看到「缺少必填字段」） ------------


def test_checked_returns_no_error_for_healthy_file(fake_configs: Path):
    """文件正常 → ``error is None``，且与 ``load_extension_config`` 结果一致。"""
    save_extension_config("demo", {"a": 2})
    merged, error = load_extension_config_checked("demo", {"a": 1})
    assert (merged, error) == ({"a": 2}, None)
    assert load_extension_config("demo", {"a": 1}) == merged


def test_checked_reports_json_syntax_error(fake_configs: Path):
    """真实事故复现：``"app_id": "cli_x""`` 多一个引号。

    只返回默认值 + 一条 warning 时，扩展 status 会报「缺少必填字段 app_id」，
    把排查引到凭据上；根因其实是 JSON 语法。
    """
    path = extension_config_path("demo")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text('{\n  "app_id": "cli_x"",\n  "app_secret": "s"\n}', encoding="utf-8")

    merged, error = load_extension_config_checked("demo", {"app_id": "", "app_secret": ""})

    assert merged == {"app_id": "", "app_secret": ""}  # 仍然不抛、仍然可用
    assert error is not None
    assert "JSON" in error
    assert "line 2" in error  # 带上 line/column，用户能直接改


def test_checked_reports_read_error(fake_configs: Path, monkeypatch: pytest.MonkeyPatch):
    """顶层不是对象 → 单独的文案（不能和"缺字段"混为一谈）。"""
    path = extension_config_path("demo")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("[]", encoding="utf-8")

    merged, error = load_extension_config_checked("demo", {"a": 1})

    assert merged == {"a": 1}
    assert error is not None and "顶层" in error
