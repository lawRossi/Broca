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
    expected_path = fake_configs.parent / "extensions" / "demo" / "configs.json"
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
    assert written == fake_configs.parent / "extensions" / "other" / "configs.json"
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


# --- 统一布局 + 旧文件自动迁移（G1） ---------------------------------------------


def _legacy_path(fake_configs: Path, extension_id: str) -> Path:
    """旧布局 ``<extensions>/<id>.json``。"""
    return fake_configs.parent / "extensions" / f"{extension_id}.json"


def test_legacy_config_is_migrated_to_new_layout(fake_configs: Path, warning_logs: list[str]):
    """G1：旧布局 ``extensions/demo.json`` 首次读取时搬到 ``extensions/demo/configs.json``。"""
    legacy = _legacy_path(fake_configs, "demo")
    new_path = fake_configs.parent / "extensions" / "demo" / "configs.json"
    legacy.parent.mkdir(parents=True, exist_ok=True)
    legacy.write_text(json.dumps({"a": 2}), encoding="utf-8")

    loaded = load_extension_config("demo", {"a": 1, "b": 3})

    assert loaded == {"a": 2, "b": 3}
    assert new_path.is_file()
    assert not legacy.exists()  # 旧文件消失，不再有第二份真相
    assert json.loads(new_path.read_text(encoding="utf-8")) == {"a": 2}
    assert not warning_logs  # 正常迁移不该产生 warning


def test_migration_copies_broken_file_verbatim(fake_configs: Path, warning_logs: list[str]):
    """坏 JSON 也必须能迁移：搬原文不解析，否则用户一改坏就再也搬不走。"""
    legacy = _legacy_path(fake_configs, "demo")
    new_path = fake_configs.parent / "extensions" / "demo" / "configs.json"
    broken = '{"a": '
    legacy.parent.mkdir(parents=True, exist_ok=True)
    legacy.write_text(broken, encoding="utf-8")

    merged, error = load_extension_config_checked("demo", {"a": 1})

    assert merged == {"a": 1}  # 读取退回默认值
    assert error is not None and error.startswith("JSON 解析失败")
    assert new_path.is_file()
    assert new_path.read_text(encoding="utf-8") == broken  # 逐字节相同
    assert not legacy.exists()
    assert warning_logs


def test_migration_never_overwrites_existing_new_file(fake_configs: Path):
    """新旧路径同时存在 → 新路径是真相，不被旧文件覆盖，旧文件也不删除。"""
    legacy = _legacy_path(fake_configs, "demo")
    new_path = fake_configs.parent / "extensions" / "demo" / "configs.json"
    new_path.parent.mkdir(parents=True, exist_ok=True)
    new_path.write_text(json.dumps({"a": 9}), encoding="utf-8")
    legacy.parent.mkdir(parents=True, exist_ok=True)
    legacy.write_text(json.dumps({"a": 1}), encoding="utf-8")

    assert load_extension_config("demo", {"a": 0}) == {"a": 9}
    assert json.loads(new_path.read_text(encoding="utf-8")) == {"a": 9}
    assert legacy.is_file()  # 保留给人工处理，不静默删掉用户数据


def test_path_traversal_id_is_rejected(fake_configs: Path):
    """id 直接拼路径是既有缺口 —— ``../escape`` 必须被档在 ValueError，且不落盘。"""
    with pytest.raises(ValueError):
        extension_config_path("../escape")
    with pytest.raises(ValueError):
        ext_config.legacy_extension_config_path("../escape")

    # 读取入口保持「永不抛异常」契约，同时不创建任何文件
    merged, error = load_extension_config_checked("../escape", {"a": 1})
    assert merged == {"a": 1}
    assert error is not None and "扩展 id 非法" in error
    assert not (fake_configs.parent / "escape").exists()
    assert not ext_config.has_extension_config("../escape")


# --- AC1（Task 3.1）：文档写的路径必须等于代码读的路径 ---------------------------


def test_config_path_matches_documented_layout(fake_configs: Path):
    """文档与代码逐字对齐：防「文档写 A、代码读 B」的静默错配。

    文档是别人写扩展时的唯一依据 —— 若 docs 的 §6.2 表格还写旧布局
    ``extensions/<id>.json``，而 :func:`extension_config_path` 返回
    ``extensions/<id>/configs.json``，读者会把凭据填到一个永不被读取的文件里，
    且不会有任何报错（扩展只是静默用默认值）。所以两条断言必须同时存在：
    只查文档或只查代码都能各自为真，无法发现错配。
    """
    docs_path = Path(__file__).resolve().parents[3] / "docs" / "extensions-development.md"
    documented = "<configs.json 同目录>/extensions/<id>/configs.json"

    assert documented in docs_path.read_text(encoding="utf-8")
    assert str(extension_config_path("demo")).endswith("extensions/demo/configs.json")
