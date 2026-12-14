"""
PermissionDialog (ModalScreen)

Handles permission requests from agents:
- Tool permissions: 4-button grid (Single Allow/Deny, Session Allow/Deny)
- General permissions: 2-button grid (Allow/Deny)
"""

from __future__ import annotations

from typing import Optional

from textual.app import ComposeResult
from textual.containers import Grid, Horizontal, Vertical
from textual.screen import ModalScreen
from textual.widgets import Button, Label


class PermissionDialog(ModalScreen):
    """Modal dialog for permission requests."""

    DEFAULT_CSS = """
    PermissionDialog .permission-grid {
        grid-size: 2;
        grid-gutter: 1;
        height: auto;
    }

    PermissionDialog .permission-btn {
        background: $broca-gray-100;
        border: solid $broca-gray-300;
        width: 1fr;
        height: auto;
        min-height: 3;
        padding: 0 1;
    }

    App.-kbd-nav PermissionDialog .permission-btn:focus {
        background: $broca-gray-100;
        border: solid $broca-gray-300;
    }

    PermissionDialog .permission-btn:hover {
        background: $broca-gray-200;
        border: solid $broca-primary-300;
    }
    """

    def __init__(
        self,
        message: str = "",
        request_id: Optional[str] = None,
        sender_id: Optional[str] = None,
        request_type: str = "general",
        **kwargs,
    ):
        """Initialize permission dialog.

        Args:
            message: Permission request message
            request_id: Request identifier
            sender_id: Sender agent ID
            request_type: 'tool' or 'general'
        """
        super().__init__(**kwargs)
        self._message = message
        self._request_id = request_id
        self._sender_id = sender_id
        self._request_type = request_type

    def compose(self) -> ComposeResult:
        """Create the dialog layout."""
        with Vertical(classes="dialog permission-dialog"):
            title = "工具权限请求" if self._request_type == "tool" else "权限请求"
            yield Label(title, classes="dialog-title")

            # Request message content
            with Vertical(classes="dialog-content"):
                icon = "🔧" if self._request_type == "tool" else "🔐"
                yield Label(f"{icon}  {self._message}", classes="permission-message")

            # Action buttons (2x2 grid, matching Web order: session-deny | deny-once / allow-once | session-allow)
            if self._request_type == "tool":
                yield Grid(
                    Button(
                        "🔒 当前会话不允许",
                        id="btn-deny-session",
                        classes="permission-btn",
                    ),
                    Button(
                        "❌ 单次不允许", id="btn-deny-once", classes="permission-btn"
                    ),
                    Button(
                        "✅ 单次允许", id="btn-allow-once", classes="permission-btn"
                    ),
                    Button(
                        "🔓 当前会话允许",
                        id="btn-allow-session",
                        classes="permission-btn",
                    ),
                    classes="permission-grid",
                )
            else:
                with Horizontal(classes="dialog-actions"):
                    yield Button("✅ 允许", id="btn-allow", variant="primary")
                    yield Button("❌ 拒绝", id="btn-deny", variant="error")

    def on_button_pressed(self, event: Button.Pressed) -> None:
        """Handle permission response.

        Args:
            event: Button pressed event
        """
        btn_id = event.button.id

        if btn_id == "btn-allow-once":
            self.dismiss(
                {
                    "action": "permission_response",
                    "granted": True,
                    "request_id": self._request_id,
                    "session_action": None,
                }
            )
        elif btn_id == "btn-deny-once":
            self.dismiss(
                {
                    "action": "permission_response",
                    "granted": False,
                    "request_id": self._request_id,
                    "session_action": None,
                }
            )
        elif btn_id == "btn-allow-session":
            self.dismiss(
                {
                    "action": "permission_response",
                    "granted": True,
                    "request_id": self._request_id,
                    "session_action": "allow",
                }
            )
        elif btn_id == "btn-deny-session":
            self.dismiss(
                {
                    "action": "permission_response",
                    "granted": False,
                    "request_id": self._request_id,
                    "session_action": "deny",
                }
            )
        elif btn_id == "btn-allow":
            self.dismiss(
                {
                    "action": "permission_response",
                    "granted": True,
                    "request_id": self._request_id,
                }
            )
        elif btn_id == "btn-deny":
            self.dismiss(
                {
                    "action": "permission_response",
                    "granted": False,
                    "request_id": self._request_id,
                }
            )
