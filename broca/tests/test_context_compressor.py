"""
ContextCompressor (DefaultContextCompressor) 单元测试

覆盖：
- CompressionStats 类
- _estimate_context_tokens 估算
- check_and_compress 主流程
- force_compress 等价性
- keep_pivot 边界
- 无独立 context 对象（依赖在 initialize 中注入）
- clear_compression_state
"""

from unittest.mock import AsyncMock, MagicMock

import pytest

from broca.context_compressor import (
    CompressionStats,
    DefaultContextCompressor,
)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _init_compressor(
    tmp_path,
    *,
    agent_id="agent-1",
    session_id="sess-1",
    last_context_length=None,
    **kwargs,
):
    """Create a DefaultContextCompressor with all runtime deps injected."""
    compressor = DefaultContextCompressor()
    compressor._agent_id = agent_id
    compressor._session_id = session_id
    compressor._workspace = str(tmp_path)

    compact_cfg = MagicMock()
    compact_cfg.session_trunc_threshold = 100000
    compact_cfg.session_trunc_percentage = 0.8
    compact_cfg.keep_steps = 5
    config = MagicMock()
    config.compact_config = compact_cfg
    config.provider = "openai"
    config.model = "gpt-4o"
    config.workspace = str(tmp_path)
    config.to_dict.return_value = {}
    compressor._config = config

    compressor._agent_ref = MagicMock(last_context_length=last_context_length)
    compressor._session_manager = AsyncMock()
    compressor._communicator = AsyncMock()
    compressor._initialized = True
    return compressor


# ---------------------------------------------------------------------------
# CompressionStats
# ---------------------------------------------------------------------------


class TestCompressionStats:
    def test_init(self):
        stats = CompressionStats()
        assert stats.truncated_count == 0
        assert stats.truncated_message_ids == []

    def test_reset(self):
        stats = CompressionStats(
            truncated_count=3,
            truncated_message_ids=["c"],
        )
        stats.reset()
        assert stats.truncated_count == 0
        assert stats.truncated_message_ids == []


# ---------------------------------------------------------------------------
# Token estimation
# ---------------------------------------------------------------------------


class TestEstimateContextTokens:
    def test_empty_context(self):
        compressor = DefaultContextCompressor()
        mock_context = MagicMock()
        mock_context.history = []
        result = compressor._estimate_context_tokens(mock_context)
        assert result == 0

    def test_simple_context(self):
        compressor = DefaultContextCompressor()
        mock_context = MagicMock()
        mock_context.history = [
            {"role": "system", "content": "You are a helpful assistant."},
            {"role": "user", "content": "Hello!"},
        ]
        result = compressor._estimate_context_tokens(mock_context)
        assert result > 0


# ---------------------------------------------------------------------------
# check_and_compress
# ---------------------------------------------------------------------------


class TestCheckAndCompress:
    @pytest.mark.asyncio
    async def test_check_and_compress_below_threshold(self, tmp_path):
        """Token count below threshold → no compression triggered."""
        compressor = _init_compressor(tmp_path, last_context_length=100)

        mock_context = MagicMock()
        mock_context.history = [{"role": "user", "content": "hi"}]

        # session_manager mock for the pivot path (should not be reached)
        compressor._session_manager.get_messages = AsyncMock(return_value=[])
        compressor._session_manager.mark_messages_before_as_truncated = AsyncMock()

        stats = await compressor.check_and_compress(context=mock_context)
        assert stats.truncated_count == 0

    @pytest.mark.asyncio
    async def test_check_and_compress_above_threshold(self, tmp_path):
        """Token count above threshold → compression pipeline triggered."""
        compressor = _init_compressor(tmp_path, last_context_length=200)

        # Set a very low threshold to trigger compression
        compressor.compact_config.session_trunc_threshold = 100
        compressor.compact_config.session_trunc_percentage = 0.05

        mock_context = MagicMock()
        mock_context.history = [{"role": "user", "content": "hi" * 50}]
        mock_context.build_history_from_session = AsyncMock()

        # No messages in DB → pivot returns (None, None) → skip
        compressor._session_manager.get_messages = AsyncMock(return_value=[])

        stats = await compressor.check_and_compress(context=mock_context)
        # Pipeline entered but pivot returned None → no truncation
        assert stats.truncated_count == 0

    @pytest.mark.asyncio
    async def test_no_per_call_context_object(self, tmp_path):
        """Compressor reads all deps from its injected state (no Agent needed)."""
        compressor = _init_compressor(tmp_path, last_context_length=50)

        mock_context = MagicMock()
        mock_context.history = []

        stats = await compressor.check_and_compress(context=mock_context)
        assert stats.truncated_count == 0


# ---------------------------------------------------------------------------
# force_compress
# ---------------------------------------------------------------------------


class TestForceCompress:
    @pytest.mark.asyncio
    async def test_force_compress_equals_force_flag(self, tmp_path):
        """force_compress() and check_and_compress(force=True) are equivalent."""
        compressor1 = _init_compressor(tmp_path, agent_id="a1", last_context_length=50)
        compressor2 = _init_compressor(tmp_path, agent_id="a2", last_context_length=50)
        compressor1._session_manager.get_messages = AsyncMock(return_value=[])
        compressor2._session_manager.get_messages = AsyncMock(return_value=[])

        mock_context = MagicMock()
        mock_context.history = []

        stats1 = await compressor1.check_and_compress(
            context=mock_context, force=True
        )
        stats2 = await compressor2.force_compress(context=mock_context)
        assert stats1.truncated_count == stats2.truncated_count


# ---------------------------------------------------------------------------
# Keep pivot
# ---------------------------------------------------------------------------


class TestKeepPivot:
    @pytest.mark.asyncio
    async def test_keep_pivot_no_cross_turn(self, tmp_path):
        """Pivot never crosses into a previous turn."""
        from broca.session.models import MessageType

        compressor = _init_compressor(tmp_path)

        # Messages: u1, a1, a2, a3 (prev turn=t1), u2, a4 (current turn=t2)
        messages = []
        for mid, mt, tid in [
            ("u1", MessageType.USER_MESSAGE, "t1"),
            ("a1", MessageType.AGENT_RESPONSE, "t1"),
            ("a2", MessageType.AGENT_RESPONSE, "t1"),
            ("a3", MessageType.AGENT_RESPONSE, "t1"),
            ("u2", MessageType.USER_MESSAGE, "t2"),
            ("a4", MessageType.AGENT_RESPONSE, "t2"),
        ]:
            m = MagicMock()
            m.message_id = mid
            m.turn_id = tid
            m.message_type = mt
            m.data = None
            messages.append(m)

        compressor._session_manager.get_messages = AsyncMock(return_value=messages)
        mock_context = MagicMock()
        mock_context._message_db_ids = [None, "u1", "a1", "a2", "a3", "u2", "a4"]

        keep_from, keep_index = await compressor._compute_keep_pivot(
            mock_context, keep_steps=3
        )
        # Current turn has 1 step (a4) ≤ keep_steps → keep entire current turn
        assert keep_from == "u2"
        assert keep_index == 5

    @pytest.mark.asyncio
    async def test_keep_pivot_within_keep_steps(self, tmp_path):
        """When steps > keep_steps, pivot at the keep_steps-th step back."""
        from broca.session.models import MessageType

        compressor = _init_compressor(tmp_path)

        messages = []
        for mid, mt in [
            ("u1", MessageType.USER_MESSAGE),
            ("a1", MessageType.AGENT_RESPONSE),
            ("a2", MessageType.AGENT_RESPONSE),
            ("a3", MessageType.AGENT_RESPONSE),
            ("a4", MessageType.AGENT_RESPONSE),
        ]:
            m = MagicMock()
            m.message_id = mid
            m.turn_id = "t1"
            m.message_type = mt
            m.data = None
            messages.append(m)

        compressor._session_manager.get_messages = AsyncMock(return_value=messages)
        mock_context = MagicMock()
        mock_context._message_db_ids = [None, "u1", "a1", "a2", "a3", "a4"]

        keep_from, keep_index = await compressor._compute_keep_pivot(
            mock_context, keep_steps=2
        )
        # keep_steps=2 → pivot at a3 (2 steps back from a4)
        assert keep_from == "a3"
        assert keep_index == 4


# ---------------------------------------------------------------------------
# clear_compression_state
# ---------------------------------------------------------------------------


class TestClearCompressionState:
    def test_clear_compression_state(self, tmp_path):
        """clear_compression_state clears state and deletes files, then re-creates template."""
        compressor = _init_compressor(tmp_path)
        # Simulate existing files
        snapshot = Path(compressor._session_memory.snapshot_memory_path)
        snapshot.parent.mkdir(parents=True, exist_ok=True)
        snapshot.write_text("test content")

        compressor.clear_compression_state()

        # File should be re-created as template after deletion
        assert snapshot.exists()
        content = snapshot.read_text(encoding="utf-8")
        assert "# Session Title" in content  # default template marker

    def test_read_after_external_deletion(self, tmp_path):
        """Regression: SessionMemoryStore._read_content must not raise FileNotFoundError
        when the file was deleted externally (e.g. by old buggy reset or cleanup)."""
        compressor = _init_compressor(tmp_path)
        snapshot = Path(compressor._session_memory.snapshot_memory_path)
        snapshot.parent.mkdir(parents=True, exist_ok=True)
        snapshot.write_text("original")

        # Simulate external deletion (e.g. by a cleanup routine)
        snapshot.unlink()

        # Should re-create instead of raising
        content = compressor._session_memory._read_content()
        assert "# Session Title" in content
        assert Path(compressor._session_memory.snapshot_memory_path).exists()


# ---------------------------------------------------------------------------
# Regression: sub-agent must be non-interactive (Bug: sub-agent events
# polluted main-agent turn cards in concise mode)
# ---------------------------------------------------------------------------


class TestSubAgentInteractiveDisabled:
    """Verify the session-memory sub-agent is created with interactive=False.

    Regression for: sub-agent's tool_call/agent_response events leaked to the
    frontend and appeared in the main agent's turn card.
    """

    @pytest.mark.asyncio
    async def test_new_sub_agent_config_has_interactive_false(self, tmp_path):
        """First-time creation sets interactive=False in agent_config."""
        compressor = _init_compressor(tmp_path)

        # Mock: no existing agent config → triggers creation path
        compressor._session_manager.get_agent_config = AsyncMock(return_value=None)

        # Mock the agent factory to capture the config
        mock_sub_agent = MagicMock()
        mock_sub_agent.running = True
        mock_sub_agent.config = MagicMock()
        mock_sub_agent.context = MagicMock()
        mock_sub_agent.run = AsyncMock()

        from unittest.mock import patch

        with patch(
            "broca.components.ComponentRegistry.get_instance"
        ) as mock_registry:
            mock_agent_factory = MagicMock()
            mock_agent_factory.create_agent = AsyncMock(return_value=mock_sub_agent)
            mock_registry.return_value.get.return_value = mock_agent_factory

            # Mock file I/O for extract verification
            snapshot_path = Path(compressor._session_memory.snapshot_memory_path)
            snapshot_path.parent.mkdir(parents=True, exist_ok=True)
            snapshot_path.write_text("original")

            # Make the sub-agent "modify" the file
            async def fake_run(msg, **kwargs):
                snapshot_path.write_text("updated content")
                from broca.loop_engine import ExecutionResult, ExecutionStatus
                return ExecutionResult(status=ExecutionStatus.COMPLETED)

            mock_sub_agent.run = AsyncMock(side_effect=fake_run)

            # Call store.extract() (the method that creates the sub-agent)
            old_history = [{"role": "user", "content": "test"}]
            result = await compressor._session_memory.extract(old_history)

        # Verify create_agent was called with interactive=False
        mock_agent_factory.create_agent.assert_called_once()
        call_kwargs = mock_agent_factory.create_agent.call_args.kwargs
        agent_config = call_kwargs["agent_config"]
        assert agent_config["interactive"] is False
        assert agent_config["role"] == "session_memory_manager"

    @pytest.mark.asyncio
    async def test_restored_sub_agent_gets_interactive_false(self, tmp_path):
        """Existing (restored) sub-agent also gets interactive=False override."""
        compressor = _init_compressor(tmp_path)

        # Mock: existing agent config → triggers restore path
        existing_config = {
            "name": "session-memory-agent",
            "role": "session_memory_manager",
            "interactive": True,  # old config without the fix
        }
        compressor._session_manager.get_agent_config = AsyncMock(
            return_value=existing_config
        )

        # Mock the restored sub-agent
        mock_sub_agent = MagicMock()
        mock_sub_agent.running = True
        mock_sub_agent.config = MagicMock()
        mock_sub_agent.config.interactive = True  # old value
        mock_sub_agent.context = MagicMock()

        from unittest.mock import patch

        with patch(
            "broca.components.ComponentRegistry.get_instance"
        ) as mock_registry:
            mock_agent_factory = MagicMock()
            mock_agent_factory.get_agent.return_value = mock_sub_agent
            mock_registry.return_value.get.return_value = mock_agent_factory

            snapshot_path = Path(compressor._session_memory.snapshot_memory_path)
            snapshot_path.parent.mkdir(parents=True, exist_ok=True)
            snapshot_path.write_text("original")

            async def fake_run(msg, **kwargs):
                snapshot_path.write_text("updated")
                from broca.loop_engine import ExecutionResult, ExecutionStatus
                return ExecutionResult(status=ExecutionStatus.COMPLETED)

            mock_sub_agent.run = AsyncMock(side_effect=fake_run)

            old_history = [{"role": "user", "content": "test"}]
            await compressor._session_memory.extract(old_history)

        # The restored agent's config should be overridden to interactive=False
        assert mock_sub_agent.config.interactive is False


from pathlib import Path


# ---------------------------------------------------------------------------
# 回归：字符串数值配置不得导致 '<' str/float 崩溃
# ---------------------------------------------------------------------------


class TestStringNumericConfigRegression:
    """``session_trunc_percentage`` / ``session_trunc_threshold`` 若为字符串，
    ``min(1.0, percentage)`` 会抛
    ``'<' not supported between instances of 'str' and 'float'``。
    压缩器必须做防御性强制转换。
    """

    def test_effective_threshold_with_string_percentage(self, tmp_path):
        compressor = _init_compressor(tmp_path)
        compressor._get_llm_config = lambda: {}
        # 不应抛异常
        result = compressor._get_effective_threshold(250000, "0.5")
        assert isinstance(result, int)
        assert result == 250000

    def test_effective_threshold_with_string_absolute(self, tmp_path):
        compressor = _init_compressor(tmp_path)
        compressor._get_llm_config = lambda: {}
        result = compressor._get_effective_threshold("250000", 0.5)
        assert result == 250000

    def test_effective_threshold_with_garbage_percentage(self, tmp_path):
        compressor = _init_compressor(tmp_path)
        compressor._get_llm_config = lambda: {}
        # 非法百分比回退到 1.0，不崩溃
        result = compressor._get_effective_threshold(250000, "not-a-number")
        assert result == 250000

    @pytest.mark.asyncio
    async def test_check_and_compress_with_string_config(self, tmp_path):
        """整条 check_and_compress 在字符串数值配置下仍能正常返回。"""
        compressor = _init_compressor(tmp_path, last_context_length=50)
        compressor._get_llm_config = lambda: {}
        compressor.compact_config.session_trunc_percentage = "0.8"
        compressor.compact_config.session_trunc_threshold = "100000"
        compressor.compact_config.keep_steps = "5"

        mock_context = MagicMock()
        mock_context.history = []
        compressor._session_manager.get_messages = AsyncMock(return_value=[])

        stats = await compressor.check_and_compress(context=mock_context)
        assert stats.truncated_count == 0
