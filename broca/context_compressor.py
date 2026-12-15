"""
上下文压缩器（Context Compressor）

``DefaultContextCompressor`` 是 ContextCompressor ABC 的默认实现，
职责是**通用的执行框架**：
- Token 监控 + 阈值检查
- 暴露策略共用的压缩工具（``CompressionRuntime``）
- 调度压缩策略，并在策略执行完后统一重建 context

策略特有的实现细节不在这里：
- 「保留哪些消息」由 ``broca.context_compression_strategy`` 的策略封装
- 「记忆文件 + 子 Agent 提取」由 ``broca.session_memory.SessionMemoryStore``
  承载并直接注入 session_memory 策略，执行器不参与记忆 I/O
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import List, Optional

from broca.components.context_compressor import ContextCompressor
from broca.context_compression_strategy import (
    SessionMemoryCompressionStrategy,
    SlidingWindowCompressionStrategy,
    create_compression_strategy,
)
from broca.logging_config import get_logger
from broca.session_memory import SessionMemoryStore

logger = get_logger(__name__)


@dataclass
class CompressionStats:
    """压缩统计信息"""

    truncated_count: int = 0
    truncated_message_ids: List[str] = field(default_factory=list)

    def reset(self):
        self.truncated_count = 0
        self.truncated_message_ids = []


class DefaultContextCompressor(ContextCompressor):
    """Default ``ContextCompressor`` implementation.

    Generic execution framework: token gating, shared compression tools
    (``CompressionRuntime``) and the context rebuild that every strategy
    needs.  The decision of **what to keep / how to drop old messages** lives
    in ``broca.context_compression_strategy``; session-memory file I/O and
    sub-agent extraction live in ``broca.session_memory.SessionMemoryStore``
    and are injected into the strategy by the factory.

    All runtime dependencies (agent reference, config, session manager,
    communicator) are injected once in ``initialize()`` and read live from
    this object — no separate per-call context object is needed.

    Lifecycle::

        compressor = registry.get(ContextCompressor, scope_key=agent_id)
        await compressor.initialize(agent_ref, session_manager, config,
                                    communicator)
        stats = await compressor.check_and_compress(context)
    """

    def __init__(self) -> None:
        self.stats = CompressionStats()
        self._llm_config: Optional[dict] = None
        # Populated by initialize()
        self._agent_id: str = ""
        self._session_id: str = ""
        self._workspace: str = ""
        self._config = None  # full AgentConfig (for sub-agent creation)
        self._agent_ref = None
        self._session_manager = None
        self._communicator = None
        self._initialized = False
        self._store: Optional[SessionMemoryStore] = None
        # CompressionRuntime parameters (refreshed per check_and_compress call)
        self.keep_steps: int = 5
        self.turns: int = 1

    async def initialize(
        self,
        agent_ref,
        session_manager,
        config,
        communicator=None,
    ) -> None:
        """Inject all runtime dependencies once.

        Args:
            agent_ref: ``AgentReference``-like object (provides ``agent_id``,
                ``session_id`` and live ``last_context_length``).
            session_manager: ``SessionManager`` instance.
            config: ``AgentConfig`` instance (full config, for sub-agent
                creation and ``compact_config`` / provider / model access).
            communicator: ``Communicator`` instance for frontend notifications.
        """
        # Idempotency
        if self._initialized and self._agent_id == getattr(
            agent_ref, "agent_id", None
        ):
            return

        self._agent_ref = agent_ref
        self._agent_id = agent_ref.agent_id
        self._session_id = agent_ref.session_id
        self._session_manager = session_manager
        self._communicator = communicator
        self._workspace = (
            getattr(config, "workspace", None)
            or getattr(agent_ref, "workspace", None)
            or ""
        )
        self._config = config
        self._store = self._build_store()
        self._initialized = True

        self._store.ensure_template_exists()

    def _build_store(self) -> SessionMemoryStore:
        return SessionMemoryStore(
            agent_id=self._agent_id,
            session_id=self._session_id,
            workspace=self._workspace,
            config=self._config,
            session_manager=self._session_manager,
            communicator=self._communicator,
        )

    @property
    def _session_memory(self) -> SessionMemoryStore:
        """Lazy store accessor — tests may inject deps without initialize()."""
        if self._store is None:
            self._store = self._build_store()
        return self._store

    # ------------------------------------------------------------------
    # Live runtime views (replaces the former CompressorContext adapter)
    # ------------------------------------------------------------------

    @property
    def compact_config(self):
        return self._config.compact_config

    @property
    def provider(self) -> str:
        return self._config.provider

    @property
    def model(self) -> str:
        return self._config.model

    @property
    def workspace(self) -> Optional[str]:
        return self._workspace

    @property
    def last_context_length(self) -> Optional[int]:
        """Live token count from the agent, read on every compression check."""
        return (
            getattr(self._agent_ref, "last_context_length", None)
            if self._agent_ref is not None
            else None
        )

    # ------------------------------------------------------------------
    # ABC methods
    # ------------------------------------------------------------------

    async def check_and_compress(
        self,
        context,
        force: bool = False,
    ) -> CompressionStats:
        """Check token threshold, delegate compression to the strategy,
        then rebuild the context (shared by every strategy).

        When ``force=True`` (e.g. ``/compact``), the threshold check is
        skipped.
        """
        self.stats.reset()

        compact_config = self.compact_config
        strategy = create_compression_strategy(
            compact_config, store=self._session_memory
        )
        self.keep_steps = getattr(compact_config, "keep_steps", 5)
        self.turns = getattr(compact_config, "sliding_window_turns", 1)
        # Defensive coercion: these may arrive as strings from config round-trips.
        try:
            self.keep_steps = int(self.keep_steps)
        except (TypeError, ValueError):
            self.keep_steps = 5
        try:
            self.turns = int(self.turns)
        except (TypeError, ValueError):
            self.turns = 1

        # Token threshold check (skipped when force=True)
        if not force:
            total_tokens = self._get_total_tokens(context)
            effective_threshold = self._get_effective_threshold(
                compact_config.session_trunc_threshold,
                compact_config.session_trunc_percentage,
            )
            if total_tokens <= effective_threshold:
                return self.stats
        else:
            total_tokens = self._get_total_tokens(context)

        logger.info(
            f"Compression ({strategy.name}): start "
            f"(tokens={total_tokens}, keep_steps={self.keep_steps}, "
            f"turns={self.turns})"
        )
        result = await strategy.compress(
            runtime=self,
            context=context,
        )
        self.stats.truncated_count = result.truncated_count

        if not result.changed:
            logger.info(f"Compression ({strategy.name}): no state change, skip rebuild")
            return self.stats

        # Shared post-compression rebuild: all strategies end up here.
        await context.build_history_from_session(
            self._agent_id, rebuild_system_prompt=True
        )
        logger.info(
            f"Compression ({strategy.name}): done, "
            f"truncated {self.stats.truncated_count} message(s)"
        )
        return self.stats

    def clear_compression_state(self) -> None:
        """Clear persisted compression state for the current agent."""
        self._session_memory.clear()

    # ------------------------------------------------------------------
    # Non-abstract convenience method
    # ------------------------------------------------------------------

    async def force_compress(self, context) -> CompressionStats:
        """Convenience: equivalent to ``check_and_compress(force=True)``."""
        return await self.check_and_compress(context, force=True)

    # ==================================================================
    # Internal: token estimation (shared by all strategies)
    # ==================================================================

    def _get_llm_config(self) -> dict:
        """加载并缓存 LLM 配置"""
        if self._llm_config is None:
            from broca.configs import resolve_llm_config_path
            config_path = resolve_llm_config_path()
            with open(config_path) as f:
                self._llm_config = json.load(f)
        return self._llm_config

    def _get_effective_threshold(
        self,
        absolute_threshold: int,
        percentage: float,
    ) -> int:
        """计算有效触发阈值。

        有效阈值 = min(绝对阈值, context_window * percentage)
        """
        try:
            absolute_threshold = int(absolute_threshold)
        except (TypeError, ValueError):
            absolute_threshold = 0
        try:
            percentage = float(percentage)
        except (TypeError, ValueError):
            percentage = 1.0
        percentage = max(0.05, min(1.0, percentage))

        llm_config = self._get_llm_config()
        provider = self.provider
        model = self.model

        if provider in llm_config and "models" in llm_config[provider]:
            if model in llm_config[provider]["models"]:
                meta = llm_config[provider]["models"][model].get("meta", {})
                context_window = meta.get("context_window")
                if context_window is not None:
                    percentage_threshold = int(context_window * percentage)
                    return min(absolute_threshold, percentage_threshold)

        return absolute_threshold

    def _get_total_tokens(self, context) -> int:
        """获取 context 的总 token 数。

        优先使用 LLM 调用返回的真实值 (``self.last_context_length``)。
        """
        last_ctx = self.last_context_length
        if last_ctx is None:
            return self._estimate_context_tokens(context)
        tool_result_tokens = self._estimate_recent_tool_result_tokens(context)
        return last_ctx + tool_result_tokens

    def _estimate_context_tokens(self, context) -> int:
        """向后兼容别名，见 :meth:`estimate_context_tokens`。"""
        return self.estimate_context_tokens(context)

    def estimate_context_tokens(self, context) -> int:
        """估算 context 的总 token 数（公开接口，~3 chars/token）。

        公开是因为 ``/compact`` 在压缩后没有 LLM 返回的真实 token 数，
        需要用它刷新 ``Agent.last_context_length``。
        """
        total_chars = 0
        for msg in context.history:
            if isinstance(msg, dict):
                total_chars += len(msg.get("content") or "")
            elif hasattr(msg, "content"):
                total_chars += len(str(msg.content or ""))
                rc = getattr(msg, "reasoning_content", None)
                if rc:
                    total_chars += len(str(rc))
                tc = getattr(msg, "tool_calls", None)
                if tc:
                    total_chars += len(
                        json.dumps(tc, ensure_ascii=False, default=str)
                    )
        return total_chars // 3

    @staticmethod
    def _estimate_recent_tool_result_tokens(context) -> int:
        """估算最近一次 LLM 调用后新增的 tool result 消息的 token 数。"""
        total_chars = 0
        for msg in reversed(context.history):
            role = (
                msg.get("role") if isinstance(msg, dict)
                else getattr(msg, "role", None)
            )
            if role == "tool":
                content = (
                    msg.get("content", "") if isinstance(msg, dict)
                    else (msg.content or "")
                )
                total_chars += len(str(content))
            else:
                break
        return total_chars // 3

    # ==================================================================
    # CompressionRuntime — 策略可调用的共享压缩工具
    # ==================================================================

    async def get_messages(self) -> list:
        """读取 DB 中的 agent 消息序列，作为策略计算保留边界的输入。"""
        return await self._session_manager.get_messages(agent_id=self._agent_id)

    def resolve_keep_index(
        self, context, messages, message_id: str
    ) -> Optional[int]:
        """把边界 message_id 映射到 context.history 索引。"""
        keep_index = self._resolve_context_index(context, message_id)
        if keep_index is None:
            keep_index = self._resolve_context_index_by_order(
                context, messages, message_id
            )
        return keep_index

    async def mark_truncated(self, keep_from_id: str) -> int:
        """把保留边界之前的消息标记为已截断。"""
        return (
            await self._session_manager.mark_messages_before_as_truncated(
                self._agent_id, keep_from_id
            )
        )

    # --- 测试用的 pivot 辅助方法 ---------------------------------------

    async def _compute_pivot(
        self,
        context,
        strategy,
        keep_steps: int,
        turns: int,
    ):
        """按给定策略计算 (keep_from_message_id, keep_index)。"""
        messages = await self.get_messages()
        if not messages:
            return None, None

        keep_from_message_id = strategy.select_keep_from_message(
            messages, keep_steps=keep_steps, turns=turns
        )
        if not keep_from_message_id:
            return None, None

        keep_index = self.resolve_keep_index(
            context, messages, keep_from_message_id
        )
        if keep_index is None:
            return None, None

        return keep_from_message_id, keep_index

    async def _compute_keep_pivot(
        self,
        context,
        keep_steps: int,
    ):
        """session_memory 策略的保留边界（测试辅助）。

        一个 assistant message 为一个 step，遇到 user message 即停止
        （不跨 turn）。

        Returns:
            (keep_from_message_id, keep_index) or (None, None)
        """
        return await self._compute_pivot(
            context=context,
            strategy=SessionMemoryCompressionStrategy(),
            keep_steps=keep_steps,
            turns=1,
        )

    async def _compute_sliding_window_pivot(
        self,
        context,
        turns: int,
    ):
        """sliding_window 策略的保留边界：最近 ``turns`` 个 turn 的起点。"""
        return await self._compute_pivot(
            context=context,
            strategy=SlidingWindowCompressionStrategy(),
            keep_steps=0,
            turns=turns,
        )

    def _resolve_context_index(self, context, message_id):
        """在 context 中根据 message_id 找到对应索引（仅精确匹配）"""
        db_ids = getattr(context, "_message_db_ids", None)
        if not db_ids:
            logger.warning(
                "_resolve_context_index: context 无 _message_db_ids，无法定位"
            )
            return None
        for idx, db_id in enumerate(db_ids):
            if db_id == message_id:
                return idx
        return None

    def _resolve_context_index_by_order(self, context, messages, message_id):
        """按 DB 顺序解析 keep_index。"""
        db_ids = getattr(context, "_message_db_ids", None)
        if not db_ids:
            logger.warning(
                "_resolve_context_index_by_order: context 无 _message_db_ids"
            )
            return None

        db_position = {m.message_id: i for i, m in enumerate(messages)}
        target_pos = db_position.get(message_id)
        if target_pos is None:
            logger.warning(
                f"_resolve_context_index_by_order: 消息 {message_id} 不在 DB 序列中"
            )
            return None

        for idx, db_id in enumerate(db_ids):
            pos = db_position.get(db_id) if db_id is not None else None
            if pos is not None and pos >= target_pos:
                return idx
        return len(db_ids)
