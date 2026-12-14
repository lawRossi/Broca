"""chat 输入行右侧两颗按钮的**形态**契约（发送按钮收窄 / 麦克风是实体按钮）。

守两条历史回归：

1. `.send-button` 的左右内边距曾是全局 ``Button { padding: 0 2 }``，把中文两字的
   按钮撑到 10 列；收成 ``0 1`` 后是 8 列，和左侧麦克风同宽（输入行里两颗按钮不
   再一大一小）。
2. 麦克风曾是 ``border: none`` + 灰底的裸色块：``Button`` 默认是 **3 行**（上下
   ``tall`` 边框）的实体按钮，而它只有 1 行，于是在 3 行高的输入行里像一块「浮着」
   的小方块。现在它带同款上下 `tall` 边框、和发送按钮同宽同高。

两者都是纯样式，功能用例（``test_plugin_voice_input.py``）全绿也发现不了，所以单独守。
"""

from __future__ import annotations

import pytest
from textual.widgets import Button

from tests._voice_harness import (
    ChatInputApp,
    FakeAsrClient,
    FakeSource,
    MicButton,
    ProbeResult,
    StubHost,
    audio_input,
)


def _make_mic(client: FakeAsrClient | None = None) -> MicButton:
    """用假源 + 假客户端造一个麦克风（本文件只关心渲染形态，不录音）。

    ``client`` 传进来就能在用例里 ``emit("partial", ...)`` 驱动状态气泡。
    """
    asr = client or FakeAsrClient()
    return MicButton(
        probe=lambda: ProbeResult(True, "sounddevice", ""),
        source_factory=lambda _probe: FakeSource(),
        client_factory=lambda _url: asr,
        asr_url="ws://127.0.0.1:1/api/asr/stream",
    )


async def _settle(pilot) -> None:
    for _ in range(3):
        await pilot.pause()


@pytest.mark.asyncio
async def test_send_button_horizontal_padding_is_one_column():
    """发送按钮左右内边距各 1 列 → 整颗按钮 8 列（不再被全局 `0 2` 撑到 10 列）。"""
    app = ChatInputApp(host=None)
    async with app.run_test(size=(100, 12)) as pilot:
        await _settle(pilot)
        send = app.chat_input.query_one("#btn-send", Button)
        assert send.styles.padding.left == 1
        assert send.styles.padding.right == 1
        assert send.outer_size.width == 8, f"发送按钮宽度回到 {send.outer_size.width} 列"


@pytest.mark.asyncio
async def test_voice_button_is_a_solid_button_like_send():
    """麦克风与发送按钮同宽同高、同款上下 `tall` 边框 —— 不是浮着的裸色块。"""
    app = ChatInputApp(host=StubHost({"AudioInput": _make_mic}))
    async with app.run_test(size=(100, 12)) as pilot:
        await _settle(pilot)
        chat = app.chat_input
        send = chat.query_one("#btn-send", Button)
        voice = chat.query_one("#voice-button", Button)

        assert voice.outer_size.width == send.outer_size.width == 8, (
            f"两颗按钮宽度不一致：voice={voice.outer_size.width} send={send.outer_size.width}"
        )
        # 高度 3 = 1 行内容 + 上下 `tall` 边框；旧实现（border: none）只有 1 行。
        assert voice.outer_size.height == send.outer_size.height == 3, (
            f"麦克风没有按钮体：voice={voice.outer_size.height} 行，send={send.outer_size.height} 行"
        )
        assert voice.styles.border_top[0] == "tall", "麦克风丢了上边框（退回无边框浮块）"
        assert voice.styles.border_bottom[0] == "tall", "麦克风丢了下边框（退回无边框浮块）"


@pytest.mark.asyncio
async def test_voice_status_floats_above_without_pushing_buttons():
    """识别文字是**浮层**：显示/变化都不挤走输入框与按钮，且贴在输入行上方右对齐。

    历史 bug：状态文字曾是输入行里的普通 ``Label``，一出现就把 ``1fr`` 的输入框挤窄，
    麦克风、发送按钮整体左移 —— 「识别文字把按钮挤走」。根因是 Textual 的布局按子组件
    宽度涨缩，所以气泡必须 ``overlay: screen`` 脱离布局流，位置靠 ``offset`` 反推。
    """
    client = FakeAsrClient()
    app = ChatInputApp(host=StubHost({"AudioInput": lambda: _make_mic(client)}))
    async with app.run_test(size=(100, 12)) as pilot:
        await _settle(pilot)
        chat = app.chat_input
        field = chat.query_one("#chat-input-field")
        voice = chat.query_one("#voice-button", Button)
        send = chat.query_one("#btn-send", Button)
        before = (field.region, voice.region, send.region)

        await pilot.click("#voice-button")
        await pilot.pause(0.05)
        client.emit("partial", text="帮我看一下这个 README 的实现方式")
        await _settle(pilot)

        status = chat.query_one("#voice-status")
        assert status.display, "录音中没有出现识别文字气泡"
        assert status.styles.overlay == "screen", "气泡没有脱离布局流（会挤走按钮）"
        assert (field.region, voice.region, send.region) == before, (
            f"气泡把按钮挤走了：{before} → {(field.region, voice.region, send.region)}"
        )
        # CSS 的 max-width / max-height 与 Python 常量同源：一个管画多大、一个管偏移
        # 多少，两边漂移气泡就会压到按钮上或飞出屏幕。
        assert status.styles.max_width.value == audio_input.MAX_STATUS_WIDTH
        assert status.styles.max_height.value == audio_input.MAX_STATUS_ROWS
        # 贴住输入行上沿之上，右边界与麦克风右沿对齐（像一颗浮在上方的提示条）。
        assert status.region.bottom <= voice.region.y, (
            f"气泡没有浮在输入行上方：status={status.region} voice={voice.region}"
        )
        assert status.region.right == voice.region.right, (
            f"气泡没有右对齐麦克风：status={status.region} voice={voice.region}"
        )
