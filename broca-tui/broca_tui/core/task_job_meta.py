"""任务 / 定时任务的展示元数据与时间格式化（列表屏与详情屏共用）。

对齐 Web 共享层 ``packages/features/src/screens/format.ts``：状态 / 优先级 / 类型的
**文案与配色**、触发器描述、时间格式必须逐字一致，所以只在这里定义一次。

本模块是纯函数 + 常量，不含任何 Textual 依赖（``core/`` 的架构约束，
见 ``tests/test_architecture.py``），因此既能被屏幕层直接调用，也能被单元测试
单独钉住。
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, Mapping, Optional, Tuple

__all__ = [
    "TASK_STATUS_ORDER",
    "TASK_PRIORITY_ORDER",
    "JOB_STATUS_ORDER",
    "JOB_TYPE_ORDER",
    "task_status_meta",
    "task_priority_meta",
    "job_status_meta",
    "job_type_meta",
    "next_task_status",
    "format_trigger",
    "format_job_trigger",
    "content_preview",
    "description_preview",
    "format_short_date",
    "format_long_date",
    "format_relative_date",
]

#: 状态 / 优先级 / 类型的规范顺序（Select 选项与「循环切换」都依赖它）。
TASK_STATUS_ORDER: Tuple[str, ...] = ("pending", "in_progress", "blocked", "completed")
TASK_PRIORITY_ORDER: Tuple[str, ...] = ("low", "medium", "high")
JOB_STATUS_ORDER: Tuple[str, ...] = ("active", "paused", "completed", "cancelled")
JOB_TYPE_ORDER: Tuple[str, ...] = ("reminder", "command")

#: 常量文案表 —— 与 Web `format.ts` 的 `TASK_STATUS_META` / `JOB_STATUS_META` 一一对应。
#: 第二项是 CSS 类后缀（``.work-badge.<tone>``），不是颜色字面量。
_TASK_STATUS_META: Dict[str, Tuple[str, str]] = {
    "pending": ("待处理", "pending"),
    "in_progress": ("进行中", "in-progress"),
    "blocked": ("已阻塞", "blocked"),
    "completed": ("已完成", "completed"),
}
_TASK_PRIORITY_META: Dict[str, Tuple[str, str]] = {
    "low": ("低", "low"),
    "medium": ("中", "medium"),
    "high": ("高", "high"),
}
_JOB_STATUS_META: Dict[str, Tuple[str, str]] = {
    "active": ("活跃", "active"),
    "paused": ("暂停", "paused"),
    "completed": ("完成", "completed"),
    "cancelled": ("取消", "cancelled"),
}
_JOB_TYPE_META: Dict[str, Tuple[str, str]] = {
    "reminder": ("🔔", "提醒任务"),
    "command": ("⚡", "命令任务"),
}


def task_status_meta(status: Optional[str]) -> Tuple[str, str]:
    """任务状态 → ``(文案, CSS 类后缀)``；未知状态回落「未知」。"""
    return _TASK_STATUS_META.get(status or "", ("未知", "unknown"))


def task_priority_meta(priority: Optional[str]) -> Tuple[str, str]:
    """任务优先级 → ``(文案, CSS 类后缀)``。"""
    return _TASK_PRIORITY_META.get(priority or "", ("未知", "unknown"))


def job_status_meta(status: Optional[str]) -> Tuple[str, str]:
    """定时任务状态 → ``(文案, CSS 类后缀)``。"""
    return _JOB_STATUS_META.get(status or "", ("未知", "unknown"))


def job_type_meta(job_type: Optional[str]) -> Tuple[str, str]:
    """定时任务类型 → ``(图标, 文案)``。"""
    return _JOB_TYPE_META.get(job_type or "", ("❓", "未知类型"))


def next_task_status(status: Optional[str]) -> str:
    """列表卡片上「点一下换一个状态」的下一个状态（Web 用下拉，语义等价）。"""
    order = TASK_STATUS_ORDER
    try:
        return order[(order.index(status or "") + 1) % len(order)]
    except ValueError:
        return order[0]


# ---------------------------------------------------------------------------
# 触发器 / 内容预览
# ---------------------------------------------------------------------------


def format_trigger(trigger_type: Optional[str], config: Optional[Mapping[str, Any]]) -> str:
    """把触发器配置渲染成一行中文描述（逐字对齐 Web ``formatTrigger``）。"""
    raw: Mapping[str, Any] = config or {}
    if trigger_type == "cron":
        return (
            f"Cron: {raw.get('minute') or '*'} {raw.get('hour') or '*'} "
            f"{raw.get('day') or '*'} {raw.get('month') or '*'} {raw.get('day_of_week') or '*'}"
        )
    if trigger_type == "interval":
        parts: list[str] = []
        for key, suffix in (
            ("weeks", "周"),
            ("days", "天"),
            ("hours", "小时"),
            ("minutes", "分钟"),
            ("seconds", "秒"),
        ):
            value = raw.get(key)
            if value:
                parts.append(f"{value}{suffix}")
        return f"间隔: {''.join(parts) or '未配置'}"
    if trigger_type == "date":
        return f"时间: {raw.get('run_date') or '未配置'}"
    return "未知触发器"


def format_job_trigger(job: Mapping[str, Any]) -> str:
    """定时任务字典 → 触发规则描述。"""
    return format_trigger(job.get("trigger_type"), job.get("trigger_config"))


def content_preview(content: Optional[str], limit: int = 50) -> str:
    """执行内容预览（Web ``contentPreview``：超过 50 字截断）。"""
    if not content:
        return "无内容"
    return f"{content[:limit]}..." if len(content) > limit else content


def description_preview(description: Optional[str], limit: int = 100) -> str:
    """任务描述预览（Web ``descriptionPreview``：超过 100 字截断）。"""
    if not description:
        return ""
    return f"{description[:limit]}..." if len(description) > limit else description


# ---------------------------------------------------------------------------
# 时间格式化（后端统一返回 UTC ISO 字符串，这里转本地时区显示）
# ---------------------------------------------------------------------------


def _parse_iso(value: Optional[str]) -> Optional[datetime]:
    """解析 ISO 字符串为**带时区**的 datetime；无法解析 → ``None``。"""
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except (ValueError, TypeError):
        return None
    if parsed.tzinfo is None:
        # 后端 SQLite 读出的 naive 时间实际是 UTC（见 broca/utils/datetime_util.py）
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def format_short_date(value: Optional[str]) -> str:
    """``2026-01-02 03:04`` —— 列表卡片用的短格式；空值 → 「未设置」。"""
    parsed = _parse_iso(value)
    if parsed is None:
        return "未设置"
    return parsed.astimezone().strftime("%Y-%m-%d %H:%M")


def format_long_date(value: Optional[str]) -> str:
    """``2026-01-02 03:04:05`` —— 详情页用的长格式。"""
    parsed = _parse_iso(value)
    if parsed is None:
        return "未设置"
    return parsed.astimezone().strftime("%Y-%m-%d %H:%M:%S")


def format_relative_date(value: Optional[str]) -> str:
    """``刚刚`` / ``5分钟前`` / ``3小时前`` / ``2天前`` / ``1月2日``。"""
    parsed = _parse_iso(value)
    if parsed is None:
        return "未设置"
    diff_seconds = (datetime.now(timezone.utc) - parsed).total_seconds()
    minutes = int(diff_seconds // 60)
    if minutes < 1:
        return "刚刚"
    if minutes < 60:
        return f"{minutes}分钟前"
    hours = int(diff_seconds // 3600)
    if hours < 24:
        return f"{hours}小时前"
    days = int(diff_seconds // 86400)
    if days < 7:
        return f"{days}天前"
    local = parsed.astimezone()
    return f"{local.month}月{local.day}日"
