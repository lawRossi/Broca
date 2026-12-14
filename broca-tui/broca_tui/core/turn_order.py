"""轮次时间线排序（纯函数，零 UI 依赖）。

规则来自 **对外语义** `docs/clients.md:28-35`，与 Web `turnsSlice.ts` 的
``turnEndTime`` / ``compareTurnOrder`` 逐条对应：

1. **进行中的卡片永远在最后**（用户的「当前工作锚点」）；
2. 多个进行中之间：**先开始的在上**，轮次号兜底；
3. 终态卡片按**结束时间升序**（用户扫列表看的是「什么时候做完的」，不是创建顺序）；
4. 结束时间相同时用**轮次号**兜底，保证排序确定。

为什么不能直接用到达顺序 / 轮次号：多 Agent 并发与非阻塞注入下，先创建的那一轮
可能后结束；序号只代表创建顺序，作为排序主键会给出与「完成时间线」相反的视图。

重构前 TUI 侧 ``grep -rn "compareTurnOrder\\|turnEndTime"`` = 0 命中——这是本模块存在的理由。
"""

from __future__ import annotations

import datetime as _dt
from typing import Any

from broca_tui.core.models import TurnSummary

__all__ = [
    "TERMINAL_STATUSES",
    "compare_turn_order",
    "is_turn_in_progress",
    "parse_iso_timestamp",
    "sort_turns",
    "turn_end_time",
]

#: 终态 status（其余一律算进行中，与 Web ``isTurnInProgress`` 同语义）。
TERMINAL_STATUSES = frozenset({"completed", "error"})


def is_turn_in_progress(turn: TurnSummary) -> bool:
    """轮次是否仍在进行中（对齐 Web ``isTurnInProgress``）。"""
    return bool(turn.is_active) or (turn.status or "") not in TERMINAL_STATUSES


def parse_iso_timestamp(value: Any) -> float | None:
    """把 ISO 时间串解析成毫秒时间戳；无法解析返回 ``None``。

    统一按 UTC 解释无时区的时间串，避免本地时区偏移导致排序抖动。
    """
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = _dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (ValueError, TypeError):
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=_dt.UTC)
    return parsed.timestamp() * 1000


def turn_end_time(turn: TurnSummary) -> float:
    """轮次的排序用「结束时间」；进行中返回 ``+inf``（交给比较函数压到最末）。"""
    if is_turn_in_progress(turn):
        return float("inf")
    if turn.ended_at and turn.ended_at > 0:
        return turn.ended_at
    if turn.started_at and turn.total_duration and turn.total_duration > 0:
        return turn.started_at + turn.total_duration * 1000
    if turn.started_at:
        return turn.started_at
    created = parse_iso_timestamp(turn.created_at)
    return created if created is not None else 0.0


def compare_turn_order(left: TurnSummary, right: TurnSummary) -> int:
    """``sorted(key=...)`` 风格的比较器（配合 :func:`functools.cmp_to_key` 使用）。"""
    left_active = is_turn_in_progress(left)
    right_active = is_turn_in_progress(right)
    if left_active != right_active:
        return 1 if left_active else -1
    if left_active:
        return (left.started_at - right.started_at) or (
            left.sequence_number - right.sequence_number
        )
    return (turn_end_time(left) - turn_end_time(right)) or (
        left.sequence_number - right.sequence_number
    )


def sort_turns(turns: list[TurnSummary]) -> list[TurnSummary]:
    """返回按时间线语义排好序的**新列表**（不改入参顺序）。"""
    from functools import cmp_to_key

    return sorted(turns, key=cmp_to_key(compare_turn_order))
