"""服务端消息摄入（**消息 → turn 分发**职责）。

按 Web ``stores/chat.ts::handleIncomingMessage`` 的同一套路由（"single path"）：

1. ``command_result``：撤销 / 重做 / 清空历史的副作用（重载两套数据源）；
2. ``step_start`` / ``step_end``：**只**推进 turn 卡片（步骤计数 / 清「当前调用」），
   不进消息列表；
3. 其余消息先进明细模式数据源（``_accumulate_live_message``），再按类型更新 turn 摘要：
   ``tool_call`` / ``agent_response`` / ``user_message`` / ``error`` / ``agent_error``。

关键纪律（与 Web 一致）：

* ``error`` / ``agent_error`` **不终结轮次**（可重试错误不是终态，只有 ``turn_end``
  能把卡片置为终态 —— C12）；
* ``tool_injected`` 的 user_message 不进轮次卡片（但明细模式照常显示）；
* ``from_agent`` 的 user_message **不再直接丢弃**：它属于这一轮的用户侧消息，只是
  作者是 agent（卡片上分区展示，见 ``core/turn_messages.py``）。
"""

import json

from broca.session.models import Message, MessageProtocol


class ChatIngestMixin:
    """服务端消息摄入（**消息 → turn 分发**职责）。"""

    def _process_incoming_message(self, message: Message):
        """Process an incoming message from Socket.IO.

        Args:
            message: The received Message object
        """
        msg_dict = MessageProtocol.to_dict(message)
        msg_type = msg_dict.get("message_type", "")
        data = msg_dict.get("data", {}) or {}

        # ── 命令结果：撤销 / 重做 / 清空历史 ──
        if msg_type == "command_result":
            self._handle_command_result(msg_dict)
            return

        # ── step 边界：只推进 turn 卡片（对齐 Web updateTurnSummaryOnStepEvent）──
        if msg_type in ("step_start", "step_end"):
            step_turn_id = data.get("turn_id") or msg_dict.get("turn_id", "")
            if step_turn_id:
                self.update_turn_on_step_event(msg_type, step_turn_id, data)
            return

        # ── 请求已被应答：按 request_id 精确关闭对应弹窗（对齐 Web onRequestResolved）──
        # 会话级广播：只关闭匹配 requestId 的弹窗，其他端/其他 agent 的弹窗不受影响。
        if msg_type == "request_resolved":
            request_id = data.get("request_id")
            matched = False
            if isinstance(request_id, str) and request_id:
                if self.permission_dialog.get("request_id") == request_id:
                    self.permission_dialog["visible"] = False
                    matched = True
                if self.agent_query_dialog.get("request_id") == request_id:
                    self.agent_query_dialog["visible"] = False
                    matched = True
            if matched and self._on_dismiss_dialogs:
                self._on_dismiss_dialogs({"request_id": request_id})
            return

        # ── 明细模式：就地累积消息（preserveLive：切换显示模式不清空） ──
        # 简洁模式也照常累积，切到明细时才有「已流出来的字」可保留（G2 / F5）。
        self._accumulate_live_message(msg_dict)

        # ── 简洁模式：tool_call 更新 turn 工具信息（仍需继续添加为消息） ──
        if msg_type == "tool_call":
            turn_id = msg_dict.get("turn_id", "") or data.get("turn_id", "")
            if turn_id:
                self.update_turn_on_tool_call(
                    turn_id, data, msg_dict.get("message_id", "")
                )

        # ── 简洁模式：agent_response 更新 turn finalResponse（仍需继续添加为消息） ──
        if msg_type == "agent_response":
            # 跳过空响应的 chunk（content + reasoning 皆空，对齐 Web 行为）
            raw_content = data.get("content", "")
            if isinstance(raw_content, str) and raw_content.strip():
                try:
                    parsed = json.loads(raw_content)
                    if isinstance(parsed, dict):
                        has_content = bool(parsed.get("content")) or bool(
                            parsed.get("reasoning_content")
                        )
                        if not has_content:
                            return  # 跳过空响应
                except (json.JSONDecodeError, TypeError):
                    pass  # 非 JSON 内容，继续处理

            turn_id = msg_dict.get("turn_id", "") or data.get("turn_id", "")
            if turn_id:
                self.update_turn_on_agent_response(
                    turn_id, data, msg_dict.get("message_id", "")
                )

        # ── 简洁模式：error/agent_error 记录错误信息（**不终结轮次**，C12） ──
        if msg_type in ("error", "agent_error"):
            turn_id = msg_dict.get("turn_id", "") or data.get("turn_id", "")
            if turn_id:
                turn = self._find_turn(turn_id)
                if turn:
                    # 可重试错误不是终态：重试成功后这一轮会继续跑，卡片不能被改成
                    # 「中断」/ is_active=False（Web 同一口径，见 protocol/turnStatus.ts）。
                    turn.error_message = data.get("content") or data.get(
                        "message", "Unknown error"
                    )
                    turn.error_severity = data.get("severity", None)
                    turn.recovery_hint = data.get("recovery_hint", None)
                    self._notify_change(force=True)
            else:
                # 没有 turn_id 的错误：作为 toast 通知（同时作为独立消息进简洁时间线，
                # 由 `core/turn_timeline.py` 归属到当时正在跑的那一轮）。
                error_msg = data.get("content") or data.get("message", "Unknown error")
                severity = data.get("severity", "error")
                recovery_hint = data.get("recovery_hint")
                if recovery_hint:
                    error_msg = f"{error_msg}\n💡 {recovery_hint}"
                self._notify_error(error_msg, severity)

        # Notify agent status: tool_call / agent_response → agent is active (running)
        if msg_type in ("tool_call", "agent_response"):
            # 先从消息中取 sender_id 或 data.agent_id，若没有则从 turn 查
            agent_id = msg_dict.get("sender_id", "") or data.get("agent_id", "")
            if not agent_id and msg_dict.get("turn_id"):
                turn = self._find_turn(msg_dict.get("turn_id", ""))
                if turn:
                    agent_id = turn.agent_id
            if agent_id and self._on_message:
                self._on_message({"type": "agent_active", "agent_id": agent_id})
            # 注意：不再因「任意 agent 的实时进展」关闭权限/ask_user 弹窗 —— 这正是
            # 其他 agent 消息把弹窗顶掉的 bug。弹窗只在 request_resolved / 对应
            # turn_end / 本地超时三种情况下关闭（与 Web permissionSlice 一致）。

        # Agent status: turn_start / turn_end 也在 message 事件中处理（对齐 Web 版单一路径）
        # 避免与 @self._socket.on("turn_start") / @self._socket.on("turn_end") 双路径竞争
        if msg_type == "turn_start":
            agent_id = msg_dict.get("sender_id", "") or msg_dict.get("agent_id", "")
            if agent_id and self._on_message:
                self._on_message({"type": "turn_start", "agent_id": agent_id})
        elif msg_type == "turn_end":
            agent_id = msg_dict.get("sender_id", "") or msg_dict.get("agent_id", "")
            turn_id = msg_dict.get("turn_id", "") or data.get("turn_id", "")
            if agent_id and self._on_message:
                self._on_message(
                    {"type": "turn_end", "agent_id": agent_id, "turn_id": turn_id}
                )
            # turn 结束兜底关闭：只关闭属于这一轮的弹窗（对齐 Web closeDialogsForTurn）
            if turn_id:
                matched = False
                if (
                    self.permission_dialog.get("visible")
                    and self.permission_dialog.get("turn_id") == turn_id
                ):
                    self.permission_dialog["visible"] = False
                    matched = True
                if (
                    self.agent_query_dialog.get("visible")
                    and self.agent_query_dialog.get("turn_id") == turn_id
                ):
                    self.agent_query_dialog["visible"] = False
                    matched = True
                if matched and self._on_dismiss_dialogs:
                    self._on_dismiss_dialogs({"turn_id": turn_id})

        # ── 简洁模式：user_message 累积进 turn 的用户消息（多条 / 作者标记 / 附件） ──
        if msg_type == "user_message":
            user_turn_id = msg_dict.get("turn_id", "") or data.get("turn_id", "")
            if user_turn_id:
                self.update_turn_on_user_message(
                    user_turn_id, msg_dict.get("message_id", ""), data
                )

        # Skip filtered message types
        filtered_types = {
            "turn_start",
            "turn_end",
            "command",
            "permission_request",
            "permission_response",
            "agent_query",
            "user_answer",
            "subscribe",
            "unsubscribe",
            "connect",
            "disconnect",
            "ping",
            "pong",
            "task_start",
            "task_complete",
            "task_error",
        }
        if msg_type in filtered_types:
            return

        # Skip reverted messages
        if msg_dict.get("reverted"):
            return

        # Clear redo state on new messages (undo result is command_result, so it won't be cleared)
        if msg_dict.get("message_type") != "command_result":
            self.show_redo_button = False
            self.redo_receiver_id = None

        # 跳过连接相关的系统消息（对齐 Web 行为）
        content_str = data.get("content", "")
        if isinstance(content_str, str):
            content_lower = content_str.lower()
            if "connected to" in content_lower or "subscribed to" in content_lower:
                return

        # 渲染只用 turn_summaries（简洁）与 messages（明细），这里无需再收一遍消息。

    def _handle_command_result(self, msg_dict: dict):
        """``command_result`` 的副作用：撤销/重做/清空历史（对齐 Web 同一分支）。"""
        command = (msg_dict.get("data") or {}).get("command")
        if command in ("undo", "redo"):
            result = (msg_dict.get("data") or {}).get("result", {})
            if isinstance(result, dict) and result.get("code") == 0:
                if command == "undo":
                    self.show_redo_button = True
                    self.redo_receiver_id = msg_dict.get("sender_id")
                    self._preserve_redo = True  # Don't clear redo during reload
                else:
                    self.show_redo_button = False
                    self.redo_receiver_id = None
                    self._preserve_redo = False
                # 两套数据源都要按「后端权威」重载（撤销后本地残留必须消失）
                self._reload_after_command()
            return
        if command in ("clear_context", "clear_all_context"):
            self._notify_info(
                "上下文已清空" if command == "clear_context" else "所有 Agent 的上下文已清空"
            )
            return
        if command == "clear_history":
            self._notify_info("历史记录已清空")
            self._reload_after_command(reset_turns=True)
            return

    def _reload_after_command(self, reset_turns: bool = True):
        """撤销 / 重做 / 清空历史后重载两套数据源（对齐 Web：messages + turns）。"""
        import asyncio

        async def _reload():
            try:
                await self.load_messages()
            except Exception:
                pass
            try:
                await self.load_turn_history(
                    filter_execution_id=self.execution_id,
                    reset_existing=reset_turns,
                )
            except Exception:
                pass

        asyncio.ensure_future(_reload())
