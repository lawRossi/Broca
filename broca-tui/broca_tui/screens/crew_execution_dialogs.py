"""编排执行屏的确认弹窗（从 screens/crew_executions.py 抽出）。"""

from __future__ import annotations

from typing import Dict

from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.screen import ModalScreen
from textual.widgets import Button, Label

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


class ConfirmDialog(ModalScreen):
    """Simple confirmation dialog."""

    DEFAULT_CSS = """
    ConfirmDialog {
        align: center middle;
    }

    ConfirmDialog > .dialog {
        width: 40;
        height: auto;
        background: $broca-gray-50;
        border: thick $broca-primary-500;
        padding: 1 2;
    }

    ConfirmDialog .dialog-title {
        text-style: bold;
        padding: 0 0 1 0;
        text-align: center;
    }

    ConfirmDialog .dialog-content {
        padding: 0 0 1 0;
        text-align: center;
    }

    ConfirmDialog .dialog-actions {
        height: auto;
        align: center middle;
    }

    ConfirmDialog .confirm-btn {
        background: $error;
        color: $broca-on-accent;
        margin-right: 1;
    }

    ConfirmDialog .cancel-btn {
        background: $broca-gray-300;
        color: $broca-gray-700;
        min-width: 8;
    }
    """

    def __init__(self, title: str, message: str, **kwargs):
        super().__init__(**kwargs)
        self._title = title
        self._message = message

    def compose(self) -> ComposeResult:
        with Vertical(classes="dialog"):
            yield Label(self._title, classes="dialog-title")
            yield Label(self._message, classes="dialog-content")
            with Horizontal(classes="dialog-actions"):
                yield Button("取消", id="btn-cancel", classes="cancel-btn")
                yield Button("确认", id="btn-confirm", classes="confirm-btn")

    def on_button_pressed(self, event: Button.Pressed) -> None:
        if event.button.id == "btn-confirm":
            self.dismiss({"confirmed": True})
        else:
            self.dismiss({"confirmed": False})
