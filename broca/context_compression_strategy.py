"""上下文压缩策略（策略封装压缩逻辑，执行器只负责共用重建）。

两种策略共用执行器提供的压缩工具（``CompressionRuntime``），但**各自封装
「保留哪些信息、如何丢弃旧信息」的完整逻辑**：

- ``session_memory``（默认）：把将被丢弃的消息提炼进会话记忆，再标记截断、
  冻结记忆；绝不跨 turn 截到上一轮。
- ``sliding_window``：不做记忆提取，直接把最近 ``sliding_window_turns``
  个 turn 之前的消息标记为截断；``n=1`` 时只保留当前 turn。

压缩完成后的 ``context.build_history_from_session()`` 重建逻辑对所有策略
一致，因此留在执行器（``DefaultContextCompressor``）里统一执行。

策略由 ``ContextCompactConfig.strategy`` 选择，未知名称回退 ``session_memory``。
"""

from __future__ import annotations

import copy
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any, Optional, Protocol, Sequence, runtime_checkable

from broca.logging_config import get_logger

logger = get_logger(__name__)

STRATEGY_SESSION_MEMORY = "session_memory"
STRATEGY_SLIDING_WINDOW = "sliding_window"
VALID_STRATEGIES = (STRATEGY_SESSION_MEMORY, STRATEGY_SLIDING_WINDOW)

_STRATEGY_ALIASES = {
    "memory_extraction": STRATEGY_SESSION_MEMORY,
    "memory": STRATEGY_SESSION_MEMORY,
    "window": STRATEGY_SLIDING_WINDOW,
}


@dataclass
class CompressionResult:
    """策略执行完压缩后的结果；执行器据此更新统计并统一重建 context。"""

    #: 保留边界的消息 ID（该消息自身保留）
    keep_from_message_id: Optional[str] = None
    #: 标记为截断的消息数
    truncated_count: int = 0
    #: 是否真的改动了状态（False 时执行器跳过重建）
    changed: bool = False


@runtime_checkable
class CompressionRuntime(Protocol):
    """所有压缩策略共享的工具，由 ``DefaultContextCompressor`` 实现。

    这里只有「选边界 + 标记截断」——不含记忆提取（那是
    ``SessionMemoryStore`` 的职责，直接注入到 session_memory 策略），
    也不含压缩后的历史重建（执行器职责）。
    """

    keep_steps: int
    turns: int

    async def get_messages(self) -> list: ...

    def resolve_keep_index(
        self, context: Any, messages: Sequence[Any], message_id: str
    ) -> Optional[int]: ...

    async def mark_truncated(self, keep_from_id: str) -> int: ...


class CompressionStrategy(ABC):
    """决定「保留哪些信息、如何丢弃旧信息」的压缩策略。"""

    name: str

    @abstractmethod
    def select_keep_from_message(
        self,
        messages: Sequence[Any],
        *,
        keep_steps: int,
        turns: int,
    ) -> Optional[str]:
        """从 DB 消息序列中选出保留边界的消息 ID；无法确定时返回 ``None``。"""
        ...

    @abstractmethod
    async def compress(
        self,
        runtime: CompressionRuntime,
        context: Any,
    ) -> CompressionResult:
        """执行压缩：调用 runtime 工具完成截断等动作。

        压缩后的 context 重建由执行器统一完成，策略不负责。
        """
        ...


def _turn_start_indices(messages: Sequence[Any]) -> list[int]:
    """按 ``Message.turn_id`` 切分轮次，返回每个 turn 首条消息的下标（按时间序）。

    ``turn_id`` 是 DB 记录的权威轮次边界，由 ``SessionManager.start_turn`` 在创建
    turn 时写入，每条消息都携带。用它替代「user message 即 turn 起点」的启发式，
    从而天然覆盖这些反例：

    - mid-turn 注入的真实用户消息 / AGENT_NOTIFY（复用当前 turn_id，不是新 turn）
    - 一次 ``_setup_turn`` 中的多条初始 USER_MESSAGE（同 turn_id）
    - 工具注入的 user 消息（read_image，同 turn_id，无需 tool_injected 黑名单）
    - 没有 USER_MESSAGE 的系统触发 turn（仍有 turn_id）

    连续相同 turn_id 归为一组。``turn_id=None`` 的消息不构成有效边界：若整段
    都没有 turn_id，返回空列表（不压缩），避免对无轮次信息的数据误操作。
    """
    starts: list[int] = []
    previous = object()  # sentinel：与任何 turn_id 都不相等
    for index, message in enumerate(messages):
        turn_id = getattr(message, "turn_id", None)
        if turn_id is None:
            continue
        if turn_id != previous:
            starts.append(index)
            previous = turn_id
    return starts


class SessionMemoryCompressionStrategy(CompressionStrategy):
    """会话记忆提取 + 当前 turn 内保留最近 N 个 step（不跨 turn）。

    记忆文件的提取/冻结直接委托给注入的 ``SessionMemoryStore``（per-agent
    实例），不再经由执行器的 runtime 协议中转。``store`` 缺省时由工厂在创建
    策略时注入；直接实例化仅用于只需 ``select_keep_from_message`` 的场景。
    """

    name = STRATEGY_SESSION_MEMORY

    def __init__(self, store=None) -> None:
        self.store = store

    def select_keep_from_message(
        self,
        messages: Sequence[Any],
        *,
        keep_steps: int,
        turns: int,
    ) -> Optional[str]:
        from broca.session import MessageType

        turn_starts = _turn_start_indices(messages)
        if not turn_starts:
            return None
        # 绝不跨 turn：只在最后一个 turn_id 分组内回溯。
        current_turn_start = turn_starts[-1]

        keep_from_message_id: Optional[str] = None
        step_count = 0
        for i in range(len(messages) - 1, current_turn_start - 1, -1):
            m = messages[i]
            if m.message_type == MessageType.TURN_END:
                keep_from_message_id = m.message_id
                break
            if m.message_type == MessageType.AGENT_RESPONSE:
                step_count += 1
                if step_count == keep_steps:
                    keep_from_message_id = m.message_id
                    break

        if keep_from_message_id is None:
            keep_from_message_id = messages[current_turn_start].message_id
        return keep_from_message_id

    async def compress(
        self,
        runtime: CompressionRuntime,
        context: Any,
    ) -> CompressionResult:
        messages = await runtime.get_messages()
        keep_from_id = self.select_keep_from_message(
            messages, keep_steps=runtime.keep_steps, turns=runtime.turns
        )
        if not keep_from_id:
            return CompressionResult()

        keep_index = runtime.resolve_keep_index(context, messages, keep_from_id)
        if keep_index is None:
            return CompressionResult()

        # 旧消息先提炼进会话记忆；提取失败则放弃压缩，避免信息丢失。
        # 记忆 I/O 直接走注入的 store，不经执行器中转。
        old_history = copy.copy(context.history[:keep_index])
        if not await self.store.extract(old_history):
            return CompressionResult()

        count = await runtime.mark_truncated(keep_from_id)
        self.store.freeze()
        return CompressionResult(
            keep_from_message_id=keep_from_id,
            truncated_count=count,
            changed=True,
        )


class SlidingWindowCompressionStrategy(CompressionStrategy):
    """滑动窗口：只保留最近 n 个 turn（含当前 turn）的上下文。"""

    name = STRATEGY_SLIDING_WINDOW

    def select_keep_from_message(
        self,
        messages: Sequence[Any],
        *,
        keep_steps: int,
        turns: int,
    ) -> Optional[str]:
        turn_starts = _turn_start_indices(messages)
        if not turn_starts:
            return None

        n = max(1, turns or 1)
        keep_from_index = turn_starts[max(0, len(turn_starts) - n)]
        return messages[keep_from_index].message_id

    async def compress(
        self,
        runtime: CompressionRuntime,
        context: Any,
    ) -> CompressionResult:
        messages = await runtime.get_messages()
        keep_from_id = self.select_keep_from_message(
            messages, keep_steps=runtime.keep_steps, turns=runtime.turns
        )
        if not keep_from_id:
            return CompressionResult()

        # 与 session_memory 一样先确认边界确实存在于当前 context，
        # 避免消息已过期时误标记截断
        if runtime.resolve_keep_index(context, messages, keep_from_id) is None:
            return CompressionResult()

        count = await runtime.mark_truncated(keep_from_id)
        return CompressionResult(
            keep_from_message_id=keep_from_id,
            truncated_count=count,
            changed=count > 0,
        )


_SLIDING_WINDOW_STRATEGY = SlidingWindowCompressionStrategy()


def create_compression_strategy(
    compact_config: Any, *, store=None
) -> CompressionStrategy:
    """按配置解析策略实例；未知/非法名称回退到 ``session_memory``。

    ``session_memory`` 策略需要 per-agent 的 ``SessionMemoryStore``，因此每次
    返回新实例并注入 store；``sliding_window`` 无状态，复用单例。
    """
    def session_memory() -> SessionMemoryCompressionStrategy:
        return SessionMemoryCompressionStrategy(store=store)

    raw = getattr(compact_config, "strategy", None)
    if not isinstance(raw, str) or not raw.strip():
        return session_memory()

    name = raw.strip().lower().replace("-", "_")
    name = _STRATEGY_ALIASES.get(name, name)
    if name == STRATEGY_SLIDING_WINDOW:
        return _SLIDING_WINDOW_STRATEGY
    if name == STRATEGY_SESSION_MEMORY:
        return session_memory()

    logger.warning(
        f"Unknown compression strategy {raw!r}, falling back to "
        f"{STRATEGY_SESSION_MEMORY!r}. Valid: {VALID_STRATEGIES}"
    )
    return session_memory()
