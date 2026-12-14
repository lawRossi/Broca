"""TurnCard 的「渲染指纹」——判断这次 ``update_turn`` 到底有没有东西要画。

为什么需要它：``_reconcile_children`` 每次 store 变更都会对**所有**卡片调
``update_turn``。而 ``update_turn`` 里全是 ``Label.update`` / ``Static.update``
（Textual 里都带 ``refresh(layout=True)``）→ 每次都把整个屏幕的布局标脏，一帧
重新 arrange 全部卡片。于是 N 张卡的一帧 = O(N × 45) 的重绘 + 一次全屏 reflow，
**和内容有没有变无关**。

实测（headless，120 张卡，内容一个字没变的一次推送，计入一帧真实布局）：
**125ms → 0.7ms**；121 卡流式增量 p50 **1.1ms**（store 的节流窗口只有 150ms）。
（注：``pilot.pause()`` 自身含 O(widget 数) 的 ``call_later`` 开销，用它量出来
的数字会夸大渲染成本，所以这里一律按「同步渲染 + 一次 ``_on_timer_update``」计。）

修法与明细模式 ``MessageCard`` 一致：**没变就一次都不画**。差别是 ``MessageCard``
能靠字典对象身份判断，而 ``TurnSummary`` 是 store **就地 mutate** 的 dataclass
（``turn.final_response += content``），身份永远不变，所以这里退一步用「渲染指纹」
——只包含**真正会影响显示**的字段，字符串哈希在 CPython 里是缓存的，逐卡计算
约 2µs（120 卡 ≈ 0.25ms）。

指纹里刻意带了一个「秒桶」（活跃 turn 的耗时按整数秒跳动，见
``format_duration``）：否则进行中的卡片在没新内容时会连 ``12s → 13s`` 的走字
都停掉。
"""

from __future__ import annotations

import time
from typing import Any, Mapping

__all__ = ["turn_render_signature"]


def _simplified_status(turn: Any) -> str:
    """与 ``TurnCardStateMixin._get_simplified_status`` 同一套映射（勿各写一套）。"""
    status = getattr(turn, "status", "")
    if status == "completed":
        return "completed"
    if status == "error":
        return "error"
    return "active"


def _changed_files_signature(turn: Any) -> tuple:
    cf = getattr(turn, "changed_files", None) or {}
    return (
        cf.get("total_added", 0),
        cf.get("total_deleted", 0),
        cf.get("total_modified", 0),
        tuple(cf.get("files_added") or ()),
        tuple(cf.get("files_deleted") or ()),
        tuple(cf.get("files_modified") or ()),
    )


def _todo_signature(turn: Any) -> tuple:
    todos = getattr(turn, "current_todo_list", None) or []
    return tuple(
        (str(todo.get("status")), str(todo.get("name", "")))
        for todo in todos
        if isinstance(todo, dict)
    )


def _tool_stats_signature(turn: Any) -> tuple:
    stats = getattr(turn, "tool_call_stats", None) or []
    return tuple(
        (
            str(stat.get("tool_name", stat.get("toolName", "?"))),
            stat.get("count", 0),
        )
        for stat in stats
        if isinstance(stat, dict)
    )


def _user_files_signature(turn: Any) -> tuple:
    """附件 chips 的指纹（``data.files`` 累积在 ``TurnSummary.user_files``）。

    **必须进指纹**：附件是「画在卡上」的字段，漏了就会让「只有附件、没有正文」的
    卡片永远停在旧内容（见本模块顶部：新增可见字段必须同步加进来）。
    """
    files = getattr(turn, "user_files", None) or []
    return tuple(
        (str(f.get("name", "")), str(f.get("size", "")), str(f.get("type", "")))
        for f in files
        if isinstance(f, dict)
    )


def _duration_bucket(turn: Any, now: float) -> int:
    """卡片上那行耗时**显示**的整数秒（活跃 turn 走时钟，终态走缓存值）。"""
    if getattr(turn, "is_active", False):
        started_ms = getattr(turn, "started_at", 0.0) or 0.0
        if not started_ms:
            return 0
        return round(now - started_ms / 1000)
    return round(getattr(turn, "total_duration", 0.0) or 0.0)


def turn_render_signature(
    turn: Any,
    *,
    consecutive_agent: bool = False,
    undo_enabled: bool = True,
    agent_name_map: Mapping[str, str] | None = None,
    now: float | None = None,
) -> tuple:
    """这张卡「画出来会不一样」的最小充分指纹。

    Args:
        turn: :class:`TurnSummary`（可能被 store 就地修改过）
        consecutive_agent: 与上一张卡是否同一 Agent（影响 status class）
        undo_enabled: 撤销入口是否可用（外部条件，不在 turn 里）
        agent_name_map: agent_id → 显示名
        now: 当前时间（秒），测试可注入；默认 ``time.time()``

    Returns:
        可哈希元组；相等即代表「不需要重绘」。
    """
    if now is None:
        now = time.time()
    name_map = agent_name_map or {}
    agent_id = getattr(turn, "agent_id", "") or ""
    display_name = name_map.get(agent_id) or getattr(turn, "agent_name", "") or agent_id
    status = getattr(turn, "status", "")

    return (
        # 标题栏
        display_name,
        getattr(turn, "sequence_number", 0),
        _simplified_status(turn),
        _duration_bucket(turn, now),
        # 完成时刻（只有 completed 才显示，依赖 created_at / started_at / 总时长）
        status,
        getattr(turn, "created_at", "") or "",
        round(getattr(turn, "total_duration", 0.0) or 0.0, 3),
        getattr(turn, "started_at", 0.0) or 0.0,
        bool(consecutive_agent),
        # 用户消息（人类 / agent 两个分区）
        getattr(turn, "user_message", None),
        tuple(getattr(turn, "user_messages", None) or ()),
        tuple(getattr(turn, "user_message_from_agent", None) or ()),
        _user_files_signature(turn),
        # 执行摘要
        getattr(turn, "total_steps", 0),
        getattr(turn, "current_tool", None),
        getattr(turn, "current_file_path", None),
        _tool_stats_signature(turn),
        _todo_signature(turn),
        _changed_files_signature(turn),
        # 正文
        getattr(turn, "final_response", "") or "",
        getattr(turn, "reasoning_content", "") or "",
        # 撤销按钮
        bool(undo_enabled),
        getattr(turn, "last_message_id", None),
    )
