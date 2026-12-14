"""撤销二次确认弹窗（轮次撤销 / 逐条消息撤销共用一个弹窗，文案按层级区分）。

从 `message_list.py` 拆出：既是「对话框归 widgets/dialogs」的既有约定，
也让 message_list 守住「每个源文件 ≤500 行」的门禁。

两种入口的文案对齐 Web：

* 轮次（TurnCard 的「撤销」/ 明细里的 ``user_message``）→「撤销此操作（整轮）」；
* 单步（明细里的 ``tool_call`` / ``agent_response``）→「撤销到这一步」。
"""

from __future__ import annotations

from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.screen import ModalScreen
from textual.widgets import Button, Label

__all__ = ["UndoConfirmDialog"]


class UndoConfirmDialog(ModalScreen):
    """Confirmation dialog for undo action (aligning with Web UX).

    两种入口共用这一个弹窗，文案按**层级**区分（对齐 Web ``MessageItem.vue:213-215``）：

    * 轮次撤销（TurnCard / 明细里的 user_message）→「撤销此操作（整轮）」；
    * 单步撤销（明细里的 tool_call / agent_response）→「撤销到这一步」。
    """

    def __init__(
        self,
        turn_id: str = "",
        sequence_number: int = 0,
        *,
        level: str = "turn",
        message_id: str = "",
        **kwargs,
    ):
        """Initialize undo confirmation dialog.

        Args:
            turn_id: ID of the turn to undo（TurnCard 入口）
            sequence_number: Turn sequence number (for display)
            level: ``turn`` / ``step``（决定确认文案）
            message_id: 逐条消息撤销时的目标消息 ID
        """
        super().__init__(**kwargs)
        self._turn_id = turn_id
        self._sequence_number = sequence_number
        self._level = "step" if level == "step" else "turn"
        self._message_id = message_id

    def confirm_text(self) -> str:
        """确认文案：轮次入口保留「第 N 轮」的既有措辞，消息入口用 Web 文案。"""
        if self._level == "turn" and self._sequence_number:
            return (
                f"确定要撤销第{self._sequence_number}轮操作吗？"
                "此操作将同时撤销后续的相关操作。"
            )
        from broca_tui.widgets.message.message_card import message_undo_confirm_text

        return message_undo_confirm_text(self._level)

    def compose(self) -> ComposeResult:
        """Create the dialog layout."""
        with Vertical(classes="dialog"):
            yield Label("确认撤销", classes="dialog-title")
            yield Label(self.confirm_text(), classes="dialog-label")
            with Horizontal(classes="dialog-actions"):
                yield Button("确定", id="btn-confirm-undo", variant="primary")
                yield Button("取消", id="btn-cancel-undo")

    def on_button_pressed(self, event: Button.Pressed) -> None:
        """Handle button presses."""
        if event.button.id == "btn-confirm-undo":
            self.dismiss(
                {
                    "action": "undo",
                    "turn_id": self._turn_id,
                    "message_id": self._message_id,
                    "level": self._level,
                }
            )
        elif event.button.id == "btn-cancel-undo":
            self.dismiss({"action": "cancel"})
