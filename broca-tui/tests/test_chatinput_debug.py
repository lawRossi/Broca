"""ChatInput 高度/布局回归。

历史问题：ChatInput 在 40 行的终端里被拉伸到 34 行，把消息区挤没了。
输入框本体现在是 ``_ChatTextArea``（TextArea 子类，Enter 发送 / Shift+Enter 换行），
不是 ``Input``——旧的断言按 ``Input`` 查询会抛 WrongType。
"""

from __future__ import annotations

from pathlib import Path

import pytest

from textual.app import App, ComposeResult
from textual.widgets import Button, ListView, TextArea

from broca_tui.widgets.chat_input import ChatInput

pytestmark = pytest.mark.asyncio
CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")


class ChatInputApp(App):
    CSS_PATH = CSS_PATH

    def compose(self) -> ComposeResult:
        yield ChatInput(id="test-chat-input")


async def test_chatinput_height(offline_backend):
    """ChatInput 只占自身需要的高度，不吞掉整个消息区。"""
    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()
        await pilot.pause()

        ci = app.query_one("#test-chat-input", ChatInput)
        assert ci.size.height > 0, "ChatInput 必须有高度"
        assert ci.size.height < 20, (
            f"ChatInput 高度 {ci.size.height} 过大（历史 bug：撑满整屏）"
        )

        # 输入框本体是 TextArea 子类，而不是 Input
        field = ci.query_one("#chat-input-field", TextArea)
        assert field.size.height > 0

        # 发送按钮与自动补全列表都在且默认隐藏
        send_btn = ci.query_one("#btn-send", Button)
        assert send_btn.size.height > 0
        assert ci.query_one("#autocomplete-list", ListView).display is False
