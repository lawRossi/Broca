"""回归测试：创建 session 时 Agent 配置模板目录的解析优先级。

需求：优先从 `{workspace}/.broca/agents` 加载配置模板；仅当该目录不存在或
不含任何 `.md` 配置时，才回退到 `~/.broca/configs/agents`（及包内默认）。

回归锁：此前 `_resolve_agent_config_dir()` 不接受 workspace，永远返回全局
`~/.broca/configs/agents`，导致 workspace 级 `.broca/agents` 被忽略。
"""

from __future__ import annotations

from pathlib import Path

import pytest

from broca.agent_manager import DefaultAgentFactory


_MINIMAL_AGENT_MD = """---
name: {name}
role: main-agent
tools: read_file
---
You are {name}.
"""


def _write_agent(dir_: Path, name: str) -> None:
    dir_.mkdir(parents=True, exist_ok=True)
    (dir_ / f"{name}.md").write_text(
        _MINIMAL_AGENT_MD.format(name=name), encoding="utf-8"
    )


@pytest.fixture
def factory():
    return DefaultAgentFactory()


@pytest.fixture
def user_agents_dir(_isolate_home) -> Path:
    """在隔离的 fake HOME 下创建 ~/.broca/configs/agents 并放入一个配置。"""
    d = Path(_isolate_home) / ".broca" / "configs" / "agents"
    _write_agent(d, "GlobalAgent")
    return d


def test_workspace_broca_agents_takes_priority(factory, tmp_path, user_agents_dir):
    """workspace/.broca/agents 存在且含 .md 时，完全替代全局目录作为来源。"""
    workspace = tmp_path / "ws"
    ws_agents = workspace / ".broca" / "agents"
    _write_agent(ws_agents, "WorkspaceAgent")

    resolved = factory._resolve_agent_config_dir(str(workspace))

    assert Path(resolved) == ws_agents
    assert resolved != str(user_agents_dir)
    # 加载结果只来自 workspace，不掺入全局配置
    configs = factory._load_agent_configs(resolved)
    assert [c["name"] for c in configs] == ["WorkspaceAgent"]


def test_empty_workspace_broca_agents_falls_back(factory, tmp_path, user_agents_dir):
    """workspace/.broca/agents 存在但没有 .md 配置时，回退到全局目录。"""
    workspace = tmp_path / "ws"
    (workspace / ".broca" / "agents").mkdir(parents=True)

    resolved = factory._resolve_agent_config_dir(str(workspace))

    assert resolved == str(user_agents_dir)


def test_workspace_without_broca_agents_falls_back(factory, tmp_path, user_agents_dir):
    """workspace 存在但无 .broca/agents 目录时，回退到全局目录。"""
    workspace = tmp_path / "ws"
    workspace.mkdir()

    resolved = factory._resolve_agent_config_dir(str(workspace))

    assert resolved == str(user_agents_dir)


def test_no_workspace_uses_global_default(factory, user_agents_dir):
    """未提供 workspace 时保持原有行为：使用全局目录。"""
    assert factory._resolve_agent_config_dir(None) == str(user_agents_dir)
