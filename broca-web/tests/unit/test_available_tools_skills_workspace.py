"""`GET /tools` 与 `GET /skills` 的 workspace 契约。

回归背景：前端 Agent 配置弹窗曾经把 `workspace` 参数漏掉（`api.call('getAvailableTools',
undefined)`），于是 workspace 级自定义工具（`{workspace}/.broca/tools.py`）与 workspace 级
skill（`{workspace}/skills`、`{workspace}/.agents/skills`）在列表里根本不存在 —— 用户选不到、
删了加不回来、「全选」也漏掉它们。

前端已补上 `workspace` prop 并有 TS 回归测试；这里锁住**后端这一侧的契约**：只有在带上
`workspace` 时才扫描、扫描结果必须出现在返回列表里。否则任何人把这两个参数"简化"掉，
前端即使传了也没用。
"""

from __future__ import annotations

import textwrap

import pytest

from app.api.skills import get_available_skills
from app.api.tools import get_available_tools

_CUSTOM_TOOL_SOURCE = textwrap.dedent(
    '''
    from broca.tools.tool import Tool


    class ProjectEchoTool(Tool):
        """workspace 级自定义工具（仅用于测试）。"""

        @property
        def name(self) -> str:
            return "workspace_echo"
    '''
)

_SKILL_MD = textwrap.dedent(
    """\
    ---
    name: workspace-skill
    description: 只在 workspace 下可见的技能
    ---

    Workspace level skill body.
    """
)


def _make_workspace(tmp_path, *, tools: bool = True, skills: bool = True):
    workspace = tmp_path / "ws"
    (workspace / ".broca").mkdir(parents=True)
    if tools:
        (workspace / ".broca" / "tools.py").write_text(_CUSTOM_TOOL_SOURCE, encoding="utf-8")
    if skills:
        skill_dir = workspace / "skills" / "workspace-skill"
        skill_dir.mkdir(parents=True)
        (skill_dir / "SKILL.md").write_text(_SKILL_MD, encoding="utf-8")
    return str(workspace)


@pytest.mark.asyncio
async def test_tools_include_workspace_custom_tools_only_when_workspace_given(tmp_path):
    workspace = _make_workspace(tmp_path)

    with_ws = await get_available_tools(workspace=workspace)
    assert "workspace_echo" in with_ws.data["tools"]
    # 内置工具仍然在（自定义工具是并集，不是替换）
    assert "bash" in with_ws.data["tools"]

    without_ws = await get_available_tools(workspace=None)
    assert "workspace_echo" not in without_ws.data["tools"]


@pytest.mark.asyncio
async def test_skills_include_workspace_skills_only_when_workspace_given(tmp_path):
    workspace = _make_workspace(tmp_path)

    with_ws = await get_available_skills(workspace=workspace)
    assert "workspace-skill" in with_ws.data["skills"]

    without_ws = await get_available_skills(workspace=None)
    assert "workspace-skill" not in without_ws.data["skills"]


@pytest.mark.asyncio
async def test_blank_workspace_does_not_break_and_yields_builtins(tmp_path):
    """空/不存在的 workspace 不该 500：弹窗在「会话没记 workspace」时会退化成这个形态。"""
    empty = await get_available_tools(workspace=str(tmp_path / "nope"))
    assert empty.code == 200
    assert "workspace_echo" not in empty.data["tools"]

    skills = await get_available_skills(workspace=str(tmp_path / "nope"))
    assert skills.code == 200
