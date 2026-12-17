"""ChatScreen 的连接与状态同步（从 screens/chat.py 抽出）。

Socket 连接、健康检查、store 回调 → widget 刷新都在这里；不涉及导航与对话框。"""

from __future__ import annotations

import time
from typing import Any

from broca_tui.api.session import SessionAPI
from broca_tui.core.message_filter import filter_messages
from broca_tui.widgets.input.chat_input import ChatInput
from broca_tui.widgets.layout.agent_sidebar import AgentSidebar
from broca_tui.widgets.layout.chat_header import ChatHeader
from broca_tui.widgets.layout.info_sidebar import InfoSidebar
from broca_tui.widgets.message.message_list import MessageList


class ChatConnectionMixin:
    """ChatScreen 的连接与状态同步（从 screens/chat.py 抽出）。"""

    def _deferred_connect(self):
        """Deferred connection — runs after initial layout is stable."""
        self.run_worker(self._connect())

    async def _connect(self):
        """Connect Socket.IO and load all session data (independent paths)."""
        header = self.query_one("#chat-header", ChatHeader)
        message_list = self.query_one("#message-list", MessageList)
        info_sidebar = self.query_one("#info-sidebar", InfoSidebar)
        is_orch = self._category == "agent-orchestration"
        if not is_orch:
            chat_input = self.query_one("#chat-input", ChatInput)
        agent_sidebar = self.query_one("#agent-sidebar", AgentSidebar)

        # Set session info — 先取 workspace，让 info_sidebar 一开始就显示正确
        workspace = ""
        try:
            session_api = SessionAPI()
            session_info = await session_api.get_session(self._session_id)
            workspace = session_info.get("workspace", "") or ""
            await session_api.close()
        except Exception:
            pass
        header.set_session_id(self._session_id)
        header.is_agent_orchestration = is_orch
        message_list.set_session(self._session_id)
        info_sidebar.set_session(self._session_id, workspace=workspace)
        # Agent 配置弹窗的 `/tools` `/skills` 取数要带 workspace（Agent 字典本身
        # 不含它）：把会话 workspace 透传给侧栏，由侧栏放进弹窗的 agent 字典。
        agent_sidebar.set_workspace(workspace)
        if not is_orch:
            # 将 workspace 传给 ChatInput 作为 # 路径补全根目录（空串 → 后端回退 cwd）
            chat_input.set_workspace(workspace)

        # ── Path 1: Connect Socket.IO (best-effort, independent of turn loading) ──
        original_error_cb = self._chat_store._on_error
        self._chat_store._on_error = None
        try:
            await self._chat_store.connect(self._session_id, self._execution_id)
        except Exception:
            pass
        finally:
            self._chat_store._on_error = original_error_cb

        # ── Path 2: Load agents FIRST (so agent_name_map is ready when turns arrive) ──
        try:
            await self._agent_store.fetch_agents(self._session_id)

            # Default loaded agents to "idle" only when status is unknown
            # (不要覆盖 "disconnected"，让后端正确管理连接状态)
            for agent in self._agent_store.agents:
                if agent.get("agent_status") in (None, ""):
                    agent["agent_status"] = "idle"
            self._agent_store._notify_change()

            if not is_orch:
                chat_input.set_agents(
                    self._agent_store.agents,
                    main_agent_id=self._agent_store.current_agent_id or "",
                )
            await agent_sidebar.load_agents(self._session_id)
        except Exception as e:
            self.notify(
                f"Agent 加载失败: {e}", severity="warning", timeout=5, markup=False
            )

        # ── Path 3: 按当前显示模式取对应数据源（对齐 Web bootstrap：简洁拉 turns，
        # 明细拉第一页 messages；两套数据源不共用）—— 即使 agents 加载失败也应继续
        try:
            if self._chat_store.display_mode == "detail":
                await self._chat_store.load_messages()
            else:
                await self._chat_store.load_turn_history(
                    filter_execution_id=self._execution_id
                )
        except Exception as e:
            self.notify(
                f"加载历史失败: {e}", severity="error", timeout=5, markup=False
            )
        finally:
            # 确保 loading 状态被清除，避免"消息加载中"卡死
            self._chat_store.loading = False
            # 确保 agent name 回调可用
            self._chat_store.on_get_agent_name(
                lambda agent_id: self._agent_store.get_agent_name(agent_id)
            )

    def _check_connection_health(self) -> None:
        """Periodic connection health check (every 15s).

        Web 版使用浏览器原生 socket.io-client，断连时 WebSocket 的 close 事件
        会立即触发 disconnect。但 Python 版使用 python-socketio，其 engine.io
        客户端的读写循环依赖超时检测（ping_interval + ping_timeout = 45s），
        断连后最多需要 45s 才能触发 disconnect 事件。

        此方法通过直接查询 engine.io 的底层连接状态来提前发现断连：
        - eio.state 在读写循环检测到错误后会立即变为 'disconnected'
        - socket.sio.connected 在 _handle_eio_disconnect 中被设为 False
        """
        try:
            socket = self._chat_store._socket
            if socket is None:
                return
            # 查询 engine.io 底层状态（比 socket.sio.connected 更及时）
            eio = (
                socket.sio.eio
                if hasattr(socket, "sio") and hasattr(socket.sio, "eio")
                else None
            )
            if eio is None:
                return
            is_connected = eio.state == "connected" if hasattr(eio, "state") else False
            # 如果 engine.io 认为已断开但 ChatStore 仍标记为已连接，同步状态
            if not is_connected and self._chat_store.connected:
                self._chat_store.connected = False
                if self._chat_store._on_connection_change:
                    self._chat_store._on_connection_change(False)
        except Exception:
            pass

    def _setup_connections(self):
        """Connect stores to widgets and register callbacks."""
        is_orch = self._category == "agent-orchestration"
        message_list = self.query_one("#message-list", MessageList)

        # Chat store → MessageList
        self._chat_store.on_change(lambda: self._on_chat_change())
        self._chat_store.on_error(
            lambda msg, sev="error": self.notify(
                msg, severity=sev, timeout=5, markup=False
            )
        )
        self._chat_store.on_info(
            lambda msg: self.notify(
                msg, severity="information", timeout=3, markup=False
            )
        )
        self._chat_store.on_permission_request(
            lambda d: self.run_worker(self._show_permission_dialog(d))
        )
        self._chat_store.on_agent_query(
            lambda d: self.run_worker(self._show_agent_query_dialog(d))
        )
        self._chat_store.on_message_received(lambda msg: self._on_message_received(msg))
        self._chat_store.on_connection_change(
            lambda connected: self._on_connection_change(connected)
        )

        # 收到 request_resolved / 对应 turn_end 时按范围关闭弹窗（对齐 Web）
        self._chat_store.on_dismiss_dialogs(
            lambda scope: self._dismiss_active_dialog(
                turn_id=scope.get("turn_id"), request_id=scope.get("request_id")
            )
        )

        # 简洁模式：注入 agent name 查询回调
        self._chat_store.on_get_agent_name(
            lambda agent_id: self._agent_store.get_agent_name(agent_id)
        )

        # MessageList callbacks (turn-based)
        message_list.set_on_load_more_turns(
            lambda: self.run_worker(self._load_more())
        )
        message_list.set_on_undo(
            lambda turn_id: self.run_worker(self._handle_turn_undo(turn_id))
        )
        # 明细模式：逐条消息撤销（整轮 / 撤销到该步）
        message_list.set_on_undo_message(
            lambda message_id, level: self.run_worker(
                self._handle_message_undo(message_id, level)
            )
        )
        message_list.set_on_redo(
            lambda: self.run_worker(
                self._chat_store.send_redo(
                    target_agent_id=self._agent_store.current_agent_id or "",
                )
            )
        )

        # Agent store → agent 状态/列表变化由 AgentSidebar 的 _render_agents 处理
        self._agent_store.on_visibility_change(lambda: self._on_visibility_changed())

        # ChatInput callbacks (only in normal sessions)
        if not is_orch:
            try:
                chat_input = self.query_one("#chat-input", ChatInput)
                chat_input.set_on_send(
                    lambda text, target, files=None: self.run_worker(
                        self._send_message(text, target, files)
                    )
                )
                chat_input.set_agents(
                    self._agent_store.agents,
                    main_agent_id=self._agent_store.current_agent_id or "",
                )
            except Exception:
                pass

    def _on_chat_change(self):
        """React to chat store state changes — 每次更新立即渲染，不 throttle。

        增量更新（update_turn）只更新内容不重建 DOM，不会闪烁，
        因此不需要 throttle 合并更新。两种模式的**状态位与数据源按模式取值**
        （对齐 Web：简洁看 turns 的 loading/hasMore，明细看 messages 的）。
        """
        try:
            message_list = self.query_one("#message-list", MessageList)
        except Exception:
            return

        store = self._chat_store
        agent_name_map = self._agent_name_map()
        visible_ids, all_ids = self._agent_visibility()
        # 分页循环与渲染共用同一份可见性判据（对齐 Web `visibleAgentIds`）
        store.set_visible_agents(visible_ids, all_ids)

        detail = store.display_mode == "detail"
        # 用户消息标签判据（`You` vs `You → @agent`）——Web 由 `currentAgentId` 决定
        message_list.set_current_agent(self._agent_store.current_agent_id or "")
        message_list.set_undo_enabled(self._message_undo_available())
        message_list.loading = store.loading_messages if detail else store.loading
        # 明细模式用单一的 `loading_messages` 表示「在取数」，不再区分首屏/翻页
        message_list.loading_more = False if detail else store.loading_more_turns
        message_list.has_more = (
            store.has_more_messages if detail else store.has_more_turns
        )
        message_list.show_redo = store.show_redo_button

        # ChatInput disabled state: 需要同时 connected + runner_alive
        try:
            chat_input = self.query_one("#chat-input", ChatInput)
            chat_input.disabled = not (store.connected and store.runner_alive)
        except Exception:
            pass

        message_list.set_connection_state(store.connected, store.connecting)
        # 两份数据都常驻内存（preserveLive），但**只有当前模式那一侧触发渲染**：
        # 明细模式一次重绘 = 逐条卡片对账 + 变体的样式重算，简洁模式 = 逐张 TurnCard
        # 更新；让两边都渲染一遍等于每帧白烧一帧的量（流式高频更新时直接跟不上）。
        message_list.set_messages(
            filter_messages(store.messages, visible_ids, len(all_ids)),
            agent_name_map,
            render=detail,
        )
        filtered_turns = store.get_filtered_turns(visible_ids, all_ids)
        message_list.set_turn_summaries(
            filtered_turns, agent_name_map, render=not detail
        )
        self._last_turn_count = len(filtered_turns)

    def _agent_name_map(self) -> dict[str, str]:
        """agent_id → 显示名。"""
        return {
            a.get("agent_id", ""): a.get("name", a.get("agent_id", ""))
            for a in self._agent_store.agents
            if a.get("agent_id")
        }

    def _agent_visibility(self) -> tuple[list[str], list[str]]:
        """``(勾选的 agent id, 全部 agent id)`` —— 过滤/分页的同一份判据。"""
        visible_ids = list(self._agent_store.visible_agent_ids)
        all_ids = [
            a.get("agent_id", "") for a in self._agent_store.agents if a.get("agent_id")
        ]
        return visible_ids, all_ids

    def _on_visibility_changed(self):
        """React to agent visibility changes — immediately refresh turn list."""
        try:
            message_list = self.query_one("#message-list", MessageList)
        except Exception:
            return

        agent_name_map = self._agent_name_map()
        visible_ids, all_ids = self._agent_visibility()
        # 勾选变化必须同时影响「渲染」与「分页可见性判据」
        self._chat_store.set_visible_agents(visible_ids, all_ids)
        message_list.set_current_agent(self._agent_store.current_agent_id or "")
        detail = self._chat_store.display_mode == "detail"
        message_list.set_messages(
            filter_messages(self._chat_store.messages, visible_ids, len(all_ids)),
            agent_name_map,
            render=detail,
        )
        filtered_turns = self._chat_store.get_filtered_turns(visible_ids, all_ids)
        message_list.set_turn_summaries(
            filtered_turns, agent_name_map, render=not detail
        )
        self._last_turn_count = len(filtered_turns)

    def _on_message_received(self, msg: dict[str, Any]):
        """Handle new message from Socket.IO (agent status updates).

        Args:
            msg: Message dict
        """
        msg_type = msg.get("type", "")
        agent_id = msg.get("agent_id", "")

        # 对齐 Web 行为：turn_start / agent_active / agent_response / tool_call 均标记为 running
        if msg_type in ("turn_start", "agent_active", "agent_response", "tool_call"):
            self._agent_store.update_agent_status(agent_id, "running")
        elif msg_type == "turn_end":
            self._agent_store.update_agent_status(agent_id, "idle")

    def _on_connection_change(self, connected: bool):
        """Handle connection state changes — update agent status.

        Aligns with Web behavior:
        - connected → all agents 'idle'
        - disconnected → all agents 'disconnected'

        顶栏不再显示连接状态（对齐 Web 顶栏），连接信息由 agent 状态与右侧面板承载。

        Args:
            connected: Whether connected
        """
        try:
            message_list = self.query_one("#message-list", MessageList)
            message_list.set_connection_state(connected, self._chat_store.connecting)
        except Exception:
            pass

        # Update all agents' status on connect/disconnect (align with Web)
        status = "idle" if connected else "disconnected"
        for agent in self._agent_store.agents:
            agent["agent_status"] = status
        self._agent_store._notify_change()

        if connected:
            self.run_worker(self._chat_store._fetch_runner_status())

    def _check_auto_refresh(self) -> None:
        """检查是否超时，是则重连刷新。

        取离开时间和 screen 创建时间的较晚者，兜底各种漏判场景。
        """
        if self._leave_timestamp > 0 or self._screen_created_timestamp > 0:
            last_hidden = max(self._leave_timestamp, self._screen_created_timestamp)
            elapsed = time.time() - last_hidden
            self._leave_timestamp = 0.0
            if elapsed >= self._LEAVE_TIMEOUT_SECONDS:
                self.run_worker(self._refresh_on_return())

    async def _refresh_on_return(self) -> None:
        """离开超过1分钟后回到页面时重连刷新。"""
        if self._empty_state:
            # 空态页没有 session_id / 三栏控件（`#message-list` 等都不存在），
            # 没有可重连的对象：刷新语义退化为「重跑落地决策」，
            # 由 header 的 🔄 直接走 `app.refresh_landing()`（chat_actions）。
            # 这里必须早退，否则 `_connect()` 的第一个 query_one 就抛 NoMatches，
            # worker 异常会把界面顶成 traceback 页。
            return
        try:
            await self._chat_store.disconnect()
        except Exception:
            pass
        self._chat_store.clear_messages()
        await self._connect()

        # 刷新完成后将焦点从按钮移到聊天输入区，避免按钮 focus 样式残留
        try:
            if self._category != "agent-orchestration":
                chat_input = self.query_one("#chat-input", ChatInput)
                chat_input.focus()
            else:
                message_list = self.query_one("#message-list", MessageList)
                message_list.focus()
        except Exception:
            pass
