"""ChatScreen — 主聊天界面（简洁模式），也是 ``broca tui`` 的默认落点。

正常形态是三栏布局：

- Left: AgentSidebar (agent list & management)
- Center: MessageList (TurnCards) + ChatInput
- Right: InfoSidebar (session info, runner, stats via API)

**空态**（``empty_state=True`` / ``session_id`` 为空）：保留 header，中间换成
「还没有可用的会话」+「新建会话」+「会话列表」两个入口。触发场景有两个：
裸启动但一个会话都没有（G1 / F2），以及 ``--session <已删除 id>``（G1 / F7）。
空态不建 store 连接、不轮询 runner，避免对着空 session_id 发请求。

Manages Socket.IO lifecycle, event callbacks, and navigation.
"""

from __future__ import annotations

import time

from textual import events, on
from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.screen import ModalScreen, Screen
from textual.widgets import Button, Static

from broca_tui.api.session import SessionAPI
from broca_tui.config import (
    current_workspace,
    get_preferences,
    remember_last_session,
    update_preferences,
)
from broca_tui.screens.chat_actions import ChatActionsMixin
from broca_tui.screens.chat_connection import ChatConnectionMixin
from broca_tui.screens.session_list import SessionListScreen
from broca_tui.screens.session_list_dialogs import CreateSessionDialog
from broca_tui.stores.agent_store import AgentStore
from broca_tui.stores.chat_store import ChatStore
from broca_tui.theme.tokens import LAYOUT_BREAKPOINTS
from broca_tui.widgets.common.selectable_static import SelectionHitRedirectMixin
from broca_tui.widgets.input.chat_input import ChatInput
from broca_tui.widgets.layout.agent_sidebar import AgentSidebar
from broca_tui.widgets.layout.chat_header import ChatHeader
from broca_tui.widgets.layout.info_sidebar import InfoSidebar
from broca_tui.widgets.layout.orchestration_banner import OrchestrationBanner
from broca_tui.widgets.message.message_list import MessageList


class ChatScreen(
    ChatConnectionMixin,
    ChatActionsMixin,
    SelectionHitRedirectMixin,
    Screen,
):
    """Main chat interface with three-panel layout (简洁模式：TurnCard)."""

    BINDINGS = [
        ("ctrl+s", "go_to_sessions", "会话列表"),
        ("ctrl+l", "toggle_left_sidebar", "左侧栏"),
        ("ctrl+r", "toggle_right_sidebar", "右侧栏"),
    ]

    _leave_timestamp: float = 0.0

    _screen_created_timestamp: float = 0.0

    _LEAVE_TIMEOUT_SECONDS: float = 60  # 1 分钟

    def __init__(
        self,
        session_id: str = "",
        execution_id: str | None = None,
        category: str = "normal",
        empty_state: bool = False,
        **kwargs,
    ):
        """Initialize chat screen.

        Args:
            session_id: Session ID to connect to（空串 = 空态，见 ``empty_state``）
            execution_id: Optional execution ID for message filtering
            category: Session category ('normal' or 'agent-orchestration')
            empty_state: 强制空态（没有任何可用会话 / ``--session`` 指向已删除会话）。
                不传时按 ``session_id`` 是否为空自动判定。
        """
        super().__init__(**kwargs)
        self._session_id = session_id
        # 空态：裸启动但一个会话都没有，或 --session 指向已删除的会话。
        # 这时不能去连接 store（没有 session_id 可连），要给出「新建会话」入口。
        self._empty_state = bool(empty_state) or not session_id
        self._execution_id = execution_id
        self._category = category

        # Stores
        self._chat_store = ChatStore()
        self._agent_store = AgentStore()

        # 显示模式（G2）：偏好文件是唯一真源，store 只持有渲染用的当前值。
        # 读失败不影响进会话（回落 concise）。
        try:
            self._chat_store.display_mode = get_preferences().display_mode
        except Exception:
            pass

        # Track last rendered turn count
        self._last_turn_count = -1

        # Track active dialog for auto-dismiss on new task messages
        self._active_dialog: ModalScreen | None = None
        # 活动弹窗的精确归属（request_id / turn_id），用于按范围关闭而非「任意消息全关」
        self._active_dialog_request_id: str | None = None
        self._active_dialog_turn_id: str | None = None

        # 离开页面检测：记录 screen 创建时间，兜底后台打开的场景
        self._leave_timestamp: float = 0.0
        self._screen_created_timestamp: float = time.time()

        # 当前布局档位（wide / medium / narrow）。由 on_resize 驱动，见 apply_layout_tier。
        # 空档位 = 还没算过，首次 on_mount/on_resize 会立刻算并应用。
        self._layout_tier: str = ""

    def compose(self) -> ComposeResult:
        """Create the layout（空态时只有 header + 空态占位，不建三栏）。"""
        if self._empty_state:
            yield from self._compose_empty_state()
            return

        is_orch = self._category == "agent-orchestration"
        with Vertical(classes="chat-screen"):
            # Header
            header = ChatHeader(session_id=self._session_id, id="chat-header")
            header.is_agent_orchestration = is_orch
            yield header

            # Main content: three panels
            with Horizontal(classes="chat-content", id="chat-content"):
                # Left: Agent sidebar
                yield AgentSidebar(
                    store=self._agent_store, id="agent-sidebar", classes="sidebar"
                )

                # Center: Messages (TurnCards) + Input
                with Vertical(classes="main-content"):
                    yield MessageList(id="message-list")
                    if is_orch:
                        yield OrchestrationBanner(
                            session_id=self._session_id,
                            id="orchestration-banner",
                            classes="chat-input-container",
                        )
                    else:
                        yield ChatInput(id="chat-input", classes="chat-input-container")

                # Right: Info sidebar
                yield InfoSidebar(
                    session_id=self._session_id,
                    chat_store=self._chat_store,
                    id="info-sidebar",
                    classes="sidebar sidebar-right",
                )

    def _compose_empty_state(self) -> ComposeResult:
        """空态页：说明 +「新建会话」+「会话列表」两个入口（G1 / F2 / F7）。

        为什么要停在 chat 页而不是会话列表：用户敲的是 ``broca tui``，
        期望的落点是「聊天」，没有可聊的会话时应该在这里告诉他怎么开始，
        而不是把他丢进一个管理页面。

        文案要交代**范围**：默认落点只在当前项目（启动目录）内找会话（对齐 VS Code），
        所以「一个会话都没有」很可能只是「本项目没有」。不说清楚，用户会以为会话丢了
        —— 明明同一个后端里还有一堆别的项目的会话。
        """
        with Vertical(classes="chat-screen"):
            yield ChatHeader(session_id="", id="chat-header")
            with Vertical(id="chat-empty-state", classes="chat-empty-state"):
                yield Static("还没有可用的会话", classes="chat-empty-title")
                workspace = current_workspace()
                hint = "创建一个新会话开始对话，或打开会话列表选择已有会话。"
                if workspace:
                    hint += (
                        f"\n当前项目（{workspace}）下没有会话；"
                        "会话列表里可关闭「只看当前项目」查看全部。"
                    )
                yield Static(hint, classes="chat-empty-hint")
                with Horizontal(classes="chat-empty-actions"):
                    yield Button("＋ 新建会话", id="btn-empty-create", variant="primary")
                    yield Button("☰ 会话列表", id="btn-empty-sessions")

    @on(Button.Pressed, "#btn-empty-sessions")
    def _open_session_list_from_empty(self) -> None:
        """空态 → 会话列表（与 header 的「☰ 会话列表」入口同一目的地）。"""
        self.app.push_screen(SessionListScreen())

    @on(Button.Pressed, "#btn-empty-create")
    async def _create_session_from_empty(self) -> None:
        """空态 →「新建会话」弹窗 → 创建成功后直接进入该会话。"""
        dialog = CreateSessionDialog()
        result = await self.app.push_screen_wait(dialog)
        if not (result and result.get("action") == "create"):
            return

        api = SessionAPI()
        try:
            created = await api.create_session(
                description=result.get("description"),
                workspace=result.get("workspace"),
                category=result.get("category"),
                provider=result.get("provider"),
                model=result.get("model"),
            )
        except Exception as exc:  # 网络/后端异常：提示而不是崩掉空态页
            self.notify(f"创建会话失败: {exc}", severity="error", timeout=8)
            return
        finally:
            try:
                await api.close()
            except Exception:
                pass

        session_id = (created or {}).get("session_id") if isinstance(created, dict) else None
        if not session_id:
            self.notify("创建会话失败：后端未返回 session_id", severity="error", timeout=8)
            return
        # switch_screen 直接替换掉空态页，避免返回时又看到一个「空态」
        self.app.switch_screen(ChatScreen(session_id=session_id))

    def on_mount(self) -> None:
        """Connect to Socket.IO and load data on mount."""
        header = self.query_one("#chat-header", ChatHeader)

        # 首帧档位：`run_test` / 真实运行都可能不发第一次 Resize，先按当前列数算一遍。
        self.apply_layout_tier(self.size.width)

        if self._empty_state:
            # 空态没有 session_id 可连：不建 store 连接、不轮询健康检查
            return

        # 进入会话即记录「上次会话」（对齐 Web ``writeLastSessionId`` 的时机）。
        # 放在这里而不是 app._open_chat：从会话列表、空态新建、落地决策三条路径
        # 最终都会 mount 这个 screen，记在 on_mount 才能保证不漏。
        # **按启动目录分键**（与 VS Code 宿主写``currentWorkspacePath()``同名同义）：
        # 单键记录会让「项目 A 里打开过的会话」成为项目 B 的落点候选。
        if self._session_id:
            try:
                remember_last_session(self._session_id, current_workspace())
            except Exception:
                # 偏好写盘失败绝不能阻断进会话（只影响下次落点）
                pass

        # Set execution filter display
        if self._execution_id:
            header.set_execution_filter(self._execution_id)

        # Connect stores to widgets
        self._setup_connections()

        # 显示模式：把偏好里的值落到 header 标签与 MessageList 上（不写盘，值没变）。
        self._apply_display_mode(self._chat_store.display_mode, persist=False)

        # Start periodic connection health check (every 15s)
        self.set_interval(15, self._check_connection_health)

        # Defer connection to after layout is stable
        self.call_after_refresh(self._deferred_connect)

    def action_go_to_sessions(self) -> None:
        """Navigate to session list.

        Task 1.3 之后 chat 页是**落点**，不再必然压在会话列表上面，所以不能无脑
        ``pop_screen()``（落地进来的 chat 下面只有 App 的空白默认屏）。这里分两条路：

        * 栈里已经有会话列表（从列表进入的 chat）→ 一路 pop 回到**同一个**列表实例。
          不能用 ``switch_screen``：它只替换栈顶，下面那份列表会残留成两份。
        * 栈里没有（落地直达的 chat）→ ``switch_screen`` 换成会话列表，栈深度不变。
        """

        async def _go():
            await self._chat_store.disconnect()
            existing = next(
                (
                    screen
                    for screen in reversed(self.app.screen_stack[:-1])
                    if isinstance(screen, SessionListScreen)
                ),
                None,
            )
            if existing is not None:
                while self.app.screen is not existing and len(self.app.screen_stack) > 1:
                    self.app.pop_screen()
                return
            self.app.switch_screen(SessionListScreen())

        self.run_worker(_go())

    def action_go_to_crew(self) -> None:
        """Navigate to crew execution management."""
        from broca_tui.screens.crew_executions import CrewExecutionsScreen

        async def _go():
            await self._chat_store.disconnect()
            self.app.switch_screen(CrewExecutionsScreen(session_id=self._session_id))

        self.run_worker(_go())

    def action_toggle_left_sidebar(self) -> None:
        """Toggle left sidebar visibility."""
        self._toggle_sidebar("#agent-sidebar")

    def action_toggle_right_sidebar(self) -> None:
        """Toggle right sidebar visibility."""
        self._toggle_sidebar("#info-sidebar")

    def _toggle_sidebar(self, selector: str) -> None:
        """按 selector 开合侧栏；空态页没有侧栏时静默忽略。

        空态（没有可用会话）不建三栏，但 `ctrl+l` / `ctrl+r` 是 screen 级绑定，
        没有这层保护会抛 ``NoMatches`` 崩掉整个界面。
        """
        try:
            widget = self.query_one(selector)
        except Exception:
            return
        widget.display = not widget.display

    # ==================== 断点布局（列数驱动重排） ====================

    def on_resize(self, event: events.Resize) -> None:
        """终端列数变化 → 重新计算档位并重排（TCSS 没有 ``@media``，只能靠事件）。

        ``event.size`` 是**新**尺寸；``self.size`` 在这个时机可能还没更新，
        因此显式用事件里的宽度，避免读到上一帧的旧值。
        """
        self.apply_layout_tier(event.size.width)

    def apply_layout_tier(self, columns: int) -> str:
        """按列数应用布局档位，返回档位名（``wide`` / ``medium`` / ``narrow``）。

        只有**档位变化**时才重置侧栏可见性——否则用户在 140 列手动按 ``ctrl+r``
        收起右栏后，任何一次无关的 Resize 都会把它又弹回来。
        档位切换后的默认值来自 :data:`broca_tui.theme.tokens.LAYOUT_BREAKPOINTS`，
        是计划里「100–119 默认只显示中+左、<100 单栏」的唯一落点。
        """
        tier = LAYOUT_BREAKPOINTS.tier(columns)
        if columns <= 0:
            # 首帧还没拿到尺寸（compose/on_mount 早于第一次 Resize）：不要按 narrow 处理，
            # 否则会先把两侧栏藏起来、再等一次 Resize 弹回来，产生可见的闪烁。
            return self._layout_tier
        if tier == self._layout_tier:
            return tier
        self._layout_tier = tier
        self._apply_tier_visibility(columns)
        return tier

    def _apply_tier_visibility(self, columns: int) -> None:
        """把档位默认可见性写到两侧栏上（空态页没有侧栏 → 跳过）。"""
        if self._empty_state:
            return
        visibility = (
            ("#agent-sidebar", LAYOUT_BREAKPOINTS.left_visible(columns)),
            ("#info-sidebar", LAYOUT_BREAKPOINTS.right_visible(columns)),
        )
        for selector, visible in visibility:
            try:
                widget = self.query_one(selector)
            except Exception:
                continue
            widget.display = visible
        # 侧栏显示/隐藏会改中栏宽度 → 换行数 → 内容高度；贴底恢复由
        # `MessageList.on_resize` 自己做（谁持有滚动状态谁负责，Screen 不去戳私有字段）。

    def on_leave(self) -> None:
        """Screen 被覆盖时记录离开时间。"""
        self._leave_timestamp = time.time()

    def on_resume(self) -> None:
        """Screen 恢复时检查是否超过1分钟，是则重连刷新。

        取离开时间和 screen 创建时间的较晚者，兜底后台打开 screen 的场景。
        """
        self._check_auto_refresh()

    def on_terminal_blur(self) -> None:
        """Terminal 窗口失去焦点（切到其他 App）。"""
        self._leave_timestamp = time.time()

    def on_terminal_focus(self) -> None:
        """Terminal 窗口恢复焦点（从其他 App 切回来）。"""
        self._check_auto_refresh()

    async def stop_runner(self):
        """Stop the runner when exiting."""
        await self._chat_store.stop_runner()

    async def disconnect_all(self):
        """Disconnect all connections when exiting."""
        await self._chat_store.disconnect()

    def on_unmount(self) -> None:
        """Clean up on unmount."""
        self.call_later(self._cleanup_api)

    async def _cleanup_api(self):
        """Close API sessions synchronously."""
        for store in (self._chat_store, self._agent_store):
            try:
                await store.close()
            except Exception:
                pass
