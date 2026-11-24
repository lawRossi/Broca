"""滑动窗口 / 会话记忆两种上下文压缩策略的回归测试。

覆盖：
- ContextCompactConfig 新字段解析与默认值
- 策略工厂（含未知值回退）
- 滑动窗口 keep pivot（n=1 / n=2 / 跨 turn / tool-injected user）
- 压缩管线：sliding_window 不跑记忆提取、不冻结记忆；session_memory 保持原行为
- explorer agent 默认使用 sliding_window
"""

from __future__ import annotations

from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

import pytest
import yaml

from broca.agent_configs import AgentConfig, ContextCompactConfig
from broca.context_compression_strategy import (
    STRATEGY_SESSION_MEMORY,
    STRATEGY_SLIDING_WINDOW,
    CompressionResult,
    SessionMemoryCompressionStrategy,
    SlidingWindowCompressionStrategy,
    create_compression_strategy,
)
from broca.context_compressor import DefaultContextCompressor
from broca.session.models import MessageType


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def make_msg(
    mid: str,
    mtype: MessageType,
    turn_id: str | None = "t1",
    tool_injected: bool = False,
):
    m = MagicMock()
    m.message_id = mid
    m.turn_id = turn_id
    m.message_type = mtype
    m.data = {"tool_injected": True} if tool_injected else None
    return m


def make_compressor(tmp_path):
    compressor = DefaultContextCompressor()
    compressor._agent_id = "agent-1"
    compressor._session_id = "sess-1"
    compressor._workspace = str(tmp_path)
    compressor._config = MagicMock()
    compressor._config.to_dict.return_value = {}
    compressor._config.compact_config = ContextCompactConfig()
    compressor._config.provider = "openai"
    compressor._config.model = "gpt-4o"
    compressor._agent_ref = MagicMock(last_context_length=200)
    compressor._session_manager = MagicMock()
    compressor._session_manager.get_messages = AsyncMock(return_value=[])
    compressor._session_manager.mark_messages_before_as_truncated = AsyncMock(
        return_value=3
    )
    compressor._communicator = AsyncMock()
    compressor._initialized = True
    return compressor


def configure_compressor(
    compressor, messages, *, strategy=STRATEGY_SLIDING_WINDOW, turns=1, keep_steps=1
):
    compressor._config.compact_config = ContextCompactConfig(
        session_trunc_threshold=100,
        session_trunc_percentage=0.05,
        keep_steps=keep_steps,
        strategy=strategy,
        sliding_window_turns=turns,
    )
    compressor._session_manager.get_messages = AsyncMock(return_value=messages)
    compressor._session_manager.mark_messages_before_as_truncated = AsyncMock(
        return_value=3
    )
    return compressor


def make_context(db_ids):
    context = MagicMock()
    context.history = [{"role": "system", "content": "sys"}] + [
        {"role": "user", "content": mid} for mid in db_ids
    ]
    context._message_db_ids = [None] + list(db_ids)
    context.build_history_from_session = AsyncMock()
    return context


# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------


class TestCompactConfigStrategy:
    def test_defaults_are_backward_compatible(self):
        cfg = ContextCompactConfig()
        assert cfg.strategy == STRATEGY_SESSION_MEMORY
        assert cfg.sliding_window_turns == 1

    def test_agent_config_parses_strategy_fields(self):
        cfg = AgentConfig.from_config(
            {
                "compact_config": {
                    "strategy": "sliding_window",
                    "sliding_window_turns": 3,
                }
            }
        )
        assert isinstance(cfg.compact_config, ContextCompactConfig)
        assert cfg.compact_config.strategy == STRATEGY_SLIDING_WINDOW
        assert cfg.compact_config.sliding_window_turns == 3


# ---------------------------------------------------------------------------
# Strategy factory
# ---------------------------------------------------------------------------


class TestStrategyFactory:
    @pytest.mark.parametrize(
        "name, expected_cls",
        [
            (STRATEGY_SESSION_MEMORY, SessionMemoryCompressionStrategy),
            (STRATEGY_SLIDING_WINDOW, SlidingWindowCompressionStrategy),
            ("sliding-window", SlidingWindowCompressionStrategy),
            ("window", SlidingWindowCompressionStrategy),
            ("unknown", SessionMemoryCompressionStrategy),
            (None, SessionMemoryCompressionStrategy),
        ],
    )
    def test_resolution(self, name, expected_cls):
        strategy = create_compression_strategy(
            ContextCompactConfig(strategy=name) if name is not None else object()
        )
        assert isinstance(strategy, expected_cls)

    @pytest.mark.asyncio
    async def test_session_memory_strategy_encapsulates_extract_freeze_truncate(self):
        """策略自己编排提取→截断→冻结，执行器不参与分支。"""
        messages = [
            make_msg("u1", MessageType.USER_MESSAGE),
            make_msg("a1", MessageType.AGENT_RESPONSE),
        ]
        runtime = MagicMock()
        runtime.keep_steps = 1
        runtime.turns = 1
        runtime.get_messages = AsyncMock(return_value=messages)
        runtime.resolve_keep_index = MagicMock(return_value=1)
        runtime.mark_truncated = AsyncMock(return_value=2)

        store = MagicMock()
        store.extract = AsyncMock(return_value=True)
        store.freeze = MagicMock()

        result = await SessionMemoryCompressionStrategy(store=store).compress(
            runtime, make_context(["u1", "a1"])
        )

        assert result.changed is True
        assert result.truncated_count == 2
        store.extract.assert_awaited_once()
        runtime.mark_truncated.assert_awaited_once()
        store.freeze.assert_called_once()

    @pytest.mark.asyncio
    async def test_session_memory_extraction_failure_aborts_compression(self):
        runtime = MagicMock()
        runtime.keep_steps = 1
        runtime.turns = 1
        runtime.get_messages = AsyncMock(
            return_value=[make_msg("u1", MessageType.USER_MESSAGE)]
        )
        runtime.resolve_keep_index = MagicMock(return_value=1)
        runtime.mark_truncated = AsyncMock()

        store = MagicMock()
        store.extract = AsyncMock(return_value=False)
        store.freeze = MagicMock()

        result = await SessionMemoryCompressionStrategy(store=store).compress(
            runtime, make_context(["u1"])
        )

        assert result == CompressionResult()
        runtime.mark_truncated.assert_not_awaited()
        store.freeze.assert_not_called()

    @pytest.mark.asyncio
    async def test_sliding_window_strategy_never_uses_memory_tools(self):
        runtime = MagicMock()
        runtime.keep_steps = 1
        runtime.turns = 1
        runtime.get_messages = AsyncMock(return_value=[])
        runtime.mark_truncated = AsyncMock(return_value=0)
        # 滑动窗口策略没有 store，也不引用任何记忆工具
        assert not hasattr(SlidingWindowCompressionStrategy(), "store")

        result = await SlidingWindowCompressionStrategy().compress(
            runtime, make_context([])
        )

        assert result.changed is False


# ---------------------------------------------------------------------------
# Sliding window pivot
# ---------------------------------------------------------------------------


class TestSlidingWindowPivot:
    def test_n1_keeps_only_current_turn(self):
        # u1/a1 属于上一 turn；u2/a2 为当前 turn
        messages = [
            make_msg("u1", MessageType.USER_MESSAGE, "t1"),
            make_msg("a1", MessageType.AGENT_RESPONSE, "t1"),
            make_msg("u2", MessageType.USER_MESSAGE, "t2"),
            make_msg("a2", MessageType.AGENT_RESPONSE, "t2"),
        ]
        strategy = SlidingWindowCompressionStrategy()
        assert strategy.select_keep_from_message(
            messages, keep_steps=1, turns=1
        ) == "u2"

    def test_n2_keeps_last_two_turns(self):
        messages = [
            make_msg("u1", MessageType.USER_MESSAGE, "t1"),
            make_msg("a1", MessageType.AGENT_RESPONSE, "t1"),
            make_msg("u2", MessageType.USER_MESSAGE, "t2"),
            make_msg("a2", MessageType.AGENT_RESPONSE, "t2"),
            make_msg("u3", MessageType.USER_MESSAGE, "t3"),
            make_msg("a3", MessageType.AGENT_RESPONSE, "t3"),
        ]
        strategy = SlidingWindowCompressionStrategy()
        assert strategy.select_keep_from_message(
            messages, keep_steps=1, turns=2
        ) == "u2"

    def test_turn_end_does_not_change_window(self):
        """TURN_END 归属于所在 turn，滑动窗口的 turn 数不因此改变。"""
        messages = [
            make_msg("u1", MessageType.USER_MESSAGE, "t1"),
            make_msg("a1", MessageType.AGENT_RESPONSE, "t1"),
            make_msg("u2", MessageType.USER_MESSAGE, "t2"),
            make_msg("a2", MessageType.AGENT_RESPONSE, "t2"),
            make_msg("end", MessageType.TURN_END, "t2"),
        ]
        strategy = SlidingWindowCompressionStrategy()
        assert strategy.select_keep_from_message(
            messages, keep_steps=1, turns=1
        ) == "u2"

    def test_tool_injected_user_message_is_not_a_turn_start(self):
        messages = [
            make_msg("u1", MessageType.USER_MESSAGE),
            make_msg("img", MessageType.USER_MESSAGE, tool_injected=True),
            make_msg("a1", MessageType.AGENT_RESPONSE),
        ]
        strategy = SlidingWindowCompressionStrategy()
        assert strategy.select_keep_from_message(
            messages, keep_steps=1, turns=1
        ) == "u1"

    def test_no_turn_id_returns_none(self):
        """无 turn_id 的数据不构成有效边界，不压缩（安全护栏）。"""
        strategy = SlidingWindowCompressionStrategy()
        assert (
            strategy.select_keep_from_message(
                [make_msg("a1", MessageType.AGENT_RESPONSE, turn_id=None)],
                keep_steps=1,
                turns=1,
            )
            is None
        )

    def test_turns_larger_than_history_keeps_everything(self):
        messages = [
            make_msg("u1", MessageType.USER_MESSAGE),
            make_msg("a1", MessageType.AGENT_RESPONSE),
        ]
        strategy = SlidingWindowCompressionStrategy()
        assert strategy.select_keep_from_message(
            messages, keep_steps=1, turns=10
        ) == "u1"

    @pytest.mark.asyncio
    async def test_compressor_pivot_maps_to_context_index(self, tmp_path):
        messages = [
            make_msg("u1", MessageType.USER_MESSAGE, "t1"),
            make_msg("a1", MessageType.AGENT_RESPONSE, "t1"),
            make_msg("u2", MessageType.USER_MESSAGE, "t2"),
            make_msg("a2", MessageType.AGENT_RESPONSE, "t2"),
        ]
        compressor = configure_compressor(make_compressor(tmp_path), messages)
        context = make_context(["u1", "a1", "u2", "a2"])

        keep_from, keep_index = await compressor._compute_sliding_window_pivot(
            context, turns=2
        )
        assert keep_from == "u1"
        assert keep_index == 1


# ---------------------------------------------------------------------------
# Turn boundary is authoritative via turn_id (regression)
# ---------------------------------------------------------------------------


class TestTurnBoundaryViaTurnId:
    """回归：turn 边界只由 turn_id 决定，不再靠 user message 启发式推断。

    覆盖旧实现（_is_real_user_message）会误判的三类反例：mid-turn 注入的
    USER_MESSAGE / AGENT_NOTIFY、同 turn 多条初始 USER_MESSAGE、无 USER_MESSAGE
    的系统触发 turn。两种策略都必须按 turn_id 分组得出一致的边界。
    """

    def test_mid_turn_injected_user_message_shares_current_turn(self):
        """mid-turn 注入的真实 user message 复用当前 turn_id，不是新 turn。

        旧实现把它当最后一个 user message → 误判为新 turn 起点，压缩会越过
        本轮真实内容。新实现只看 turn_id，当前 turn 起点仍是 u2。
        """
        messages = [
            make_msg("u1", MessageType.USER_MESSAGE, "t1"),
            make_msg("a1", MessageType.AGENT_RESPONSE, "t1"),
            make_msg("u2", MessageType.USER_MESSAGE, "t2"),
            make_msg("mid", MessageType.USER_MESSAGE, "t2"),  # mid-turn 注入
            make_msg("a2", MessageType.AGENT_RESPONSE, "t2"),
        ]
        assert (
            SlidingWindowCompressionStrategy().select_keep_from_message(
                messages, keep_steps=1, turns=1
            )
            == "u2"
        )
        assert (
            SessionMemoryCompressionStrategy().select_keep_from_message(
                messages, keep_steps=5, turns=1
            )
            == "u2"
        )

    def test_mid_turn_agent_notify_as_user_message_shares_current_turn(self):
        """AGENT_NOTIFY 被 parse_message 转成 USER_MESSAGE 角色，仍属当前 turn。

        旧实现的 tool_injected 黑名单挡不住 from_agent 消息，会误判为新 turn。
        """
        messages = [
            make_msg("u1", MessageType.USER_MESSAGE, "t1"),
            make_msg("u2", MessageType.USER_MESSAGE, "t2"),
            make_msg("notify", MessageType.USER_MESSAGE, "t2"),  # from_agent
            make_msg("a1", MessageType.AGENT_RESPONSE, "t2"),
        ]
        assert (
            SlidingWindowCompressionStrategy().select_keep_from_message(
                messages, keep_steps=1, turns=1
            )
            == "u2"
        )

    def test_multiple_initial_user_messages_in_one_turn(self):
        """一次 _setup_turn 的多条初始 USER_MESSAGE 同 turn_id，只算一个 turn。"""
        messages = [
            make_msg("u1", MessageType.USER_MESSAGE, "t1"),
            make_msg("u1b", MessageType.USER_MESSAGE, "t1"),  # 同 turn 第二条
            make_msg("a1", MessageType.AGENT_RESPONSE, "t1"),
            make_msg("u2", MessageType.USER_MESSAGE, "t2"),
            make_msg("a2", MessageType.AGENT_RESPONSE, "t2"),
        ]
        # turns=2 → 保留 t1+t2，边界是 t1 首条 u1（不是 u1b）
        assert (
            SlidingWindowCompressionStrategy().select_keep_from_message(
                messages, keep_steps=1, turns=2
            )
            == "u1"
        )

    def test_turn_without_user_message_is_still_a_turn(self):
        """系统触发的 turn 没有 USER_MESSAGE，但有 turn_id，仍算有效 turn。"""
        messages = [
            make_msg("u1", MessageType.USER_MESSAGE, "t1"),
            make_msg("a1", MessageType.AGENT_RESPONSE, "t1"),
            make_msg("sys", MessageType.SYSTEM_MESSAGE, "t2"),  # 无 user
            make_msg("a2", MessageType.AGENT_RESPONSE, "t2"),
        ]
        # 旧实现因找不到第二个 user message，会把边界停在 u1；新实现正确识别 t2
        assert (
            SlidingWindowCompressionStrategy().select_keep_from_message(
                messages, keep_steps=1, turns=1
            )
            == "sys"
        )

    def test_tool_injected_user_message_shares_turn_id(self):
        """工具注入的 user 消息（read_image）带当前 turn_id，不单独成 turn。"""
        messages = [
            make_msg("u1", MessageType.USER_MESSAGE, "t1"),
            make_msg("u2", MessageType.USER_MESSAGE, "t2"),
            make_msg("img", MessageType.USER_MESSAGE, "t2", tool_injected=True),
            make_msg("a1", MessageType.AGENT_RESPONSE, "t2"),
        ]
        assert (
            SlidingWindowCompressionStrategy().select_keep_from_message(
                messages, keep_steps=1, turns=1
            )
            == "u2"
        )

    def test_no_user_message_heuristic_helper_removed(self):
        """回归：_is_real_user_message 启发式已删除，边界不依赖 message_type/data。"""
        import broca.context_compression_strategy as module

        assert not hasattr(module, "_is_real_user_message")
        assert hasattr(module, "_turn_start_indices")


# ---------------------------------------------------------------------------
# Compression pipeline
# ---------------------------------------------------------------------------


class TestCompressionPipeline:
    @pytest.mark.asyncio
    async def test_sliding_window_skips_extraction_and_freeze(self, tmp_path):
        messages = [
            make_msg("u1", MessageType.USER_MESSAGE, "t1"),
            make_msg("a1", MessageType.AGENT_RESPONSE, "t1"),
            make_msg("u2", MessageType.USER_MESSAGE, "t2"),
            make_msg("a2", MessageType.AGENT_RESPONSE, "t2"),
        ]
        compressor = configure_compressor(
            make_compressor(tmp_path), messages,
            strategy=STRATEGY_SLIDING_WINDOW, turns=1,
        )
        context = make_context(["u1", "a1", "u2", "a2"])

        compressor._session_memory.extract = AsyncMock(return_value=True)
        compressor._session_memory.freeze = MagicMock()

        stats = await compressor.check_and_compress(context)

        # 截断边界为当前 turn 起点 u2
        compressor._session_manager.mark_messages_before_as_truncated.assert_awaited_once_with(
            "agent-1", "u2"
        )
        assert stats.truncated_count == 3
        # 滑动窗口不调用子 Agent 提取，也不冻结记忆
        compressor._session_memory.extract.assert_not_awaited()
        compressor._session_memory.freeze.assert_not_called()
        context.build_history_from_session.assert_awaited_once_with(
            "agent-1", rebuild_system_prompt=True
        )

    @pytest.mark.asyncio
    async def test_session_memory_strategy_keeps_extraction(self, tmp_path):
        messages = [
            make_msg("u1", MessageType.USER_MESSAGE, "t1"),
            make_msg("a1", MessageType.AGENT_RESPONSE, "t1"),
            make_msg("u2", MessageType.USER_MESSAGE, "t2"),
            make_msg("a2", MessageType.AGENT_RESPONSE, "t2"),
            make_msg("a3", MessageType.AGENT_RESPONSE, "t2"),
        ]
        compressor = configure_compressor(
            make_compressor(tmp_path), messages,
            strategy=STRATEGY_SESSION_MEMORY, keep_steps=1,
        )
        context = make_context(["u1", "a1", "u2", "a2", "a3"])

        compressor._session_memory.extract = AsyncMock(return_value=True)
        compressor._session_memory.freeze = MagicMock()

        await compressor.check_and_compress(context)

        # keep_steps=1 → 边界为最近一个 assistant 消息 a3
        compressor._session_manager.mark_messages_before_as_truncated.assert_awaited_once_with(
            "agent-1", "a3"
        )
        compressor._session_memory.extract.assert_awaited_once()
        compressor._session_memory.freeze.assert_called_once()

    @pytest.mark.asyncio
    async def test_sliding_window_zero_truncation_skips_rebuild(self, tmp_path):
        """窗口内没有可丢弃消息时，不重复重建 context。"""
        messages = [
            make_msg("u1", MessageType.USER_MESSAGE),
            make_msg("a1", MessageType.AGENT_RESPONSE),
        ]
        compressor = configure_compressor(
            make_compressor(tmp_path), messages,
            strategy=STRATEGY_SLIDING_WINDOW, turns=1,
        )
        compressor._session_manager.mark_messages_before_as_truncated = AsyncMock(
            return_value=0
        )
        context = make_context(["u1", "a1"])

        stats = await compressor.check_and_compress(context)

        assert stats.truncated_count == 0
        context.build_history_from_session.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_sliding_window_pivot_unavailable_skips_truncation(self, tmp_path):
        """没有有效 turn_id 时不应误截断任何消息。"""
        compressor = configure_compressor(
            make_compressor(tmp_path),
            [make_msg("a1", MessageType.AGENT_RESPONSE, turn_id=None)],
            strategy=STRATEGY_SLIDING_WINDOW,
        )
        context = make_context(["a1"])
        compressor._session_memory.extract = AsyncMock(return_value=True)
        compressor._session_memory.freeze = MagicMock()

        stats = await compressor.check_and_compress(context)

        assert stats.truncated_count == 0
        compressor._session_manager.mark_messages_before_as_truncated.assert_not_awaited()


# ---------------------------------------------------------------------------
# executor naming / delegation boundary
# ---------------------------------------------------------------------------


class TestInjectedStateIsLive:
    """回归：provider/model/last_context_length 从注入引用实时读取，不再快照。"""

    def test_live_views_follow_injected_objects(self, tmp_path):
        compressor = make_compressor(tmp_path)
        agent_ref = MagicMock(last_context_length=100)
        compressor._agent_ref = agent_ref

        assert compressor.last_context_length == 100
        agent_ref.last_context_length = 999
        assert compressor.last_context_length == 999

        assert compressor.provider == "openai"
        compressor._config.provider = "anthropic"
        assert compressor.provider == "anthropic"


class TestExecutorNamingAndDelegation:
    def test_no_legacy_aliases_remain(self):
        """重构一步到位：不再保留 SessionMemoryCompressor / ContextCompressor 具体类别名。"""
        import broca.context_compressor as module
        from broca.components.context_compressor import (
            ContextCompressor as ContextCompressorABC,
        )

        assert not hasattr(module, "SessionMemoryCompressor")
        # 模块里只剩 ABC 的导入（用于继承），不再是具体实现的别名
        assert module.ContextCompressor is ContextCompressorABC

    def test_no_compressor_context_adapter_layer(self):
        """回归：压缩器自持依赖，不再有 Protocol + adapter + factory 三层。"""
        import importlib.util

        from broca.components import context_compressor as abc_module
        from broca.components import protocols

        assert not hasattr(protocols, "CompressorContext")
        assert importlib.util.find_spec("broca.components.compressor_context_factory") is None
        assert importlib.util.find_spec("broca.loop_engine.compressor_context") is None
        assert "compressor_context" not in {
            p.name for p in __import__("inspect").signature(
                abc_module.ContextCompressor.check_and_compress
            ).parameters.values()
        }

    def test_abc_has_no_strategy_specific_path_members(self):
        """回归：路径属性是 session_memory 策略的实现细节，不属于通用 ABC。

        ABC 的清状态方法必须是策略中立的 clear_compression_state，
        不再有 reset_session_memory 或 snapshot_memory_path/memory_path。
        """
        from broca.components.context_compressor import (
            ContextCompressor as ContextCompressorABC,
        )

        members = set(dir(ContextCompressorABC))
        assert "snapshot_memory_path" not in members
        assert "memory_path" not in members
        assert "clear_compression_state" in ContextCompressorABC.__abstractmethods__
        assert "reset_session_memory" not in members

    def test_session_memory_implementation_lives_in_own_module(self):
        """回归：session_memory 策略的文件/模板/提取实现不留在通用执行器里。"""
        import inspect

        import broca.context_compressor as executor_module
        import broca.context_compression_strategy as strategy_module
        import broca.session_memory as memory_module
        from broca.context_compression_strategy import CompressionRuntime

        # 实现模块导出这些符号
        for name in (
            "DEFAULT_MEMORY_TEMPLATE",
            "build_extraction_user_prompt",
            "SessionMemoryState",
            "SessionMemoryStore",
        ):
            assert hasattr(memory_module, name), name

        # 通用执行器模块不再导出策略特有内容
        for name in (
            "DEFAULT_MEMORY_TEMPLATE",
            "build_extraction_user_prompt",
            "SessionMemoryState",
        ):
            assert not hasattr(executor_module, name), name

        # 执行器不含子 Agent 提取流水线，也不暴露记忆提取委托方法
        executor_methods = set(dir(DefaultContextCompressor))
        for name in (
            "_run_extraction_subagent", "_do_extract", "_frozen_session_memory",
            "extract_memory", "freeze_memory",
        ):
            assert name not in executor_methods, name

        # 通用协议只有共享工具，没有记忆能力；SessionMemoryRuntime 已删除
        common = dict(inspect.getmembers(CompressionRuntime)).keys() & {
            "extract_memory", "freeze_memory"
        }
        assert common == set()
        assert not hasattr(strategy_module, "SessionMemoryRuntime")

        # store 直接注入策略，且不复用单例
        store = object()
        cfg = ContextCompactConfig(strategy=STRATEGY_SESSION_MEMORY)
        s1 = strategy_module.create_compression_strategy(cfg, store=store)
        s2 = strategy_module.create_compression_strategy(cfg, store=store)
        assert s1 is not s2
        assert s1.store is store and s2.store is store

    def test_component_default_is_generic_compressor(self):
        from broca.components.context_compressor import (
            ContextCompressor as ContextCompressorABC,
        )
        from broca.components.defaults import DEFAULT_IMPLEMENTATIONS

        assert DEFAULT_IMPLEMENTATIONS[ContextCompressorABC] is DefaultContextCompressor

    @pytest.mark.asyncio
    async def test_executor_only_delegates_and_rebuilds(self, tmp_path):
        """执行器只调度策略 + 统一重建，不含策略分支。"""
        from unittest.mock import patch

        compressor = configure_compressor(
            make_compressor(tmp_path), [], strategy=STRATEGY_SLIDING_WINDOW
        )
        context = make_context([])

        fake_strategy = MagicMock()
        fake_strategy.name = "fake"
        fake_strategy.compress = AsyncMock(
            return_value=CompressionResult(
                keep_from_message_id="u1", truncated_count=7, changed=True
            )
        )
        with patch(
            "broca.context_compressor.create_compression_strategy",
            return_value=fake_strategy,
        ):
            stats = await compressor.check_and_compress(context)

        fake_strategy.compress.assert_awaited_once_with(
            runtime=compressor, context=context
        )
        assert stats.truncated_count == 7
        context.build_history_from_session.assert_awaited_once_with(
            "agent-1", rebuild_system_prompt=True
        )


# ---------------------------------------------------------------------------
# explorer default
# ---------------------------------------------------------------------------


class TestExplorerDefaultStrategy:
    def test_explorer_config_uses_sliding_window(self):
        config_path = (
            Path(__file__).resolve().parents[2]
            / "configs"
            / "agents"
            / "explorer.md"
        )
        text = config_path.read_text(encoding="utf-8")
        header = text.split("---", 2)[1]
        raw = yaml.safe_load(header)

        config = AgentConfig.from_config(raw)
        assert config.enable_context_compression is True
        assert config.compact_config.strategy == STRATEGY_SLIDING_WINDOW
        assert config.compact_config.sliding_window_turns == 1
