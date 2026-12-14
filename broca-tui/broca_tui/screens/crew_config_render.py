"""编排配置与详情视图的渲染（从 screens/crew_executions.py 抽出）。

配置文件卡片、执行详情与 phase 节点树；纯渲染，无状态变更。"""

from __future__ import annotations

from typing import Any, Dict

from textual.containers import Horizontal, ScrollableContainer, Vertical
from textual.widgets import Button, Label, Static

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


class CrewConfigRenderMixin:
    """编排配置与详情视图的渲染（从 screens/crew_executions.py 抽出）。"""

    def _render_configs_tab(self):
        """Render the configs tab content."""
        try:
            container = self.query_one("#configs-list", ScrollableContainer)
            count_label = self.query_one("#configs-count", Label)
        except Exception:
            return

        container.remove_children()

        config_files = self._store.config_files
        count_label.update(f"{len(config_files)} 个配置文件")

        if self._store.config_files_loading and not config_files:
            container.mount(Static("加载中...", classes="crew-loading"))
            return

        if not config_files:
            container.mount(
                Static(
                    "该工作空间下没有编排配置文件\n请在 workspace 的 crew_configs/ 目录下创建 .yaml 文件",
                    classes="crew-empty",
                )
            )
            return

        for cfg in config_files:
            self._render_config_card(container, cfg)

    def _render_config_card(self, container: ScrollableContainer, cfg: Dict[str, Any]):
        """Render a single config file card.

        Builds the widget tree bottom-up, mounting each level before adding children.

        Args:
            container: Container to mount into
            cfg: Config file dict
        """
        name = cfg.get("name", "Unknown")
        orch_type = cfg.get("orchestrator_type", "?")
        filename = cfg.get("filename", "")
        description = cfg.get("description", "")
        agent_names = cfg.get("agent_names", [])
        parse_error = cfg.get("parse_error")
        modified_time = cfg.get("modified_time", 0)

        orch_label = ORCHESTRATOR_LABELS.get(orch_type, orch_type)
        safe_id = self._sanitize_id(filename)

        # Create and mount card to container first
        card = Vertical(classes="crew-card")
        container.mount(card)

        # Header
        header = Horizontal(classes="crew-card-header")
        card.mount(header)
        title_row = Horizontal(classes="crew-card-title-row")
        header.mount(title_row)
        title_row.mount(Label(name, classes="crew-card-name"))
        title_row.mount(Label(orch_label, classes="crew-card-type"))
        if parse_error:
            title_row.mount(
                Label("解析失败", classes="crew-status-badge status-failed")
            )
        header.mount(Label(filename, classes="crew-card-filename"))

        # Description
        if description:
            card.mount(Label(description, classes="crew-card-desc"))

        # Meta info
        meta = Horizontal(classes="crew-card-meta")
        card.mount(meta)
        agents_str = ", ".join(agent_names[:5])
        if agent_names:
            meta.mount(Label(f"Agent: {agents_str}", classes="crew-meta-item"))
        if modified_time:
            import datetime

            mt = datetime.datetime.fromtimestamp(modified_time).strftime("%m-%d %H:%M")
            meta.mount(Label(mt, classes="crew-meta-item"))

        # Action buttons
        actions = Horizontal(classes="crew-card-actions")
        card.mount(actions)
        is_running = self._store.is_executing(name)
        actions.mount(
            Button(
                "执行中..." if is_running else "执行",
                id=f"submit-{safe_id}",
                classes="btn btn-sm btn-primary",
                disabled=is_running,
            )
        )

    def _render_detail_view(self, execution: Dict[str, Any]):
        """Render the detail/DAG view for a selected execution.

        Args:
            execution: Execution detail dict
        """
        try:
            title_label = self.query_one("#detail-title", Label)
            status_label = self.query_one("#detail-status", Label)
            orch_label = self.query_one("#detail-orch-type", Label)
            progress_static = self.query_one("#detail-progress", Static)
            duration_label = self.query_one("#detail-duration", Label)
            dag_container = self.query_one("#dag-timeline", ScrollableContainer)
            result_section = self.query_one("#detail-result", Vertical)
            result_json = self.query_one("#result-json", Static)
        except Exception:
            return

        # Header
        crew_name = execution.get("crew_name", "Unknown")
        title_label.update(crew_name)

        # Status
        status = execution.get("status", "pending")
        status_text = STATUS_LABELS.get(status, status)
        status_label.update(status_text)
        status_label.classes = f"crew-status-badge status-{status}"

        # Orchestrator type
        orch_type = execution.get("orchestrator_type", "")
        orch_label.update(f"拓扑: {ORCHESTRATOR_LABELS.get(orch_type, orch_type)}")

        # Progress
        progress = execution.get("progress")
        if progress is not None:
            pct = round(progress * 100)
            progress_static.update(f"进度: {pct}%")
        else:
            progress_static.update("")

        # Duration
        duration = self._get_duration(execution)
        duration_label.update(duration)

        # DAG Timeline
        dag_container.remove_children()
        phases = execution.get("phases", [])
        if phases:
            phases_total = execution.get("phases_total", len(phases))
            # Mount dag-list to container FIRST, then add children
            dag_list = Vertical(classes="crew-dag-list")
            dag_container.mount(dag_list)
            for i, phase in enumerate(phases):
                self._render_phase_node(dag_list, phase, i, phases_total)
        else:
            dag_container.mount(Static("暂无阶段信息", classes="crew-empty"))

        # Result
        result = execution.get("result")
        if result:
            import json

            result_section.display = "block"
            result_json.update(json.dumps(result, indent=2, ensure_ascii=False))
        else:
            result_section.display = "none"

    def _render_phase_node(
        self, parent: Vertical, phase: Dict[str, Any], index: int, total: int
    ):
        """Render a single DAG phase node as a child of the dag-list Vertical.

        Builds the widget tree bottom-up, mounting each level before adding children.

        Args:
            parent: The crew-dag-list Vertical to mount into
            phase: Phase dict
            index: Phase index (0-based)
            total: Total number of phases
        """
        phase_name = phase.get("name", f"阶段 {index + 1}")
        phase_status = phase.get("status", "pending")
        agents = phase.get("agents", [])
        error = phase.get("error")

        status_class = f"phase-{phase_status}"
        status_icon = {
            "completed": "✓",
            "running": "⟳",
            "failed": "✕",
        }.get(phase_status, "○")

        # Create and mount the DAG node row to parent first
        node = Horizontal(classes="crew-dag-node")
        parent.mount(node)

        # Dot column
        dot_col = Vertical(classes="crew-dag-dot-column")
        node.mount(dot_col)
        dot_col.mount(Label("●", classes=f"crew-dag-dot {status_class}"))

        # Card column
        card_col = Vertical(classes="crew-dag-card-column")
        node.mount(card_col)
        card = Vertical(classes=f"crew-dag-card {status_class}")
        card_col.mount(card)
        card_header = Horizontal(classes="crew-dag-card-header")
        card.mount(card_header)
        card_header.mount(Label(phase_name, classes="crew-dag-phase-name"))
        card_header.mount(
            Label(
                f"{status_icon} {STATUS_LABELS.get(phase_status, phase_status)}",
                classes=f"crew-dag-phase-status {status_class}",
            )
        )

        if agents:
            agents_row = Horizontal(classes="crew-dag-agents")
            card.mount(agents_row)
            for agent in agents:
                agents_row.mount(Label(agent, classes="crew-dag-agent-tag"))

        if error:
            card.mount(Label(error, classes="crew-dag-error"))

        card.mount(Label(f"步骤 {index + 1} / {total}", classes="crew-dag-step-num"))
