"""上下文计数器（``Agent.last_context_length``）同步工具。

``last_context_length`` 是 Web / TUI 侧栏渲染的「上下文」数值，平时由 LLM
调用返回的 ``input_tokens + output_tokens`` 通过 ``Agent.update_stats`` 写入。
因此任何**在 LLM 调用之外**改变上下文的命令都必须自己改写这个计数器：

- ``/clear_context`` / ``/clear_all_context`` / ``/clear_history`` → ``0``
  （上下文已被清空，没有任何 token）
- ``/compact`` → 压缩后 context 的估算值（没有 LLM 往返，只能估算）

Sidebar 通过 10s 轮询 REST 接口读取该值，所以这里同时更新**内存副本**（当前
进程内的 ``Agent`` 对象）与**数据库行**（``agent`` 表），保证下次轮询立刻看到
新数值。
"""

from __future__ import annotations

from typing import Iterable, List, Optional

from broca.logging_config import get_logger

logger = get_logger(__name__)


async def _persist_context_length(
    session_manager,
    agent_id: Optional[str],
    value: Optional[int],
) -> bool:
    """把 ``value`` 写入 ``agent`` 表的 ``last_context_length`` 列。"""
    if session_manager is None or not agent_id:
        return False
    try:
        updated = await session_manager.agent_service.update(
            agent_id, last_context_length=value
        )
    except Exception as e:
        logger.error(
            "Failed to persist last_context_length=%s for agent %s: %s",
            value,
            agent_id,
            e,
        )
        return False
    if updated is None:
        logger.warning(
            "Agent %s not found in DB while syncing last_context_length=%s",
            agent_id,
            value,
        )
        return False
    return True


async def set_agent_context_length(agent, value: Optional[int]) -> bool:
    """更新单个进程内 agent 的上下文计数器（内存 + 数据库）。

    Args:
        agent: ``Agent`` 实例（需要有 ``agent_id`` / ``session_manager``）。
        value: 新的计数器值，``0`` 表示上下文被清空。

    Returns:
        是否成功持久化到数据库。内存值无论如何都会被写入。
    """
    agent.last_context_length = value
    return await _persist_context_length(
        getattr(agent, "session_manager", None),
        getattr(agent, "agent_id", None),
        value,
    )


async def set_session_agents_context_length(
    session_manager,
    session_id: Optional[str],
    value: Optional[int],
    live_agents: Iterable = (),
) -> List[str]:
    """把一个 session 下**所有** agent 的上下文计数器统一改写。

    覆盖两类 agent：

    - ``live_agents``：当前进程内真实存在的 ``Agent``，同时改内存值；
    - 仅在数据库中的 agent（如已断开的 runner 留下的行），只改数据库。

    Args:
        session_manager: 持有 ``agent_service`` 的会话管理器。
        session_id: 目标 session。
        value: 新的计数器值。
        live_agents: 进程内活着的 ``Agent`` 实例集合。

    Returns:
        成功更新的 agent_id 列表。
    """
    updated: List[str] = []
    live_by_id = {}
    for a in live_agents:
        agent_id = getattr(a, "agent_id", None)
        if not agent_id:
            continue
        a.last_context_length = value
        live_by_id[agent_id] = a

    for agent_id in live_by_id:
        if await _persist_context_length(session_manager, agent_id, value):
            updated.append(agent_id)

    if not session_id or session_manager is None:
        return updated

    try:
        rows = await session_manager.agent_service.get_agents_by_session(session_id)
    except Exception as e:
        logger.error(
            "Failed to list agents for session %s while resetting context "
            "counters: %s",
            session_id,
            e,
        )
        return updated

    for row in rows:
        agent_id = getattr(row, "agent_id", None)
        if not agent_id or agent_id in live_by_id:
            continue
        if await _persist_context_length(session_manager, agent_id, value):
            updated.append(agent_id)

    return updated
