"""定时任务列表的卡片与筛选条渲染（从 ``screens/job_list.py`` 抽出）。

卡片结构与 Web ``JobListScreen.vue`` 逐项对齐：类型图标 / 名称 / 状态标签 /
触发器描述 / 下次执行 / 内容预览 / 创建时间 / 操作按钮（立即执行 · 暂停·恢复 · 删除）。
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from textual.containers import Horizontal, ScrollableContainer, Vertical
from textual.widget import Widget
from textual.widgets import Button, Label, Static

from broca_tui.core.task_job_meta import (
    content_preview,
    format_job_trigger,
    format_short_date,
    job_status_meta,
    job_type_meta,
)
from broca_tui.widgets.common.ids import sanitize_id


class JobListRenderMixin:
    """定时任务列表屏的渲染。"""

    CARD_ID_PREFIX = "job-card-"

    async def _render_job_list(self) -> None:
        """按 store 当前状态重建整张列表。"""
        try:
            container = self.query_one("#job-list", ScrollableContainer)
        except Exception:
            return

        await container.remove_children()
        jobs = self._store.jobs

        if self._store.loading and not jobs:
            container.mount(Static("加载中...", classes="work-loading"))
            container.refresh()
            return

        if not jobs:
            container.mount(
                Static(
                    "暂无定时任务\n可通过 Agent 的 cron 工具创建",
                    classes="work-empty",
                )
            )
            container.refresh()
            return

        for job in jobs:
            container.mount(self._build_job_card(job))
        container.refresh()

    def _build_job_card(self, job: Dict[str, Any]) -> Vertical:
        """拼一张定时任务卡。"""
        job_id = str(job.get("job_id") or "")
        safe_id = sanitize_id(job_id)
        self._card_ids[safe_id] = job_id

        icon, type_text = job_type_meta(job.get("job_type"))
        status_label, status_tone = job_status_meta(job.get("status"))
        status = job.get("status")

        header_children: List[Widget] = [
            Label(icon, classes="work-type-icon"),
            Button(
                str(job.get("name") or "(未命名任务)"),
                id=f"job-open-{safe_id}",
                classes="work-card-name",
            ),
            Label(status_label, classes=f"work-badge {status_tone}"),
            Label(type_text, classes="work-meta-item"),
            Static("", classes="header-spacer"),
            Label(format_short_date(job.get("created_at")), classes="work-card-time"),
        ]

        meta_children: List[Widget] = [
            Label(f"触发: {format_job_trigger(job)}", classes="work-meta-item"),
            Label(
                f"下次: {format_short_date(job.get('next_run_time'))}",
                classes="work-meta-item upcoming"
                if job.get("next_run_time")
                else "work-meta-item",
            ),
        ]

        action_children: List[Widget] = [
            Static("", classes="header-spacer"),
            Button(
                "▶ 立即执行",
                id=f"job-exec-{safe_id}",
                classes="work-action-btn",
            ),
        ]
        if status == "active":
            action_children.append(
                Button("⏸ 暂停", id=f"job-pause-{safe_id}", classes="work-action-btn")
            )
        elif status == "paused":
            action_children.append(
                Button("⏵ 恢复", id=f"job-resume-{safe_id}", classes="work-action-btn")
            )
        action_children.append(
            Button("🗑 删除", id=f"job-del-{safe_id}", classes="work-action-btn danger")
        )

        return Vertical(
            Horizontal(*header_children, classes="work-card-header"),
            Horizontal(*meta_children, classes="work-meta-row"),
            Label(content_preview(job.get("content")), classes="work-card-desc"),
            Horizontal(*action_children, classes="work-card-footer"),
            classes="work-card",
            id=f"job-card-{safe_id}",
        )

    # ------------------------------------------------------------------
    # 顶部计数 / 会话筛选标签
    # ------------------------------------------------------------------

    def _sync_job_chrome(self) -> None:
        """同步「共 N 个任务」与「会话: xxx ✕」。"""
        try:
            self.query_one("#job-count", Label).update(f"共 {self._store.total} 个任务")
        except Exception:
            pass

        session_filter = self._store.session_filter
        try:
            tag = self.query_one("#job-session-tag", Label)
            clear_btn = self.query_one("#btn-clear-session", Button)
        except Exception:
            return
        if session_filter:
            tag.update(f"会话: {session_filter[:8]}...")
            tag.display = True
            clear_btn.display = True
        else:
            tag.update("")
            tag.display = False
            clear_btn.display = False

    def _job_id_from_click(self, widget: Optional[Widget]) -> Optional[str]:
        """沿父链找到任务卡，返回真实 job_id。"""
        current = widget
        while current is not None:
            widget_id = getattr(current, "id", None)
            if widget_id and widget_id.startswith(self.CARD_ID_PREFIX):
                return self._card_ids.get(widget_id[len(self.CARD_ID_PREFIX) :])
            current = current.parent
        return None
