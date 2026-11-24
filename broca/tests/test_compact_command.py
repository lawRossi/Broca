"""Behavior tests for the ``/compact`` command.

Verify the command wiring: the compressor comes from the agent (or registry
fallback), and ``check_and_compress(force=True)`` runs with the right context.
"""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock

import pytest

from broca.commands.base import CommandContext
from broca.commands.builtin.compact import CompactCommand
from broca.context_compressor import CompressionStats


def _make_agent(compressor):
    agent = MagicMock()
    agent.status = "idle"
    agent.STATUS_RUNNING = "running"
    agent.agent_id = "agent-1"
    agent.session_id = "session-1"
    agent.last_context_length = 4242
    agent.config.name = "Tester"
    agent.config.provider = "openai"
    agent.config.model = "gpt-4o"
    agent.config.workspace = "/tmp/ws"
    agent.config.compact_config = MagicMock()
    agent.communicator = MagicMock(send_agent_system_message=AsyncMock())
    agent.context_compressor = compressor
    agent.execution_engine = MagicMock(
        session_manager=MagicMock(), session_id="session-1"
    )
    return agent


def _make_ctx(agent, context):
    return CommandContext(
        workspace="/tmp/ws",
        session_id="session-1",
        agent_id="agent-1",
        agent=agent,
        context=context,
    )


@pytest.mark.asyncio
async def test_compact_forces_compression_without_per_call_context():
    compressor = MagicMock()
    compressor.check_and_compress = AsyncMock(
        return_value=CompressionStats(truncated_count=2)
    )
    agent = _make_agent(compressor)
    context = MagicMock()

    result = await CompactCommand().execute("", _make_ctx(agent, context))

    assert result.type == "text"
    compressor.check_and_compress.assert_awaited_once()
    kwargs = compressor.check_and_compress.await_args.kwargs
    assert kwargs["force"] is True
    assert kwargs["context"] is context
    assert "compressor_context" not in kwargs


@pytest.mark.asyncio
async def test_compact_falls_back_to_registry_when_agent_has_no_compressor():
    """Non-interactive agents may not expose ``agent.context_compressor``."""
    from broca.components import ContextCompressor
    from broca.components.registry import ComponentRegistry

    registry = ComponentRegistry.get_instance()
    fallback = MagicMock()
    fallback.initialize = AsyncMock()
    fallback.check_and_compress = AsyncMock(return_value=CompressionStats())
    registry._instances[(ContextCompressor, "agent-1")] = fallback

    try:
        agent = _make_agent(None)
        result = await CompactCommand().execute("", _make_ctx(agent, MagicMock()))

        assert result.type == "text"
        fallback.initialize.assert_awaited_once()
        fallback.check_and_compress.assert_awaited_once()
    finally:
        registry._instances.pop((ContextCompressor, "agent-1"), None)


@pytest.mark.asyncio
async def test_compact_reports_error_when_compression_fails():
    compressor = MagicMock()
    compressor.check_and_compress = AsyncMock(side_effect=RuntimeError("boom"))
    agent = _make_agent(compressor)

    result = await CompactCommand().execute("", _make_ctx(agent, MagicMock()))

    assert result.type == "error"
    assert "boom" in result.value
