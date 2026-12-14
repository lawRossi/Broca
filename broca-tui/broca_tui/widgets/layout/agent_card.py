"""左侧栏的单张 Agent 卡片（从 widgets/agent_sidebar.py 拆出）。"""

from __future__ import annotations

from typing import Any, Dict

from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.widget import Widget
from textual.widgets import Button, Label, Static

from broca_tui.widgets.common.events import Clicked
from broca_tui.widgets.common.ids import sanitize_id
from broca_tui.widgets.common.panels import stat_block


class AgentCard(Widget):
    """A single agent card in the sidebar. Click to open config dialog."""

    DEFAULT_CSS = """
    AgentCard {
        height: auto;   /* 防止在 ScrollableContainer 中被 1fr 拉伸 */
    }
    AgentCard .abort-button {
        display: none;  /* 默认隐藏，由 _update_status_display 切换 */
    }
    AgentCard .abort-button.visible {
        display: block;
    }
    """

    #: 需要显示「停止」按钮的状态（对齐 Web：`running` / `busy` 都算在跑）。
    ABORTABLE_STATUSES = ("running", "busy")

    # 消息定义集中在 widgets/common/events.py（namespace= 保住 on_agent_card_clicked）
    Clicked = Clicked

    def __init__(self, agent: Dict[str, Any], **kwargs):
        """Initialize agent card.

        Args:
            agent: Agent dict with id, name, role, status, etc.
        """
        super().__init__(**kwargs)
        self._agent = agent

    _sanitize_id = staticmethod(sanitize_id)

    def compose(self) -> ComposeResult:
        """Create the card layout."""
        agent = self._agent
        name = agent.get("name", "Unknown")
        status = agent.get("agent_status", "idle")
        description = agent.get("description", "")
        agent_id = agent.get("agent_id", "")
        safe_id = self._sanitize_id(agent_id)

        with Vertical(classes="agent-card"):
            # Header: name + role（左）、状态药丸 + 停止按钮（右）——对齐 Web
            # `AgentSidebar` 卡片的 `card-head`：左侧 `name-group`（名称/角色两行），
            # 右侧 `actions`（状态 pill + 条件出现的方形停止按钮，同一行）。
            with Horizontal(classes="agent-card-header"):
                with Vertical(classes="agent-name-group"):
                    yield Label(name, classes="agent-name")
                    yield Label(
                        agent.get("role") or "未指定",
                        classes="agent-role",
                        id=f"agent-role-{safe_id}",
                    )
                with Horizontal(classes="agent-actions"):
                    yield Label(
                        self._get_status_display(status),
                        classes=f"agent-status {status}",
                    )
                    # 停止按钮：形状对齐 Web 的「红底方块图标」，位置在状态 pill 右侧
                    # （旧版是统计下方整行的「停止」文字按钮，与 Web 布局不一致）。
                    # 始终创建，靠 CSS 类显隐。
                    yield Button("■", id=f"abort-{safe_id}", classes="abort-button")

            # Description (truncated to 2 lines)
            if description:
                desc_short = (
                    description[:80] + "..." if len(description) > 80 else description
                )
                yield Label(desc_short, classes="agent-description")

            # LLM Stats (2x2 网格) — 标签在上，数字在下，对齐 Web 版
            ctx_val = agent.get("last_context_length")
            ctx_display = ctx_val if ctx_val is not None else 0
            with Horizontal(classes="agent-stats"):
                yield stat_block("调用次数", str(agent.get("total_llm_calls", 0)), f"stat-calls-{safe_id}")
                yield stat_block("上下文", str(ctx_display), f"stat-ctx-{safe_id}")
            with Horizontal(classes="agent-stats"):
                yield stat_block("输入", str(agent.get("total_input_tokens", 0)), f"stat-input-{safe_id}")
                yield stat_block("输出", str(agent.get("total_output_tokens", 0)), f"stat-output-{safe_id}")

    def on_mount(self) -> None:
        """挂载即同步一次「状态药丸 / 停止按钮」的显隐。

        Web 版是渲染时按 `agent.status` 求值（`v-if="status === 'running'"`），
        而 TUI 的显隐是由 ``_update_status_display`` 在**轮询**时切换的。少了这一步，
        初次挂载时正在跑的 Agent 卡片不会出现停止按钮，要等下一轮轮询才补上。
        """
        self._update_status_display()

    def on_button_pressed(self, event: Button.Pressed) -> None:
        """Handle abort button press — directly calls screen."""
        button_id = event.button.id or ""
        if button_id.startswith("abort-"):
            event.stop()
            agent_id = self._agent.get("agent_id", "")
            if (
                agent_id
                and hasattr(self, "screen")
                and hasattr(self.screen, "_abort_agent")
            ):
                self.screen._abort_agent(agent_id)

    def on_click(self) -> None:
        """Handle card click (not from button) to open config dialog."""
        agent_id = self._agent.get("agent_id", "")
        if agent_id:
            self.post_message(self.Clicked(agent_id=agent_id))

    def _update_status_display(self):
        """Update status dot color, label text, and statistics in-place (no DOM rebuild).

        Also mounts/removes the abort button based on current status.
        """
        status = self._agent.get("agent_status", "idle") or "idle"
        agent_id = self._agent.get("agent_id", "")

        try:
            label = self.query_one(".agent-status", Label)
            label.update(self._get_status_display(status))
            label.classes = f"agent-status {status}"
        except Exception:
            return

        # Toggle abort button visibility via CSS class (按钮始终在 compose 中)
        abort_id = f"abort-{agent_id}"
        try:
            btn = self.query_one(f"#{abort_id}", Button)
            btn.set_class(status in self.ABORTABLE_STATUSES, "visible")
        except Exception:
            pass

        # ── 同步更新统计数字（轮询时 agent 数据已更新，但 Static 不会自动刷新）──
        # 使用 compose 中定义的 id 精确定位每个 stat-value
        stat_ids = {
            "total_llm_calls": f"stat-calls-{agent_id}",
            "last_context_length": f"stat-ctx-{agent_id}",
            "total_input_tokens": f"stat-input-{agent_id}",
            "total_output_tokens": f"stat-output-{agent_id}",
        }
        try:
            for key, widget_id in stat_ids.items():
                widget = self.query_one(f"#{widget_id}", Static)
                if key == "last_context_length":
                    ctx_val = self._agent.get("last_context_length")
                    widget.update(str(ctx_val if ctx_val is not None else 0))
                else:
                    widget.update(str(self._agent.get(key, 0)))
        except Exception:
            pass

    @staticmethod
    def _get_status_display(status: str) -> str:
        """Get status display text (Chinese, matching Web alignment).

        文案与 Web `AgentSidebar` 的 `statusConfig.label` 一一对应，**不带任何前缀符号**：
        Web 的 pill 里「彩色圆点」是独立的 span，终端里状态靠文字颜色 + tint 底色区分，
        再叠一个 `●`/`▶` 只会让 22 列的窄侧栏更挤（且不同终端的字形宽度不一致）。
        `busy` 与 `running` 同样显示「运行中」，否则会退化成一个英文原样输出的状态。
        文案被 ``tests/test_widgets.py`` 与 ``tests/test_sidebars_alignment.py`` 两处钉住，
        改动前先看测试。
        """
        status_map = {
            "idle": "空闲",
            "running": "运行中",
            "busy": "运行中",
            "connecting": "连接中",
            "paused": "已暂停",
            "disconnected": "已断开",
        }
        return status_map.get(status, status)
