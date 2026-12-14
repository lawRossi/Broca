"""``core/task_job_meta`` 的文案与时间格式化。

这些字符串必须与 Web 共享层 ``packages/features/src/screens/format.ts`` 逐字一致
（「TUI 负责对齐 Web」的可判定部分），否则两端同一份数据会长得不一样。
"""

from __future__ import annotations

from datetime import datetime, timezone

from broca_tui.core.task_job_meta import (
    content_preview,
    description_preview,
    format_job_trigger,
    format_long_date,
    format_short_date,
    format_trigger,
    job_status_meta,
    job_type_meta,
    next_task_status,
    task_priority_meta,
    task_status_meta,
)


def test_task_and_job_labels_match_web():
    """标签文案与 CSS 类后缀（Web `format.ts` 的 tone）。"""
    assert task_status_meta("pending") == ("待处理", "pending")
    assert task_status_meta("in_progress") == ("进行中", "in-progress")
    assert task_status_meta("blocked") == ("已阻塞", "blocked")
    assert task_status_meta("completed") == ("已完成", "completed")
    assert task_status_meta("nope") == ("未知", "unknown")

    assert task_priority_meta("low")[0] == "低"
    assert task_priority_meta("medium")[0] == "中"
    assert task_priority_meta("high")[0] == "高"

    assert job_status_meta("active")[0] == "活跃"
    assert job_status_meta("paused")[0] == "暂停"
    assert job_status_meta("completed")[0] == "完成"
    assert job_status_meta("cancelled")[0] == "取消"

    assert job_type_meta("reminder") == ("🔔", "提醒任务")
    assert job_type_meta("command") == ("⚡", "命令任务")
    assert job_type_meta("other")[1] == "未知类型"


def test_next_task_status_cycles_and_recovers_from_unknown():
    """卡片上的「切换状态」是完整循环；未知状态回到 pending。"""
    assert next_task_status("pending") == "in_progress"
    assert next_task_status("in_progress") == "blocked"
    assert next_task_status("blocked") == "completed"
    assert next_task_status("completed") == "pending"
    assert next_task_status(None) == "pending"


def test_trigger_rendering_matches_web():
    """三种触发器的描述文案。"""
    cron = {"minute": "0", "hour": "*", "day": "*", "month": "*", "day_of_week": "*"}
    assert format_trigger("cron", cron) == "Cron: 0 * * * *"
    assert format_trigger("cron", None) == "Cron: * * * * *"
    assert format_trigger("interval", {"hours": 1, "minutes": 30}) == "间隔: 1小时30分钟"
    assert format_trigger("interval", {}) == "间隔: 未配置"
    assert format_trigger("date", {"run_date": "2026-01-01 08:00"}) == "时间: 2026-01-01 08:00"
    assert format_trigger("weird", None) == "未知触发器"

    assert (
        format_job_trigger({"trigger_type": "interval", "trigger_config": {"weeks": 2}})
        == "间隔: 2周"
    )


def test_previews_match_web_limits():
    """内容预览 50 字、描述预览 100 字。"""
    assert content_preview(None) == "无内容"
    assert content_preview("短内容") == "短内容"
    assert content_preview("x" * 60) == "x" * 50 + "..."

    assert description_preview(None) == ""
    assert description_preview("y" * 120) == "y" * 100 + "..."


def test_dates_are_localised_and_naive_values_treated_as_utc():
    """后端给的是 UTC ISO；naive 值也按 UTC 解释（与 `serialize_dt` 的约定一致）。"""
    aware = datetime(2026, 1, 2, 3, 4, 5, tzinfo=timezone.utc)
    expected_short = aware.astimezone().strftime("%Y-%m-%d %H:%M")
    expected_long = aware.astimezone().strftime("%Y-%m-%d %H:%M:%S")

    assert format_short_date(aware.isoformat()) == expected_short
    assert format_long_date(aware.isoformat().replace("+00:00", "Z")) == expected_long
    # naive 字符串 = UTC
    assert format_short_date("2026-01-02T03:04:05") == expected_short
    # 空值 / 坏值
    assert format_short_date(None) == "未设置"
    assert format_long_date("not-a-date") == "未设置"
