"""ChatStore 的基础状态与回调注册。

`__init__` 里初始化全部切片共用的字段；`on_*` 注册回调；`_notify_*` 统一
节流通知（渲染层只看到这一处变更信号）。

从 `stores/chat_store.py` 拆出，行为逐字保留。
"""

from collections.abc import Callable
from typing import Any

from broca.communication.socketio_client import SocketIOClient

from broca_tui.api.session import SessionAPI
from broca_tui.config import get_config
from broca_tui.core.errors import clean_error_message
from broca_tui.core.models import TurnSummary


class ChatStoreBase:
    """ChatStore 的基础状态与回调注册。"""

    def __init__(self, api: SessionAPI | None = None):
        """Initialize chat store.

        Args:
            api: SessionAPI instance. Creates a new one if not provided.
        """
        self._api = api or SessionAPI()
        self._config = get_config()

        # Socket.IO client
        self._socket: SocketIOClient | None = None

        # Connection state
        self.connected: bool = False
        self.connecting: bool = False
        self.session_id: str | None = None
        self.execution_id: str | None = None
        self.is_agent_orchestration: bool = False

        # Messages (简洁模式: turn_summaries 替代 messages 用于渲染)
        self.show_redo_button: bool = False
        self.redo_receiver_id: str | None = None
        self._preserve_redo: bool = False  # Prevent redo from being cleared after undo

        # Loading state
        self.loading: bool = False

        # 显示模式（G2：简洁 / 明细）。初值由 screens/chat.py 用偏好覆盖。
        self.display_mode: str = "concise"

        # 明细模式的消息切片（见 `stores/chat/messages.py`）
        self.messages: list[dict[str, Any]] = []
        self.messages_loaded: bool = False
        self.messages_skip: int = 0
        self.has_more_messages: bool = False
        self.loading_messages: bool = False
        self.messages_loading_first_page: bool = False
        self._live_message_counter: int = 0
        #: 流式分片累积：`message_id → {(kind, index): (正文, 推理)}`
        self._pending_chunks: dict[str, dict[Any, tuple[str, str]]] = {}
        #: 无 index 的流式分片的到达序号（保证拼接顺序稳定）
        self._chunk_seq: int = 0

        # Turn summaries (简洁模式)
        self.turn_summaries: list[TurnSummary] = []
        self.turn_history_skip: int = 0
        self.has_more_turns: bool = False
        self.loading_more_turns: bool = False
        self.active_turn_index: int = -1  # 当前活跃 turn 在列表中的索引
        # 耗时改为消息驱动，不再使用定时器
        self._change_timer: Any = None  # asyncio.TimerHandle: throttle _notify_change
        self._on_get_agent_name: Callable[[str], str | None] | None = None
        # 分页游标当前适用于哪个会话（同会话刷新必须保留游标，见 `history.py`）
        self._turns_loaded_session: str | None = None
        # 分页代号：整页重载 / 切会话都会 +1，迟到的响应据此作废。
        self._turn_load_generation: int = 0
        self._messages_load_generation: int = 0
        # 分页时判断「有没有可见进展」用的 agent 勾选（空 = 不过滤，对齐 Web）
        self.visible_agent_ids: list[str] = []
        self.all_agent_ids: list[str] = []

        # Track last message_id that had content per turn (for agent_response separator logic)
        self._turn_content_msg_id: dict[str, str] = {}

        # Track seen tool_call_ids per turn (dedup: backend sends preview→actual→result for same call)
        self._turn_seen_tool_call_ids: dict[str, set[str]] = {}

        # Track seen user_message ids per turn（mid-step 广播可能重复投递同一条）
        self._turn_seen_user_msg_ids: dict[str, set[str]] = {}

        # Track seen streaming chunk keys（`message_id:index`）—— 重放不得重复拼正文
        self._turn_seen_chunk_keys: dict[str, set[str]] = {}

        # Track seen step ids（`step_start` 重复投递不得让步骤数翻倍）
        self._turn_seen_step_ids: dict[str, set[str]] = {}

        # Track last response message_id per turn (for reasoning delimiting and undo targeting)
        self._turn_last_response_msg_id: dict[str, str] = {}

        # Input state
        self.input_text: str = ""

        # Runner state
        self.runner_info: dict[str, Any] | None = None
        self.runner_alive: bool = False

        # Permission dialog state（``turn_id`` / ``timeout`` 对齐 Web ``permissionSlice``：
        # 只按 request_id / turn_id 精确关闭，绝不因其他 agent 的实时消息误关）
        self.permission_dialog: dict[str, Any] = {
            "visible": False,
            "request_id": None,
            "sender_id": None,
            "message": "",
            "request_type": "general",
            "turn_id": None,
            "timeout": None,
        }

        # Agent query dialog state（ask_user，同上）
        self.agent_query_dialog: dict[str, Any] = {
            "visible": False,
            "request_id": None,
            "sender_id": None,
            "question": "",
            "options": [],
            "turn_id": None,
            "timeout": None,
        }

        # Callbacks
        self._on_change: Callable[[], None] | None = None
        self._on_error: Callable[..., None] | None = None
        self._on_info: Callable[[str], None] | None = None
        self._on_permission: Callable[[dict[str, Any]], None] | None = None
        self._on_agent_query: Callable[[dict[str, Any]], None] | None = None
        self._on_message: Callable[[dict[str, Any]], None] | None = None
        self._on_connection_change: Callable[[bool], None] | None = None
        self._on_dismiss_dialogs: Callable[[dict[str, Any]], None] | None = None

    def on_change(self, callback: Callable[[], None]):
        """Register callback for general state changes."""
        self._on_change = callback

    def on_error(self, callback: Callable[..., None]):
        """Register callback for errors."""
        self._on_error = callback

    def on_info(self, callback: Callable[[str], None]):
        """Register callback for info/success notifications."""
        self._on_info = callback

    def on_permission_request(self, callback: Callable[[dict[str, Any]], None]):
        """Register callback for permission requests."""
        self._on_permission = callback

    def on_agent_query(self, callback: Callable[[dict[str, Any]], None]):
        """Register callback for agent queries."""
        self._on_agent_query = callback

    def on_message_received(self, callback: Callable[[dict[str, Any]], None]):
        """Register callback for new messages."""
        self._on_message = callback

    def on_connection_change(self, callback: Callable[[bool], None]):
        """Register callback for connection state changes."""
        self._on_connection_change = callback

    def on_dismiss_dialogs(self, callback: Callable[[dict[str, Any]], None]):
        """Register callback to close a dialog by precise scope.

        Callback 收到 ``{"request_id": ...}`` 或 ``{"turn_id": ...}``，
        只在匹配当前弹窗时才关闭（对齐 Web：其他 agent 的实时消息不影响弹窗）。
        """
        self._on_dismiss_dialogs = callback

    def on_get_agent_name(self, callback: Callable[[str], str | None]):
        """Register callback to get agent display name by ID."""
        self._on_get_agent_name = callback

    def _notify_change(self, force: bool = False):
        """Notify UI of state change, throttled.

        流式 streaming 场景下每秒可能收到 10+ 个 agent_response 事件，
        每个都触发全量 _render_turn_cards 会导致页面卡死。
        使用 80ms throttle 合并短时间内的连续更新。

        Args:
            force: 如果为 True，立即触发更新（用于 turn_start/turn_end 等关键事件）
        """
        if force:
            # 立即触发并取消待处理的节流更新
            if self._change_timer is not None:
                self._change_timer.cancel()
                self._change_timer = None
            if self._on_change:
                self._on_change()
            return

        # 节流：80ms 内多次调用只触发一次
        if self._change_timer is not None:
            return  # 已有待处理的更新
        import asyncio

        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            # 没有运行中的事件循环（单元测试 / 非 UI 上下文）：
            # 无法安排定时器，直接同步刷新，避免 "There is no current event loop"
            self._flush_change()
            return
        self._change_timer = loop.call_later(0.15, self._flush_change)

    def _flush_change(self):
        """Flush throttled change notification."""
        self._change_timer = None
        if self._on_change:
            self._on_change()

    def _notify_error(self, message: str, severity: str = "error"):
        """Notify UI of error, with JSON cleaned from message.

        Args:
            message: Error message text
            severity: One of 'warning', 'error', 'critical'
        """
        if self._on_error:
            self._on_error(clean_error_message(message), severity)

    def _notify_info(self, message: str):
        """Notify UI with info/success message."""
        if self._on_info:
            self._on_info(message)

    def _stop_change_timer(self):
        """停止变更节流定时器。"""
        if self._change_timer is not None:
            try:
                self._change_timer.cancel()
            except Exception:
                pass
            self._change_timer = None
