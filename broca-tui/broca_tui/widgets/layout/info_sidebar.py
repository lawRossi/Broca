"""
InfoSidebar Widget —— 右栏信息栏，分区顺序与 Web ``ChatInfoSidebar`` 一致。

从上到下（**顺序是契约**，由 ``tests/test_sidebars_alignment.py`` 锁定）：

1. **Session Info** —— Session ID / Workspace / Agent Task 计数 / 后台 Job 计数
   （Session ID 行尾有 📋 复制按钮：写系统剪贴板 + 按钮短暂变 ✓，对齐 Web 的复制反馈）
2. **Runner Status** —— 状态 / PID / 运行时长 / CPU / 内存 + 刷新 + 启动·停止·重启
3. **扩展 ``right`` 槽**（``#right-slot``）—— Phase 3 的插件落点，Phase 2 里是空占位

内建的 Message Statistics 已在 Task 2.2 删除（统计改由 Phase 4 的 message-stats 插件
提供，见计划 G4 / F1）：核心不再渲染统计，也不再请求 ``/stats``。

References broca-web ChatInfoSidebar pattern（对齐 `ChatInfoSidebar.vue`）：
- 状态是一个**药丸**（文字色 + 同色淡底），与左侧 Agent 卡片的 `.agent-status` 同款
- 动作按钮同一时刻只出现一个，文案与 Web 完全一致：
  - alive               → 「停止进程」
  - error               → 「重启进程」
  - dead / none / 未知  → 「启动进程」
  - starting/shutting_down → 保留「启动进程」但禁用（与 Web 的过渡态语义一致）
"""

from __future__ import annotations

from typing import Optional

from textual import events
from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.reactive import reactive
from textual.widget import Widget
from textual.widgets import Button, Label

from broca_tui.api.session import SessionAPI
from broca_tui.core.clipboard import copy_text
from broca_tui.stores.chat_store import ChatStore
from broca_tui.widgets.common.events import NavigateToJobs, NavigateToTasks
from broca_tui.widgets.common.panels import info_block, info_row
from broca_tui.widgets.common.slots import (
    attach_extension_slot,
    detach_extension_slot,
    publish_slot_scope,
)
from broca_tui.widgets.layout.info_runner_section import InfoRunnerMixin


class InfoSidebar(InfoRunnerMixin, Widget):
    """Right info panel showing session details and runner status.

    References broca-web ChatInfoSidebar pattern（对齐 `ChatInfoSidebar.vue`）：
    - Runner 状态与 Agent 卡片状态同为药丸（`.runner-pill` / `.agent-status` 共用声明）
    - 动作按钮同一时刻只出现一个：停止进程 / 重启进程 / 启动进程
    """

    DEFAULT_CSS = """
    Tooltip {
        background: $broca-gray-200;
    }
    """

    runner_status = reactive("unknown")
    runner_uptime = reactive("")
    runner_action_loading = reactive(False)

    #: 「复制 Session ID」按钮的 widget id（也是测试的选择器）
    COPY_SESSION_ID_BTN = "btn-copy-session-id"
    #: 复制成功后按钮短暂变成 ✓（对齐 Web `ChatInfoSidebar` 的 1.2s 反馈）
    COPIED_ICON = "✓"
    COPY_ICON = "📋"
    COPIED_FEEDBACK_SECONDS = 1.2

    def __init__(
        self,
        session_id: str = "",
        chat_store: Optional[ChatStore] = None,
        **kwargs,
    ):
        """Initialize info sidebar.

        Args:
            session_id: Current session ID
            chat_store: ChatStore instance for runner actions
        """
        super().__init__(**kwargs)
        self._session_id = session_id
        self._chat_store = chat_store
        self._api = SessionAPI()
        self._polling = False
        self._poll_timer = None

    def compose(self) -> ComposeResult:
        """Create the sidebar layout — 对齐 Web ChatInfoSidebar 结构。"""
        with Vertical(id="info-sidebar-content"):
            # ===== Session Info — 标签在上，值在下 =====
            with Vertical(classes="info-section"):
                yield Label("Session Info", classes="section-title")
                yield info_block(
                    "Session ID:",
                    "未设置",
                    "info-session-id",
                    action=Button(
                        self.COPY_ICON,
                        id=self.COPY_SESSION_ID_BTN,
                        classes="icon-button info-copy-btn",
                        tooltip="复制 Session ID",
                    ),
                )
                yield info_block("Workspace:", "未设置", "info-workspace")
                # 两行都**可点击**（对齐 Web `ChatInfoSidebar` 的两个 nav 按钮）：
                # 点击整行进「任务管理」/「定时任务管理」，并带上当前会话筛选。
                yield info_row(
                    "Agent Task:",
                    "0",
                    "info-tasks",
                    row_class="info-row info-row-nav",
                    row_id="row-tasks",
                    tooltip="任务管理（当前会话）",
                )
                yield info_row(
                    "后台Job:",
                    "0",
                    "info-jobs",
                    row_class="info-row info-row-nav",
                    row_id="row-jobs",
                    tooltip="定时任务管理（当前会话）",
                )

            # ===== Runner Status =====
            with Vertical(classes="info-section"):
                with Horizontal(classes="section-title-bar"):
                    yield Label("Runner Status", classes="section-title")
                    yield Button("🔄", id="btn-refresh-runner", classes="icon-button")
                # 状态是「药丸」（与左侧 Agent 卡片的 `.agent-status` 同款形态）：
                # 外层 holder 吃掉剩余宽度并把药丸顶到右边缘，与下面几行的值对齐。
                with Horizontal(classes="info-row info-row-status"):
                    yield Label("Status:", classes="info-label")
                    with Horizontal(classes="runner-status-holder"):
                        yield Label("-", id="runner-status", classes="runner-pill dead")
                yield info_row("PID:", "-", "runner-pid")
                yield info_row("运行时长:", "-", "runner-uptime")
                yield info_row("CPU:", "-", "runner-cpu")
                yield info_row("Memory:", "-", "runner-memory")
                # Action button — 对齐 Web：停止/重启/启动 不同按钮（非单 toggle）
                with Horizontal(classes="runner-btns"):
                    yield Button(
                        "启动进程", id="btn-start-runner", classes="runner-btn"
                    )
                    yield Button(
                        "停止进程", id="btn-stop-runner", classes="runner-btn stop-btn"
                    )
                    yield Button(
                        "重启进程",
                        id="btn-restart-runner",
                        classes="runner-btn restart-btn",
                    )

            # ===== 扩展 `right` 槽（Phase 3 之前是空占位）=====
            # 顺序契约：必须在 Runner Status（含刷新按钮）**之后**。
            # 内建 Message Statistics 已删除——统计由 Phase 4 的 message-stats 插件
            # 注入到这里，核心不渲染、也不请求 /stats（G4 / F1）。
            yield Vertical(id="right-slot", classes="right-slot")


    #: 可点击行 → 要发出的导航消息（对齐 Web 的 `navigate('tasks'|'jobs')`）
    NAV_ROWS = {"row-tasks": NavigateToTasks, "row-jobs": NavigateToJobs}

    def on_click(self, event: events.Click) -> None:
        """点击 Session Info 的「Agent Task / 后台Job」行 → 请求上层打开对应管理屏。

        行内只有两个 Label（不可聚焦），所以点击事件要靠父链回溯找到带 id 的行；
        按钮点击由 ``on_button_pressed`` 处理，这里直接跳过。
        """
        widget = event.widget
        if widget is None or isinstance(widget, Button):
            return
        current: Optional[Widget] = widget
        while current is not None:
            row_id = getattr(current, "id", None)
            message_cls = self.NAV_ROWS.get(row_id or "")
            if message_cls is not None:
                self.post_message(message_cls(session_id=self._session_id))
                return
            current = current.parent

    def on_button_pressed(self, event: Button.Pressed) -> None:
        """「复制 Session ID」按钮 → 写系统剪贴板 + ✓ 反馈；其余交给 Runner 分区。"""
        if event.button.id == self.COPY_SESSION_ID_BTN:
            self.copy_session_id()
            return
        super().on_button_pressed(event)

    def copy_session_id(self) -> str:
        """把当前 Session ID（**完整、未截断**）复制到剪贴板。

        Returns:
            被复制的文本；没有会话时是空串（不打扰剪贴板，只提示一句）。
        """
        session_id = self._session_id
        if not session_id:
            self.notify("当前没有可复制的 Session ID", severity="warning", timeout=2)
            return ""

        copy_text(self.app, session_id)
        self._flash_copied_icon()
        self.notify("已复制 Session ID", timeout=2)
        return session_id

    def _flash_copied_icon(self) -> None:
        """按钮短暂显示 ✓（对齐 Web `ChatInfoSidebar` 的 1.2s 反馈）。"""
        try:
            button = self.query_one(f"#{self.COPY_SESSION_ID_BTN}", Button)
        except Exception:
            return  # 还没挂载：不为了图标反馈把复制主流程弄崩
        button.label = self.COPIED_ICON
        button.add_class("copied")
        self.set_timer(self.COPIED_FEEDBACK_SECONDS, lambda: self._restore_copy_icon(button))

    def _restore_copy_icon(self, button: Button) -> None:
        """把 ✓ 还原成 📋（按钮已卸载则什么都不做）。"""
        if not button.is_mounted:
            return
        button.label = self.COPY_ICON
        button.remove_class("copied")

    def on_mount(self) -> None:
        """Start polling after mount and expose the extension ``right`` slot."""
        # 扩展激活早于界面渲染，所以挂载点由界面主动上报（宿主会把已登记的贡献补挂上）
        attach_extension_slot(self, "right", "#right-slot")
        # 作用域同步上报：插件 widget 的 sessionId 来源（空会话时是空串）
        publish_slot_scope(self, session_id=self._session_id)
        if self._session_id:
            self._start_polling()



    def set_session(self, session_id: str, workspace: str = ""):
        """Set session information and start polling.

        Args:
            session_id: Session ID
            workspace: Workspace path
        """
        self._session_id = session_id
        session_label = self.query_one("#info-session-id", Label)
        session_label.update(session_id or "未设置")
        session_label.tooltip = session_id if session_id else "未设置"

        workspace_label = self.query_one("#info-workspace", Label)
        workspace_label.update(
            workspace[:28] + "..."
            if workspace and len(workspace) > 28
            else (workspace or "未设置")
        )
        workspace_label.tooltip = workspace if workspace else "未设置"
        # 切会话 → 作用域里的 sessionId 先变（插件据此丢弃旧会话的回包）
        publish_slot_scope(self, session_id=session_id, runner_alive=False)
        self._start_polling()
        # 立即做一次初始状态获取，不等20s后的第一次轮询
        self.run_worker(self._poll_runner_status())

    def on_unmount(self) -> None:
        """Clean up on unmount（含摘掉扩展 right 槽的容器登记）。"""
        detach_extension_slot(self, "right")
        self._stop_polling()
        self.call_later(self._cleanup_api)

    async def _cleanup_api(self):
        """Close the API session."""
        try:
            await self._api.close()
        except Exception:
            pass
