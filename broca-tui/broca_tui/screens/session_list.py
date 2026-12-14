"""会话列表屏（重构前 748 行，现按「弹窗 / 卡片渲染 / 列表状态」三片拆分）。

注意：自 Task 1.3 起 ``broca tui`` 的默认落点是 **chat 页**，本屏不再是入口，
但仍可从 chat 页通过 ``ctrl+s`` / header「☰ 会话列表」按钮 / 空态按钮进入。
"""

from __future__ import annotations

from typing import Optional

from textual import events
from textual.app import ComposeResult
from textual.containers import Horizontal, ScrollableContainer, Vertical
from textual.screen import Screen
from textual.widget import Widget
from textual.widgets import Button, Input, Label, Static

from broca_tui.api.session import SessionAPI
from broca_tui.screens.session_list_card import SessionListCardMixin
from broca_tui.screens.session_list_dialogs import CreateSessionDialog, DeleteConfirmDialog
from broca_tui.stores.session_store import SessionStore


class SessionListScreen(
    SessionListCardMixin,
    Screen,
):
    """会话管理与切换屏（不再是启动入口，见模块 docstring）。"""

    BINDINGS = [
        ("ctrl+n", "create_session", "新会话"),
        ("ctrl+f", "focus_search", "搜索"),
    ]

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self._store = SessionStore()
        self._api = SessionAPI()

    async def _cleanup(self) -> None:
        """Clean up API client when screen is closed."""
        await self._api.close()

    def compose(self) -> ComposeResult:
        """Create the screen layout."""
        with Vertical(classes="session-list-screen"):
            # Top bar
            with Horizontal(classes="session-list-header"):
                yield Label("会话管理", classes="screen-title")
                yield Static("", classes="header-spacer")
                yield Label("", id="session-count", classes="session-count")
                yield Button(
                    "↻ 刷新",
                    id="btn-refresh-sessions",
                    classes="refresh-btn-header",
                )
                yield Button(
                    "＋ 新会话",
                    id="btn-create-session",
                    variant="primary",
                    classes="create-btn",
                )

            # Search bar
            yield Input(
                placeholder="搜索会话... (Ctrl+F 聚焦)",
                id="search-input",
                classes="search-bar",
            )

            # Session cards list
            with ScrollableContainer(id="session-list", classes="session-list"):
                yield Static("加载中...", classes="loading")

    def on_mount(self) -> None:
        """Load sessions on mount and start scroll detection and auto-refresh."""
        self.run_worker(self._load_sessions())
        self.set_interval(1 / 3, self._check_scroll_bottom)
        # Auto-refresh every 60 seconds
        self.set_interval(60, self._auto_refresh_sessions)

    def _auto_refresh_sessions(self) -> None:
        """Auto-refresh session list every 60 seconds."""
        # Don't auto-refresh while user is searching or editing
        focused = self.focused
        if focused and isinstance(focused, Input) and focused.id and (
            focused.id == "search-input" or focused.id.startswith("edit-name-")
        ):
            return
        self.run_worker(self._load_sessions(keyword=self._store.keyword))

    async def _manual_refresh(self) -> None:
        """Manually refresh session list with visual feedback."""
        self.notify("正在刷新会话列表...", timeout=2)
        await self._store.refresh()
        if self._store.last_error:
            self.notify(f"刷新失败: {self._store.last_error}", severity="error", timeout=5, markup=False)
            self._store.last_error = None
        else:
            await self._render_sessions()
            self.notify("会话列表已刷新", severity="information", timeout=2)

    async def _load_sessions(self, keyword: Optional[str] = None):
        """Load sessions from store."""
        await self._store.load_sessions(keyword=keyword)

        if self._store.last_error:
            container = self.query_one("#session-list", ScrollableContainer)
            count_label = self.query_one("#session-count", Label)
            await container.remove_children()
            count_label.update("⚠️ 连接失败")
            # Strip operation prefix like "加载会话列表失败: " for cleaner display
            error_detail = self._store.last_error.split(": ", 1)[-1]
            container.mount(
                Static(
                    "无法连接到后端服务，请确保 API 服务器正在运行。\n"
                    f"错误: {error_detail}",
                    classes="empty-state error-state",
                )
            )
            self._store.last_error = None
            return

        await self._render_sessions()

    async def _render_sessions(self):
        """Render session cards. Must be async because remove_children() returns an AwaitRemove."""
        container = self.query_one("#session-list", ScrollableContainer)
        count_label = self.query_one("#session-count", Label)
        await container.remove_children()

        sessions = self._store.sessions
        count_label.update(f"共 {self._store.total} 个会话")

        if not sessions:
            container.mount(
                Static("暂无会话，点击「＋ 新会话」创建", classes="empty-state")
            )
            return

        for session in sessions:
            card = self._create_session_card(session)
            container.mount(card)

    def _check_scroll_bottom(self) -> None:
        """Check if user scrolled near bottom and load more if needed."""
        try:
            container = self.query_one("#session-list", ScrollableContainer)
            if not self._store.has_more or self._store.loading:
                return
            # Load more when within one viewport height of the bottom
            if container.max_scroll_y > 0:
                distance_from_bottom = container.max_scroll_y - container.scroll_y
                if distance_from_bottom <= container.container_size.height:
                    self.run_worker(
                        self._load_more_sessions(),
                        group="session-load-more",
                        exclusive=True,
                    )
        except Exception:
            pass  # Container not ready yet

    async def _load_more_sessions(self) -> None:
        """Load next page of sessions and append new cards to the list."""
        old_count = len(self._store.sessions)
        await self._store.load_more()
        if self._store.last_error:
            self._store.last_error = None
            return

        # Only mount new cards (don't re-render everything)
        new_sessions = self._store.sessions[old_count:]
        if not new_sessions:
            return

        container = self.query_one("#session-list", ScrollableContainer)
        for session in new_sessions:
            card = self._create_session_card(session)
            container.mount(card)

        # Update session count
        count_label = self.query_one("#session-count", Label)
        count_label.update(f"共 {self._store.total} 个会话")

    def on_key(self, event: events.Key) -> None:
        """Handle Escape key to cancel inline editing.

        Args:
            event: Key event
        """
        if event.key == "escape":
            focused = self.focused
            if focused and isinstance(focused, Input) and focused.id and focused.id.startswith("edit-name-"):
                # Cancel: just re-render without saving
                event.stop()
                self.run_worker(self._render_sessions())

    def on_input_submitted(self, event: Input.Submitted) -> None:
        """Handle input submission — save inline-edited description on Enter.

        Args:
            event: Input submitted event
        """
        input_id = event.input.id or ""
        if input_id.startswith("edit-name-"):
            session_id = input_id.replace("edit-name-", "")
            new_desc = event.value.strip()
            self.run_worker(self._save_description(session_id, new_desc, event.input))

    def on_input_blurred(self, event: Input.Blurred) -> None:
        """Handle input blur — save and revert inline edit input on focus loss.

        Args:
            event: Input blurred event
        """
        input_id = event.input.id or ""
        if input_id.startswith("edit-name-"):
            session_id = input_id.replace("edit-name-", "")
            new_desc = event.value.strip()
            self.run_worker(self._save_description(session_id, new_desc, event.input))

    def on_click(self, event: events.Click) -> None:
        """Handle session card click — click card to enter, skip buttons.

        Args:
            event: Click event
        """
        # 如果点击的是按钮，不触发导航（按钮有自己的处理）
        if isinstance(event.widget, Button):
            return

        clicked_widget = event.widget
        if clicked_widget is None:
            return

        # 如果是输入框或编辑图标，不触发导航
        if isinstance(clicked_widget, Input):
            return

        # 点击 session-name 或 edit-hint 启动内联编辑
        if clicked_widget.has_class("session-name") or clicked_widget.has_class("edit-hint"):
            session_id = self._find_session_id(clicked_widget)
            if session_id:
                self._start_inline_edit(session_id)
            return

        # Walk up to find session card
        widget: Widget | None = clicked_widget
        while widget is not None:
            if hasattr(widget, "id") and widget.id and widget.id.startswith("session-"):
                session_id = widget.id.replace("session-", "")
                session = self._store.get_session(session_id)
                if session:
                    category = session.get("category", "normal")
                    self._navigate_to_session(session_id, category)
                return
            widget = widget.parent if hasattr(widget, "parent") else None  # type: ignore[assignment,union-attr]

    def _navigate_to_session(self, session_id: str, category: str):
        """Navigate to the appropriate screen based on category.

        Args:
            session_id: Session ID
            category: 'normal' or 'agent-orchestration'
        """
        from broca_tui.screens.chat import ChatScreen
        from broca_tui.screens.crew_executions import CrewExecutionsScreen

        if category == "agent-orchestration":
            screen: Screen = CrewExecutionsScreen(session_id=session_id)
        else:
            screen = ChatScreen(session_id=session_id)
        self.app.push_screen(screen)

    def on_input_changed(self, event: Input.Changed) -> None:
        """Handle search input changes.

        Args:
            event: Input changed event
        """
        if event.input.id == "search-input":
            keyword = event.value.strip()
            # Cancel any pending load-more to prevent concurrent renders
            self.workers.cancel_group(self, "session-load-more")
            # Exclusive group ensures previous search worker is cancelled
            # before starting a new one, preventing concurrent renders that
            # cause duplicate widget IDs.
            self.run_worker(
                self._load_sessions(keyword=keyword or None),
                group="session-search",
                exclusive=True,
            )

    def on_button_pressed(self, event: Button.Pressed) -> None:
        """Handle button presses.

        Args:
            event: Button pressed event
        """
        btn_id = event.button.id or ""

        if btn_id == "btn-refresh-sessions":
            self.run_worker(self._manual_refresh())
        elif btn_id == "btn-create-session":
            self.run_worker(self.action_create_session())
        elif btn_id.startswith("delete-"):
            session_id = btn_id.replace("delete-", "")
            self.run_worker(self._confirm_delete(session_id))
        elif btn_id.startswith("runner-"):
            session_id = btn_id.replace("runner-", "")
            self.run_worker(self._toggle_runner(session_id))

    async def action_create_session(self) -> None:
        """Show create session dialog."""
        dialog = CreateSessionDialog()
        result = await self.app.push_screen_wait(dialog)
        if result and result.get("action") == "create":
            created = await self._store.create_session(
                description=result.get("description"),
                workspace=result.get("workspace"),
                category=result.get("category"),
                provider=result.get("provider"),
                model=result.get("model"),
            )
            if created:
                await self._render_sessions()
            else:
                error_msg = self._store.last_error or "创建会话失败"
                self._store.last_error = None
                self.notify(error_msg, severity="error", timeout=8, markup=False)

    async def _confirm_delete(self, session_id: str) -> None:
        """Show delete confirmation dialog.

        Args:
            session_id: Session ID to delete
        """
        session = self._store.get_session(session_id)
        name = session.get("description", session_id[:16]) if session else session_id
        dialog = DeleteConfirmDialog(name)
        result = await self.app.push_screen_wait(dialog)
        if result and result.get("action") == "confirm":
            # Show loading state
            try:
                del_btn = self.query_one(f"#delete-{session_id}", Button)
                del_btn.disabled = True
                del_btn.label = "⏳ 删除中"
            except Exception:
                pass

            deleted = await self._store.delete_session(session_id)
            if deleted:
                await self._render_sessions()
            else:
                error_msg = self._store.last_error or "删除会话失败"
                self._store.last_error = None
                self.notify(error_msg, severity="error", timeout=5, markup=False)

    async def _toggle_runner(self, session_id: str) -> None:
        """Start or stop the runner for a session.

        Args:
            session_id: Session ID
        """
        session = self._store.get_session(session_id)
        if not session:
            return
        runner_status = session.get("runner_status", "none") or "none"

        # Show loading state on the button
        try:
            toggle_btn = self.query_one(f"#runner-{session_id}", Button)
            toggle_btn.disabled = True
            toggle_btn.label = "⏳ 处理中"
        except Exception:
            pass

        api = SessionAPI()
        try:
            if runner_status == "alive":
                await api.stop_runner(session_id)
                self.notify("进程已停止", timeout=2)
            else:
                await api.restart_runner(session_id)
                self.notify("进程已启动", timeout=2)
            await api.close()
            # 刷新列表
            await self._store.refresh()
            await self._render_sessions()
        except Exception as e:
            await api.close()
            msg = getattr(e, "message", str(e))
            self.notify(f"操作失败: {msg}", severity="error", timeout=5, markup=False)

    def action_focus_search(self) -> None:
        """Focus the search input."""
        self.query_one("#search-input", Input).focus()
