"""
MessageList Widget

Message list with:
- Virtual scrolling (via ScrollableContainer)
- Auto-scroll to bottom on new turns
- Infinite scroll up for turn history loading
- TurnCard rendering (简洁模式) / MessageCard rendering (明细模式)
- Empty state and loading indicator
- Redo button display after undo
"""

from __future__ import annotations

from collections.abc import Callable

from textual import events
from textual.app import ComposeResult
from textual.containers import ScrollableContainer, Vertical
from textual.reactive import reactive
from textual.widgets import Button, Label

from broca_tui.core.models import TurnSummary
from broca_tui.core.turn_order import is_turn_in_progress
from broca_tui.widgets.common.events import UndoRequested
from broca_tui.widgets.dialogs.undo_confirm_dialog import UndoConfirmDialog
from broca_tui.widgets.message.message_card import MessageCard
from broca_tui.widgets.message.message_card_model import message_turn_id
from broca_tui.widgets.message.message_list_concise import MessageListConciseMixin
from broca_tui.widgets.message.message_list_modes import MessageListModesMixin
from broca_tui.widgets.message.message_list_scroll import MessageListScrollMixin


class MessageList(
    MessageListScrollMixin, MessageListConciseMixin, MessageListModesMixin, Vertical
):
    """Scrollable message list.

    两种显示模式（计划 G2）：

    * ``concise`` —— 一轮一张 :class:`TurnCard`（数据源：turn 摘要）；
    * ``detail``  —— 一条消息一张 :class:`MessageCard`（数据源：message 列表）。

    模式只是「渲染哪一份数据」，两份数据都常驻内存，切换时不清空任何一侧
    （``preserveLive``：已经在屏幕上的流式内容不能因为切换而消失）。
    """

    DEFAULT_CSS = """
    MessageList {
        width: 1fr;
        height: 1fr;
        layout: vertical;
        overflow: hidden hidden;
    }
    MessageList #turn-area {
        height: auto;
    }
    MessageList #list-header {
        width: 1fr;
        height: auto;
        text-align: center;
        color: $broca-gray-600;
        padding: 0 1;
    }
    """

    auto_scroll = reactive(True)
    loading = reactive(False)
    loading_more = reactive(False)
    # 起始为「没有更多」：新开的会话不该显示一条多余的「加载更多」（对齐 Web）
    has_more = reactive(False)
    show_redo = reactive(False)

    # Scroll throttle: prevent multiple rapid history loads
    _SCROLL_COOLDOWN = 1.0  # seconds
    _SCROLL_POLL_INTERVAL = 0.3  # seconds

    def __init__(self, **kwargs):
        """Initialize message list."""
        super().__init__(**kwargs)
        self._turn_summaries: list[TurnSummary] = []
        self._messages: list[dict] = []
        self._display_mode: str = "concise"
        # 尾部渲染窗口（见 message_list_modes / message_list_concise）：
        # 贴底时只渲染最近 N 条（切换/流式都不一次性 mount 全量），用户上滑读历史时
        # 冻结起点并逐窗揭示。``_window_start`` 是「当前窗口首条」在数据源里的下标。
        self._detail_window_start: int = 0
        self._concise_window_start: int = 0
        # 窗口之外是否还有更早的数据（驱动「上滑揭示」与滚动翻页判据）
        self._has_hidden_messages: bool = False
        self._has_hidden_turns: bool = False
        self._agent_name_map: dict[str, str] = {}
        # 「当前 agent」：用户消息的 `You → @agent` 标签判据（Web `currentAgentId`）
        self._current_agent_id: str = ""
        self._on_load_more_turns: Callable | None = None
        self._on_undo: Callable | None = None
        self._on_undo_message: Callable | None = None
        # 逐条撤销的可用性（四个前置条件的合取），由 ChatScreen 推下来
        self._undo_enabled = False
        self._on_redo: Callable | None = None
        self._session_id: str = ""
        # 连接态用于空状态文案（对齐 Web `emptyStateMessage` 的三个分支）
        self._connected = False
        self._connecting = False
        self._user_scrolled_up = False
        self.auto_scroll = True
        self._scroll_cooldown_active = False
        # 限流窗口内用户滚到顶部时记下「想翻页」，窗口结束后补发（见 message_list_scroll）
        self._pending_load_more = False
        # 翻页保位进行中（内容高度还在收敛），期间轮询不插手滚动
        self._anchor_settling = 0
        # 内容刚被整体重建（换渲染器 / 重载 / 空态占位）：接下来几轮轮询只重取基准，
        # 不把「位置被压回顶部」误判成用户上滑（见 `message_list_scroll`）
        self._scroll_rebaseline_ticks = 0
        self._poll_timer = None
        self._initial_loaded = False  # 初始加载完成前阻止 scroll 触发加载
        self._prev_scroll_y = 0  # 上一次检查的 scroll_y，用于区分初始加载和用户主动滚动
        self._prev_max_scroll_y = 0  # 上一次的 max_scroll_y，用于识别「内容高度增长」

    def compose(self) -> ComposeResult:
        """Create the message list layout."""
        with Vertical(classes="message-list-container"):
            # Loading indicator (shown when loading history)
            yield Label(
                "Loading history...",
                classes="loading-indicator",
                id="loading-indicator",
            )

            # Scrollable area — TurnCards inside Vertical (height: auto 切断 1fr 链路)
            with ScrollableContainer(id="turn-scroll", classes="message-scroll"):
                # 列表头部（对齐 Web `list-header`）：「加载中...」/「加载更多」/「没有更多历史」。
                # **必须放在滚动区内部的第一行**：Web 的 header 是滚动列表的第一个子节点，
                # 只有滚到顶部才看得见；早前它被挂在滚动区外面（固定行），于是「加载更多
                # （上滑）」变成常驻提示 —— 用户可见 bug「chat 页始终显示加载更多」。
                yield Label("", classes="list-header", id="list-header")
                yield Vertical(id="turn-area")

            # Redo button (shown after undo)
            with Vertical(classes="redo-container", id="redo-container"):
                yield Button("↩ Redo", id="btn-redo", classes="redo-button")

    def on_mount(self) -> None:
        """Set up after mount."""
        # Hide loading and redo initially
        self.query_one("#loading-indicator", Label).display = False
        self.query_one("#list-header", Label).display = False
        self.query_one("#redo-container", Vertical).display = False
        # Start scroll polling
        self._poll_timer = self.set_interval(
            self._SCROLL_POLL_INTERVAL, self._check_scroll_position
        )

    def on_resize(self, event: events.Resize) -> None:
        """自身尺寸变化（断点重排 / 终端缩放）后，贴底状态下重新贴底。

        宽度变化会改变每一段的换行数，内容总高度随之变化；``scroll_y`` 会停在旧像素值，
        看起来像「跳回最上面」。只有本来就贴底时才滚回——用户主动上滑时不能打断他。
        """
        if self._user_scrolled_up:
            return
        self.call_after_refresh(self.scroll_to_bottom)
        # 布局可能分两趟（显示/隐藏侧栏 → 中栏宽度 → 换行 → 内容高度），
        # 补一次短定时器，与 `_render_turn_cards` 的补滚做法一致。
        self.set_timer(0.02, self.scroll_to_bottom)

    def set_session(self, session_id: str):
        """Set the current session ID.

        Args:
            session_id: Session ID
        """
        self._session_id = session_id
        # 换会话：窗口起点归零（下一次渲染按「贴底取尾部」重新计算）
        self._detail_window_start = 0
        self._concise_window_start = 0
        self._has_hidden_messages = False
        self._has_hidden_turns = False

    def set_connection_state(self, connected: bool, connecting: bool = False) -> None:
        """记录连接态（空状态文案分支用，对齐 Web `emptyStateMessage`）。"""
        if connected == self._connected and connecting == self._connecting:
            return
        self._connected = bool(connected)
        self._connecting = bool(connecting)
        self._render_current_mode(auto_scroll=False)

    def set_on_load_more_turns(self, callback: Callable):
        """Set callback for loading more turn history.

        Args:
            callback: Called when user scrolls to top
        """
        self._on_load_more_turns = callback

    def set_on_undo(self, callback: Callable):
        """Set callback for undo.

        Args:
            callback: Called with turn_id
        """
        self._on_undo = callback

    def set_on_undo_message(self, callback: Callable):
        """Set callback for per-message undo.

        Args:
            callback: Called with ``(message_id, level)``
        """
        self._on_undo_message = callback

    def set_current_agent(self, agent_id: str) -> None:
        """记录当前 agent（用户消息是发给它的 → 只显示 ``You``，发别处 → ``You → @agent``）。"""
        agent_id = agent_id or ""
        if agent_id == self._current_agent_id:
            return
        self._current_agent_id = agent_id
        if not self.is_mounted:
            return
        try:
            for card in self.query(MessageCard):
                card.set_current_agent(agent_id)
        except Exception:
            pass

    def set_undo_enabled(self, enabled: bool) -> None:
        """设置「逐条撤销」入口是否可用（不可用时入口不出现，对齐 Web ``v-if``）。

        可用性 = ``connected && session_id && runner_alive && !isOrchestration``，
        由 ChatScreen 计算后推下来；MessageList 只负责落到每张卡上。
        """
        enabled = bool(enabled)
        if enabled == self._undo_enabled:
            return
        self._undo_enabled = enabled
        if not self.is_mounted:
            return
        try:
            for card in self.query(MessageCard):
                card.set_undo_enabled(enabled)
        except Exception:
            pass

    def _running_turn_ids(self) -> set[str]:
        """进行中的轮次 id 集合（对齐 Web ``isTurnInProgress``）。"""
        return {t.turn_id for t in self._turn_summaries if is_turn_in_progress(t)}

    def _refresh_message_undo_blocked(self) -> None:
        """把「所属轮次是否运行中」同步到已挂载的明细卡片上。

        简洁模式的 TurnCard 只在终态暴露撤销；明细模式原先只看连接上下文，导致进行中
        轮次的消息也出现撤销入口。这里在轮次状态变化时（``set_turn_summaries`` 每次都
        会跑，即便明细渲染被推迟）刷新每张卡的撤销门禁。
        """
        if not self.is_mounted:
            return
        running = self._running_turn_ids()
        try:
            for card in self.query(MessageCard):
                turn_id = message_turn_id(card.message)
                card.set_undo_blocked(bool(turn_id) and turn_id in running)
        except Exception:
            pass

    def on_message_card_undo_requested(self, event: UndoRequested) -> None:
        """某条消息点了撤销 → 二次确认 → 回调 ChatScreen。"""
        event.stop()
        if not self._on_undo_message:
            return
        self.run_worker(self._confirm_and_undo_message(event.message_id, event.level))

    async def _confirm_and_undo_message(self, message_id: str, level: str):
        dialog = UndoConfirmDialog(level=level, message_id=message_id)
        result = await self.app.push_screen_wait(dialog)
        if result and result.get("action") == "undo" and self._on_undo_message:
            self._on_undo_message(message_id, level)

    def set_on_redo(self, callback: Callable):
        """Set callback for redo.

        Args:
            callback: Called with ()
        """
        self._on_redo = callback

    # ==================== Turn Management ====================

    def set_turn_summaries(
        self,
        turns: list[TurnSummary],
        agent_name_map: dict[str, str] | None = None,
        render: bool = True,
    ):
        """Replace all turns (e.g., after history load).

        Args:
            turns: List of TurnSummary
            agent_name_map: agent_id → display_name mapping
            render: 是否立即重绘。明细模式下调用方紧跟一次 ``set_messages(render=True)``
                （那才是触发渲染的那一次），此时传 False 避免同一次 store 变更渲染两遍
                —— 明细模式一次重绘是 O(卡片数 × 消息体积)，重复一遍等于白烧一帧。
        """
        self._turn_summaries = turns
        if agent_name_map is not None:
            self._agent_name_map = agent_name_map
        # 只在有实际 turn 数据时才标记初始加载完成
        # 避免 set_turn_summaries([]) 提前解锁 scroll 触发
        if turns:
            self._initial_loaded = True
        # 轮次终态变化要让明细卡片的撤销门禁跟着变（即便下面的 render 被推迟到
        # `set_messages` 那一次）。
        self._refresh_message_undo_blocked()
        if not render:
            self._sync_list_header()
            return
        # 初始加载后 auto-scroll 到底部，让用户看到最新内容
        self._render_current_mode(auto_scroll=True)

    def add_turn_summary(
        self, turn: TurnSummary, agent_name_map: dict[str, str] | None = None
    ):
        """Append a turn (real-time update).

        Args:
            turn: TurnSummary
            agent_name_map: agent_id → display_name mapping
        """
        self._turn_summaries.append(turn)
        if agent_name_map is not None:
            self._agent_name_map = agent_name_map
        # 重置用户滚动状态，确保追加新 turn 时能 auto-scroll 到底部
        # 初始加载 set_turn_summaries 不滚动，scroll_y=0导致 user_scrolled_up 被 poll 误标为 True
        self._user_scrolled_up = False
        self._render_current_mode(auto_scroll=True)

    def _auto_scroll_bottom(self, auto_scroll: bool = True) -> None:
        """贴底：立即一次 + 下一帧补一次（内容高度分两趟才定下来）。"""
        if not (auto_scroll and self.auto_scroll and not self._user_scrolled_up):
            return
        # 用户正在拖选时绝不自动滚动：流式追加会每个 chunk 调到这里，若拖选途中把
        # 列表滚到底，回复控件被上移，mouse_up 反查到的本地行就变了 → 选区终点算错
        # （见 ``message_list_scroll._check_scroll_position`` 同名守卫）。
        if getattr(self.screen, "_selecting", False):
            return
        try:
            scroll = self.query_one("#turn-scroll", ScrollableContainer)
        except Exception:
            return
        scroll.scroll_end(animate=False)
        # 注意：set_timer(0) 会导致 Textual 除零错误，最小需 > 0
        self.set_timer(0.01, self._safe_scroll_end)

    # ==================== Watch Reactives ====================

    def watch_loading(self, is_loading: bool):
        """Update loading indicator.

        Args:
            is_loading: Whether loading is in progress
        """
        try:
            indicator = self.query_one("#loading-indicator", Label)
        except Exception:
            return
        # 明细模式沿用 Web 的文案（`Loading messages…`），简洁模式的加载态由 header 承担
        indicator.update(
            "Loading messages…" if self.display_mode == "detail" else "加载中..."
        )
        indicator.display = is_loading
        self._sync_list_header()

    def watch_loading_more(self, _is_loading: bool):
        """翻页状态影响 header 文案（对齐 Web `list-header`）。"""
        self._sync_list_header()

    def watch_has_more(self, _has_more: bool):
        self._sync_list_header()

    def _sync_list_header(self) -> None:
        """刷新列表头部文案（加载中 / 加载更多 / 没有更多历史）。

        头部挂在滚动区**内部第一行**（对齐 Web `list-header`），所以「只有滚到顶部才
        看得见」由滚动本身负责；这里只管文案与有无内容，不再判断滚动位置。

        **文案没变就一个字都不写**：``Label.update`` 在 Textual 里带
        ``refresh(layout=True)``，会把整个屏幕的布局标脏；而这里每次 store 变更都会
        走一遍（``set_messages`` / ``set_turn_summaries`` / ``_render_current_mode``
        各一次），无条件写等于每次白烧 2~3 次全屏 reflow。
        """
        try:
            header = self.query_one("#list-header", Label)
        except Exception:
            return
        detail = self.display_mode == "detail"
        has_content = bool(self._turn_summaries or self._messages)
        if self.loading_more:
            text = "加载中..."
        elif self.has_more and not self.loading:
            # TUI 靠上滑触发翻页；这里给出与 Web `Load more` 等价的入口提示
            text = "加载更多（上滑）"
        elif has_content:
            text = "没有更多历史消息了" if detail else "没有更多历史轮次了"
        else:
            text = ""
        if getattr(header, "content", None) != text:
            header.update(text)
        # 空文案就不占行（否则空会话顶部白留一行）；有文案时高度恒为 1 行，
        # 文案切换（加载更多 ↔ 加载中 ↔ 没有更多）不会改变内容高度、不会抖。
        header.display = bool(text)

    def watch_show_redo(self, visible: bool):
        """Update redo button visibility.

        Args:
            visible: Whether to show redo button
        """
        try:
            container = self.query_one("#redo-container", Vertical)
        except Exception:
            return
        container.display = visible

    # ==================== Scroll Management ====================
    # 贴底 / 上滑翻页 / 翻页后保位都在 `message_list_scroll.py`（文件行数门禁）。

    def scroll_to_bottom(self):
        """Scroll to the bottom of the message list."""
        try:
            scroll = self.query_one("#turn-scroll", ScrollableContainer)
        except Exception:
            return
        scroll.scroll_end(animate=False)
        self._user_scrolled_up = False

    # ==================== Button Handling ====================

    def on_button_pressed(self, event: Button.Pressed) -> None:
        """Handle redo and undo button presses.

        Args:
            event: Button pressed event
        """
        btn_id = event.button.id or ""

        if btn_id == "btn-redo" and self._on_redo:
            self._on_redo()
        elif btn_id.startswith("undo-"):
            # Extract turn_id from "undo-{turn_id}"
            undo_turn_id = btn_id.replace("undo-", "", 1)
            self.run_worker(self._confirm_and_undo(undo_turn_id))

    async def _confirm_and_undo(self, turn_id: str):
        """Show undo confirmation dialog and execute undo.

        Args:
            turn_id: Turn ID to undo
        """
        # Find the sequence number for the dialog text
        seq_num = 0
        for turn in self._turn_summaries:
            if turn.turn_id == turn_id:
                seq_num = turn.sequence_number
                break

        dialog = UndoConfirmDialog(turn_id=turn_id, sequence_number=seq_num)
        result = await self.app.push_screen_wait(dialog)
        if result and result.get("action") == "undo" and self._on_undo:
            self._on_undo(turn_id)
