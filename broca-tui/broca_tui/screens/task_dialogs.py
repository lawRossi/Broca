"""任务相关的弹窗：新建任务。

对齐 Web ``components/task/CreateTaskDialog.vue``：只收「名称 + 描述」两个必填项，
校验失败时在字段下方给出中文提示（「任务名称不能为空」/「任务描述不能为空」），
不在校验失败时才去调后端。
"""

from __future__ import annotations

from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.screen import ModalScreen
from textual.widgets import Button, Input, Label


class CreateTaskDialog(ModalScreen):
    """新建任务弹窗（名称 + 描述）。"""

    DEFAULT_CSS = """
    CreateTaskDialog {
        align: center middle;
    }

    CreateTaskDialog > .work-dialog {
        width: 60;
        height: auto;
        background: $broca-gray-50;
        border: thick $broca-primary-500;
        padding: 1 2;
    }

    CreateTaskDialog .work-dialog-title {
        text-style: bold;
        text-align: center;
        padding: 0 0 1 0;
    }

    CreateTaskDialog .work-dialog-label {
        color: $broca-gray-600;
    }

    CreateTaskDialog .work-dialog-error {
        color: $error;
    }

    CreateTaskDialog .work-dialog-actions {
        height: auto;
        align: right middle;
        padding-top: 1;
    }

    CreateTaskDialog .work-dialog-actions Button {
        margin-left: 1;
    }
    """

    def __init__(self, **kwargs):
        super().__init__(**kwargs)

    def compose(self) -> ComposeResult:
        with Vertical(classes="work-dialog"):
            yield Label("创建新任务", classes="work-dialog-title")
            yield Label("任务名称:", classes="work-dialog-label")
            yield Input(placeholder="任务名称", id="input-task-name", classes="dialog-input")
            yield Label("", id="error-task-name", classes="work-dialog-error")
            yield Label("任务描述:", classes="work-dialog-label")
            yield Input(
                placeholder="任务描述", id="input-task-description", classes="dialog-input"
            )
            yield Label("", id="error-task-description", classes="work-dialog-error")
            with Horizontal(classes="work-dialog-actions"):
                yield Button("取消", id="btn-task-cancel", classes="cancel-btn")
                yield Button("创建", id="btn-task-create", classes="work-btn primary")

    def on_mount(self) -> None:
        self.query_one("#input-task-name", Input).focus()

    def on_button_pressed(self, event: Button.Pressed) -> None:
        button_id = event.button.id or ""
        if button_id == "btn-task-cancel":
            self.dismiss({"action": "cancel"})
        elif button_id == "btn-task-create":
            self._submit()

    def on_input_submitted(self, event: Input.Submitted) -> None:
        """回车即提交（终端里比按 Tab 到按钮再回车快得多）。"""
        if event.input.id in ("input-task-name", "input-task-description"):
            self._submit()

    def _submit(self) -> None:
        name = self.query_one("#input-task-name", Input).value.strip()
        description = self.query_one("#input-task-description", Input).value.strip()
        name_error = "" if name else "任务名称不能为空"
        description_error = "" if description else "任务描述不能为空"
        self.query_one("#error-task-name", Label).update(name_error)
        self.query_one("#error-task-description", Label).update(description_error)
        if name_error or description_error:
            return
        self.dismiss({"action": "create", "name": name, "description": description})
