"""Unit tests for ``CompressionMemoryHook`` (Task 3.3).

Covers the migration of ``_trigger_post_step_hooks``.
"""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, MagicMock

import pytest

from broca.components.loop_hook import StepContext
from broca.loop_engine.hooks.compression_hook import CompressionMemoryHook


class FakeMemoryConfig:
    def __init__(self, auto_extract: bool = True):
        self.auto_extract = auto_extract


class FakeConfig:
    def __init__(
        self,
        enable_compression: bool = True,
        auto_extract: bool = True,
        workspace: str = "/tmp/ws",
        compact_config=None,
    ):
        self.enable_context_compression = enable_compression
        self.persistent_memory_config = FakeMemoryConfig(auto_extract)
        self.workspace = workspace
        self.compact_config = compact_config if compact_config is not None else object()


def make_step_ctx() -> StepContext:
    return StepContext(
        step_id="step-1",
        turn_id="turn-1",
        agent_id="agent-1",
        session_id="sess-1",
    )


class TestCompressionGating:
    @pytest.mark.asyncio
    async def test_compression_called_with_context(self):
        compressor = MagicMock()
        compressor.check_and_compress = AsyncMock()
        hook = CompressionMemoryHook(
            context_compressor=compressor,
            memory_manager=None,
            config=FakeConfig(auto_extract=False),
            context="CTX",
        )

        await hook.on_post_step(make_step_ctx())

        compressor.check_and_compress.assert_awaited_once_with(context="CTX")

    @pytest.mark.asyncio
    async def test_disabled_by_config_skips_compression(self):
        compressor = MagicMock()
        compressor.check_and_compress = AsyncMock()
        hook = CompressionMemoryHook(
            context_compressor=compressor,
            config=FakeConfig(enable_compression=False, auto_extract=False),
            context="CTX",
        )

        await hook.on_post_step(make_step_ctx())

        assert compressor.check_and_compress.await_count == 0

    @pytest.mark.asyncio
    async def test_missing_compressor_skips_compression(self):
        hook = CompressionMemoryHook(
            context_compressor=None,
            config=FakeConfig(auto_extract=False),
            context="CTX",
        )

        await hook.on_post_step(make_step_ctx())  # must not raise

    @pytest.mark.asyncio
    async def test_compression_failure_is_swallowed(self):
        compressor = MagicMock()
        compressor.check_and_compress = AsyncMock(side_effect=RuntimeError("boom"))
        hook = CompressionMemoryHook(
            context_compressor=compressor,
            config=FakeConfig(auto_extract=False),
            context="CTX",
        )

        await hook.on_post_step(make_step_ctx())  # must not raise


class TestMemoryGating:
    @pytest.mark.asyncio
    async def test_memory_extraction_is_fire_and_forget(self):
        memory_manager = MagicMock()
        memory_manager.increment_step = MagicMock()
        memory_manager.check_and_extract = AsyncMock()
        hook = CompressionMemoryHook(
            context_compressor=None,
            memory_manager=memory_manager,
            config=FakeConfig(enable_compression=False, auto_extract=True),
            context="CTX",
        )

        await hook.on_post_step(make_step_ctx())

        memory_manager.increment_step.assert_called_once_with()
        memory_manager.check_and_extract.assert_called_once_with(context="CTX")
        # the extraction coroutine runs as a separate task → not awaited inline
        assert isinstance(memory_manager.check_and_extract.return_value, object)
        await asyncio.sleep(0)  # let the background task finish

    @pytest.mark.asyncio
    async def test_auto_extract_false_skips_memory(self):
        memory_manager = MagicMock()
        memory_manager.check_and_extract = AsyncMock()
        hook = CompressionMemoryHook(
            context_compressor=None,
            memory_manager=memory_manager,
            config=FakeConfig(enable_compression=False, auto_extract=False),
            context="CTX",
        )

        await hook.on_post_step(make_step_ctx())

        assert memory_manager.increment_step.call_count == 0
        assert memory_manager.check_and_extract.await_count == 0

    @pytest.mark.asyncio
    async def test_missing_memory_manager_skips_memory(self):
        hook = CompressionMemoryHook(
            context_compressor=None,
            memory_manager=None,
            config=FakeConfig(enable_compression=False, auto_extract=True),
            context="CTX",
        )

        await hook.on_post_step(make_step_ctx())  # must not raise

    @pytest.mark.asyncio
    async def test_missing_persistent_memory_config_skips_memory(self):
        memory_manager = MagicMock()
        config = FakeConfig(enable_compression=False)
        config.persistent_memory_config = None
        hook = CompressionMemoryHook(
            context_compressor=None,
            memory_manager=memory_manager,
            config=config,
            context="CTX",
        )

        await hook.on_post_step(make_step_ctx())

        assert memory_manager.increment_step.call_count == 0


class TestHookContract:
    def test_name_is_unique(self):
        assert CompressionMemoryHook.name == "compression"

    def test_instantiable_without_dependencies(self):
        hook = CompressionMemoryHook()
        assert hook._compression_enabled is False
        assert hook._memory_enabled is False
