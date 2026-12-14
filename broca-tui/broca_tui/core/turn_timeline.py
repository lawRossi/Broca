"""简洁模式时间线（turn 卡片 + 独立错误/系统消息）。

对齐 ``packages/features/src/components/message/MessageList.vue`` 的
``timelineItems`` / ``findOwningTurn``，语义见 ``docs/clients.md:28-35``：

1. 卡片顺序由 :func:`broca_tui.core.turn_order.compare_turn_order` 决定
   （进行中压到最后，其余按结束时间升序）；
2. 独立的错误 / 系统消息（``error`` / ``agent_error`` / ``agent_system_message``）
   **永远排在自己那张卡片的下方**，而不是按全局时间戳插队 —— 卡片位置由结束时间
   决定，纯时间戳排序会让「这一轮还没结束时产生的错误」跑到卡片上方；
3. 归属推断：优先取时间区间 ``[开始, 结束]`` 覆盖该消息的卡片（进行中的卡片区间
   视为 ``[开始, +∞)``），重叠时取开始最晚的那条；没有卡片覆盖时归属到「结束时间
   最晚且已结束」的那一轮；都匹配不上（早于所有卡片）则排到时间线最前面。

本模块是纯函数（不 import textual），供 ``widgets/message`` 层调用并单测。
"""

from __future__ import annotations

import datetime as _dt
from dataclasses import dataclass
from typing import Any

from broca_tui.core.models import TurnSummary
from broca_tui.core.turn_order import compare_turn_order, sort_turns, turn_end_time

__all__ = [
    "STANDALONE_MESSAGE_TYPES",
    "TimelineItem",
    "find_owning_turn",
    "message_key",
    "timeline_items",
    "timeline_timestamp",
    "turn_key",
]

#: 不挂在 turn 卡片里、而是独立进时间线的消息类型（与 Web MessageList 同一集合）。
STANDALONE_MESSAGE_TYPES = ("error", "agent_error", "agent_system_message")


@dataclass(frozen=True)
class TimelineItem:
    """时间线的一项：要么是一张 turn 卡片，要么是一条独立消息。"""

    kind: str  # "turn" | "error" | "system"
    key: str
    turn: TurnSummary | None = None
    message: dict[str, Any] | None = None


def turn_key(turn_id: Any) -> str:
    """时间线里一张 turn 卡片的 key。

    **唯一来源**：渲染层（``widgets/message/message_list_concise.item_key``）必须用同一
    个函数取 key，否则两边格式一分叉（曾经是 ``turn-`` / ``turn:``），按 key 的就地对账
    就永远命中不了 —— 每次 store 变更都会把整列卡片拆掉重建。
    """
    return f"turn:{turn_id}"


def message_key(message: dict[str, Any]) -> str:
    """时间线里一条独立消息（错误 / 系统消息）的 key（同 :func:`turn_key`）。"""
    return f"msg:{message.get('message_id') or id(message)}"


def timeline_timestamp(value: Any) -> float:
    """把消息时间戳（ISO 串 / epoch 数字）转成毫秒；无法解析按 0（= 最早）。"""
    if value is None or value == "":
        return 0.0
    if isinstance(value, (int, float)):
        return float(value)
    if not isinstance(value, str):
        return 0.0
    try:
        parsed = _dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (ValueError, TypeError):
        return 0.0
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=_dt.UTC)
    return parsed.timestamp() * 1000


def find_owning_turn(
    turns: list[TurnSummary], timestamp: float
) -> TurnSummary | None:
    """这条独立消息归属哪张卡片（README 见模块 docstring）。"""
    running: TurnSummary | None = None
    finished: TurnSummary | None = None
    for turn in turns:
        end = turn_end_time(turn)
        if turn.started_at <= timestamp <= end:
            if running is None or turn.started_at > running.started_at:
                running = turn
            continue
        if end <= timestamp:
            if finished is None or end > turn_end_time(finished):
                finished = turn
    return running or finished


def timeline_items(
    turns: list[TurnSummary], messages: list[dict[str, Any]]
) -> list[TimelineItem]:
    """把 turn 卡片与独立错误/系统消息合成一条时间线。"""
    ordered_turns = sort_turns(list(turns or []))
    events: list[tuple[float, str, dict[str, Any]]] = []
    for message in messages or []:
        msg_type = str(message.get("message_type") or "")
        if msg_type not in STANDALONE_MESSAGE_TYPES:
            continue
        events.append(
            (timeline_timestamp(message.get("timestamp")), msg_type, message)
        )
    events.sort(key=lambda item: item[0])

    owned: dict[str, list[TimelineItem]] = {}
    orphans: list[TimelineItem] = []
    for timestamp, msg_type, message in events:
        kind = "system" if msg_type == "agent_system_message" else "error"
        item = TimelineItem(
            kind=kind,
            key=message_key(message),
            message=message,
        )
        owner = find_owning_turn(ordered_turns, timestamp)
        if owner is None:
            orphans.append(item)
            continue
        owned.setdefault(owner.turn_id, []).append(item)

    items: list[TimelineItem] = list(orphans)
    for turn in ordered_turns:
        items.append(
            TimelineItem(kind="turn", key=turn_key(turn.turn_id), turn=turn)
        )
        items.extend(owned.get(turn.turn_id, []))
    return items


# `compare_turn_order` 由 `sort_turns` 使用，这里显式 re-export 供视图层复用同一判据。
__all__ += ["compare_turn_order"]
