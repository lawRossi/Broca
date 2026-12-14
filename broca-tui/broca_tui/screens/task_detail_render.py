"""任务详情页的渲染（从 ``screens/task_detail.py`` 抽出）。

对齐 Web ``TaskDetailScreen.vue`` 的区块顺序（抽屉换成了整屏，内容一字不改）：

1. 基本信息卡（名称 / 状态 / 优先级 / 分配对象 / 创建·更新时间 / 会话 / 父任务 / 描述）
2. 操作行（编辑 / 删除 / 刷新）
3. 详细描述 → 验收标准 → 关联文件 → 关联链接 → 上下文笔记 → 任务报告 → 依赖任务
4. 子任务（默认 5 条 + 「查看全部」）
5. 评论（默认 5 条 + 「查看全部」+ 发表评论）

只读 store、不改状态；屏幕层负责把按钮点击翻译成 store 调用。
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from textual.containers import Horizontal, Vertical
from textual.widget import Widget
from textual.widgets import Button, Input, Label, Select, Static, TextArea

from broca_tui.core.task_job_meta import (
    TASK_PRIORITY_ORDER,
    TASK_STATUS_ORDER,
    format_long_date,
    task_priority_meta,
    task_status_meta,
)
from broca_tui.widgets.common.ids import sanitize_id

STATUS_OPTIONS = [(task_status_meta(status)[0], status) for status in TASK_STATUS_ORDER]
PRIORITY_OPTIONS = [
    (task_priority_meta(priority)[0], priority) for priority in TASK_PRIORITY_ORDER
]


class TaskDetailRenderMixin:
    """任务详情页的区块渲染。"""

    #: 子任务 / 评论默认各显示 5 条（与 Web 的 ``slice(0, 5)`` 一致）。
    SHOW_ALL_LIMIT = 5

    # ------------------------------------------------------------------
    # 入口
    # ------------------------------------------------------------------

    async def _render_detail(self) -> None:
        """按 store 当前状态重建详情主体。"""
        try:
            body = self.query_one("#task-detail-body", Vertical)
        except Exception:
            return

        await body.remove_children()
        task = self._store.detail_task

        if self._store.detail_loading and not task:
            body.mount(Static("加载中...", classes="work-loading"))
            body.refresh()
            return
        if not task:
            body.mount(
                Static("任务不存在或已被删除", classes="work-empty")
            )
            body.refresh()
            return

        widgets: List[Widget] = []
        if self._editing:
            widgets.append(self._build_edit_panel(task))
        else:
            widgets.append(self._build_info_panel(task))

        widgets.append(self._build_actions_row(task))
        widgets.extend(self._build_content_sections(task))
        widgets.extend(self._build_children_section())
        widgets.extend(self._build_comment_sections())

        body.mount(*widgets)
        body.refresh()

    # ------------------------------------------------------------------
    # 基本信息 / 编辑表单
    # ------------------------------------------------------------------

    def _build_info_panel(self, task: Dict[str, Any]) -> Vertical:
        """基本信息卡：名称 + 状态/优先级/分配对象 + 时间等元数据 + 描述。"""
        status_label, status_tone = task_status_meta(task.get("status"))
        priority_label, priority_tone = task_priority_meta(task.get("priority"))

        children: List[Widget] = [
            Horizontal(
                Label(
                    str(task.get("name") or "(未命名任务)"),
                    classes="work-detail-name",
                ),
                Label(status_label, classes=f"work-badge {status_tone}"),
                Label(priority_label, classes=f"work-badge priority-{priority_tone}"),
                Static("", classes="header-spacer"),
                classes="work-detail-head",
            ),
            Horizontal(
                Label("状态:", classes="work-field-label"),
                Select(
                    STATUS_OPTIONS,
                    value=task.get("status") or "pending",
                    allow_blank=False,
                    id="task-detail-status",
                    classes="work-select",
                ),
                Label("优先级:", classes="work-field-label"),
                Select(
                    PRIORITY_OPTIONS,
                    value=task.get("priority") or "medium",
                    allow_blank=False,
                    id="task-detail-priority",
                    classes="work-select",
                ),
                classes="work-detail-controls",
            ),
            Horizontal(
                Label("分配对象:", classes="work-field-label"),
                Input(
                    value=str(task.get("assignee") or ""),
                    placeholder="未分配（回车保存）",
                    id="task-detail-assignee",
                    classes="work-assignee",
                ),
                Static("", classes="header-spacer"),
                classes="work-detail-controls",
            ),
            Horizontal(
                Label(f"创建时间: {format_long_date(task.get('created_at'))}", classes="work-meta-item"),
                Label(f"更新时间: {format_long_date(task.get('updated_at'))}", classes="work-meta-item"),
                classes="work-meta-row",
            ),
        ]

        extra_meta: List[Widget] = []
        if task.get("session_id"):
            extra_meta.append(Label(f"会话: {task['session_id']}", classes="work-meta-item"))
        if task.get("parent_id"):
            extra_meta.append(Label(f"父任务: {task['parent_id']}", classes="work-meta-item"))
        if extra_meta:
            children.append(Horizontal(*extra_meta, classes="work-meta-row"))

        if task.get("description"):
            children.append(
                Label(f"描述: {task['description']}", classes="work-detail-desc")
            )

        return Vertical(*children, classes="work-panel")

    def _build_edit_panel(self, task: Dict[str, Any]) -> Vertical:
        """就地编辑表单（名称 / 描述 / 详细描述），保存或取消后回到只读态。"""
        return Vertical(
            Label("编辑任务", classes="work-panel-title"),
            Label("名称:", classes="work-field-label"),
            Input(
                value=str(task.get("name") or ""),
                id="task-edit-name",
                classes="dialog-input",
            ),
            Label("描述:", classes="work-field-label"),
            Input(
                value=str(task.get("description") or ""),
                id="task-edit-description",
                classes="dialog-input",
            ),
            Label("详细描述:", classes="work-field-label"),
            TextArea(
                text=str(task.get("details") or ""),
                id="task-edit-details",
                classes="work-edit-textarea",
            ),
            Horizontal(
                Button("保存", id="btn-save-edit", classes="work-btn primary"),
                Button("取消", id="btn-cancel-edit", classes="work-btn"),
                classes="work-detail-actions",
            ),
            classes="work-panel",
        )

    # ------------------------------------------------------------------
    # 操作行
    # ------------------------------------------------------------------

    def _build_actions_row(self, task: Dict[str, Any]) -> Horizontal:
        """编辑 / 删除 / 刷新 —— 放在信息卡下方（Web 是同一位置的按钮组）。"""
        return Horizontal(
            Button("✏️ 编辑", id="btn-edit-task", classes="work-btn"),
            Button("🗑 删除任务", id="btn-delete-task", classes="work-btn danger"),
            Button("↻ 刷新", id="btn-refresh-detail", classes="work-btn"),
            Static("", classes="header-spacer"),
            classes="work-detail-actions",
        )

    # ------------------------------------------------------------------
    # 内容区块
    # ------------------------------------------------------------------

    def _build_content_sections(self, task: Dict[str, Any]) -> List[Widget]:
        """详细描述 / 验收标准 / 关联文件 / 链接 / 笔记 / 报告 / 依赖。"""
        sections: List[Widget] = []

        if task.get("details"):
            sections.append(
                self._section(
                    "详细描述",
                    Static(str(task["details"]), classes="work-text-block"),
                    section_id="task-detail-details",
                )
            )

        criteria = task.get("acceptance_criteria") or []
        if criteria:
            sections.append(
                self._section(
                    "验收标准",
                    *[Label(f"✔ {item}", classes="work-criteria-item") for item in criteria],
                )
            )

        files = task.get("context_files") or []
        if files:
            sections.append(
                self._section(
                    "关联文件",
                    *[Label(f"📎 {item}", classes="work-link-item") for item in files],
                )
            )

        links = task.get("context_links") or []
        if links:
            sections.append(
                self._section(
                    "关联链接",
                    *[Label(f"🔗 {item}", classes="work-link-item") for item in links],
                )
            )

        if task.get("context_notes"):
            sections.append(
                self._section(
                    "上下文笔记",
                    Static(str(task["context_notes"]), classes="work-text-block"),
                )
            )

        if task.get("report"):
            sections.append(
                self._section(
                    "任务报告",
                    Static(str(task["report"]), classes="work-text-block"),
                )
            )

        dependencies = task.get("dependencies") or []
        if dependencies:
            sections.append(
                self._section(
                    "依赖任务",
                    *[Label(f"• {item}", classes="work-meta-item") for item in dependencies],
                )
            )

        return sections

    def _build_children_section(self) -> List[Widget]:
        """子任务区块（默认 5 条，超出时可展开）。"""
        children = self._store.children
        if not children:
            return []

        shown = children if self._show_all_children else children[: self.SHOW_ALL_LIMIT]
        rows: List[Widget] = []
        for child in shown:
            child_id = str(child.get("task_id") or "")
            status_label, status_tone = task_status_meta(child.get("status"))
            priority_label, priority_tone = task_priority_meta(child.get("priority"))
            rows.append(
                Horizontal(
                    Button(
                        str(child.get("name") or "(未命名子任务)"),
                        id=f"task-open-child-{sanitize_id(child_id)}",
                        classes="work-card-name",
                    ),
                    Label(status_label, classes=f"work-badge {status_tone}"),
                    Label(priority_label, classes=f"work-badge priority-{priority_tone}"),
                    Static("", classes="header-spacer"),
                    classes="work-child-row",
                )
            )

        header = self._section_header(
            f"子任务 ({len(children)})",
            "btn-show-all-children" if len(children) > self.SHOW_ALL_LIMIT else "",
            "查看全部" if not self._show_all_children else "",
        )
        section = Vertical(*([header] + rows), classes="work-panel", id="task-children")
        return [section]

    def _build_comment_sections(self) -> List[Widget]:
        """评论区；评论与「发表评论」表单同处一个面板。"""
        comments = self._store.comments
        shown = comments if self._show_all_comments else comments[: self.SHOW_ALL_LIMIT]

        widgets: List[Widget] = [
            self._section_header(
                f"评论 ({len(comments)})",
                "btn-show-all-comments" if len(comments) > self.SHOW_ALL_LIMIT else "",
                "查看全部" if not self._show_all_comments else "",
            )
        ]

        if shown:
            for comment in shown:
                widgets.append(
                    Vertical(
                        Label(
                            f"{comment.get('author') or '匿名'} · {format_long_date(comment.get('created_at'))}",
                            classes="work-comment-head",
                        ),
                        Label(str(comment.get("content") or ""), classes="work-comment-body"),
                        classes="work-comment",
                    )
                )
        else:
            widgets.append(Label("暂无评论", classes="work-empty-inline"))

        widgets.append(
            Horizontal(
                Input(
                    placeholder="添加评论（回车发表）",
                    id="task-comment-input",
                    classes="work-comment-input",
                ),
                Button("发表评论", id="btn-add-comment", classes="work-btn primary"),
                classes="work-comment-form",
            )
        )
        return [Vertical(*widgets, classes="work-panel", id="task-comments")]

    # ------------------------------------------------------------------
    # 小工具
    # ------------------------------------------------------------------

    def _section(
        self, title: str, *children: Widget, section_id: Optional[str] = None
    ) -> Vertical:
        """带标题的只读区块。"""
        return Vertical(
            Label(title, classes="work-panel-title"),
            *children,
            classes="work-panel",
            id=section_id,
        )

    def _section_header(self, title: str, button_id: str, button_label: str) -> Horizontal:
        """区块标题 + 可选的「查看全部」按钮。"""
        children: List[Widget] = [Label(title, classes="work-panel-title")]
        if button_id and button_label:
            children.append(Static("", classes="header-spacer"))
            children.append(Button(button_label, id=button_id, classes="work-btn"))
        return Horizontal(*children, classes="work-section-head")
