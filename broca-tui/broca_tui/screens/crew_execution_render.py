"""编排执行列表的渲染（从 screens/crew_executions.py 抽出）。

执行卡片、时长格式化与 DOM id 清洗；只读 store 数据、不改变状态。"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict

from textual.containers import Horizontal, ScrollableContainer, Vertical
from textual.widgets import Button, Label, Static

from broca_tui.widgets.common.formatting import format_span
from broca_tui.widgets.common.ids import sanitize_id

# ============================================================================
# Orchestrator type labels (matching VS Code CrewApp.vue)
# ============================================================================

ORCHESTRATOR_LABELS: Dict[str, str] = {
    "pipeline": "流水线",
    "supervisor-worker": "主管-工人",
    "round-table": "圆桌讨论",
    "broadcast": "广播分发",
    "consensus": "共识评估",
    "composite": "组合嵌套",
}

STATUS_LABELS: Dict[str, str] = {
    "pending": "待执行",
    "running": "运行中",
    "completed": "已完成",
    "failed": "已失败",
    "aborted": "已中止",
}


# ============================================================================
# ConfirmDialog
# ============================================================================


# ============================================================================
# CrewExecutionsScreen
# ============================================================================


class CrewExecutionsRenderMixin:
    """编排执行列表的渲染（从 screens/crew_executions.py 抽出）。"""

    def _render_executions_tab(self):
        """Render the executions tab content.

        Rebuilds all cards from scratch using mount() pattern.
        Calls refresh() at the end to ensure Textual re-layouts.
        """
        try:
            container = self.query_one("#execution-list", ScrollableContainer)
            count_label = self.query_one("#filter-count", Label)
        except Exception:
            return

        container.remove_children()

        executions = self._store.executions
        count_label.update(f"共 {self._store.total} 条记录")

        if self._store.loading and not executions:
            container.mount(Static("加载中...", classes="crew-loading"))
            return

        if not executions:
            container.mount(
                Static(
                    "暂无编排执行记录\n提交编排 YAML 配置以开始执行",
                    classes="crew-empty",
                )
            )
            return

        for exec_item in executions:
            self._render_execution_card(container, exec_item)

        # Force layout refresh to ensure newly mounted children are rendered
        container.refresh()

    def _render_execution_card(
        self, container: ScrollableContainer, exec_item: Dict[str, Any]
    ):
        """Render a single execution card.

        Builds the widget tree bottom-up, mounting each level before adding children.

        Args:
            container: Container to mount into
            exec_item: Execution dict
        """
        exec_id = exec_item.get("execution_id", "")
        crew_name = exec_item.get("crew_name", "Unknown Crew")
        orch_type = exec_item.get("orchestrator_type", "?")
        status = exec_item.get("status", "pending")
        created_at_raw = exec_item.get("created_at", "") or ""
        try:
            utc_dt = datetime.fromisoformat(created_at_raw.replace("Z", "+00:00"))
            if utc_dt.tzinfo is None:
                utc_dt = utc_dt.replace(tzinfo=timezone.utc)
            local_dt = utc_dt.astimezone()  # 使用系统当地时间
            created_at = local_dt.strftime("%Y-%m-%d %H:%M")
        except (ValueError, AttributeError):
            created_at = created_at_raw[:19]
        agent_count = exec_item.get("agent_count", 0)
        description = exec_item.get("description", "")
        progress = exec_item.get("progress")

        status_class = f"status-{status}"
        orch_label = ORCHESTRATOR_LABELS.get(orch_type, orch_type)
        status_text = STATUS_LABELS.get(status, status)

        # Create and mount card to container first (card must be in DOM before children)
        card = Vertical(classes="crew-card")
        container.mount(card)

        # Card header: status badge + name (clickable) + type tag
        header = Horizontal(classes="crew-card-header")
        card.mount(header)
        title_row = Horizontal(classes="crew-card-title-row")
        header.mount(title_row)
        title_row.mount(Label(status_text, classes=f"crew-status-badge {status_class}"))
        title_row.mount(
            Button(crew_name, id=f"detail-{exec_id}", classes="crew-card-name-btn")
        )
        title_row.mount(Label(orch_label, classes="crew-card-type"))

        # Description
        if description:
            card.mount(Label(description, classes="crew-card-desc"))

        # Meta info
        meta = Horizontal(classes="crew-card-meta")
        card.mount(meta)
        meta.mount(Label(f"Agent: {agent_count} 个", classes="crew-meta-item"))
        if exec_item.get("phases"):
            phases = exec_item["phases"]
            phases_total = exec_item.get("phases_total", len(phases))
            meta.mount(
                Label(f"阶段: {len(phases)}/{phases_total}", classes="crew-meta-item")
            )
        meta.mount(Label(f"{created_at}", classes="crew-meta-item"))

        # Progress bar
        if progress is not None:
            pct = round(progress * 100)
            prog_row = Horizontal(classes="crew-progress-row")
            card.mount(prog_row)
            bar_container = Horizontal(classes="crew-progress-bar-container")
            prog_row.mount(bar_container)
            bar = Static("", classes=f"crew-progress-bar {status_class}")
            bar.styles.width = f"{pct}%"  # Set width dynamically based on progress
            bar_container.mount(bar)
            prog_row.mount(Label(f"{pct}%", classes="crew-progress-text"))

        # Action buttons
        actions = Horizontal(classes="crew-card-actions")
        card.mount(actions)
        actions.mount(
            Button(
                "查看聊天日志", id=f"view-{exec_id}", classes="btn btn-sm btn-secondary"
            )
        )
        if status == "running":
            actions.mount(
                Button("中止", id=f"abort-{exec_id}", classes="btn btn-abort-exec")
            )
        if status in ("completed", "failed", "aborted"):
            actions.mount(
                Button("删除", id=f"del-{exec_id}", classes="btn btn-del-exec")
            )

    _sanitize_id = staticmethod(sanitize_id)

    def _get_duration(self, execution: Dict[str, Any]) -> str:
        """格式化执行耗时（委托 `common/formatting.format_span`）。"""
        return format_span(execution.get("created_at"), execution.get("completed_at"))
