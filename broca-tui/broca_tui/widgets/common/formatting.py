"""时长/时间格式化 —— broca_tui 内的唯一实现。

重构前同一种「秒 → 中文/紧凑时长」的规则散落在 turn 卡片、runner 状态栏与编排执行卡片
三处，各自的分支还不一样。这里收成三个明确语义的函数，调用方按场景选一个：

- :func:`format_duration`  —— 紧凑格式（`45s` / `3分20秒`），用于轮次耗时
- :func:`format_elapsed`   —— 中文可读（`3小时20分钟` / `45分钟` / `-`），用于 runner 运行时长
- :func:`format_span`      —— 两个 ISO 时间戳之间的区间（`1m 20s`），用于编排执行耗时
"""

from __future__ import annotations

from datetime import datetime

__all__ = ["format_duration", "format_elapsed", "format_span"]


def format_duration(seconds: float) -> str:
    """紧凑耗时：`<60s` → ``45s``，否则 ``3分20秒``。"""
    total = round(seconds)
    if total < 60:
        return f"{total}s"
    return f"{total // 60}分{total % 60}秒"


def format_elapsed(seconds: float | None) -> str:
    """中文运行时长：``3小时20分钟`` / ``45分钟``；无效值 → ``-``。"""
    if not seconds or seconds <= 0:
        return "-"
    total = int(seconds)
    hours, minutes = total // 3600, (total % 3600) // 60
    if hours > 0:
        return f"{hours}小时{minutes}分钟"
    return f"{minutes}分钟"


def _parse_iso(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def format_span(created_at: str | None, completed_at: str | None) -> str:
    """两个 ISO 时间戳之间的耗时：``耗时: 45s`` / ``耗时: 1m 20s``；无法解析 → ``""``。"""
    if not created_at or not completed_at:
        return ""
    try:
        total_seconds = int((_parse_iso(completed_at) - _parse_iso(created_at)).total_seconds())
    except (ValueError, TypeError):
        return ""
    if total_seconds < 60:
        return f"耗时: {total_seconds}s"
    return f"耗时: {total_seconds // 60}m {total_seconds % 60}s"
