"""ChatScreen 的用户动作与对话框（从 screens/chat.py 抽出）。

发送、撤销、diff 查看、权限/提问弹窗、header 消息处理集中在此。"""

from __future__ import annotations

from typing import Any

from broca_tui.api.session import SessionAPI
from broca_tui.config import update_preferences
from broca_tui.widgets.common.events import NavigateToJobs, NavigateToTasks
from broca_tui.widgets.dialogs.agent_query_dialog import AgentQueryDialog
from broca_tui.widgets.dialogs.permission_dialog import PermissionDialog
from broca_tui.widgets.layout.chat_header import ChatHeader
from broca_tui.widgets.layout.orchestration_banner import OrchestrationBanner
from broca_tui.widgets.message.message_list import MessageList
from broca_tui.widgets.message.turn_card import TurnCard


class ChatActionsMixin:
    """ChatScreen 的用户动作与对话框（从 screens/chat.py 抽出）。"""

    async def _load_more(self):
        """翻页入口（对齐 Web ``chat.ts::loadMore``）：按当前显示模式取对应数据源。

        * 简洁模式：还有更早的 turn 就翻 turn 历史；
        * 明细模式：还没拉过历史（例如一直停留在简洁）先补第一页，而不是把
          ``has_more_messages`` 的初值当成「没有更多」。
        """
        store = self._chat_store
        if not store.session_id:
            return
        if store.display_mode == "concise":
            if store.has_more_turns and not store.loading_more_turns:
                await store.load_turn_history(is_load_more=True)
            return
        if not store.messages_loaded:
            if store.loading_messages:
                return
            await store.load_messages()
            return
        if store.has_more_messages and not store.loading_messages:
            await store.load_messages(is_load_more=True)

    async def _load_more_turns(self):
        """向后兼容别名（旧调用点 / 测试）：等价于 :meth:`_load_more`。"""
        await self._load_more()

    async def _send_message(
        self,
        text: str,
        target_agent_id: str | None = None,
        files: list[dict] | None = None,
    ):
        """Send a user message.

        Args:
            text: Message text（可为空串：只发附件的消息也算一条消息）
            target_agent_id: Optional target agent ID from @mention
            files: ChatInput 已上传的附件元数据（``data.files``，与 Web 同形状）
        """
        await self._chat_store.send_user_message(
            content=text,
            target_agent_id=target_agent_id,
            files=files,
        )

    async def _handle_turn_undo(self, turn_id: str):
        """Handle turn-level undo.

        Finds the target turn from chat_store and sends turn-level undo.

        Args:
            turn_id: Turn ID to undo
        """
        target_agent_id = None
        last_message_id = None

        for turn in self._chat_store.turn_summaries:
            if turn.turn_id == turn_id:
                target_agent_id = turn.agent_id
                last_message_id = turn.last_message_id
                break

        if last_message_id:
            await self._chat_store.send_undo(
                target_message_id=last_message_id,
                target_agent_id=target_agent_id,
                level="turn",
            )

    def _message_undo_available(self) -> bool:
        """逐条消息撤销是否可用：``connected && session_id && runner_alive && !编排``。

        与 Web ``MessageItem.vue:139-141`` 的 ``canUndo`` 同一判据；不可用时
        明细模式的撤销入口**不出现**（不是禁用态）。
        """
        store = self._chat_store
        return bool(
            store.connected
            and store.session_id
            and store.runner_alive
            and not self._is_orchestration_session()
        )

    def _is_orchestration_session(self) -> bool:
        """当前会话是否为编排会话（编排的撤销由 Crew 页面负责）。"""
        return getattr(self, "_category", "normal") == "agent-orchestration"

    async def _handle_message_undo(self, message_id: str, level: str):
        """明细模式的逐条撤销：整轮（user_message）或撤销到该步（tool_call/agent_response）。"""
        if not message_id:
            return
        target_agent_id = self._message_receiver_for_undo(message_id, level)
        await self._chat_store.send_undo(
            target_message_id=message_id,
            target_agent_id=target_agent_id,
            level=level,
        )

    def _message_receiver_for_undo(self, message_id: str, level: str) -> str:
        """撤销命令的接收方（对齐 Web ``chat.ts:315-316``）。

        整轮撤销发给消息的「被派发对象」（receiver_id 优先），单步撤销发给
        产生该消息的 agent（agent_id 优先）；都取不到时回落当前 agent。
        """
        message = next(
            (m for m in self._chat_store.messages if m.get("message_id") == message_id),
            None,
        )
        agent_id = str((message or {}).get("agent_id") or "")
        receiver_id = str((message or {}).get("receiver_id") or "")
        if level == "turn" and receiver_id:
            return receiver_id
        return agent_id or self._agent_store.current_agent_id or ""

    def on_turn_card_file_diff_requested(self, event: TurnCard.FileDiffRequested):
        """处理 TurnCard 发起的文件 diff 请求（点击文件名 → 直接弹 DiffViewer）。"""
        event.stop()
        self.run_worker(self._show_file_diff(event.turn_id, event.file_path))

    async def _show_file_diff(self, turn_id: str, file_path: str):
        """获取并展示文件的 unified diff。"""
        from broca_tui.widgets.message.diff_viewer import DiffViewer

        try:
            api = SessionAPI()
            session_id = self._chat_store.session_id
            if not session_id:
                return

            diff_text = await api.get_file_diff(session_id, turn_id, file_path)
            await self.app.push_screen(DiffViewer(file_path, diff_text or "(无变更)"))
        except Exception as e:
            self.notify(
                f"获取 diff 失败: {e}", severity="error", timeout=5, markup=False
            )

    async def _show_permission_dialog(self, dialog_data: dict[str, Any]):
        """Show permission request dialog.

        Args:
            dialog_data: Permission dialog state
        """
        dialog = PermissionDialog(
            message=dialog_data.get("message", ""),
            request_id=dialog_data.get("request_id"),
            sender_id=dialog_data.get("sender_id"),
            request_type=dialog_data.get("request_type", "general"),
        )
        self._active_dialog = dialog
        self._active_dialog_request_id = dialog_data.get("request_id")
        self._active_dialog_turn_id = dialog_data.get("turn_id")
        timer = self._arm_dialog_timeout(dialog, dialog_data.get("timeout"))
        try:
            result = await self.app.push_screen_wait(dialog)
            if result and result.get("action") == "permission_response":
                granted = result.get("granted", False)
                session_action = result.get("session_action")
                await self._chat_store.respond_permission(granted, session_action)
        finally:
            if timer is not None:
                timer.stop()
            self._clear_active_dialog()

    async def _show_agent_query_dialog(self, dialog_data: dict[str, Any]):
        """Show agent query dialog.

        Args:
            dialog_data: Query dialog state
        """
        dialog = AgentQueryDialog(
            question=dialog_data.get("question", ""),
            options=dialog_data.get("options", []),
            request_id=dialog_data.get("request_id"),
            sender_id=dialog_data.get("sender_id"),
        )
        self._active_dialog = dialog
        self._active_dialog_request_id = dialog_data.get("request_id")
        self._active_dialog_turn_id = dialog_data.get("turn_id")
        timer = self._arm_dialog_timeout(dialog, dialog_data.get("timeout"))
        try:
            result = await self.app.push_screen_wait(dialog)
            if result and result.get("action") == "user_answer":
                await self._chat_store.respond_user_answer(result.get("answer", ""))
        finally:
            if timer is not None:
                timer.stop()
            self._clear_active_dialog()

    def _arm_dialog_timeout(self, dialog, timeout):
        """本地兜底定时器（对齐 Web permissionSlice ``armTimer``）。

        ``timeout`` 来自请求的 ``data.timeout``；服务端超时不会广播
        request_resolved，因此这里在 ``timeout + 5s`` 后自行关闭，避免弹窗
        在漏收 turn_end 时永久悬挂。没有 timeout 时不设置。
        """
        try:
            seconds = float(timeout)
        except (TypeError, ValueError):
            return None
        if seconds <= 0:
            return None

        def _close() -> None:
            if self._active_dialog is dialog:
                self._clear_active_dialog()
                try:
                    dialog.dismiss(None)
                except Exception:
                    pass

        return self.set_timer(seconds + 5, _close)

    def _clear_active_dialog(self) -> None:
        self._active_dialog = None
        self._active_dialog_request_id = None
        self._active_dialog_turn_id = None

    def _dismiss_active_dialog(
        self, turn_id: str | None = None, request_id: str | None = None
    ):
        """按精确范围关闭弹窗（对齐 Web：其他 agent 消息不会误关）。

        * ``request_id`` 非空：仅当活动弹窗属于该 request 时关闭；
        * ``turn_id`` 非空：仅当活动弹窗属于该 turn 时关闭；
        * 两者皆空：不关闭（不再做「任意消息全关」）。
        """
        dialog = self._active_dialog
        if dialog is None:
            return
        if request_id is not None and self._active_dialog_request_id != request_id:
            return
        if turn_id is not None and self._active_dialog_turn_id != turn_id:
            return
        if request_id is None and turn_id is None:
            return
        self._clear_active_dialog()
        try:
            dialog.dismiss(None)
        except Exception:
            pass

    def _abort_agent(self, agent_id: str) -> None:
        """Handle agent abort from sidebar button (called directly by AgentCard)."""
        self.run_worker(self._chat_store.send_abort(agent_id))

    def on_chat_header_navigate_to_sessions(
        self, event: ChatHeader.NavigateToSessions
    ) -> None:
        """Handle navigation to sessions from header."""
        self.action_go_to_sessions()

    def on_info_sidebar_navigate_to_tasks(self, event: NavigateToTasks) -> None:
        """右栏「Agent Task」→ 任务管理屏（整屏，带当前会话筛选）。

        与 Web ``ChatInfoSidebar`` 的 ``navigate('tasks')`` 同一目的地。
        """
        from broca_tui.screens.task_list import TaskListScreen

        self.app.push_screen(TaskListScreen(session_id=event.session_id or self._session_id))

    def on_info_sidebar_navigate_to_jobs(self, event: NavigateToJobs) -> None:
        """右栏「后台Job」→ 定时任务管理屏（整屏，带当前会话筛选）。"""
        from broca_tui.screens.job_list import JobListScreen

        self.app.push_screen(JobListScreen(session_id=event.session_id or self._session_id))

    def on_chat_header_refresh_requested(
        self, event: ChatHeader.RefreshRequested
    ) -> None:
        """Handle refresh from header button — reconnects and reloads all data.

        空态页没有会话可重连（也没有三栏控件），刷新语义退化为「重跑落地决策」：
        用户很可能是在别处刚建好会话，再点一次 🔄 就该进来。
        """
        if self._empty_state:
            self.app.refresh_landing()
            return
        self.run_worker(self._refresh_on_return())

    def on_chat_header_settings_requested(
        self, event: ChatHeader.SettingsRequested
    ) -> None:
        """header 左格「设置」按钮 → 与 ``ctrl+,`` 同一个入口（同一个 Screen）。"""
        self.app.action_open_settings()

    def on_chat_header_display_mode_toggle_requested(
        self, event: ChatHeader.DisplayModeToggleRequested
    ) -> None:
        """header 中格「简洁/明细」按钮 → 切换显示模式。"""
        event.stop()
        self.action_toggle_display_mode()

    # ==================== 显示模式（G2） ====================

    def action_toggle_display_mode(self) -> None:
        """在「简洁」与「明细」之间切换。"""
        current = self._chat_store.display_mode
        self._apply_display_mode("concise" if current == "detail" else "detail")

    def set_display_mode(self, mode: str, persist: bool = True) -> None:
        """公开入口：与 header「简洁/明细」按钮走同一条路径。

        设置屏「客户端」分区用它（G2 / G8）：store、header、MessageList、落盘只有
        这一条链路，设置屏不自己拼第二份。
        """
        self._apply_display_mode(mode, persist=persist)

    def _apply_display_mode(self, mode: str, persist: bool = True) -> None:
        """把显示模式落到 store / header / MessageList，并按需写盘。

        切换**不销毁**任何一侧数据：简洁模式的 turn 摘要与明细模式的消息列表
        都留在内存里（``preserveLive``，G2 / F5），所以来回切不会丢流式内容。
        """
        normalized = "detail" if mode == "detail" else "concise"
        changed = self._chat_store.display_mode != normalized
        self._chat_store.display_mode = normalized

        try:
            self.query_one("#chat-header", ChatHeader).set_display_mode(normalized)
        except Exception:
            pass

        try:
            self.query_one("#message-list", MessageList).set_display_mode(normalized)
        except Exception:
            pass

        if persist:
            try:
                update_preferences(display_mode=normalized)
            except Exception:
                # 写盘失败只影响「下次启动的默认模式」，不能阻断本次切换
                pass

        # 两种模式的数据源不同，切换后补齐对应视图的数据（对齐 Web
        # `turnsSlice.setDisplayMode`）：简洁模式重拉 turn 历史并继续累计耗时；
        # 明细模式只在「还没拉过历史」时补第一页。
        # 首屏 apply 时模式没变：数据由 `_connect()` 按模式取，不能重复发请求。
        if not changed:
            return
        if normalized == "detail":
            self.run_worker(self._ensure_messages_loaded())
        else:
            self.run_worker(self._ensure_turns_loaded())

    async def _ensure_messages_loaded(self) -> None:
        """确保明细模式的消息列表已加载（历史 + 本地实时合并，preserveLive）。

        对齐 Web：只有**还没拉过历史**时才补第一页。重复拉取没有意义，还会把
        用户已经翻到的那几页顺序打乱（`messages_loaded` 一旦为真就由翻页接管）。
        """
        store = self._chat_store
        if not store.session_id or store.messages_loaded:
            return
        await store.load_messages(preserve_live=True)

    async def _ensure_turns_loaded(self) -> None:
        """切回简洁模式：重拉第一页 turn 历史（保留本地实时卡片与翻页进度）。"""
        store = self._chat_store
        if not store.session_id:
            return
        await store.load_turn_history(filter_execution_id=store.execution_id)

    def on_orchestration_banner_navigate_to_crew(
        self, event: OrchestrationBanner.NavigateToCrew
    ) -> None:
        """Handle navigation to crew from orchestration banner."""
        self.action_go_to_crew()
