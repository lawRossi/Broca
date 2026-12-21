"""
TurnCard Widget — 简洁模式 turn 摘要卡片

对齐 Web ChatTurnCard.vue 的渲染模式：
- 标题栏（Agent 名称、轮次编号、耗时、状态色点）
- 用户问题（按作者分「人类输入」/「Agent 来源」两个分区，各自超 300 字符折叠）
- 执行摘要（步骤数、状态、当前工具、文件路径、TODO 列表、工具调用统计）
- 最终回复（Markdown 渲染）
- 推理内容（可折叠）
- 撤销按钮（hover 显示）

状态颜色映射（简化）：
- active/thinking/calling_tool → 蓝色（"进行中"）
- completed → 绿色（"已完成"）
- error → 红色（"中断"）
"""

from __future__ import annotations

import time
from typing import Dict, Optional

from rich.markdown import Markdown
from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.widget import Widget
from textual.widgets import Button, Label

from broca_tui.core.models import TurnSummary
from broca_tui.widgets.common.events import FileDiffRequested
from broca_tui.widgets.common.selectable_static import SelectableStatic
from broca_tui.widgets.message.turn_card_css import TURN_CARD_CSS
from broca_tui.widgets.message.turn_card_sections import TurnCardSectionsMixin
from broca_tui.widgets.message.turn_card_state import TurnCardStateMixin
from broca_tui.widgets.message.turn_card_update import TurnCardUpdateMixin


class TurnCard(
    TurnCardStateMixin,
    TurnCardSectionsMixin,
    TurnCardUpdateMixin,
    Widget,
):
    """Turn 摘要卡片 — 渲染单个执行轮次的摘要信息。"""

    DEFAULT_CSS = TURN_CARD_CSS

    # 消息定义集中在 widgets/common/events.py（namespace= 保住 on_turn_card_*）
    FileDiffRequested = FileDiffRequested

    def __init__(
        self,
        turn: TurnSummary,
        agent_name_map: Optional[Dict[str, str]] = None,
        consecutive_agent: bool = False,
        undo_enabled: bool = True,
        **kwargs,
    ):
        """初始化 TurnCard。

        Args:
            turn: TurnSummary 数据
            agent_name_map: agent_id → display_name 映射
            consecutive_agent: 与上一个 turn 是否为同一 Agent（控制间距）
            undo_enabled: 撤销入口是否可用（``connected && session && runner_alive &&
                !orchestration`` 的合取，由 MessageList 推下来，对齐 Web ``canUndo``）
        """
        super().__init__(**kwargs)
        self._turn = turn
        self._agent_name_map = agent_name_map or {}
        self._consecutive_agent = consecutive_agent
        self._undo_enabled = undo_enabled
        self._show_reasoning = False
        self._show_changed_files_detail = False  # 文件变更详情默认折叠
        self._file_diff_paths: Dict[
            int, str
        ] = {}  # idx → file_path, 用于点击文件查看 diff
        self._response_expanded = True  # 回复默认展开，过长时可折叠
        self._response_manually_toggled = False  # 用户是否手动切换过折叠状态（防止自动折叠覆盖）
        self._user_msg_expanded = True  # 用户消息默认展开，超长时可折叠
        self._user_msg_manually_toggled = False  # 用户是否手动切换过用户消息折叠状态
        self._agent_msg_expanded = True  # Agent 来源消息默认展开，超长时可折叠
        self._agent_msg_manually_toggled = False  # 用户是否手动切换过该分区的折叠状态
        self._last_reasoning_update = 0.0  # 推理内容节流时间戳
        self._last_response_update = 0.0  # 回复内容节流时间戳
        self._last_tool_update = 0.0  # 工具调用节流时间戳
        #: 上一次真正画出来的渲染指纹（未变 → ``update_turn`` 直接早退，见
        #: :mod:`broca_tui.widgets.message.turn_card_signature`）。
        self._render_signature: tuple | None = None
        #: 上一次有分区因节流没画出来：此时即使指纹相同也必须再画一次。
        self._pending_flush = False

    def compose(self) -> ComposeResult:
        """创建 TurnCard 布局 — 所有区域始终创建，通过 display 控制显隐，避免 DOM 重建闪烁。"""
        simplified_status = self._get_simplified_status()
        status_text = self._get_status_text()
        agent_name = self._get_agent_display_name()

        # 设置状态 class
        base_class = f"turn-card status-{simplified_status}"
        if self._consecutive_agent:
            base_class += " consecutive-agent"
        self.classes = base_class

        # ===== 标题栏（始终有） — 对齐 Web 版左右两组布局 =====
        completion_time = self._get_formatted_completion_time()
        with Horizontal(classes="turn-card-header"):
            yield Label("●", classes=f"turn-status-dot {simplified_status}")
            yield Label(agent_name, classes="turn-agent-name")
            yield Label(f"第{self._turn.sequence_number}轮", classes="turn-sequence")
            yield Label("", classes="turn-header-spacer")
            yield Label(
                status_text,
                classes=f"turn-status-text {simplified_status}",
                id="turn-status-text",
            )
            yield Label("|", classes="turn-sep")
            yield Label(
                f"🕐 {completion_time}" if completion_time else "",
                classes="turn-completion-time",
                id="turn-completion-time",
            )
            yield Label(f"⏱️ {self._get_formatted_duration()}", classes="turn-duration")

        # ===== 用户消息（始终创建，初始隐藏） =====
        # 一个 turn 内可能有多条用户消息（非阻塞注入），作者可能是人类，也可能是
        # 另一个 agent / 系统组件（communicate / delegate / 编排提示 / 定时任务）。
        # 两类作者分区展示（对齐 Web TurnCard 的 human / agent panes）。
        with Horizontal(
            classes="turn-user-message section-accent accent-user",
            id="user-msg-section",
        ):
            yield Label("👤", classes="turn-user-icon")
            with Vertical(classes="turn-user-msg-content", id="user-msg-content"):
                # markup=False：用户 / agent 说的话是**纯文本**，`[Request from @x]`
                # 这种前缀不能被 Rich 当成样式标签吃掉（Web 侧也是 `{{ text }}`）。
                yield Label(
                    self._human_user_text(),
                    classes="turn-user-text",
                    id="user-msg-text",
                    markup=False,
                )
                # 附件 chips（Web 简洁模式的「附件」行）：用户只发附件、不写字时，
                # 没有这一行卡片上就只剩一个 👤 图标，看起来像发了个空消息。
                yield Label(
                    self._human_user_files_text(),
                    classes="turn-user-files",
                    id="user-files",
                    markup=False,
                )
        yield Label("展开全部", id="toggle-user-msg", classes="turn-fold-label")
        with Horizontal(
            classes="turn-user-message section-accent accent-user",
            id="agent-msg-section",
        ):
            yield Label("🤖", classes="turn-user-icon")
            with Vertical(classes="turn-user-msg-content", id="agent-msg-content"):
                # 历史快照走 compose 出卡（不经过 update_turn），这里必须直接填内容，
                # 否则 agent 来源的消息在历史会话里一个字都不显示（只剩 🤖 图标）。
                yield Label(
                    self._agent_user_text(),
                    classes="turn-user-text",
                    id="agent-msg-text",
                    markup=False,
                )
        # Agent 来源的长消息同样要能折叠（消息正文常是几千字的任务描述 / 汇报）
        yield Label("展开全部", id="toggle-agent-msg", classes="turn-fold-label")

        # ===== 执行摘要（始终创建，初始隐藏） =====
        with Vertical(
            classes="turn-summary-section section-accent accent-tool",
            id="tool-summary-section",
        ):
            yield Label("执行摘要", classes="turn-summary-title")
            # 步骤数
            with Horizontal(classes="turn-summary-row"):
                yield Label("📋 步骤", classes="turn-summary-label")
                yield Label(
                    str(self._turn.total_steps),
                    classes="turn-summary-value",
                    id="turn-steps-value",
                )
            # TODO 列表（``#todo-item-*`` 按当前条数懒创建，见 turn_card_sections.py）
            with Vertical(classes="turn-todo-list", id="todo-list"):
                yield Label("📝 任务", classes="turn-summary-label")
            # 工具调用统计
            with Horizontal(classes="turn-summary-row", id="tool-stats-row"):
                yield Label("🔧 工具调用", classes="turn-summary-label")
                yield Label(
                    self._get_tool_stats_text(),
                    classes="turn-tool-stats",
                    id="tool-stats-text",
                )
            # 文件变更统计（可点击展开/折叠）
            with Horizontal(classes="turn-summary-row", id="changed-files-row"):
                yield Label(
                    "📁 变更文件",
                    classes="turn-summary-label",
                    id="changed-files-label",
                )
                yield Label(
                    "",
                    classes="turn-summary-value",
                    id="changed-files-summary",
                )
            # 文件变更详情（折叠区域；文件名 Label 展开时按条数懒创建）
            with Vertical(classes="changed-files-detail", id="changed-files-detail"):
                yield Label(
                    "新增:", id="cf-head-added", classes="cf-group-label cf-added-label"
                )
                yield Label(
                    "删除:",
                    id="cf-head-deleted",
                    classes="cf-group-label cf-deleted-label",
                )
                yield Label(
                    "修改:",
                    id="cf-head-modified",
                    classes="cf-group-label cf-modified-label",
                )

        # ===== 回复区域（始终创建，初始隐藏） =====
        # 用 Vertical（图标在上、正文满宽）而不是 Horizontal（图标与正文并排）：并排时
        # 图标只占首行，其左侧那 2 列在其余行上是 `#response-section` 的空洞，拖选手一偏
        # 落进去就退化成跨控件选区（`Selection(None, end)` = 从回复顶端选起，高亮跑到
        # 拖拽点上方）。改成上下排布后正文满宽、无空洞。
        # 注：正文左侧的卡片 padding / 分区边框仍是空洞 —— 那部分由
        # `SelectionHitRedirectMixin`（ChatScreen 挂载）在 Screen 层统一改判回回复控件，
        # 见 `broca_tui/widgets/common/selectable_static.py`。
        with Vertical(
            classes="turn-response-section section-accent accent-agent",
            id="response-section",
        ):
            yield Label("🤖", classes="turn-response-icon")
            with Vertical(classes="turn-response-content", id="response-content"):
                # SelectableStatic：Markdown 是 Rich renderable，默认 Static 会渲染成
                # RichVisual 导致 get_selection 返回 None（回复文字选不中），见该模块 docstring。
                yield SelectableStatic(
                    Markdown(
                        self._format_response(self._turn.final_response or ""),
                        code_theme="friendly",
                    ),
                    id="response-text",
                )
        yield Label("展开全部", id="toggle-response", classes="turn-fold-label")

        # ===== 当前调用（始终创建，初始隐藏） =====
        # 显示条件对齐 Web：`currentTool && simplifiedStatus === 'active'`；文件类工具
        # 把目标路径跟在工具名后面（路径属于这一次调用，不是这一轮的统计结论）。
        with Horizontal(classes="turn-current-call", id="current-call-section"):
            yield Label("⏳ 当前调用:", classes="turn-current-call-label")
            yield Label(
                self._turn.current_tool or "",
                classes="turn-current-call-tool",
                id="current-call-tool",
            )
            yield Label("", classes="turn-current-call-path", id="current-call-path")

        # ===== 推理内容（始终创建，初始隐藏） =====
        toggle_icon = "▼" if self._show_reasoning else "▶"
        yield Label(
            f"{toggle_icon} 思考...",
            classes="turn-reasoning-toggle",
            id="reasoning-toggle",
        )
        with Vertical(classes="turn-reasoning-content", id="reasoning-content"):
            yield Label(
                self._turn.reasoning_content or "",
                classes="turn-reasoning-text",
                id="reasoning-text",
            )

        # ===== 撤销按钮（始终创建，初始隐藏） =====
        with Horizontal(classes="turn-undo-container", id="undo-container"):
            yield Button(
                "↩️ 撤销", id=f"undo-{self._turn.turn_id}", classes="turn-undo-button"
            )

    def on_mount(self) -> None:
        """Set up after mount — 先把预创建的空 Label 填上内容，再初始化各区域显隐。"""
        # 历史 / 首帧渲染：compose() 只造空 Label，不填内容就会出现「任务」「变更文件」
        # 有标题没内容（流式卡片会走 update_turn，历史卡片不会）。
        self._render_user_messages()
        self._render_todo_items()
        self._render_changed_files()
        self._update_all_sections()
        # 首帧画完就登记指纹：否则 store 下一次推同一份数据时会被判成「变了」，
        # 白画一次（N 张卡全白画 = 又是一帧 O(N × 250) 的布局）。
        self._render_signature = self.render_signature()

    def on_click(self, event) -> None:
        """处理推理/回复/撤销的点击切换。"""
        if hasattr(event, "widget") and event.widget is not None:
            widget_id = getattr(event.widget, "id", None)
            if widget_id == "reasoning-toggle":
                self._show_reasoning = not self._show_reasoning
                # 展开时立即刷最新推理内容（节流期间可能跳过更新）
                if self._show_reasoning:
                    try:
                        label = self.query_one("#reasoning-text", Label)
                        if self._turn.reasoning_content:
                            label.update(self._turn.reasoning_content)
                            self._last_reasoning_update = time.time()
                    except Exception:
                        pass
                self._update_all_sections()
            elif widget_id in (
                "changed-files-row",
                "changed-files-summary",
                "changed-files-label",
            ):
                self._show_changed_files_detail = not self._show_changed_files_detail
                # 统计行末尾的 ▲/▼ 跟着展开状态变（否则点开细节后箭头还是折叠态）
                self._render_changed_files()
                self._update_all_sections()
            elif widget_id and widget_id.startswith("cf-file-"):
                # 点击文件名 → 直接弹出 DiffViewer
                try:
                    idx = int(widget_id.replace("cf-file-", ""))
                    file_path = self._file_diff_paths.get(idx)
                    if file_path:
                        self.post_message(
                            self.FileDiffRequested(
                                turn_id=self._turn.turn_id,
                                file_path=file_path,
                            )
                        )
                except (ValueError, IndexError):
                    pass
            elif widget_id == "toggle-response":
                self._response_expanded = not self._response_expanded
                self._response_manually_toggled = True
                self._update_response_visibility()
            elif widget_id == "toggle-user-msg":
                self._user_msg_expanded = not self._user_msg_expanded
                self._user_msg_manually_toggled = True
                self._update_user_msg_visibility()
            elif widget_id == "toggle-agent-msg":
                self._agent_msg_expanded = not self._agent_msg_expanded
                self._agent_msg_manually_toggled = True
                self._update_agent_msg_visibility()
            elif widget_id and widget_id.startswith("undo-"):
                # 撤销按钮已改为 Button，由 on_button_pressed 处理
                pass

    def on_button_pressed(self, event: Button.Pressed) -> None:
        """Handle button press (undo)."""
        if event.button.id and event.button.id.startswith("undo-"):
            turn_id = event.button.id.replace("undo-", "", 1)
            parent = self.parent
            while parent is not None:
                if hasattr(parent, "_confirm_and_undo"):
                    parent._confirm_and_undo(turn_id)
                    break
                parent = parent.parent

    def _request_file_diff(self, file_path: str):
        """请求查看文件的 diff — 通过 post_message 沿父链冒泡。"""
        self.post_message(
            self.FileDiffRequested(turn_id=self._turn.turn_id, file_path=file_path)
        )

    def on_update_turn_undo_visibility(self) -> None:
        """撤销按钮始终显示（不需要 hover 触发）。"""
        pass

    def set_undo_enabled(self, enabled: bool) -> None:
        """外部条件（连接 / runner / 编排）变化时刷新撤销入口显隐（对齐 Web）。"""
        enabled = bool(enabled)
        if enabled == self._undo_enabled:
            return
        self._undo_enabled = enabled
        if self.is_mounted:
            self._update_all_sections()
            # undo_enabled 也是指纹的一部分：画完就同步，别让下一次 update_turn 白画
            self._render_signature = self.render_signature()
