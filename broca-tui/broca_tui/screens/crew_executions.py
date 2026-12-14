"""编排执行屏（重构前 933 行，现按「确认弹窗 / 执行渲染 / 配置与详情渲染 / 屏状态」四片拆分）。"""

from __future__ import annotations

from typing import Dict, Optional

from textual.app import ComposeResult
from textual.containers import Horizontal, ScrollableContainer, Vertical
from textual.screen import Screen
from textual.widgets import Button, Label, Select, Static

from broca_tui.screens.crew_config_render import CrewConfigRenderMixin
from broca_tui.screens.crew_execution_dialogs import ConfirmDialog
from broca_tui.screens.crew_execution_render import CrewExecutionsRenderMixin
from broca_tui.stores.crew_store import CrewStore, TabType

# ============================================================================
# Orchestrator type labels (matching VS Code CrewApp.vue)
# ============================================================================

ORCHESTRATOR_LABELS: Dict[str, str] = {
    "pipeline": "流水线",
    "supervisor-worker": "主管-工人",
    "round-table": "圆桌讨论",
    "broadcast": "广播分发",
    "consensus": "共识评估",
    "composite": "组合嵌套",
}

STATUS_LABELS: Dict[str, str] = {
    "pending": "待执行",
    "running": "运行中",
    "completed": "已完成",
    "failed": "已失败",
    "aborted": "已中止",
}


class CrewExecutionsScreen(
    CrewExecutionsRenderMixin,
    CrewConfigRenderMixin,
    Screen,
):
    """Crew execution management screen."""

    BINDINGS = [
        ("ctrl+s", "go_to_sessions", "会话列表"),
    ]

    def __init__(self, session_id: str = "", **kwargs):
        super().__init__(**kwargs)
        self._session_id = session_id
        self._store = CrewStore()
        self._selected_execution_id: Optional[str] = None

    def compose(self) -> ComposeResult:
        with Vertical(classes="crew-screen"):
            # Header — 标题左对齐，会话列表按钮右对齐
            with Horizontal(classes="crew-header"):
                yield Label("编排执行管理", classes="screen-title")
                yield Button("← 会话列表", id="btn-back", classes="nav-button")

            # Tab bar
            with Horizontal(classes="crew-tab-bar"):
                yield Button("执行记录", id="tab-executions", classes="crew-tab active")
                yield Button("已有编排", id="tab-configs", classes="crew-tab")

            # Executions tab
            with Vertical(id="executions-tab", classes="tab-content"):
                # Filter bar
                with Horizontal(classes="crew-filter-bar"):
                    yield Select(
                        [
                            ("全部状态", "all"),
                            ("运行中", "running"),
                            ("已完成", "completed"),
                            ("失败", "failed"),
                            ("已中止", "aborted"),
                            ("待执行", "pending"),
                        ],
                        value="all",
                        allow_blank=False,
                        id="status-filter",
                        classes="status-filter",
                    )
                    yield Button("刷新", id="btn-refresh", classes="refresh-btn")
                    yield Label("", id="filter-count", classes="filter-count")

                # Execution list
                with ScrollableContainer(id="execution-list", classes="execution-list"):
                    yield Static("加载中...", classes="crew-loading")

            # Configs tab (hidden by default via CSS or post-mount)
            with Vertical(id="configs-tab", classes="tab-content"):
                with Horizontal(classes="crew-filter-bar"):
                    yield Label("", id="configs-count", classes="filter-count")

                with ScrollableContainer(id="configs-list", classes="execution-list"):
                    yield Static("暂无编排配置文件", classes="crew-empty")

            # Detail view (hidden by default)
            with Vertical(id="detail-view", classes="detail-view"):
                with Horizontal(classes="detail-header"):
                    yield Button("← 返回", id="btn-back-to-list", classes="nav-button")
                    yield Label("", id="detail-title", classes="detail-title")

                # Summary section
                with Vertical(id="detail-summary", classes="detail-summary"):
                    with Horizontal(classes="detail-summary-row"):
                        yield Label(
                            "", id="detail-status", classes="detail-status-badge"
                        )
                        yield Label(
                            "", id="detail-orch-type", classes="detail-orch-label"
                        )
                    with Horizontal(classes="detail-progress-row"):
                        yield Static(
                            "", id="detail-progress", classes="detail-progress"
                        )
                    yield Label("", id="detail-duration", classes="detail-duration")

                # DAG Timeline
                with ScrollableContainer(id="dag-timeline", classes="dag-scroll"):
                    yield Static("加载阶段信息...", classes="crew-loading")

                # Result section
                with Vertical(id="detail-result", classes="detail-result"):
                    yield Label("执行结果", classes="detail-section-title")
                    yield Static("", id="result-json", classes="result-json")

    def on_mount(self) -> None:
        """Load executions on mount, bind store, and connect socket."""
        # Bind store changes — use set_timer to ensure UI runs in Textual's event loop
        # Note: delay must be > 0 to avoid Textual division-by-zero error
        def _on_store_change_wrapper() -> None:
            self.set_timer(0.01, self._on_store_change)

        def _on_store_error_wrapper(msg: str) -> None:
            self.set_timer(0.01, lambda: self._show_error(msg))

        self._store.on_change(_on_store_change_wrapper)
        self._store.on_error(_on_store_error_wrapper)

        # Initial load
        self.run_worker(self._load_executions())

        # Set initial visibility (configs tab and detail view hidden)
        try:
            self.query_one("#configs-tab", Vertical).display = "none"
            self.query_one("#detail-view", Vertical).display = "none"
        except Exception:
            pass

        # Periodic refresh every 10 seconds to keep execution cards up-to-date
        self._refresh_timer = self.set_interval(10, self._refresh_executions_list)

    def _refresh_executions_list(self) -> None:
        """Periodic refresh of execution list data and rendering."""
        if self._selected_execution_id is not None:
            return  # Don't refresh while in detail view
        if self._store.loading:
            return  # Don't refresh while already loading
        self.run_worker(self._store.refresh())

    def _on_store_change(self):
        """React to store state changes and selectively re-render."""
        # If detail view is active and detail data changed
        if self._selected_execution_id is not None:
            if self._store.selected_execution:
                self._render_detail_view(self._store.selected_execution)
            elif not self._store.detail_loading:
                # Detail was cleared (e.g. by deletion event)
                self._exit_detail_view()

        # Always re-render executions tab (method has its own guard via try/except)
        self._render_executions_tab()

        # Update configs tab if visible
        if self._store.active_tab == "configs":
            self._render_configs_tab()

    def _show_error(self, message: str):
        """Show error notification.

        Args:
            message: Error message
        """
        self.notify(message, severity="error", timeout=5, markup=False)

    def on_unmount(self) -> None:
        """Clean up timers on unmount."""
        if hasattr(self, "_refresh_timer"):
            try:
                self._refresh_timer.stop()
            except Exception:
                pass

    async def _confirm_action(self, title: str, message: str) -> bool:
        """Show a confirmation dialog and wait for user response.

        Args:
            title: Dialog title
            message: Confirmation message

        Returns:
            True if confirmed, False otherwise.
        """
        dialog = ConfirmDialog(title=title, message=message)
        result = await self.app.push_screen_wait(dialog)
        return result and result.get("confirmed", False)

    async def _load_executions(self, status: Optional[str] = None):
        """Load executions from store.

        Args:
            status: Optional status filter
        """
        await self._store.load_executions(
            session_id=self._session_id or None,
            status=status,
        )

    def on_button_pressed(self, event: Button.Pressed) -> None:
        """Handle button presses.

        Args:
            event: Button pressed event
        """
        btn_id = event.button.id or ""

        # Navigation
        if btn_id == "btn-back":
            self.action_go_to_sessions()
        elif btn_id == "btn-back-to-list":
            self._exit_detail_view()
        elif btn_id == "btn-refresh":
            self.run_worker(self._load_executions())

        # Tab switching
        elif btn_id == "tab-executions":
            self._switch_tab("executions")
        elif btn_id == "tab-configs":
            self._switch_tab("configs")

        # Execution list actions
        elif btn_id.startswith("view-"):
            exec_id = btn_id.replace("view-", "")
            self._navigate_to_chat(exec_id)
        elif btn_id.startswith("abort-"):
            exec_id = btn_id.replace("abort-", "")
            self.run_worker(self._confirm_and_abort(exec_id))
        elif btn_id.startswith("del-"):
            exec_id = btn_id.replace("del-", "")
            self.run_worker(self._confirm_and_delete(exec_id))

        # Config file submit (match by sanitized ID)
        elif btn_id.startswith("submit-"):
            safe_submit_id = btn_id.replace("submit-", "")
            # Find the config file whose sanitized ID matches
            matched_filename = None
            for cfg in self._store.config_files:
                if self._sanitize_id(cfg.get("filename", "")) == safe_submit_id:
                    matched_filename = cfg.get("filename")
                    break
            if matched_filename:
                self.run_worker(self._submit_config(matched_filename))

        # Card name click → detail view
        elif btn_id.startswith("detail-"):
            exec_id = btn_id.replace("detail-", "")
            self._enter_detail_view(exec_id)

    def on_select_changed(self, event: Select.Changed) -> None:
        """Handle status filter changes.

        Args:
            event: Select changed event
        """
        if event.select.id == "status-filter":
            value = event.value
            # 未选择时 event.value 是 Select.NULL 哨兵（Textual 8.0 前叫 Select.BLANK），
            # 它既不是 str 也是真值 → 用 isinstance(str) 挡住，只处理真实筛选值
            if isinstance(value, str):
                status = value if value and value != "all" else None
                self.run_worker(self._load_executions(status=status))

    def _switch_tab(self, tab: TabType):
        """Switch between executions and configs tabs.

        Args:
            tab: 'executions' or 'configs'
        """
        self._store.set_active_tab(tab)

        # Toggle tab button active states
        tab_exec = self.query_one("#tab-executions", Button)
        tab_cfg = self.query_one("#tab-configs", Button)
        tab_exec.classes = "crew-tab active" if tab == "executions" else "crew-tab"
        tab_cfg.classes = "crew-tab active" if tab == "configs" else "crew-tab"

        # Show/hide tab content
        exec_tab = self.query_one("#executions-tab", Vertical)
        cfg_tab = self.query_one("#configs-tab", Vertical)
        exec_tab.display = tab == "executions"
        cfg_tab.display = tab == "configs"

        # Load data on first switch to configs
        if tab == "configs" and not self._store.config_files:
            self.run_worker(self._load_config_files())

    async def _load_config_files(self):
        """Load config files for the configs tab."""
        from broca_tui.api.session import SessionAPI

        api = SessionAPI()
        workspace = ""
        try:
            if self._session_id:
                session_info = await api.get_session(self._session_id)
                workspace = session_info.get("workspace", "")
        except Exception:
            pass
        finally:
            await api.close()

        if workspace:
            await self._store.load_config_files(workspace)

    def _enter_detail_view(self, exec_id: str):
        """Enter detail view for an execution.

        Args:
            exec_id: Execution ID
        """
        self._selected_execution_id = exec_id

        # Use run_worker to properly await the async detail loading
        self.run_worker(self._store.load_execution_detail(exec_id))

        # Hide tab content, show detail view
        self.query_one("#executions-tab", Vertical).display = "none"
        self.query_one("#configs-tab", Vertical).display = "none"
        self.query_one(".crew-tab-bar", Horizontal).display = "none"
        self.query_one("#detail-view", Vertical).display = "block"

    def _exit_detail_view(self):
        """Exit detail view and return to list."""
        self._selected_execution_id = None
        self._store.selected_execution = None

        # Show tab content, hide detail view
        self.query_one("#detail-view", Vertical).display = "none"
        self.query_one(".crew-tab-bar", Horizontal).display = "block"

        # Show active tab
        active = self._store.active_tab
        self.query_one("#executions-tab", Vertical).display = active == "executions"
        self.query_one("#configs-tab", Vertical).display = active == "configs"

        # Re-render executions tab with latest data from store
        if active == "executions":
            self._render_executions_tab()

    async def _submit_config(self, filename: str):
        """Submit a config file for execution.

        Args:
            filename: Config filename
        """
        # Find the config
        cfg = None
        for c in self._store.config_files:
            if c.get("filename") == filename:
                cfg = c
                break

        if not cfg:
            self._show_error(f"未找到配置文件: {filename}")
            return

        result = await self._store.submit_execution(
            session_id=self._session_id,
            yaml_path=cfg.get("path"),
        )

        if result:
            self.notify(
                f"编排 {cfg.get('name', filename)} 提交成功",
                severity="information",
                timeout=3,
                markup=False,
            )
            # Switch to executions tab to show the new execution
            self._switch_tab("executions")

    async def _confirm_and_abort(self, exec_id: str):
        """Show confirmation then abort an execution.

        Args:
            exec_id: Execution ID
        """
        confirmed = await self._confirm_action("确认中止", "确定要中止此编排吗？")
        if confirmed:
            success = await self._store.abort_execution(exec_id)
            if success:
                self.notify("已中止执行", severity="warning", timeout=3)

    async def _confirm_and_delete(self, exec_id: str):
        """Show confirmation then delete an execution record.

        Args:
            exec_id: Execution ID
        """
        confirmed = await self._confirm_action("确认删除", "确定要删除此编排记录吗？")
        if confirmed:
            success = await self._store.delete_execution(exec_id)
            if success:
                self.notify("已删除执行记录", severity="information", timeout=3)

    def _navigate_to_chat(self, exec_id: str):
        """Navigate to ChatScreen with execution filter.

        Args:
            exec_id: Execution ID to filter by
        """
        from broca_tui.screens.chat import ChatScreen

        screen = ChatScreen(
            session_id=self._session_id,
            execution_id=exec_id,
            category="agent-orchestration",
        )
        self.app.push_screen(screen)

    def action_go_to_sessions(self) -> None:
        """Navigate back to session list."""
        self.app.pop_screen()
