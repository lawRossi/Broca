"""框架内部 agent 角色集合 + 默认可见性（对齐 Web 的默认过滤）。

Web 版首次打开某个会话时并不是「全选」—— `packages/features/src/stores/agentSlice.ts`
的 ``INTERNAL_ROLES`` 把这些**框架自己拉起**的 agent 默认不勾选：

* ``session_memory_manager`` —— 会话记忆提取
* ``persistent_memory_manager`` —— 跨会话持久记忆提取
* ``skill_evolution`` —— 技能进化

用户既不跟它们对话，也不该在首屏被它们的轮次淹没。TUI 若默认全选，同一个会话在
Web 上是干净的主线对话、在 TUI 上却混进若干条记忆提取轮次，两边观感不一致。

⚠️ **不变量：这个集合必须同时与后端 `SUBAGENT_ROLES`
（`broca/loop_engine/hooks/factory.py`）和 Web 的 `INTERNAL_ROLES` 一致。**
后端按同一份角色集合决定哪些 turn「附加返回但不占分页配额」
（`broca/session/service.py::_get_internal_agent_ids`），TUI 若在这里多藏一个角色，
就会出现「后端把它算进 total、TUI 却不显示」的分页黑洞。

这里**只按 role 判定，不按 name 判定**：``explorer`` 这类用户可见的协作 agent
（``role="sub-agent"``）必须默认可见，否则分页配额会被它的行吃掉、主 agent 的轮次被
挤到很后面（Web 版曾因硬编码隐藏 explorer 踩过这个坑）。
"""

from __future__ import annotations

from typing import Any, Dict, Iterable, List, Mapping

__all__ = [
    "INTERNAL_AGENT_ROLES",
    "default_visible_agent_ids",
    "is_internal_agent",
    "is_internal_role",
]

#: 与 Web ``INTERNAL_ROLES`` / 后端 ``SUBAGENT_ROLES`` 保持一致的三个内部角色。
INTERNAL_AGENT_ROLES = frozenset(
    {"session_memory_manager", "skill_evolution", "persistent_memory_manager"}
)


def is_internal_role(role: Any) -> bool:
    """role 字符串是否属于框架内部 agent（``None`` / 空串不算）。"""
    return bool(role) and str(role) in INTERNAL_AGENT_ROLES


def is_internal_agent(agent: Mapping[str, Any]) -> bool:
    """agent 字典（API ``/session/{id}/agents`` 的形状）是否为内部 agent。"""
    return is_internal_role(agent.get("role"))


def default_visible_agent_ids(agents: Iterable[Dict[str, Any]]) -> List[str]:
    """默认勾选的 agent id：全部 agent 去掉框架内部角色（同 Web 默认）。"""
    return [
        str(agent["agent_id"])
        for agent in agents
        if agent.get("agent_id") and not is_internal_agent(agent)
    ]
