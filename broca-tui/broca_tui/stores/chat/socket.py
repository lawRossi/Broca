"""Socket.IO 连接生命周期与事件注册（**socket 事件**职责）。

事件回调只做「解析 → 交给 ingest」；不在这里做 turn 合并。

从 `stores/chat_store.py` 拆出，行为逐字保留。
"""


from broca.communication.socketio_client import SocketIOClient
from broca.session.models import Message


class ChatSocketMixin:
    """Socket.IO 连接生命周期与事件注册（**socket 事件**职责）。"""

    async def connect(self, session_id: str, execution_id: str | None = None):
        """Connect to Socket.IO server and subscribe to session.

        Args:
            session_id: Session ID to subscribe to
            execution_id: Optional execution ID for filtering
        """
        if self.connecting:
            return

        self.connecting = True
        self.session_id = session_id
        self.execution_id = execution_id
        self._notify_change()

        try:
            # Create Socket.IO client
            self._socket = SocketIOClient(
                server_url=self._config.socket_server_url,
                client_type="tui",
                client_id=self._config.client_id,
                user_id=self._config.user_id,
                auto_reconnect=self._config.auto_reconnect,
                reconnect_delay=self._config.reconnect_delay,
                max_reconnect_attempts=self._config.max_reconnect_attempts,
            )

            # Register event handlers
            self._register_socket_handlers()

            # Connect
            await self._socket.connect()
            self.connected = True

            # 订阅由 @self._socket.on("connect") 的 handle_connect 自动完成
            # （包含首次连接和断线重连两种场景，避免重复订阅）

            # Start Runner polling
            await self._fetch_runner_status()

        except Exception as e:
            self._notify_error(f"连接失败: {e}")
        finally:
            self.connecting = False
            self._notify_change()

    def _register_socket_handlers(self):
        """Register Socket.IO event handlers."""
        if not self._socket:
            return

        @self._socket.on_message
        async def handle_message(message: Message):
            self._process_incoming_message(message)

        @self._socket.on("turn_start")
        async def handle_turn_start(message: Message):
            # 简洁模式：创建 TurnSummary。
            # 卡片**只**在这里诞生（对齐 Web `turnsSlice`）：发送时不做乐观建卡，
            # 否则中途输入（复用同一 turn_id、没有自己的 turn_start）会多出一张
            # 永远「进行中」的幽灵卡片，和真实的卡片重复渲染同一条用户消息。
            turn_id = message.data.get("turn_id") if message.data else None
            if turn_id:
                target_id_str = str(message.sender_id or message.agent_id or "")
                agent_name = target_id_str
                if self._on_get_agent_name:
                    agent_name = self._on_get_agent_name(target_id_str) or agent_name
                self.create_turn_summary(turn_id, target_id_str, agent_name)

        @self._socket.on("turn_end")
        async def handle_turn_end(message: Message):
            # 简洁模式：终结 TurnSummary
            turn_id = message.data.get("turn_id") if message.data else None
            if turn_id:
                status = message.data.get("status") if message.data else None
                changed_files = (
                    message.data.get("changed_files") if message.data else None
                )
                self.finalize_turn_summary(
                    turn_id,
                    status,
                    turn_end_msg_id=message.message_id,
                    changed_files=changed_files,
                )

        @self._socket.on("permission_request")
        async def handle_permission(message: Message):
            self.permission_dialog["visible"] = True
            self.permission_dialog["request_id"] = message.data.get("request_id")
            self.permission_dialog["sender_id"] = message.sender_id
            self.permission_dialog["message"] = message.data.get("message", "")
            self.permission_dialog["request_type"] = message.data.get(
                "request_type", "general"
            )
            self.permission_dialog["turn_id"] = message.turn_id
            self.permission_dialog["timeout"] = message.data.get("timeout")
            if self._on_permission:
                self._on_permission(self.permission_dialog)

        @self._socket.on("agent_query")
        async def handle_agent_query(message: Message):
            self.agent_query_dialog["visible"] = True
            self.agent_query_dialog["request_id"] = message.data.get("request_id")
            self.agent_query_dialog["sender_id"] = message.sender_id
            self.agent_query_dialog["question"] = message.data.get(
                "question"
            ) or message.data.get("content", "")
            self.agent_query_dialog["options"] = message.data.get("options", [])
            self.agent_query_dialog["turn_id"] = message.turn_id
            self.agent_query_dialog["timeout"] = message.data.get("timeout")
            if self._on_agent_query:
                self._on_agent_query(self.agent_query_dialog)

        @self._socket.on("connect")
        async def handle_connect():
            self.connected = True
            self._notify_change()
            if self._on_connection_change:
                self._on_connection_change(True)
            # 订阅 session 频道（首次连接和断线重连均走此路径）。
            # 服务端在 disconnect 时会清除客户端的订阅状态，
            # 因此 Socket.IO 连接后必须显式订阅，否则服务端无法将消息推送回来。
            # 注意：connect() 方法不再额外调用 subscribe，避免重复订阅。
            if self.session_id and self._socket:
                try:
                    await self._socket.subscribe(self.session_id)
                    # 订阅成功后再对账：断线期间丢失的补偿广播由此兜底。
                    # force_terminal 仅在 runner 明确 dead/none 时启用，未知状态
                    # 不终结仍可能在执行中的 turn。
                    try:
                        runner_status = (self.runner_info or {}).get("status")
                        await self.reconcile_active_turns(
                            force_terminal=runner_status in ("dead", "none")
                        )
                    except Exception:
                        # 对账是 best-effort：失败不能弹错、也不能打断订阅（对齐 Web）
                        pass
                except Exception as e:
                    self._notify_error(f"订阅失败: {e}")

        @self._socket.on("disconnect")
        async def handle_disconnect():
            self.connected = False
            self._notify_change()
            if self._on_connection_change:
                self._on_connection_change(False)

    async def disconnect(self):
        """Disconnect from Socket.IO server."""
        if self._socket:
            try:
                await self._socket.disconnect()
            except Exception:
                pass
            self._socket = None
        self.connected = False
        self.session_id = None
        self.runner_info = None
        self.runner_alive = False
        self._notify_change()

    async def close(self):
        """Close all connections and clean up."""
        await self.disconnect()
        await self._api.close()
