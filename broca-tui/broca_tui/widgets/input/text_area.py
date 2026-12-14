"""ChatInput 的 TextArea 子类（从 widgets/chat_input.py 抽出）。

负责按键拦截（Enter 发送 / 方向键补全导航 / Esc 取消）——与输入框布局无关。
"""

from __future__ import annotations

from textual.events import Key
from textual.widgets import TextArea


class _ChatTextArea(TextArea):
    """TextArea subclass: Enter sends message, Shift+Enter inserts newline."""

    def __init__(self, on_send=None, nav_autocomplete=None, **kwargs):
        super().__init__(**kwargs)
        self._on_send = on_send
        self._nav_autocomplete = nav_autocomplete

    async def _on_key(self, event: Key) -> None:
        """Override TextArea._on_key to send on Enter instead of newline."""
        key = event.key
        if key in ("up", "down"):
            # 上下键优先导航补全列表
            if self._nav_autocomplete and self._nav_autocomplete(key):
                event.stop()
                event.prevent_default()
                return
            # 无补全列表时走默认行为
            await super()._on_key(event)
            return
        if key == "enter":
            event.stop()
            event.prevent_default()
            if self._on_send:
                self._on_send()
            return
        if key == "shift+enter":
            event.stop()
            event.prevent_default()
            self.insert("\n")
            return
        await super()._on_key(event)
