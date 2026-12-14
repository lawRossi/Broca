"""高度分配回归：输入框不吞消息区、``.main-content`` 的 1fr/auto 语义成立。

本文件由 ``test_chatinput_debug.py`` 与 ``test_layout_debug.py`` 合并而来。
两个原文件都是「布局出 bug 时的临时探针」，里面大量 ``print`` 打印尺寸；
这里只保留**能防住历史 bug 的断言**。

历史 bug：

1. ChatInput 在 40 行终端里被拉伸到 30+ 行，把消息区挤没了
   （根因：``height: auto`` 缺失 / 嵌套 Vertical 里 1fr 分配错误）。
2. ``.main-content`` 里的消息区必须吃掉剩余高度，输入区只占自身内容高度；
   一旦两者都变成 1fr 或都是 auto，40 行终端下就会「只剩输入框」。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from textual.app import ComposeResult
from textual.containers import Horizontal, ScrollableContainer, Vertical
from textual.widgets import Button, ListView, Static, TextArea

from broca_tui.widgets.input.chat_input import ChatInput
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio
CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")


# ============================================================================
# 1. ChatInput 自身高度
# ============================================================================


class _ChatInputHostApp(ThemedApp):
    CSS_PATH = CSS_PATH

    def compose(self) -> ComposeResult:
        yield ChatInput(id="test-chat-input")


async def test_chatinput_height(offline_backend):
    """ChatInput 只占自身需要的高度，不吞掉整个消息区。"""
    app = _ChatInputHostApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()
        await pilot.pause()

        ci = app.query_one("#test-chat-input", ChatInput)
        assert ci.size.height > 0, "ChatInput 必须有高度"
        assert ci.size.height < 20, (
            f"ChatInput 高度 {ci.size.height} 过大（历史 bug：撑满整屏）"
        )

        # 输入框本体是 TextArea 子类，而不是 Input
        # （旧断言按 Input 查询会抛 WrongType，这是它被改写的直接原因）
        field = ci.query_one("#chat-input-field", TextArea)
        assert field.size.height > 0

        # 发送按钮与自动补全列表都在，且补全列表默认隐藏
        send_btn = ci.query_one("#btn-send", Button)
        assert send_btn.size.height > 0
        assert ci.query_one("#autocomplete-list", ListView).display is False


# ============================================================================
# 2. 真实 app.tcss 的高度分配语义
# ============================================================================


class _MinimalLayoutApp(ThemedApp):
    """用真实的 ``.chat-screen`` / ``.main-content`` / ``.message-scroll`` 类名搭最小骨架。"""

    CSS_PATH = CSS_PATH

    def compose(self) -> ComposeResult:
        with Vertical(classes="chat-screen"):
            # 模拟 header（固定 3 行）
            yield Static("Header", id="test-header")
            with Horizontal(id="chat-content", classes="chat-content"):
                with Vertical(classes="main-content"):
                    # 消息区 1fr、输入区 auto —— 这两个语义是布局不塌的关键
                    yield ScrollableContainer(id="test-messages", classes="message-scroll")
                    yield Static("Input", id="test-input")


async def test_main_content_height_distribution():
    """消息区必须比输入区高（1fr vs auto），外层占满 40 行。"""
    app = _MinimalLayoutApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()

        screen = app.screen
        chat_screen = screen.query_one(".chat-screen")
        chat_content = screen.query_one("#chat-content")
        test_messages = screen.query_one("#test-messages")
        test_input = screen.query_one("#test-input")

        assert chat_screen.size.height == 40
        assert chat_content.size.height > 2
        # 消息区吃掉剩余高度；一旦 CSS 把两者都设成 auto/1fr 就会退化成相等
        assert test_messages.size.height > test_input.size.height, (
            f"Messages ({test_messages.size.height}) should be larger than "
            f"input ({test_input.size.height})"
        )
