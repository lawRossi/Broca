"""简洁模式卡片上的附件 chips（``data.files``）。

对齐 Web：TurnCard 的人类消息分区下方有一行附件（图标 + 文件名 + 大小/类型）。
没有这一行，「只发附件、不写字」的消息在卡片上只剩一个 👤 图标 —— 看起来像发了一条
空消息，用户会以为粘贴失败了。

顺手钉住另一条：没有附件时这一行必须**隐藏**（而不是留一行空白），否则所有卡片的
行数都会莫名其妙多一行（``test_turn_card_sections`` 的每卡 widget 数也会跟着涨）。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from textual.app import ComposeResult
from textual.widgets import Label

from broca_tui.stores.chat_store import TurnSummary
from broca_tui.widgets.message.turn_card import TurnCard
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio
CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")

FILES = [
    {
        "name": "shot.png",
        "size": 1229,
        "type": "image/png",
        "local_path": "/uploads/shot.png",
    }
]


def _turn(**kwargs) -> TurnSummary:
    defaults = dict(
        turn_id="t1",
        sequence_number=1,
        agent_id="agent-main",
        agent_name="Broca",
        user_message=None,
        status="completed",
        total_duration=1.0,
        final_response="收到",
        last_message_id="msg-1",
    )
    defaults.update(kwargs)
    return TurnSummary(**defaults)


class _Host(ThemedApp):
    CSS_PATH = CSS_PATH

    def __init__(self, card: TurnCard) -> None:
        super().__init__()
        self.card = card

    def compose(self) -> ComposeResult:
        yield self.card


async def test_attachment_only_turn_shows_chips():
    """只发附件的轮次：卡片上能看到附件 chips（正文为空）。"""
    card = TurnCard(turn=_turn(user_message="", user_files=list(FILES)))
    app = _Host(card)
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()

        files_label = card.query_one("#user-files", Label)
        assert files_label.display is True
        text = str(files_label.content)
        assert "shot.png" in text and "1.2 KB" in text and "image/png" in text


async def test_turn_without_attachments_hides_chips_row():
    card = TurnCard(turn=_turn(user_message="纯文字"))
    app = _Host(card)
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()

        files_label = card.query_one("#user-files", Label)
        assert files_label.display is False


async def test_attachments_appear_after_update_turn():
    """流式路径：先建卡（无附件），随后 ``update_turn`` 补上 ``user_files``。"""
    turn = _turn(user_message="看看")
    card = TurnCard(turn=turn)
    app = _Host(card)
    async with app.run_test(size=(120, 40)) as pilot:
        await pilot.pause()
        assert card.query_one("#user-files", Label).display is False

        turn.user_files.extend(FILES)
        card.update_turn(turn)
        await pilot.pause()

        files_label = card.query_one("#user-files", Label)
        assert files_label.display is True
        assert "shot.png" in str(files_label.content)
