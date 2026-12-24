"""Regression tests for decision_config.json deployment & resolution.

背景（bug）: 安装态下运行时的 ``broca`` 包来自 venv 的 site-packages，因此
``broca.decision._PROJECT_ROOT / "configs" / "decision_config.json"`` 不存在；
若 ``~/.broca/configs/decision_config.json`` 也没被部署，decision 工具会因
「no default provider/model configured」而持续失败。

根因: ``scripts/sync_configs.py`` 从未把 ``configs/decision_config.json``
同步到 ``~/.broca/configs/``，``configs.json`` 也未设 ``decision_config_file``。

这里覆盖两点修复：
1. sync_configs 会部署 decision_config.json（且不覆盖用户已填的 API Key）。
2. resolve_decision_config_path 在安装态（_PROJECT_ROOT 下无 configs）能回退到
   ``~/.broca/configs/decision_config.json``。
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from broca.decision import resolve_decision_config_path


# ---------------------------------------------------------------------------
# 加载 scripts/sync_configs.py（不在 broca 包内，需按路径加载）
# ---------------------------------------------------------------------------

def _load_sync_configs_module():
    repo_root = Path(__file__).resolve().parents[2]
    script = repo_root / "scripts" / "sync_configs.py"
    spec = importlib.util.spec_from_file_location("sync_configs_under_test", script)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


sync_configs = _load_sync_configs_module()


# ---------------------------------------------------------------------------
# 1. sync_decision_config —— 部署行为
# ---------------------------------------------------------------------------

class TestSyncDecisionConfig:
    def test_copies_when_missing(self, tmp_path):
        src = tmp_path / "src" / "decision_config.json"
        src.parent.mkdir(parents=True)
        src.write_text('{"__default__": {"provider": "gemini", "model": "gemini-decision-2"}}')

        dst = tmp_path / "home" / ".broca" / "configs" / "decision_config.json"
        sync_configs.sync_decision_config(src, dst)

        assert dst.exists()
        assert "__default__" in dst.read_text()

    def test_does_not_overwrite_existing_user_config(self, tmp_path):
        src = tmp_path / "src" / "decision_config.json"
        src.parent.mkdir(parents=True)
        src.write_text('{"__default__": {"provider": "gemini", "model": "gemini-decision-2"}}')

        dst = tmp_path / "home" / ".broca" / "configs" / "decision_config.json"
        dst.parent.mkdir(parents=True)
        dst.write_text('{"gemini": {"api_key": "user-secret"}}')  # 用户已填 key

        sync_configs.sync_decision_config(src, dst)

        # 用户配置保留，不被空 api_key 模板覆盖
        assert "user-secret" in dst.read_text()

    def test_main_deploys_decision_config(self, tmp_path):
        project_root = tmp_path / "proj"
        (project_root / "configs").mkdir(parents=True)
        (project_root / "configs" / "configs.json").write_text(
            json.dumps({
                "database_dir": "~/.broca/data",
                "llm_config_file": "~/.broca/configs/llm_config.json",
                "decision_config_file": "~/.broca/configs/decision_config.json",
            })
        )
        (project_root / "configs" / "decision_config.json").write_text(
            json.dumps({"__default__": {"provider": "gemini", "model": "gemini-decision-2"}})
        )
        (project_root / "configs" / "llm_config_template.json").write_text("{}")

        broca_home = tmp_path / "home" / ".broca"
        dst = broca_home / "configs" / "decision_config.json"

        with patch.object(
            sync_configs.sys, "argv",
            ["sync_configs.py", "--project-root", str(project_root),
             "--broca-home", str(broca_home)],
        ):
            assert sync_configs.main() == 0

        # decision_config.json 被部署到用户目录
        assert dst.exists()
        assert "__default__" in dst.read_text()
        # configs.json 中的 decision_config_file 被改写为实际安装路径
        cfg = json.loads((broca_home / "configs" / "configs.json").read_text())
        assert cfg["decision_config_file"] == str(dst)


# ---------------------------------------------------------------------------
# 2. resolve_decision_config_path —— 安装态回退
# ---------------------------------------------------------------------------

class TestResolverInstalledRuntimeFallback:
    def test_falls_back_to_home_when_project_config_absent(self, tmp_path, monkeypatch):
        # 模拟安装态：_PROJECT_ROOT 下没有 configs/decision_config.json
        fake_project_root = tmp_path / "site-packages"
        fake_project_root.mkdir(parents=True)

        # 用户目录下已部署 decision_config.json（HOME 已被 _isolate_home 重定向）
        home_config = Path.home() / ".broca" / "configs" / "decision_config.json"
        home_config.parent.mkdir(parents=True, exist_ok=True)
        home_config.write_text('{"__default__": {"provider": "gemini", "model": "gemini-decision-2"}}')

        # decision_config_file 显式为 None，走项目→家目录回退链
        with patch("broca.decision._PROJECT_ROOT", fake_project_root), \
             patch("broca.configs.get_configs",
                   return_value=SimpleNamespace(decision_config_file=None)):
            resolved = resolve_decision_config_path()

        assert resolved == home_config

    def test_explicit_decision_config_file_wins(self, tmp_path):
        explicit = tmp_path / "explicit_decision.json"
        with patch("broca.configs.get_configs",
                   return_value=SimpleNamespace(decision_config_file=str(explicit))), \
             patch("broca.decision._PROJECT_ROOT", tmp_path):
            resolved = resolve_decision_config_path()
        assert resolved == explicit
