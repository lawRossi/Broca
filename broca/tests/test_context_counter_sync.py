"""上下文计数器同步回归测试（``/clear_*`` → 0，``/compact`` → 估算值）。

Web / TUI 侧栏展示的「上下文」数值来自 ``Agent.last_context_length``，平时由
LLM 调用的 ``input_tokens + output_tokens`` 写入。这些命令在 LLM 调用之外改变
上下文，必须自己改写该值，否则侧栏会一直显示旧的 token 数。

覆盖：
- ``/clear_context`` → 当前 agent 置 0（内存 + DB）
- ``/clear_all_context`` → session 内所有 agent（含仅存在于 DB 的）置 0
- ``/clear_history`` → 同 ``/clear_all_context``（含 AgentFactory 不可用回退路径）
- ``/compact`` → 用压缩后 context 的估算值覆盖；估算器缺失时保持原值
"""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from broca.commands.base import CommandContext
from broca.commands.builtin.clear_all_context import ClearAllContextCommand
from broca.commands.builtin.clear_context import ClearContextCommand
from broca.commands.builtin.clear_history import ClearHistoryCommand
from broca.commands.builtin.compact import CompactCommand
from broca.context_compressor import CompressionStats, DefaultContextCompressor

OLD_CONTEXT_LENGTH = 48_000


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _make_agent(agent_id: str = "agent-1", name: str = "Tester") -> MagicMock:
    agent = MagicMock()
    agent.agent_id = agent_id
    agent.session_id = "session-1"
    agent.status = "idle"
    agent.STATUS_RUNNING = "running"
    agent.last_context_length = OLD_CONTEXT_LENGTH
    agent.config.name = name
    agent.config.enable_context_compression = False
    agent.context = MagicMock(build_history_from_session=AsyncMock())
    agent.communicator = MagicMock(send_agent_system_message=AsyncMock())

    session_manager = MagicMock()
    session_manager.session_id = "session-1"
    session_manager.get_messages = AsyncMock(return_value=[])
    session_manager.batch_update_messages = AsyncMock()
    session_manager.batch_update_turns = AsyncMock()
    session_manager.message_service = MagicMock(
        get_messages_by_session=AsyncMock(return_value=[])
    )
    session_manager.turn_service = MagicMock(get_batch=AsyncMock(return_value=[]))
    session_manager.agent_service = MagicMock(
        update=AsyncMock(return_value=MagicMock()),
        get_agents_by_session=AsyncMock(return_value=[]),
    )
    agent.session_manager = session_manager
    return agent


def _make_ctx(agent, context=None) -> CommandContext:
    return CommandContext(
        workspace="/tmp/ws",
        session_id="session-1",
        agent_id=agent.agent_id,
        agent=agent,
        context=context or agent.context,
    )


def _updated_context_lengths(agent) -> list:
    """读取该 agent 的 ``agent_service.update`` 调用里写过的上下文计数。"""
    return [
        call.kwargs["last_context_length"]
        for call in agent.session_manager.agent_service.update.await_args_list
        if "last_context_length" in call.kwargs
    ]


# ---------------------------------------------------------------------------
# /clear_context
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_clear_context_resets_counter_to_zero():
    agent = _make_agent()

    result = await ClearContextCommand().execute("", _make_ctx(agent))

    assert result.type == "text"
    assert agent.last_context_length == 0
    assert _updated_context_lengths(agent) == [0]
    assert "Context counter reset to 0" in result.value


# ---------------------------------------------------------------------------
# /clear_all_context
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_clear_all_context_resets_every_agent_in_session():
    primary = _make_agent("agent-1")
    sibling = _make_agent("agent-2")
    db_only_row = MagicMock(agent_id="agent-3")

    primary.session_manager.agent_service.get_agents_by_session = AsyncMock(
        return_value=[MagicMock(agent_id="agent-1"), MagicMock(agent_id="agent-2"), db_only_row]
    )

    factory = MagicMock()
    factory._session_agents = {
        "session-1": {"agent-1": primary, "agent-2": sibling}
    }
    registry = MagicMock()
    registry.get.return_value = factory

    with patch(
        "broca.components.ComponentRegistry.get_instance", return_value=registry
    ):
        result = await ClearAllContextCommand().execute("", _make_ctx(primary))

    assert result.type == "text"
    # 进程内两个 agent 的内存值都被清零
    assert primary.last_context_length == 0
    assert sibling.last_context_length == 0
    # 三个 agent 的 DB 行都被写入 0（含仅存在于 DB 的 agent-3）
    updated_ids = {
        call.args[0]
        for call in primary.session_manager.agent_service.update.await_args_list
    }
    assert updated_ids == {"agent-1", "agent-2", "agent-3"}
    assert set(_updated_context_lengths(primary)) == {0}
    assert "Context counter reset to 0" in result.value


# ---------------------------------------------------------------------------
# /clear_history
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_clear_history_resets_counter_for_session_agents():
    agent = _make_agent()
    agent.session_manager.agent_service.get_agents_by_session = AsyncMock(
        return_value=[MagicMock(agent_id="agent-1"), MagicMock(agent_id="agent-9")]
    )

    # AgentFactory 不可用 → 走 "只重建当前 agent" 的回退路径
    with patch(
        "broca.components.ComponentRegistry.get_instance",
        side_effect=RuntimeError("no registry"),
    ):
        result = await ClearHistoryCommand().execute("", _make_ctx(agent))

    assert result.type == "text"
    assert agent.last_context_length == 0
    updated_ids = {
        call.args[0]
        for call in agent.session_manager.agent_service.update.await_args_list
    }
    assert updated_ids == {"agent-1", "agent-9"}
    assert "Context counter reset to 0" in result.value


# ---------------------------------------------------------------------------
# /compact
# ---------------------------------------------------------------------------


def _make_compressor(estimate) -> MagicMock:
    compressor = MagicMock()
    compressor.check_and_compress = AsyncMock(
        return_value=CompressionStats(truncated_count=3)
    )
    compressor.estimate_context_tokens = MagicMock(return_value=estimate)
    return compressor


def _make_compact_agent(compressor) -> MagicMock:
    agent = _make_agent()
    agent.config.provider = "openai"
    agent.config.model = "gpt-4o"
    agent.config.workspace = "/tmp/ws"
    agent.context_compressor = compressor
    agent.execution_engine = MagicMock(
        session_manager=agent.session_manager, session_id="session-1"
    )
    return agent


@pytest.mark.asyncio
async def test_compact_overwrites_counter_with_estimate():
    compressor = _make_compressor(estimate=12_345)
    agent = _make_compact_agent(compressor)

    result = await CompactCommand().execute("", _make_ctx(agent))

    assert result.type == "text"
    assert agent.last_context_length == 12_345
    assert _updated_context_lengths(agent) == [12_345]
    compressor.estimate_context_tokens.assert_called_once()
    assert "12345" in result.value


@pytest.mark.asyncio
async def test_compact_keeps_counter_when_estimator_missing():
    # 用 spec 限定属性集，模拟一个没有 estimate_context_tokens 的实现
    compressor = MagicMock(spec=["check_and_compress"])
    compressor.check_and_compress = AsyncMock(
        return_value=CompressionStats(truncated_count=0)
    )
    agent = _make_compact_agent(compressor)

    result = await CompactCommand().execute("", _make_ctx(agent))

    assert result.type == "text"
    assert agent.last_context_length == OLD_CONTEXT_LENGTH
    assert _updated_context_lengths(agent) == []
    assert "Context counter" not in result.value


@pytest.mark.asyncio
async def test_compact_ignores_non_int_estimate():
    compressor = _make_compressor(estimate=MagicMock())
    agent = _make_compact_agent(compressor)

    await CompactCommand().execute("", _make_ctx(agent))

    assert agent.last_context_length == OLD_CONTEXT_LENGTH
    assert _updated_context_lengths(agent) == []


# ---------------------------------------------------------------------------
# 估算器契约 / 行为
# ---------------------------------------------------------------------------


def test_context_compressor_abc_declares_estimator():
    from broca.components.context_compressor import ContextCompressor

    assert "estimate_context_tokens" in ContextCompressor.__abstractmethods__


def test_default_compressor_estimates_chars_over_three():
    context = MagicMock()
    context.history = [
        {"role": "user", "content": "a" * 300},
        {"role": "assistant", "content": "b" * 300},
    ]
    compressor = DefaultContextCompressor()

    assert compressor.estimate_context_tokens(context) == 200
    # 向后兼容别名
    assert compressor._estimate_context_tokens(context) == 200
