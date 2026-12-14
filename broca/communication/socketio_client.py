"""
Socket.io Client Module

This module provides a Socket.io client for multi-endpoint communication.
Supports browser, command-line, VSCode plugin, and browser plugin clients.
"""

import asyncio
import json
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Tuple

from socketio import AsyncClient

from broca.logging_config import get_logger
from broca.errors import CommunicationError
from broca.session.models import Message, MessageProtocol, MessageRole, MessageType
from broca.components.communicator import Communicator

logger = get_logger(__name__)

#: Default timeout (seconds) before an unacknowledged message callback is auto-cleanuped.
MESSAGE_CALLBACK_TIMEOUT: float = 120.0


@dataclass
class ConnectionInfo:
    """Connection information"""

    server_url: str
    client_id: str
    client_type: str
    user_id: Optional[str] = None
    connected: bool = False
    subscriptions: List[str] = field(default_factory=list)


class _MessageDispatcher:
    """消息事件分发器：根据 message_type 路由到对应的 event handler。

    从 SocketIOClient 提取，将 if-elif 链替换为 dispatch table 查找。
    """

    def __init__(self, trigger_event: Callable, get_connection_info: Callable):
        self._trigger = trigger_event
        self._get_info = get_connection_info
        # NOTE: SUBSCRIBE/UNSUBSCRIBE are NOT in the table — they are handled
        # by early-return branches in dispatch() with extra side effects.
        self._table: Dict[MessageType, str] = {
            MessageType.USER_MESSAGE: "user_message",
            MessageType.AGENT_RESPONSE: "agent_response",
            MessageType.AGENT_ERROR: "agent_error",
            MessageType.AGENT_SYSTEM_MESSAGE: "agent_system_message",
            MessageType.SYSTEM_MESSAGE: "system_message",
            MessageType.AGENT_REQUEST: "agent_request",
            MessageType.AGENT_REQUEST_RESPONSE: "agent_request_response",
            MessageType.AGENT_NOTIFY: "agent_notify",
            MessageType.AGENT_DELEGATE: "agent_delegate",
            MessageType.TURN_START: "turn_start",
            MessageType.TURN_END: "turn_end",
            MessageType.STEP_START: "step_start",
            MessageType.STEP_END: "step_end",
            MessageType.TOOL_CALL: "tool_call",
            MessageType.COMMAND: "command",
            MessageType.COMMAND_RESULT: "command_result",
            MessageType.PERMISSION_REQUEST: "permission_request",
            MessageType.PERMISSION_RESPONSE: "permission_response",
            MessageType.AGENT_QUERY: "agent_query",
            MessageType.USER_ANSWER: "user_answer",
            MessageType.REQUEST_RESOLVED: "request_resolved",
            MessageType.ERROR: "error",
            MessageType.BROADCAST: "broadcast",
            MessageType.PING: "ping",
            MessageType.PONG: "pong",
        }

    async def dispatch(self, message: Message) -> None:
        # subscribe/unsubscribe 有额外副作用
        if message.message_type == MessageType.SUBSCRIBE:
            info = self._get_info()
            if message.subscription and message.subscription not in info.subscriptions:
                info.subscriptions.append(message.subscription)
            await self._trigger("subscribe", message)
            return
        if message.message_type == MessageType.UNSUBSCRIBE:
            info = self._get_info()
            if message.subscription and message.subscription in info.subscriptions:
                info.subscriptions.remove(message.subscription)
            await self._trigger("unsubscribe", message)
            return

        # ERROR 类型有额外日志
        if message.message_type == MessageType.ERROR:
            logger.error(f"Error from server: {message.data.get('error_message')}")

        # 通用 dispatch
        event_name = self._table.get(message.message_type)
        if event_name is None:
            logger.debug(f"Unhandled message type: {message.message_type}")
            return
        await self._trigger(event_name, message)


class SocketIOClient(Communicator):
    """
    Socket.io client for multi-endpoint communication.

    Features:
    - Connect to Socket.io server
    - Send and receive messages
    - Subscribe to channels
    - Handle events
    - Automatic reconnection — armed from construction when
      ``auto_reconnect=True``, so a *first* connect failure is retried with
      exponential backoff; exhausted retries emit ``reconnect_exhausted``.
      Only ``disconnect()`` / ``enable_auto_reconnect(False)`` disarm it.
    """

    def __init__(
        self,
        server_url: str = "http://localhost:6666",
        client_type: str = "cli",
        client_id: Optional[str] = None,
        user_id: Optional[str] = None,
        auto_reconnect: bool = True,
        reconnect_delay: float = 1.0,
        max_reconnect_attempts: int = 5,
    ):
        """
        Initialize Socket.io client

        Args:
            server_url: Socket.io server URL
            client_type: Client type (browser, cli, vscode, browser_plugin)
            client_id: Client identifier
            user_id: User identifier
            auto_reconnect: Enable automatic reconnection
            reconnect_delay: Delay between reconnection attempts
            max_reconnect_attempts: Maximum reconnection attempts
        """
        self.server_url = server_url
        self.client_type = client_type
        self.client_id = client_id or f"{client_type}_{id(self)}"
        self.user_id = user_id
        self._session_id: Optional[str] = None
        self.auto_reconnect = auto_reconnect
        self.reconnect_delay = reconnect_delay
        self.max_reconnect_attempts = max_reconnect_attempts

        # Initialize Socket.io client
        self.sio = AsyncClient(logger=False, engineio_logger=False)

        # Connection info
        self.connection_info = ConnectionInfo(
            server_url=server_url,
            client_id=self.client_id,
            client_type=client_type,
            user_id=user_id,
        )

        # Event handlers
        self.event_handlers: Dict[str, List[Callable]] = {}

        # Message dispatcher
        self._dispatcher = _MessageDispatcher(self._trigger_event, self.get_connection_info)

        # Message callbacks: message_id -> (callback, registered_at_timestamp)
        self.message_callbacks: Dict[str, Tuple[Callable, float]] = {}
        self._callback_cleanup_task: Optional[asyncio.Task] = None

        # ACK timeout for send() (agent-to-agent transport confirmation, <=2s).
        # Independent of send_message()'s callback machinery and request_timeout.
        self._ack_timeout: float = 2.0

        # Connection event for waiting on connection
        self._connect_event = asyncio.Event()

        # Setup event handlers
        self._setup_event_handlers()

        # Reconnection state
        self._reconnect_task: Optional[asyncio.Task] = None
        # Armed from construction when ``auto_reconnect=True``: a *first*
        # ``connect()`` failure (cold-start race — the Socket.IO server has not
        # bound its port yet) must be retried too, so the loop cannot wait for a
        # successful connect to set this flag.  Only ``disconnect()`` and
        # ``enable_auto_reconnect(False)`` disarm it.
        self._should_reconnect = auto_reconnect
        # Re-entrancy guard: ``_reconnect()`` calls ``connect()``, and *both*
        # failure paths of ``connect()`` arm a reconnect — without this flag a
        # single failure would spawn a second loop from inside the first one.
        self._reconnecting = False

    def _setup_event_handlers(self):
        """Setup Socket.io event handlers"""

        @self.sio.event
        async def connect():
            """Handle connection to server"""
            logger.debug(f"Connected to server at {self.server_url}")
            self.connection_info.connected = True

            # Signal that connection is complete
            self._connect_event.set()

            # Trigger connect event
            await self._trigger_event("connect")

            # Send connection message (role=SYSTEM: this is a protocol message, not user input)
            from broca.session.models import Message, MessageRole

            connect_msg = Message(
                message_type=MessageType.CONNECT,
                role=MessageRole.SYSTEM,
                sender_id=self.client_id,
                data={"content": "Connected to server"},
            )

            await self.send_message(connect_msg)

            logger.debug(f"Client {self.client_id} connected successfully")

        @self.sio.event
        async def disconnect():
            """Handle disconnection from server"""
            logger.debug(f"Disconnected from server at {self.server_url}")
            self.connection_info.connected = False

            # Clear the connect event
            self._connect_event.clear()

            # Trigger disconnect event
            await self._trigger_event("disconnect")

            # Start reconnection if enabled
            if self.auto_reconnect and self._should_reconnect:
                self._reconnect_task = asyncio.create_task(self._reconnect())

        @self.sio.event
        async def message(data):
            """Handle incoming messages"""
            try:
                message_data = json.loads(data) if isinstance(data, str) else data
                message = MessageProtocol.from_dict(message_data)
                logger.debug(f"Received message: {message}")
                await self._dispatcher.dispatch(message)
                await self._trigger_event("message", message)
                if message.message_id in self.message_callbacks:
                    callback, _ = self.message_callbacks.pop(message.message_id)
                    await callback(message)
            except json.JSONDecodeError as e:
                logger.error(f"Failed to parse message: {e}")
            except Exception as e:
                logger.error(f"Error processing message: {e}")

        @self.sio.event
        async def error(data):
            """Handle error messages"""
            logger.error(f"Server error: {data}")
            await self._trigger_event("error", data)

    async def _trigger_event(self, event_name: str, *args):
        """Trigger event handlers"""
        if event_name in self.event_handlers:
            for handler in self.event_handlers[event_name]:
                try:
                    await handler(*args)
                except Exception as e:
                    logger.error(f"Error in event handler {event_name}: {e}")

    async def connect(self, timeout: float = 10.0) -> bool:
        """Connect to server

        Args:
            timeout: Maximum time to wait for connection to be established

        Returns:
            True if connection established within timeout, False otherwise.
            Never raises — all failure paths return False.
        """
        if self.connection_info.connected:
            logger.warning("Already connected to server")
            return True

        # Clear the connect event before connecting
        self._connect_event.clear()

        try:
            # Add headers for connection
            headers = {
                "X-Client-Type": self.client_type,
                "X-Client-ID": self.client_id,
            }
            if self.user_id:
                headers["X-User-ID"] = self.user_id

            # Connect to server
            await self.sio.connect(
                self.server_url, headers=headers, transports=["websocket", "polling"]
            )

            # Wait for the connect event to be triggered
            try:
                await asyncio.wait_for(self._connect_event.wait(), timeout=timeout)
                # Start background callback cleanup task
                self._start_callback_cleanup()
                return True
            except asyncio.TimeoutError:
                logger.error(f"Connection timeout after {timeout}s")
                try:
                    await self.sio.disconnect()
                except Exception:
                    pass
                # A server that has not bound its port yet surfaces as a
                # timeout just as often as a connection refusal — retry both.
                self._arm_reconnect()
                return False

        except Exception as e:
            logger.error(f"Failed to connect to server: {e}")
            self._arm_reconnect()
            return False

    def _arm_reconnect(self) -> None:
        """Spawn the reconnect loop if reconnection is armed and idle.

        Idempotent by construction: refuses when reconnection is disarmed, when
        a loop is already running, or when called from *inside* a loop (which is
        what ``connect()`` failing inside ``_reconnect()`` would do).
        """
        if not (self.auto_reconnect and self._should_reconnect):
            return
        if self._reconnecting:
            return
        if self._reconnect_task is not None and not self._reconnect_task.done():
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:  # pragma: no cover - sync caller, no loop to run on
            logger.debug("No running event loop; reconnect loop not armed")
            return
        self._reconnect_task = loop.create_task(self._reconnect())

    def enable_auto_reconnect(self, enabled: bool = True) -> None:
        """Arm or disarm automatic reconnection at runtime.

        ``enabled=False`` additionally cancels any in-flight reconnect loop, so
        a client that was explicitly closed is never resurrected.
        """
        self.auto_reconnect = enabled
        self._should_reconnect = enabled
        if enabled:
            self._arm_reconnect()
            return
        if self._reconnect_task is not None:
            self._reconnect_task.cancel()
            self._reconnect_task = None

    async def disconnect(self):
        """Disconnect from server"""
        self._should_reconnect = False

        if self._reconnect_task:
            self._reconnect_task.cancel()
            try:
                await self._reconnect_task
            except asyncio.CancelledError:
                pass

        # Stop background callback cleanup task
        if self._callback_cleanup_task:
            self._callback_cleanup_task.cancel()
            try:
                await self._callback_cleanup_task
            except asyncio.CancelledError:
                pass
            self._callback_cleanup_task = None

        # Clear all pending callbacks
        self.message_callbacks.clear()

        if self.connection_info.connected:
            await self.sio.disconnect()
            logger.debug(f"Disconnected from server at {self.server_url}")

    async def _reconnect(self):
        """Attempt to reconnect to server.

        Re-entrancy guarded by ``_reconnecting``: this coroutine calls
        ``connect()``, whose failure paths arm a reconnect themselves.
        """
        if self._reconnecting:
            return
        self._reconnecting = True
        attempt = 0
        exhausted = False
        try:
            while attempt < self.max_reconnect_attempts and self._should_reconnect:
                attempt += 1
                logger.debug(
                    f"Reconnection attempt {attempt}/{self.max_reconnect_attempts}"
                )

                try:
                    await asyncio.sleep(self.reconnect_delay * attempt)
                    if await self.connect():
                        logger.info("Reconnected successfully")
                        return
                    logger.error(f"Reconnection attempt {attempt} failed")
                except asyncio.CancelledError:
                    raise
                except Exception as e:
                    logger.error(f"Reconnection attempt {attempt} failed: {e}")

            exhausted = self._should_reconnect
        finally:
            self._reconnecting = False
            self._reconnect_task = None

        # Emitted *outside* the guard so a handler may call
        # ``enable_auto_reconnect()`` to start a fresh loop.
        if exhausted:
            logger.error("Max reconnection attempts reached")
            await self._trigger_event("reconnect_exhausted", self.max_reconnect_attempts)

    def _start_callback_cleanup(self):
        """Start background task that periodically removes expired callbacks."""
        if self._callback_cleanup_task is None or self._callback_cleanup_task.done():
            self._callback_cleanup_task = asyncio.create_task(
                self._callback_cleanup_loop(), name="callback-cleanup"
            )

    async def _callback_cleanup_loop(self):
        """Periodically scan and remove expired message callbacks."""
        try:
            while True:
                await asyncio.sleep(30)
                now = asyncio.get_event_loop().time()
                expired = [
                    mid
                    for mid, (_, ts) in self.message_callbacks.items()
                    if now - ts > MESSAGE_CALLBACK_TIMEOUT
                ]
                for mid in expired:
                    self.message_callbacks.pop(mid, None)
                    logger.debug(f"Cleaned up expired callback for message {mid}")
        except asyncio.CancelledError:
            pass

    async def send_message(
        self,
        message: Message,
        callback: Optional[Callable] = None,
        retry_on_disconnect: bool = True,
    ) -> str:
        """
        Send message to server with automatic reconnection support

        Args:
            message: Message to send
            callback: Optional callback for response
            retry_on_disconnect: Whether to attempt reconnection if disconnected

        Returns:
            Message ID
        """
        # Check connection and attempt reconnection if needed
        if not self.connection_info.connected:
            if retry_on_disconnect and self.auto_reconnect:
                logger.info("Not connected to server, attempting to reconnect...")
                try:
                    await self.connect()
                except Exception as e:
                    logger.error(f"Failed to reconnect: {e}")
                    raise CommunicationError(
                        "Not connected to server and reconnection failed"
                    )
            else:
                logger.error("Not connected to server")
                raise CommunicationError("Not connected to server")

        # Set sender ID if not set
        if not message.sender_id:
            message.sender_id = self.client_id

        # Register callback if provided
        if callback:
            self.message_callbacks[message.message_id] = (callback, asyncio.get_event_loop().time())

        # Send message with retry logic
        max_retries = 2
        last_error: Optional[Exception] = None
        for attempt in range(max_retries):
            try:
                await self.sio.emit("message", MessageProtocol.to_dict(message))
                logger.debug(f"Sent message: {message}")
                return message.message_id
            except Exception as e:
                last_error = e
                if attempt < max_retries - 1:
                    logger.warning(
                        f"Failed to send message (attempt {attempt + 1}), retrying: {e}"
                    )
                    # Check if we're still connected
                    if not self.connection_info.connected and retry_on_disconnect:
                        try:
                            await self.connect()
                        except Exception as reconnect_error:
                            logger.error(f"Reconnection failed: {reconnect_error}")
        logger.error(f"Failed to send message after {max_retries} attempts: {last_error}")
        raise CommunicationError(
            f"Failed to send message after {max_retries} attempts: {last_error}"
        ) from last_error

    # -- Agent-to-agent communication (AgentMessenger transport) --------------
    #: Map AgentCommunication ``mode`` → MessageType for ``send()``.
    _SEND_TYPE_BY_MODE: Dict[str, MessageType] = {
        "request": MessageType.AGENT_REQUEST,
        "request_reply": MessageType.AGENT_REQUEST_RESPONSE,
        "notify": MessageType.AGENT_NOTIFY,
        "delegate": MessageType.AGENT_DELEGATE,
    }

    async def send(self, content: str, data: dict, receiver_id: str) -> dict:
        """Send an agent-to-agent message; return the routing ACK dict.

        ``message_type`` is decided by ``data["mode"]``.  This is separate from
        ``send_message()`` (which returns a ``str`` message id and uses
        ``message_callbacks``); the ACK uses a dedicated emit-callback + Future.
        """
        mode = (data or {}).get("mode")
        message_type = self._SEND_TYPE_BY_MODE.get(mode)
        if message_type is None:
            return {"status": "routing_failed", "reason": f"unknown_mode:{mode}"}
        # ``Message`` has no ``content`` field — content travels in ``data``.
        # Ensure the payload actually carries it (receivers read data["content"]).
        if data is not None and "content" not in data:
            data["content"] = content
        message = Message(
            message_type=message_type,
            role=MessageRole.AGENT,
            sender_id=self.client_id,
            receiver_id=receiver_id,
            subscription=self._session_id,
            data=data,
        )
        return await self._send_message_with_ack(message)

    async def _send_message_with_ack(self, message: Message) -> dict:
        """Emit with a socketio callback and await the server handler's return
        value as the transport ACK.

        Uses an independent ``ack_fn`` + Future — never touches
        ``self.message_callbacks`` (which ``send_message()`` uses for per-message
        response callbacks).  Times out after ``self._ack_timeout`` seconds and
        reports ``routing_failed``.
        """
        if not self.connection_info.connected:
            return {"status": "routing_failed", "reason": "not_connected"}

        loop = asyncio.get_running_loop()
        ack_future: asyncio.Future = loop.create_future()

        def ack_fn(result):
            if not ack_future.done():
                ack_future.set_result(result)

        try:
            await self.sio.emit(
                "message", MessageProtocol.to_dict(message), callback=ack_fn
            )
        except Exception as e:  # pragma: no cover - transport failure
            logger.warning(f"send() emit failed: {e}")
            return {"status": "routing_failed", "reason": f"emit_error:{e}"}

        try:
            result = await asyncio.wait_for(ack_future, timeout=self._ack_timeout)
        except asyncio.TimeoutError:
            return {"status": "routing_failed", "reason": "ack_timeout"}
        if not isinstance(result, dict):
            return {"status": "routing_failed", "reason": "invalid_ack"}
        return result

    async def send_user_message(
        self,
        content: str,
        subscription: Optional[str] = None,
        receiver_id: Optional[str] = None,
        room: Optional[str] = None,
        callback: Optional[Callable] = None,
        files: Optional[List[Dict[str, Any]]] = None,
    ) -> str:
        """Send user message.

        Args:
            files: 附件列表（每个元素是 ``{name, url, path, size, type,
                storage_key?, local_path?, sha256?}``）。引擎的
                ``_setup_turn`` 只认 ``Message.data["files"]``，多模态图片
                就是靠它变成 ``image_url`` part 的；TUI / VS Code / Web 三端
                走同一条字段，别再各发明一套。
        """
        message = MessageProtocol.create_user_message(
            content=content,
            sender_id=self.client_id,
            receiver_id=receiver_id,
            room=room,
            subscription=subscription,
            data={"files": list(files)} if files else {},
        )
        return await self.send_message(message, callback)

    async def send_user_message_acked(
        self,
        content: str,
        subscription: Optional[str] = None,
        receiver_id: Optional[str] = None,
        room: Optional[str] = None,
        files: Optional[List[Dict[str, Any]]] = None,
    ) -> dict:
        """Send a user message and return the server's routing ACK.

        Unlike :meth:`send_user_message` (fire-and-forget, returns the message
        id), this exposes *whether the server could route the message* — e.g.
        ``{"status": "routing_failed", "reason": "unknown_receiver"}`` when
        ``receiver_id`` names no connected client.  Never raises for routing
        failures; only genuinely unexpected errors propagate.
        """
        message = MessageProtocol.create_user_message(
            content=content,
            sender_id=self.client_id,
            receiver_id=receiver_id,
            room=room,
            subscription=subscription,
            data={"files": list(files)} if files else {},
        )
        return await self._send_message_with_ack(message)

    async def send_agent_response(
        self,
        content: str,
        reasoning_content: Optional[str] = None,
        index: int = 0,
        turn_id: Optional[str] = None,
        agent_id: Optional[str] = None,
        callback: Optional[Callable] = None,
        **kwargs,
    ) -> str:
        """Send agent response"""
        kwargs["sender_id"] = self.client_id
        if turn_id is not None:
            kwargs["turn_id"] = turn_id
        if agent_id is not None:
            kwargs["agent_id"] = agent_id
        message = MessageProtocol.create_agent_response(
            content=content, reasoning_content=reasoning_content, index=index, **kwargs
        )
        return await self.send_message(message, callback)

    async def send_tool_call(
        self,
        tool_call_id: Optional[str] = None,
        tool_name: str = "",
        arguments: Any = None,
        turn_id: Optional[str] = None,
        agent_id: Optional[str] = None,
        subscription: Optional[str] = None,
        # 以下为 SocketIOClient 扩展参数
        result: Optional[str] = None,
        status: Optional[bool] = None,
        receiver_id: Optional[str] = None,
        room: Optional[str] = None,
        callback: Optional[Callable] = None,
        message_id: Optional[str] = None,
    ) -> str:
        """Send tool call"""
        message = MessageProtocol.create_tool_call(
            tool_name=tool_name,
            arguments=arguments,
            tool_call_id=tool_call_id,
            result=result,
            status=status,
            sender_id=self.client_id,
            turn_id=turn_id,
            agent_id=agent_id,
            receiver_id=receiver_id,
            room=room,
            subscription=subscription,
            message_id=message_id,
        )
        return await self.send_message(message, callback)

    async def send_turn_start(
        self,
        turn_id: str,
        turn_description: str,
        receiver_id: Optional[str] = None,
        room: Optional[str] = None,
        subscription: Optional[str] = None,
        callback: Optional[Callable] = None,
    ) -> str:
        """Send turn start message"""
        message = MessageProtocol.create_turn_start(
            turn_id=turn_id,
            turn_description=turn_description,
            sender_id=self.client_id,
            receiver_id=receiver_id,
            room=room,
            subscription=subscription,
        )
        return await self.send_message(message, callback)

    async def send_turn_end(
        self,
        turn_id: str,
        result: Optional[str] = None,
        turn_description: Optional[str] = None,
        receiver_id: Optional[str] = None,
        room: Optional[str] = None,
        subscription: Optional[str] = None,
        callback: Optional[Callable] = None,
        message_id: Optional[str] = None,
        changed_files: Optional[Dict[str, Any]] = None,
    ) -> str:
        """Send turn end message"""
        message = MessageProtocol.create_turn_end(
            turn_id=turn_id,
            result=result,
            turn_description=turn_description,
            changed_files=changed_files,
            sender_id=self.client_id,
            receiver_id=receiver_id,
            room=room,
            subscription=subscription,
            message_id=message_id,
        )
        return await self.send_message(message, callback)

    async def send_command(
        self,
        command: str,
        arguments: Optional[Dict[str, Any]] = None,
        receiver_id: Optional[str] = None,
        room: Optional[str] = None,
        subscription: Optional[str] = None,
        callback: Optional[Callable] = None,
    ) -> str:
        """Send command"""
        message = MessageProtocol.create_command(
            command=command,
            arguments=arguments,
            sender_id=self.client_id,
            receiver_id=receiver_id,
            room=room,
            subscription=subscription,
        )
        return await self.send_message(message, callback)

    async def send_command_result(
        self,
        command: str,
        result: str,
        receiver_id: Optional[str] = None,
        room: Optional[str] = None,
        subscription: Optional[str] = None,
        callback: Optional[Callable] = None,
    ) -> str:
        """Send command result"""
        message = Message(
            message_type=MessageType.COMMAND_RESULT,
            role=MessageRole.SYSTEM,
            sender_id=self.client_id,
            receiver_id=receiver_id,
            room=room,
            subscription=subscription,
            data={
                "command": command,
                "result": result,
            },
        )
        return await self.send_message(message, callback)

    async def send_permission_request(
        self,
        message: str,
        request_id: Optional[str] = None,
        request_type: Optional[str] = None,
        receiver_id: Optional[str] = None,
        room: Optional[str] = None,
        subscription: Optional[str] = None,
        callback: Optional[Callable] = None,
        turn_id: Optional[str] = None,
        timeout: Optional[int] = None,
    ) -> str:
        """Send permission request"""
        msg = MessageProtocol.create_permission_request(
            message=message,
            request_id=request_id,
            request_type=request_type,
            sender_id=self.client_id,
            receiver_id=receiver_id,
            room=room,
            subscription=subscription,
            turn_id=turn_id,
            timeout=timeout,
        )
        return await self.send_message(msg, callback)

    async def send_permission_response(
        self,
        granted: bool,
        request_id: Optional[str] = None,
        receiver_id: Optional[str] = None,
        room: Optional[str] = None,
        subscription: Optional[str] = None,
        callback: Optional[Callable] = None,
    ) -> str:
        """Send permission response"""
        msg = MessageProtocol.create_permission_response(
            granted=granted,
            request_id=request_id,
            sender_id=self.client_id,
            receiver_id=receiver_id,
            room=room,
            subscription=subscription,
        )
        return await self.send_message(msg, callback)

    async def send_user_answer(
        self,
        answer: str,
        request_id: str,
        receiver_id: str,
        room: Optional[str] = None,
        subscription: Optional[str] = None,
    ):
        msg = MessageProtocol.create_user_answer(
            answer=answer,
            request_id=request_id,
            sender_id=self.client_id,
            receiver_id=receiver_id,
            room=room,
            subscription=subscription,
        )
        return await self.send_message(msg)

    async def send_error(
        self,
        error_info: dict,
        receiver_id: Optional[str] = None,
        room: Optional[str] = None,
        subscription: Optional[str] = None,
        callback: Optional[Callable] = None,
    ) -> str:
        """发送结构化错误消息到前端

        Args:
            error_info: 来自 BrocaError.to_dict() 的结构化错误信息，
                       包含 code / severity / message / recovery_hint / details / cause / traceback
        """
        msg = MessageProtocol.create_error_message(
            error_info=error_info,
            sender_id=self.client_id,
            receiver_id=receiver_id,
            room=room,
            subscription=subscription,
        )
        return await self.send_message(msg, callback)

    async def send_agent_system_message(self, content: str, subscription: str) -> str:
        """Send system message"""
        message = MessageProtocol.create_agent_system_message(
            content=content, subscription=subscription
        )
        return await self.send_message(message)

    async def subscribe(
        self, subscription: str, callback: Optional[Callable] = None
    ) -> str:
        """
        Subscribe to a channel

        Args:
            subscription: Subscription name
            callback: Optional callback for subscription acknowledgment

        Returns:
            Message ID
        """
        if not self.connection_info.connected:
            raise CommunicationError("Not connected to server")

        message = MessageProtocol.create_subscribe(
            subscription=subscription, sender_id=self.client_id
        )

        if callback:
            self.message_callbacks[message.message_id] = (callback, asyncio.get_event_loop().time())

        try:
            await self.sio.emit("subscribe", {"subscription": subscription})
            logger.debug(f"Subscribed to {subscription}")
            return message.message_id
        except CommunicationError:
            raise
        except Exception as e:
            logger.error(f"Failed to subscribe: {e}")
            raise CommunicationError(f"Failed to subscribe: {e}") from e

    async def unsubscribe(
        self, subscription: str, callback: Optional[Callable] = None
    ) -> str:
        """
        Unsubscribe from a channel

        Args:
            subscription: Subscription name
            callback: Optional callback for unsubscription acknowledgment

        Returns:
            Message ID
        """
        if not self.connection_info.connected:
            raise CommunicationError("Not connected to server")

        message = MessageProtocol.create_unsubscribe(
            subscription=subscription, sender_id=self.client_id
        )

        if callback:
            self.message_callbacks[message.message_id] = (callback, asyncio.get_event_loop().time())

        try:
            await self.sio.emit("unsubscribe", {"subscription": subscription})
            logger.debug(f"Unsubscribed from {subscription}")
            return message.message_id
        except CommunicationError:
            raise
        except Exception as e:
            logger.error(f"Failed to unsubscribe: {e}")
            raise CommunicationError(f"Failed to unsubscribe: {e}") from e

    async def broadcast(
        self,
        content: str,
        subscription: Optional[str] = None,
        callback: Optional[Callable] = None,
    ) -> str:
        """Broadcast message"""
        message = MessageProtocol.create_broadcast(
            content=content, subscription=subscription, sender_id=self.client_id
        )
        return await self.send_message(message, callback)

    def register_event_handler(self, event_name: str, func: Callable):
        if event_name not in self.event_handlers:
            self.event_handlers[event_name] = []
        if func not in self.event_handlers[event_name]:
            self.event_handlers[event_name].append(func)

    def on(self, event_name: str):
        """Decorator to register event handlers"""

        def decorator(func):
            self.register_event_handler(event_name, func)
            return func

        return decorator

    def on_message(self, func: Callable):
        """Decorator to register message handler"""
        return self.on("message")(func)

    def on_connect(self, func: Callable):
        """Decorator to register connect handler"""
        return self.on("connect")(func)

    def on_disconnect(self, func: Callable):
        """Decorator to register disconnect handler"""
        return self.on("disconnect")(func)

    def on_error(self, func: Callable):
        """Decorator to register error handler"""
        return self.on("error")(func)

    def on_user_message(self, func: Callable):
        """Decorator to register user message handler"""
        return self.on("user_message")(func)

    def on_agent_response(self, func: Callable):
        """Decorator to register agent response handler"""
        return self.on("agent_response")(func)

    def on_task_progress(self, func: Callable):
        """Decorator to register task progress handler"""
        return self.on("task_progress")(func)

    def on_turn_start(self, func: Callable):
        """Decorator to register turn start handler"""
        return self.on("turn_start")(func)

    def on_turn_end(self, func: Callable):
        """Decorator to register turn end handler"""
        return self.on("turn_end")(func)

    def on_tool_call(self, func: Callable):
        """Decorator to register tool call handler"""
        return self.on("tool_call")(func)

    def on_tool_result(self, func: Callable):
        """Decorator to register tool result handler"""
        return self.on("tool_result")(func)

    def on_command(self, func: Callable):
        """Decorator to register command handler"""
        return self.on("command")(func)

    def on_command_result(self, func: Callable):
        """Decorator to register command result handler"""
        return self.on("command_result")(func)

    def on_permission_request(self, func: Callable):
        """Decorator to register permission request handler"""
        return self.on("permission_request")(func)

    def on_permission_response(self, func: Callable):
        """Decorator to register permission response handler"""
        return self.on("permission_response")(func)

    def on_subscribe(self, func: Callable):
        """Decorator to register subscribe handler"""
        return self.on("subscribe")(func)

    def on_unsubscribe(self, func: Callable):
        """Decorator to register unsubscribe handler"""
        return self.on("unsubscribe")(func)

    def on_broadcast(self, func: Callable):
        """Decorator to register broadcast handler"""
        return self.on("broadcast")(func)

    def is_connected(self) -> bool:
        """Check if connected to server"""
        return self.connection_info.connected

    def get_connection_info(self) -> ConnectionInfo:
        """Get connection information"""
        return self.connection_info

    def get_subscriptions(self) -> List[str]:
        """Get list of subscriptions"""
        return self.connection_info.subscriptions.copy()

    async def initialize(
        self,
        agent_id: Optional[str] = None,
        session_id: Optional[str] = None,
        config: Any = None,
    ) -> None:
        """延迟初始化（registry 无参构造后调用）"""
        self._session_id = session_id
        if agent_id is not None:
            self.client_id = agent_id
            self.connection_info.client_id = agent_id
            if config is not None and getattr(config, "server_url", None):
                self.server_url = config.server_url
                self.connection_info.server_url = config.server_url

    async def shutdown(self) -> None:
        """BaseComponent 生命周期：断开 SocketIO 连接。"""
        await self.disconnect()
