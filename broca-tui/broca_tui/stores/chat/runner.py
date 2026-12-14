"""Runner / 交互控制命令（**runner 控制**职责）。

发送用户消息、中止、撤销/重做、权限与提问回答、Runner 启停与状态刷新。

从 `stores/chat_store.py` 拆出，行为逐字保留。
"""


class ChatRunnerMixin:
    """Runner / 交互控制命令（**runner 控制**职责）。"""

    async def send_user_message(
        self,
        content: str,
        target_agent_id: str | None = None,
        files: list[dict] | None = None,
    ):
        """Send a user message.

        Args:
            content: Message content（**允许空串**：只发附件的消息是合法的，
                与 Web ``sendUserMessage`` 的 ``!text && files`` 判据一致）
            target_agent_id: Target agent ID
            files: 已上传附件的元数据列表；引擎只认 ``data.files``，多模态图片
                就是靠它变成 ``image_url`` part 的。
        """
        attachments = [f for f in (files or []) if isinstance(f, dict)]
        if (not content.strip() and not attachments) or not self._socket or not self.session_id:
            return

        # Reset redo preservation when user sends a new message
        self._preserve_redo = False

        # 不做乐观建卡（对齐 Web `chat.ts::sendUserMessage`）：简洁模式的 turn 卡片
        # 只由**权威的 `turn_start`** 创建。曾经在这里预建一张临时 turn_id 的卡片、
        # 等 `turn_start` 到货再改名，结果有两类「同一个 turn 被画成两张卡片」：
        #   1. 非阻塞模式下用户在一轮执行途中继续输入时，engine 在 step 之间 drain
        #      这条消息并**复用同一个 turn_id** 广播 —— 不会有属于它的 `turn_start`，
        #      预建的卡片永远停在「进行中」，用户消息同时出现在它和真实的卡片上；
        #   2. 预建卡片的 agent 只能靠 `target_agent_id` 猜（命令会被后端分派给
        #      sub-agent），改名前后可能落到不同卡片 / 不同 agent 名下。
        # 发送失败也不再需要回收预建卡片：此时本地什么都没画。
        # 只有真有附件时才带 ``files`` 关键字：无附件时保持老的调用形状，
        # 免得所有存量的 socket 替身/扩展实现都要跟着改签名。
        extra = {"files": attachments} if attachments else {}
        try:
            await self._socket.send_user_message(
                content=content,
                receiver_id=target_agent_id,
                subscription=self.session_id,
                **extra,
            )
        except Exception as e:
            self._notify_error(f"发送消息失败: {e}")

    async def send_abort(self, agent_id: str | None = None):
        """Send abort command to an agent.

        Args:
            agent_id: Agent ID to abort. If None, aborts current agent.
        """
        if not self._socket:
            return
        try:
            await self._socket.send_command(
                command="abort", arguments={}, receiver_id=agent_id
            )
        except Exception as e:
            self._notify_error(f"中止失败: {e}")

    async def send_undo(
        self,
        target_message_id: str,
        target_agent_id: str | None = None,
        level: str = "step",
    ):
        """Send undo command (matching Web's sendUndo command).

        Args:
            target_message_id: ID of the message to undo
            target_agent_id: Target agent (receiverId)
            level: Undo level ('turn' or 'step')
        """
        if not self._socket:
            self._notify_error("Socket 未连接，无法撤销")
            return
        try:
            await self._socket.send_command(
                command="undo",
                arguments={
                    "target_message_id": target_message_id,
                    "level": level,
                },
                receiver_id=target_agent_id,
            )
        except Exception as e:
            self._notify_error(f"撤销失败: {e}")

    async def send_redo(self, target_agent_id: str | None = None):
        """Send redo command (matching Web's sendRedo command).

        Args:
            target_agent_id: Target agent (receiverId)
        """
        if not self._socket:
            self._notify_error("Socket 未连接，无法重做")
            return
        try:
            await self._socket.send_command(
                command="redo",
                arguments={},
                receiver_id=target_agent_id,
            )
        except Exception as e:
            self._notify_error(f"重做失败: {e}")

    async def respond_permission(
        self, granted: bool, session_action: str | None = None
    ):
        """Respond to a permission request.

        Args:
            granted: Whether permission is granted
            session_action: Optional session-level action
        """
        if not self._socket:
            return

        dialog = self.permission_dialog
        try:
            await self._socket.send_permission_response(
                granted=granted,
                request_id=dialog["request_id"],
                receiver_id=dialog["sender_id"] or "",
            )
        except Exception as e:
            self._notify_error(f"权限响应失败: {e}")
        finally:
            dialog["visible"] = False
            self._notify_change()

    async def respond_user_answer(self, answer: str):
        """Respond to an agent query (Web alignment: sendUserAnswer).

        Args:
            answer: User's answer text
        """
        if not self._socket:
            return

        dialog = self.agent_query_dialog
        target_agent_id = dialog.get("sender_id") or ""
        try:
            await self._socket.send_user_answer(
                answer=answer,
                request_id=dialog["request_id"],
                receiver_id=target_agent_id,
            )
        except Exception as e:
            self._notify_error(f"回答发送失败: {e}")
        finally:
            dialog["visible"] = False
            self._notify_change()

    async def _fetch_runner_status(self):
        """Fetch current Runner status."""
        if not self.session_id:
            return
        try:
            info = await self._api.get_runner_status(self.session_id)
            self.runner_info = info
            self.runner_alive = info.get("status") == "alive"
            self._notify_change()
        except Exception:
            self.runner_alive = False

    async def stop_runner(self):
        """Stop the Runner process."""
        if not self.session_id:
            return
        try:
            await self._api.stop_runner(self.session_id)
            self.runner_alive = False
            self._notify_change()
        except Exception as e:
            self._notify_error(f"停止Runner失败: {e}")

    async def restart_runner(self):
        """Restart the Runner process."""
        if not self.session_id:
            return
        try:
            result = await self._api.restart_runner(self.session_id)
            await self._fetch_runner_status()
            return result
        except Exception as e:
            self._notify_error(f"重启Runner失败: {e}")
            return None

    def clear_messages(self):
        """Clear all turn data and state (简洁模式 / 明细模式 both)."""
        self.show_redo_button = False
        self.turn_summaries.clear()
        self.turn_history_skip = 0
        # 对齐 Web `turns.reset()`：新建 / 重开的会话不该显示「加载更多」
        self.has_more_turns = False
        self.loading_more_turns = False
        self.loading = False
        self.active_turn_index = -1
        self._turns_loaded_session = None
        self._turn_load_generation += 1
        self.clear_turn_trackers()
        self.reset_messages()
        self._stop_change_timer()
        self._notify_change()
