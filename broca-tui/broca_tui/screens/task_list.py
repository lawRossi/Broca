"""任务管理屏（列表）。

对齐 Web 共享版 ``packages/features/src/screens/TaskListScreen.vue``：

- 页头：图标 + 标题 + 「共 N 个任务」+「＋ 新建任务」+「↻ 刷新」+「← 返回」；
- 筛选条：搜索（回车生效）/ 状态 / 优先级 / 分配对象（回车生效），会话筛选以
  「会话: xxxxxxxx...」标签呈现并可一键清除；
- 卡片：状态点、名称、状态标签、优先级标签、紧急标记、描述预览、
  分配人 · 依赖数 · 子任务标记、相对时间、切换状态 / 编辑 / 删除；
- 底部：分页条（上一页 / 第 x/y 页 / 下一页）。

详情页是本屏之上 push 的**整屏**（不是抽屉，也不是浮层），返回用 ``Esc`` / 「← 返回」。
"""

from __future__ import annotations

from typing import Any, Dict, Optional

from textual import events
from textual.app import ComposeResult
from textual.containers import Horizontal, ScrollableContainer, Vertical
from textual.screen import Screen
from textual.widgets import Button, Input, Label, Select, Static

from broca_tui.core.task_job_meta import (
    TASK_PRIORITY_ORDER,
    TASK_STATUS_ORDER,
    next_task_status,
    task_priority_meta,
    task_status_meta,
)
from broca_tui.screens.crew_execution_dialogs import ConfirmDialog
from broca_tui.screens.task_dialogs import CreateTaskDialog
from broca_tui.screens.task_list_render import TaskListRenderMixin
from broca_tui.stores.task_store import TaskStore
from broca_tui.widgets.common.pagination import PaginationBar
from broca_tui.widgets.common.select_utils import select_value_or_none

STATUS_OPTIONS = [("全部状态", "")] + [
    (task_status_meta(status)[0], status) for status in TASK_STATUS_ORDER
]
PRIORITY_OPTIONS = [("全部优先级", "")] + [
    (task_priority_meta(priority)[0], priority) for priority in TASK_PRIORITY_ORDER
]


class TaskListScreen(TaskListRenderMixin, Screen):
    """任务列表屏（``session_id`` 非空时按该会话收窄，对齐 Web 的 ``?session_id=``）。"""

    BINDINGS = [
        ("escape", "back", "返回"),
        ("ctrl+n", "create_task", "新建任务"),
        ("ctrl+r", "refresh", "刷新"),
    ]

    def __init__(
        self,
        session_id: str = "",
        parent_id: str = "",
        store: Optional[TaskStore] = None,
        **kwargs,
    ):
        """Initialize task list screen.

        Args:
            session_id: 可选的会话筛选（信息栏「Agent Task」入口会带上）。
            parent_id: 可选的父任务筛选（详情页「子任务」入口会带上）。
            store: 测试注入用；缺省新建一个 ``TaskStore``。
        """
        super().__init__(**kwargs)
        self._session_id = session_id
        self._parent_id = parent_id
        self._store = store or TaskStore()
        #: 清洗后的 id → 真实 task_id（Textual 的 widget id 只允许 [A-Za-z0-9_-]）
        self._card_ids: Dict[str, str] = {}
        self._first_mount_done = False
        self._render_pending = False

    # ------------------------------------------------------------------
    # 布局
    # ------------------------------------------------------------------

    def compose(self) -> ComposeResult:
        with Vertical(classes="work-screen"):
            with Horizontal(classes="work-header"):
                yield Label("📋 任务管理", classes="work-title")
                yield Label("共 0 个任务", id="task-count", classes="work-count")
                yield Static("", classes="header-spacer")
                yield Button(
                    "＋ 新建任务", id="btn-create-task", classes="work-btn primary"
                )
                yield Button("↻ 刷新", id="btn-refresh-tasks", classes="work-btn")
                yield Button("← 返回", id="btn-back", classes="nav-button")

            with Horizontal(classes="work-filter-bar"):
                yield Input(
                    placeholder="搜索任务名称、ID或描述（回车）",
                    id="task-search",
                    classes="work-search",
                )
                yield Select(
                    STATUS_OPTIONS,
                    value="",
                    allow_blank=False,
                    id="task-status-filter",
                    classes="work-select",
                )
                yield Select(
                    PRIORITY_OPTIONS,
                    value="",
                    allow_blank=False,
                    id="task-priority-filter",
                    classes="work-select",
                )
                yield Input(
                    placeholder="分配对象（回车）",
                    id="task-assignee",
                    classes="work-assignee",
                )
                yield Label("", id="task-session-tag", classes="work-session-tag")
                yield Button(
                    "✕ 清除会话筛选",
                    id="btn-clear-session",
                    classes="work-btn",
                )

            with ScrollableContainer(id="task-list", classes="work-list"):
                yield Static("加载任务中...", classes="work-loading")

            yield PaginationBar(id="task-pagination", classes="work-pagination")

    # ------------------------------------------------------------------
    # 生命周期
    # ------------------------------------------------------------------

    def on_mount(self) -> None:
        """绑定 store 回调、应用进屏筛选并拉第一页。"""
        self._store.on_change(self._schedule_render)
        self._store.on_error(self._schedule_error)
        if self._session_id:
            self._store.session_filter = self._session_id
        if self._parent_id:
            self._store.parent_filter = self._parent_id
        self._sync_task_chrome()
        self._first_mount_done = True
        self.run_worker(self._store.load_tasks())

    def on_screen_resume(self) -> None:
        """从详情页返回时刷新列表（详情里的编辑 / 删除要能在列表上看到）。"""
        if self._first_mount_done:
            self.run_worker(self._store.refresh())

    def on_unmount(self) -> None:
        """离开列表屏时关掉 HTTP 会话（避免 Unclosed client session 告警）。"""
        self.call_later(self._close_store)

    async def _close_store(self) -> None:
        try:
            await self._store.close()
        except Exception:
            pass

    def _schedule_render(self) -> None:
        """store 变化 → 合并成**一次**渲染 worker。

        store 在一次请求里会通知两次（loading 起 / 落），直接用定时器逐次渲染会
        出现「clear 还没落地就 mount」→ ``DuplicateIds``；所以渲染是一个
        ``exclusive`` worker：清空要 ``await``，并发的第二次请求直接作废。
        """
        if self._render_pending:
            return
        self._render_pending = True
        self.run_worker(self._render_all(), group="task-render", exclusive=True)

    def _schedule_error(self, message: str) -> None:
        self.set_timer(0.01, lambda: self.notify(message, severity="error", timeout=5, markup=False))

    async def _render_all(self) -> None:
        """列表 + 顶部计数 + 会话标签 + 分页条一次性同步。"""
        try:
            await self._render_task_list()
            self._sync_task_chrome()
            try:
                self.query_one("#task-pagination", PaginationBar).refresh_state(
                    self._store.page, self._store.total, self._store.page_size
                )
            except Exception:
                pass
        finally:
            self._render_pending = False

    # ------------------------------------------------------------------
    # 交互
    # ------------------------------------------------------------------

    def on_button_pressed(self, event: Button.Pressed) -> None:
        button_id = event.button.id or ""
        if button_id == "btn-back":
            self.action_back()
        elif button_id == "btn-refresh-tasks":
            self.run_worker(self._refresh())
        elif button_id == "btn-create-task":
            self.run_worker(self.action_create_task())
        elif button_id == "btn-clear-session":
            self._store.set_session_filter("")
            self.run_worker(self._store.load_tasks())
        elif button_id.startswith("task-open-") or button_id.startswith("task-edit-"):
            task_id = self._card_ids.get(self._tail(button_id))
            if task_id:
                self._open_detail(task_id, edit=button_id.startswith("task-edit-"))
        elif button_id.startswith("task-cycle-"):
            task_id = self._card_ids.get(self._tail(button_id))
            if task_id:
                self.run_worker(self._cycle_status(task_id))
        elif button_id.startswith("task-del-"):
            task_id = self._card_ids.get(self._tail(button_id))
            if task_id:
                self.run_worker(self._confirm_delete(task_id))

    @staticmethod
    def _tail(button_id: str) -> str:
        """取按钮 id 里清洗后的任务标识（``task-open-<safe>`` → ``<safe>``）。"""
        for prefix in ("task-open-", "task-edit-", "task-cycle-", "task-del-"):
            if button_id.startswith(prefix):
                return button_id[len(prefix) :]
        return ""

    def on_click(self, event: events.Click) -> None:
        """点卡片任意空白处 = 打开详情（按钮 / 输入控件自己处理点击）。"""
        widget = event.widget
        if widget is None or isinstance(widget, (Button, Input, Select)):
            return
        task_id = self._task_id_from_click(widget)
        if task_id:
            self._open_detail(task_id)

    def on_input_submitted(self, event: Input.Submitted) -> None:
        input_id = event.input.id or ""
        if input_id == "task-search":
            self._store.set_keyword(event.value)
            self.run_worker(self._store.load_tasks())
        elif input_id == "task-assignee":
            self._store.set_assignee_filter(event.value)
            self.run_worker(self._store.load_tasks())

    def on_select_changed(self, event: Select.Changed) -> None:
        if event.select.id == "task-status-filter":
            self._store.set_status_filter(select_value_or_none(event.value) or "")
            self.run_worker(self._store.load_tasks())
        elif event.select.id == "task-priority-filter":
            self._store.set_priority_filter(select_value_or_none(event.value) or "")
            self.run_worker(self._store.load_tasks())

    def on_pagination_page_changed(self, event: PaginationBar.PageChanged) -> None:
        self._store.set_page(event.page)
        self.run_worker(self._store.load_tasks())

    # ------------------------------------------------------------------
    # 动作
    # ------------------------------------------------------------------

    async def _refresh(self) -> None:
        await self._store.refresh()
        self.notify("任务列表已刷新", severity="information", timeout=2, markup=False)

    async def action_create_task(self) -> None:
        """新建任务：弹窗收「名称 + 描述」→ 建完回到第 1 页。"""
        dialog = CreateTaskDialog()
        result = await self.app.push_screen_wait(dialog)
        if not (result and result.get("action") == "create"):
            return
        created = await self._store.create_task(
            str(result.get("name") or ""), str(result.get("description") or "")
        )
        if created:
            self.notify("任务创建成功", severity="information", timeout=2, markup=False)

    async def _cycle_status(self, task_id: str) -> None:
        """列表卡片上的「切换状态」：按 pending → in_progress → blocked → completed 循环。"""
        task: Dict[str, Any] = self._store.get_task(task_id) or {}
        new_status = next_task_status(task.get("status"))
        if await self._store.update_task(task_id, status=new_status):
            self.notify(
                f"状态已更新为「{task_status_meta(new_status)[0]}」",
                severity="information",
                timeout=2,
                markup=False,
            )

    async def _confirm_delete(self, task_id: str) -> None:
        task = self._store.get_task(task_id) or {}
        name = task.get("name") or task_id
        dialog = ConfirmDialog("确认删除", f"确定要删除任务「{name}」吗？此操作不可恢复。")
        result = await self.app.push_screen_wait(dialog)
        if not (result and result.get("confirmed")):
            return
        if await self._store.delete_task(task_id):
            self.notify("任务已删除", severity="information", timeout=2, markup=False)

    def _open_detail(self, task_id: str, edit: bool = False) -> None:
        """打开整屏详情（不是抽屉）：详情页 push 在列表之上，返回即回到本屏。"""
        from broca_tui.screens.task_detail import TaskDetailScreen

        self.app.push_screen(TaskDetailScreen(task_id=task_id, start_editing=edit))

    def action_back(self) -> None:
        """``Esc`` / 「← 返回」：回到上一屏。"""
        self.app.pop_screen()
