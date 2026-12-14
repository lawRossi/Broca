"""任务列表的卡片与筛选条渲染（从 ``screens/task_list.py`` 抽出）。

只读 store 数据、不改状态：卡片结构、按钮 id、筛选条文案与 Web
``TaskListScreen.vue`` 的卡片逐项对齐（状态点 / 名称 / 状态标签 / 优先级标签 /
紧急标记 / 描述预览 / 分配人 · 依赖 · 子任务 / 相对时间 / 操作按钮）。
"""

from __future__ import annotations

from typing import Any, Dict, Optional

from textual.containers import Horizontal, ScrollableContainer, Vertical
from textual.widget import Widget
from textual.widgets import Button, Label, Static

from broca_tui.core.task_job_meta import (
    description_preview,
    format_relative_date,
    next_task_status,
    task_priority_meta,
    task_status_meta,
)
from broca_tui.widgets.common.ids import sanitize_id


class TaskListRenderMixin:
    """任务列表屏的渲染（列表卡片 / 空态 / 计数 / 会话筛选标签）。"""

    #: 会被渲染成「可点击卡片」的 widget id 前缀
    CARD_ID_PREFIX = "task-card-"

    # ------------------------------------------------------------------
    # 列表
    # ------------------------------------------------------------------

    async def _render_task_list(self) -> None:
        """按 store 当前状态重建整张列表（Textual 的 mount 是追加，所以先清空）。"""
        try:
            container = self.query_one("#task-list", ScrollableContainer)
        except Exception:
            return

        await container.remove_children()
        tasks = self._store.tasks

        if self._store.loading and not tasks:
            container.mount(Static("加载任务中...", classes="work-loading"))
            container.refresh()
            return

        if not tasks:
            container.mount(
                Static(
                    "暂无任务\n通过 Agent 的 task 工具创建任务，或点击右上角「＋ 新建任务」",
                    classes="work-empty",
                )
            )
            container.refresh()
            return

        for task in tasks:
            container.mount(self._build_task_card(task))
        container.refresh()

    def _build_task_card(self, task: Dict[str, Any]) -> Vertical:
        """拼一张任务卡（构造时就带上子 widget，避免 mount 顺序问题）。"""
        task_id = str(task.get("task_id") or "")
        safe_id = sanitize_id(task_id)
        self._card_ids[safe_id] = task_id

        status_label, status_tone = task_status_meta(task.get("status"))
        priority_label, priority_tone = task_priority_meta(task.get("priority"))

        header_children: list[Widget] = [
            Label("●", classes=f"work-dot {status_tone}"),
            Button(
                str(task.get("name") or "(未命名任务)"),
                id=f"task-open-{safe_id}",
                classes="work-card-name",
            ),
            Label(status_label, classes=f"work-badge {status_tone}"),
            Label(priority_label, classes=f"work-badge priority-{priority_tone}"),
        ]
        if task.get("priority") == "high":
            header_children.append(Label("⚠ 紧急", classes="work-urgent"))
        header_children.append(Static("", classes="header-spacer"))

        card_children: list[Widget] = [
            Horizontal(*header_children, classes="work-card-header")
        ]

        description = description_preview(task.get("description"))
        if description:
            card_children.append(Label(description, classes="work-card-desc"))

        info_children: list[Widget] = []
        if task.get("assignee"):
            info_children.append(Label(f"👤 {task['assignee']}", classes="work-meta-item"))
        dependencies = task.get("dependencies") or []
        if dependencies:
            info_children.append(
                Label(f"🔗 {len(dependencies)} 个依赖", classes="work-meta-item")
            )
        if task.get("parent_id"):
            info_children.append(Label("↳ 子任务", classes="work-meta-item"))
        info_children.append(Static("", classes="header-spacer"))
        info_children.append(
            Label(
                format_relative_date(task.get("updated_at") or task.get("created_at")),
                classes="work-card-time",
            )
        )
        info_children.append(
            Button(
                "切换状态",
                id=f"task-cycle-{safe_id}",
                classes="work-action-btn",
                tooltip=f"当前：{status_label} → 下一个：{task_status_meta(next_task_status(task.get('status')))[0]}",
            )
        )
        info_children.append(
            Button("编辑", id=f"task-edit-{safe_id}", classes="work-action-btn")
        )
        info_children.append(
            Button("删除", id=f"task-del-{safe_id}", classes="work-action-btn danger")
        )
        card_children.append(Horizontal(*info_children, classes="work-card-footer"))

        return Vertical(*card_children, classes="work-card", id=f"task-card-{safe_id}")

    # ------------------------------------------------------------------
    # 顶部计数 / 会话筛选标签
    # ------------------------------------------------------------------

    def _sync_task_chrome(self) -> None:
        """同步顶部「共 N 个任务」与「会话: xxx ✕」这两处会随筛选变化的信息。"""
        try:
            self.query_one("#task-count", Label).update(f"共 {self._store.total} 个任务")
        except Exception:
            pass

        session_filter = self._store.session_filter
        try:
            tag = self.query_one("#task-session-tag", Label)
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

    # ------------------------------------------------------------------
    # 反查：从被点击的 widget 找到对应的任务 id
    # ------------------------------------------------------------------

    def _task_id_from_click(self, widget: Optional[Widget]) -> Optional[str]:
        """沿父链找到任务卡，返回真实 task_id（卡片 id 里的部分是清洗过的）。"""
        current = widget
        while current is not None:
            widget_id = getattr(current, "id", None)
            if widget_id and widget_id.startswith(self.CARD_ID_PREFIX):
                return self._card_ids.get(widget_id[len(self.CARD_ID_PREFIX) :])
            current = current.parent
        return None
