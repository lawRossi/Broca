"""定时任务详情屏（**整屏**，不是抽屉）。

Web 端是右侧 600px 抽屉（``UiDrawer``）；终端里改成独立一屏，内容一字不改：
基本信息卡（类型 / 状态 / 任务 ID / 触发器 / 执行内容 / 关联会话 / 指定 Agent /
创建时间 / 下次执行）、动作按钮（立即执行 / 暂停或恢复 / 删除）、执行历史
（默认 5 条 + 「查看全部」，单条可打开完整输出）。
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from textual.app import ComposeResult
from textual.containers import Horizontal, ScrollableContainer, Vertical
from textual.screen import ModalScreen, Screen
from textual.widgets import Button, Label, Static

from broca_tui.core.task_job_meta import (
    format_job_trigger,
    format_long_date,
    job_status_meta,
    job_type_meta,
)
from broca_tui.screens.crew_execution_dialogs import ConfirmDialog
from broca_tui.stores.job_store import JobStore
from broca_tui.widgets.common.ids import sanitize_id


class JobResultDialog(ModalScreen):
    """单条执行记录的完整输出（Web 用 ``UiDialog`` 承载同一段文本）。"""

    BINDINGS = [("escape", "dismiss_dialog", "关闭")]

    DEFAULT_CSS = """
    JobResultDialog {
        align: center middle;
    }

    JobResultDialog > .job-result {
        width: 90%;
        height: 80%;
        background: $broca-gray-50;
        border: thick $broca-primary-500;
        padding: 1 2;
    }

    JobResultDialog .job-result-title {
        text-style: bold;
        padding-bottom: 1;
    }

    JobResultDialog .job-result-body {
        height: 1fr;
        background: $broca-gray-100;
        padding: 1;
    }

    JobResultDialog .job-result-actions {
        height: auto;
        align: right middle;
        padding-top: 1;
    }
    """

    def __init__(self, content: str, **kwargs):
        super().__init__(**kwargs)
        self._content = content

    def compose(self) -> ComposeResult:
        with Vertical(classes="job-result"):
            yield Label("执行结果", classes="job-result-title")
            with ScrollableContainer(classes="job-result-body"):
                yield Static(self._content, classes="work-text-block")
            with Horizontal(classes="job-result-actions"):
                yield Button("关闭", id="btn-close-result", variant="primary")

    def on_button_pressed(self, event: Button.Pressed) -> None:
        if event.button.id == "btn-close-result":
            self.dismiss(None)

    def action_dismiss_dialog(self) -> None:
        self.dismiss(None)


class JobDetailScreen(Screen):
    """单个定时任务的详情屏。"""

    BINDINGS = [("escape", "back", "返回")]

    #: 执行历史默认条数（与 Web 的 ``slice(0, 5)`` 一致）。
    SHOW_ALL_LIMIT = 5

    def __init__(
        self,
        job_id: str,
        store: Optional[JobStore] = None,
        **kwargs,
    ):
        """Initialize job detail screen.

        Args:
            job_id: 要展示的任务 id。
            store: 测试注入用；缺省新建一个 ``JobStore``。
        """
        super().__init__(**kwargs)
        self._job_id = job_id
        self._store = store or JobStore()
        self._show_all_executions = False
        self._render_pending = False
        #: 清洗后的 id → execution_id（Textual 的 widget id 有字符集限制）
        self._exec_ids: Dict[str, str] = {}

    # ------------------------------------------------------------------
    # 布局
    # ------------------------------------------------------------------

    def compose(self) -> ComposeResult:
        with Vertical(classes="work-screen"):
            with Horizontal(classes="work-header"):
                yield Label("⏰ 任务详情", classes="work-title")
                yield Label("", id="job-detail-title", classes="work-count")
                yield Static("", classes="header-spacer")
                yield Button("← 返回", id="btn-back", classes="nav-button")

            with ScrollableContainer(id="job-detail", classes="work-detail"):
                with Vertical(id="job-detail-body", classes="work-detail-body"):
                    yield Static("加载中...", classes="work-loading")

    # ------------------------------------------------------------------
    # 生命周期
    # ------------------------------------------------------------------

    def on_mount(self) -> None:
        self._store.on_change(self._schedule_render)
        self._store.on_error(self._schedule_error)
        self.run_worker(self._store.load_detail(self._job_id))

    def on_unmount(self) -> None:
        self.call_later(self._close_store)

    async def _close_store(self) -> None:
        try:
            await self._store.close()
        except Exception:
            pass

    def _schedule_render(self) -> None:
        """store 变化 → 一次 exclusive 渲染 worker（清空要 ``await``）。"""
        if self._render_pending:
            return
        self._render_pending = True
        self.run_worker(self._render_all(), group="job-detail-render", exclusive=True)

    def _schedule_error(self, message: str) -> None:
        self.set_timer(
            0.01, lambda: self.notify(message, severity="error", timeout=5, markup=False)
        )

    async def _render_all(self) -> None:
        try:
            job = self._store.detail_job or {}
            try:
                self.query_one("#job-detail-title", Label).update(
                    str(job.get("name") or "")
                )
            except Exception:
                pass
            await self._render_body()
        finally:
            self._render_pending = False

    def _rerender(self) -> None:
        """用户动作（查看全部）触发的即时重渲染。"""
        self.run_worker(self._render_body(), group="job-detail-render", exclusive=True)

    # ------------------------------------------------------------------
    # 渲染
    # ------------------------------------------------------------------

    async def _render_body(self) -> None:
        """重建详情主体（信息卡 + 动作行 + 执行历史）。"""
        try:
            body = self.query_one("#job-detail-body", Vertical)
        except Exception:
            return

        await body.remove_children()
        job = self._store.detail_job

        if self._store.detail_loading and not job:
            body.mount(Static("加载中...", classes="work-loading"))
            body.refresh()
            return
        if not job:
            body.mount(Static("任务不存在或已被删除", classes="work-empty"))
            body.refresh()
            return

        body.mount(self._build_info_panel(job))
        body.mount(self._build_actions_row(job))
        body.mount(self._build_executions_panel())
        body.refresh()

    def _build_info_panel(self, job: Dict[str, Any]) -> Vertical:
        icon, type_text = job_type_meta(job.get("job_type"))
        status_label, status_tone = job_status_meta(job.get("status"))

        children: List[Any] = [
            Horizontal(
                Label(icon, classes="work-type-icon"),
                Label(str(job.get("name") or "(未命名任务)"), classes="work-detail-name"),
                Label(status_label, classes=f"work-badge {status_tone}"),
                Label(type_text, classes="work-meta-item"),
                Static("", classes="header-spacer"),
                classes="work-detail-head",
            ),
            Horizontal(
                Label(f"任务ID: {job.get('job_id')}", classes="work-meta-item mono"),
                classes="work-meta-row",
            ),
            Vertical(
                Label("触发器", classes="work-field-label"),
                Label(format_job_trigger(job), classes="work-text-block"),
                classes="work-field-block",
            ),
            Vertical(
                Label("执行内容", classes="work-field-label"),
                Static(
                    str(job.get("content") or "无内容"), classes="work-code-block"
                ),
                classes="work-field-block",
            ),
        ]

        meta: List[Any] = []
        if job.get("session_id"):
            meta.append(Label(f"关联会话: {job['session_id']}", classes="work-meta-item"))
        if job.get("agent_id"):
            meta.append(Label(f"指定Agent: {job['agent_id']}", classes="work-meta-item"))
        meta.append(
            Label(f"创建时间: {format_long_date(job.get('created_at'))}", classes="work-meta-item")
        )
        meta.append(
            Label(f"下次执行: {format_long_date(job.get('next_run_time'))}", classes="work-meta-item")
        )
        children.append(Horizontal(*meta, classes="work-meta-row"))

        return Vertical(*children, classes="work-panel")

    def _build_actions_row(self, job: Dict[str, Any]) -> Horizontal:
        status = job.get("status")
        children: List[Any] = [
            Button("▶ 立即执行", id="btn-execute-job", classes="work-btn primary"),
        ]
        if status == "active":
            children.append(Button("⏸ 暂停", id="btn-pause-job", classes="work-btn"))
        elif status == "paused":
            children.append(Button("⏵ 恢复", id="btn-resume-job", classes="work-btn"))
        children.append(Button("🗑 删除", id="btn-delete-job", classes="work-btn danger"))
        children.append(Button("↻ 刷新", id="btn-refresh-job", classes="work-btn"))
        children.append(Static("", classes="header-spacer"))
        return Horizontal(*children, classes="work-detail-actions")

    def _build_executions_panel(self) -> Vertical:
        executions = self._store.executions
        shown = (
            executions
            if self._show_all_executions
            else executions[: self.SHOW_ALL_LIMIT]
        )

        header_children: List[Any] = [
            Label(f"执行历史 ({len(executions)})", classes="work-panel-title")
        ]
        if len(executions) > self.SHOW_ALL_LIMIT and not self._show_all_executions:
            header_children.append(Static("", classes="header-spacer"))
            header_children.append(
                Button("查看全部", id="btn-show-all-executions", classes="work-btn")
            )

        rows: List[Any] = [Horizontal(*header_children, classes="work-section-head")]
        self._exec_ids = {}

        if not shown:
            rows.append(Label("暂无执行记录", classes="work-empty-inline"))
        for entry in shown:
            success = bool(entry.get("success"))
            execution_id = str(entry.get("execution_id") or "")
            safe_exec_id = sanitize_id(execution_id)
            self._exec_ids[safe_exec_id] = execution_id
            rows.append(
                Horizontal(
                    Label(
                        format_long_date(entry.get("executed_at")),
                        classes="work-card-time",
                    ),
                    Label(
                        "成功" if success else "失败",
                        classes="work-badge completed" if success else "work-badge cancelled",
                    ),
                    Label(
                        (str(entry.get("result") or "无输出"))[:100],
                        classes="work-exec-result",
                    ),
                    Static("", classes="header-spacer"),
                    Button(
                        "详情",
                        id=f"job-result-{safe_exec_id}",
                        classes="work-action-btn",
                    ),
                    classes="work-exec-row",
                )
            )

        return Vertical(*rows, classes="work-panel", id="job-executions")

    # ------------------------------------------------------------------
    # 交互
    # ------------------------------------------------------------------

    def on_button_pressed(self, event: Button.Pressed) -> None:
        button_id = event.button.id or ""
        if button_id == "btn-back":
            self.action_back()
        elif button_id == "btn-execute-job":
            self.run_worker(self._execute())
        elif button_id == "btn-pause-job":
            self.run_worker(self._pause())
        elif button_id == "btn-resume-job":
            self.run_worker(self._resume())
        elif button_id == "btn-delete-job":
            self.run_worker(self._confirm_delete())
        elif button_id == "btn-refresh-job":
            self.run_worker(self._store.load_detail(self._job_id))
        elif button_id == "btn-show-all-executions":
            self._show_all_executions = True
            self._rerender()
        elif button_id.startswith("job-result-"):
            self._open_result(self._exec_ids.get(button_id[len("job-result-") :], ""))

    async def _execute(self) -> None:
        if await self._store.execute_job(self._job_id):
            self.notify("任务已触发执行", severity="information", timeout=2, markup=False)

    async def _pause(self) -> None:
        if await self._store.pause_job(self._job_id):
            self.notify("任务已暂停", severity="information", timeout=2, markup=False)

    async def _resume(self) -> None:
        if await self._store.resume_job(self._job_id):
            self.notify("任务已恢复", severity="information", timeout=2, markup=False)

    async def _confirm_delete(self) -> None:
        job: Dict[str, Any] = self._store.detail_job or {}
        name = job.get("name") or self._job_id
        dialog = ConfirmDialog(
            "确认删除", f"确定要删除定时任务「{name}」吗？此操作不可恢复。"
        )
        result = await self.app.push_screen_wait(dialog)
        if not (result and result.get("confirmed")):
            return
        if await self._store.delete_job(self._job_id):
            self.notify("任务已删除", severity="information", timeout=2, markup=False)
            self.app.pop_screen()

    def _open_result(self, execution_id: str) -> None:
        """打开单条执行记录的完整输出。"""
        for entry in self._store.executions:
            if str(entry.get("execution_id")) == execution_id:
                self.app.push_screen(
                    JobResultDialog(str(entry.get("result") or "无输出"))
                )
                return

    def action_back(self) -> None:
        self.app.pop_screen()
