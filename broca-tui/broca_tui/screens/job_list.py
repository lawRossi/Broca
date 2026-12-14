"""定时任务管理屏（列表）。

对齐 Web 共享版 ``packages/features/src/screens/JobListScreen.vue``：

- 页头：图标 + 「定时任务管理」+ 「共 N 个任务」+「↻ 刷新」+「← 返回」；
- 筛选条：搜索（回车生效）/ 状态 / 类型 / 会话筛选标签（可清除）；
- 卡片：类型图标、名称、状态标签、类型文案、创建时间、触发规则、下次执行、
  内容预览、操作按钮（立即执行 / 暂停或恢复 / 删除）；
- 底部：分页条。

详情页是本屏之上 push 的**整屏**（不是抽屉）。页面上没有「新建」入口——定时任务
只由 Agent 的 cron 工具创建，Web 端也是如此（页头只有刷新）。
"""

from __future__ import annotations

from typing import Any, Dict, Optional

from textual import events
from textual.app import ComposeResult
from textual.containers import Horizontal, ScrollableContainer, Vertical
from textual.screen import Screen
from textual.widgets import Button, Input, Label, Select, Static

from broca_tui.core.task_job_meta import (
    JOB_STATUS_ORDER,
    JOB_TYPE_ORDER,
    job_status_meta,
    job_type_meta,
)
from broca_tui.screens.crew_execution_dialogs import ConfirmDialog
from broca_tui.screens.job_list_render import JobListRenderMixin
from broca_tui.stores.job_store import JobStore
from broca_tui.widgets.common.pagination import PaginationBar
from broca_tui.widgets.common.select_utils import select_value_or_none

STATUS_OPTIONS = [("全部状态", "")] + [
    (job_status_meta(status)[0], status) for status in JOB_STATUS_ORDER
]
TYPE_OPTIONS = [("全部类型", "")] + [
    (job_type_meta(job_type)[1], job_type) for job_type in JOB_TYPE_ORDER
]


class JobListScreen(JobListRenderMixin, Screen):
    """定时任务列表屏（``session_id`` 非空时按会话收窄）。"""

    BINDINGS = [
        ("escape", "back", "返回"),
        ("ctrl+r", "refresh", "刷新"),
    ]

    def __init__(
        self,
        session_id: str = "",
        store: Optional[JobStore] = None,
        **kwargs,
    ):
        """Initialize job list screen.

        Args:
            session_id: 可选的会话筛选（信息栏「后台Job」入口会带上）。
            store: 测试注入用；缺省新建一个 ``JobStore``。
        """
        super().__init__(**kwargs)
        self._session_id = session_id
        self._store = store or JobStore()
        self._card_ids: Dict[str, str] = {}
        self._first_mount_done = False
        self._render_pending = False

    # ------------------------------------------------------------------
    # 布局
    # ------------------------------------------------------------------

    def compose(self) -> ComposeResult:
        with Vertical(classes="work-screen"):
            with Horizontal(classes="work-header"):
                yield Label("⏰ 定时任务管理", classes="work-title")
                yield Label("共 0 个任务", id="job-count", classes="work-count")
                yield Static("", classes="header-spacer")
                yield Button("↻ 刷新", id="btn-refresh-jobs", classes="work-btn")
                yield Button("← 返回", id="btn-back", classes="nav-button")

            with Horizontal(classes="work-filter-bar"):
                yield Input(
                    placeholder="搜索任务名称、ID或内容（回车）",
                    id="job-search",
                    classes="work-search",
                )
                yield Select(
                    STATUS_OPTIONS,
                    value="",
                    allow_blank=False,
                    id="job-status-filter",
                    classes="work-select",
                )
                yield Select(
                    TYPE_OPTIONS,
                    value="",
                    allow_blank=False,
                    id="job-type-filter",
                    classes="work-select",
                )
                yield Label("", id="job-session-tag", classes="work-session-tag")
                yield Button(
                    "✕ 清除会话筛选", id="btn-clear-session", classes="work-btn"
                )

            with ScrollableContainer(id="job-list", classes="work-list"):
                yield Static("加载中...", classes="work-loading")

            yield PaginationBar(id="job-pagination", classes="work-pagination")

    # ------------------------------------------------------------------
    # 生命周期
    # ------------------------------------------------------------------

    def on_mount(self) -> None:
        self._store.on_change(self._schedule_render)
        self._store.on_error(self._schedule_error)
        if self._session_id:
            self._store.session_filter = self._session_id
        self._first_mount_done = True
        self._sync_job_chrome()
        self.run_worker(self._store.load_jobs())

    def on_screen_resume(self) -> None:
        """从详情页返回时刷新列表（详情里的暂停 / 删除要能在列表看到）。"""
        if self._first_mount_done:
            self.run_worker(self._store.refresh())

    def on_unmount(self) -> None:
        self.call_later(self._close_store)

    async def _close_store(self) -> None:
        try:
            await self._store.close()
        except Exception:
            pass

    def _schedule_render(self) -> None:
        """store 变化 → 合并成一次 exclusive 渲染 worker（清空要 ``await``）。"""
        if self._render_pending:
            return
        self._render_pending = True
        self.run_worker(self._render_all(), group="job-render", exclusive=True)

    def _schedule_error(self, message: str) -> None:
        self.set_timer(
            0.01, lambda: self.notify(message, severity="error", timeout=5, markup=False)
        )

    async def _render_all(self) -> None:
        try:
            await self._render_job_list()
            self._sync_job_chrome()
            try:
                self.query_one("#job-pagination", PaginationBar).refresh_state(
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
        elif button_id == "btn-refresh-jobs":
            self.run_worker(self._refresh())
        elif button_id == "btn-clear-session":
            self._store.set_session_filter("")
            self.run_worker(self._store.load_jobs())
        elif button_id.startswith("job-open-"):
            job_id = self._card_ids.get(self._tail(button_id))
            if job_id:
                self._open_detail(job_id)
        elif button_id.startswith("job-exec-"):
            job_id = self._card_ids.get(self._tail(button_id))
            if job_id:
                self.run_worker(self._execute(job_id))
        elif button_id.startswith("job-pause-"):
            job_id = self._card_ids.get(self._tail(button_id))
            if job_id:
                self.run_worker(self._pause(job_id))
        elif button_id.startswith("job-resume-"):
            job_id = self._card_ids.get(self._tail(button_id))
            if job_id:
                self.run_worker(self._resume(job_id))
        elif button_id.startswith("job-del-"):
            job_id = self._card_ids.get(self._tail(button_id))
            if job_id:
                self.run_worker(self._confirm_delete(job_id))

    @staticmethod
    def _tail(button_id: str) -> str:
        """``job-open-<safe>`` → ``<safe>``。"""
        for prefix in ("job-open-", "job-exec-", "job-pause-", "job-resume-", "job-del-"):
            if button_id.startswith(prefix):
                return button_id[len(prefix) :]
        return ""

    def on_click(self, event: events.Click) -> None:
        """点卡片空白处 = 打开详情。"""
        widget = event.widget
        if widget is None or isinstance(widget, (Button, Input, Select)):
            return
        job_id = self._job_id_from_click(widget)
        if job_id:
            self._open_detail(job_id)

    def on_input_submitted(self, event: Input.Submitted) -> None:
        if event.input.id == "job-search":
            self._store.set_keyword(event.value)
            self.run_worker(self._store.load_jobs())

    def on_select_changed(self, event: Select.Changed) -> None:
        if event.select.id == "job-status-filter":
            self._store.set_status_filter(select_value_or_none(event.value) or "")
            self.run_worker(self._store.load_jobs())
        elif event.select.id == "job-type-filter":
            self._store.set_job_type_filter(select_value_or_none(event.value) or "")
            self.run_worker(self._store.load_jobs())

    def on_pagination_page_changed(self, event: PaginationBar.PageChanged) -> None:
        self._store.set_page(event.page)
        self.run_worker(self._store.load_jobs())

    # ------------------------------------------------------------------
    # 动作
    # ------------------------------------------------------------------

    async def _refresh(self) -> None:
        await self._store.refresh()
        self.notify("定时任务列表已刷新", severity="information", timeout=2, markup=False)

    async def _execute(self, job_id: str) -> None:
        if await self._store.execute_job(job_id):
            self.notify("任务已触发执行", severity="information", timeout=2, markup=False)

    async def _pause(self, job_id: str) -> None:
        if await self._store.pause_job(job_id):
            self.notify("任务已暂停", severity="information", timeout=2, markup=False)

    async def _resume(self, job_id: str) -> None:
        if await self._store.resume_job(job_id):
            self.notify("任务已恢复", severity="information", timeout=2, markup=False)

    async def _confirm_delete(self, job_id: str) -> None:
        job: Dict[str, Any] = self._store.get_job(job_id) or {}
        name = job.get("name") or job_id
        dialog = ConfirmDialog(
            "确认删除", f"确定要删除定时任务「{name}」吗？此操作不可恢复。"
        )
        result = await self.app.push_screen_wait(dialog)
        if not (result and result.get("confirmed")):
            return
        if await self._store.delete_job(job_id):
            self.notify("任务已删除", severity="information", timeout=2, markup=False)

    def _open_detail(self, job_id: str) -> None:
        """打开整屏详情（不是抽屉）。"""
        from broca_tui.screens.job_detail import JobDetailScreen

        self.app.push_screen(JobDetailScreen(job_id=job_id))

    def action_back(self) -> None:
        self.app.pop_screen()
