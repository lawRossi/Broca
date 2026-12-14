"""简洁模式「Agent 来源的长消息」必须折叠（Web TurnCard.vue 的同名行为）。

用户报的现象：**agent 发起的 turn（communicate / delegate / notify、编排提示、定时
任务）里那条几千字的消息，在简洁模式卡里整段铺开**，一个 turn 就占满整屏。

根因：``TurnCard`` 只给「人类输入」分区做了折叠（``#toggle-user-msg``，超
``LONG_USER_CHARS`` 折到 6 行），而 Agent 来源分区 ``#agent-msg-section`` 只有显隐、
没有任何折叠开关 —— ``_update_all_sections`` 里 ``needs_user_fold`` 只用
``_needs_user_fold()``（只看 ``_human_user_text()``），agent 那一侧没有任何对应物。

这里钉住：

1. 长 agent 消息首帧（历史快照路径，不走 ``update_turn``）就折叠，且出现折叠按钮；
2. 短 agent 消息不折叠、也不显示折叠按钮（不留空行）；
3. human / agent 两个分区**各自**折叠，点 agent 的按钮不会动到 human 的；
4. 用户手动展开后，内容继续增长（流式追加）也不再被自动折叠回去；
5. 折叠只影响视觉：正文一个字都不能少（``#agent-msg-text`` 仍是完整文本）。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from textual.containers import Vertical
from textual.widgets import Label

from broca_tui.core.message_view import LONG_USER_CHARS
from broca_tui.core.models import TurnSummary
from broca_tui.widgets.message.turn_card import TurnCard
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio
CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")

#: 一段「像 delegate / communicate 那样的」长消息。
LONG_AGENT_MSG = "[Delegate task t-1 from @main]\n" + "请先把渲染路径里的指纹逻辑读一遍。" * 40


def make_turn(**kwargs) -> TurnSummary:
    defaults = {
        "turn_id": "turn-1",
        "sequence_number": 1,
        "agent_id": "agent-main",
        "agent_name": "Broca",
        "user_messages": [LONG_AGENT_MSG],
        "user_message_from_agent": [True],
        "user_message": LONG_AGENT_MSG,
        "status": "completed",
        "is_active": False,
        "started_at": 1_700_000_000_000.0,
        "total_duration": 12.0,
        "final_response": "done",
        "last_message_id": "msg-1",
    }
    defaults.update(kwargs)
    turn = TurnSummary(**defaults)
    # `user_message` 只在没显式给 `user_messages` 时兜底，这里保持两者一致
    turn.user_message = turn.user_messages[0] if turn.user_messages else None
    return turn


class _CardHost(ThemedApp):
    CSS_PATH = CSS_PATH

    def __init__(self, turn: TurnSummary, **kwargs) -> None:
        super().__init__(**kwargs)
        self._turn = turn

    def compose(self):
        yield Vertical(TurnCard(self._turn), id="wrap")


async def test_long_agent_message_folds_on_first_render():
    """长 agent 消息首帧就折叠 + 折叠按钮可见（历史快照路径）。"""
    app = _CardHost(make_turn())
    async with app.run_test() as pilot:
        await pilot.pause()
        card = app.query_one(TurnCard)

        assert len(LONG_AGENT_MSG) > LONG_USER_CHARS  # 前提：确实超过阈值
        content = card.query_one("#agent-msg-content", Vertical)
        assert content.has_class("collapsed")
        toggle = card.query_one("#toggle-agent-msg", Label)
        assert toggle.display is True
        assert "展开全部" in str(toggle.render())
        # 折叠只是视觉：完整正文仍然在 Label 里
        assert str(card.query_one("#agent-msg-text", Label).render()) == card._agent_user_text()


async def test_short_agent_message_stays_expanded():
    """短 agent 消息（notify / cron 提醒这种一句话）不折叠、不显示折叠按钮。"""
    app = _CardHost(
        make_turn(
            user_messages=["[Notify from process_manager] 后台命令已完成"],
            user_message_from_agent=[True],
        )
    )
    async with app.run_test() as pilot:
        await pilot.pause()
        card = app.query_one(TurnCard)

        assert card.query_one("#agent-msg-content", Vertical).has_class("collapsed") is False
        assert card.query_one("#toggle-agent-msg", Label).display is False


async def test_human_and_agent_folds_are_independent():
    """两个分区各折各的：点 agent 的按钮不动 human 的折叠状态。"""
    turn = make_turn(
        user_messages=["人类这边也写了一大段需求。" * 30, LONG_AGENT_MSG],
        user_message_from_agent=[False, True],
    )
    app = _CardHost(turn)
    async with app.run_test() as pilot:
        await pilot.pause()
        card = app.query_one(TurnCard)

        human = card.query_one("#user-msg-content", Vertical)
        agent = card.query_one("#agent-msg-content", Vertical)
        assert human.has_class("collapsed") and agent.has_class("collapsed")

        await pilot.click("#toggle-agent-msg")
        await pilot.pause()

        assert agent.has_class("collapsed") is False  # 展开
        assert human.has_class("collapsed") is True  # 不受影响
        assert "折叠" in str(card.query_one("#toggle-agent-msg", Label).render())


async def test_manual_expand_survives_streaming_growth():
    """手动展开后内容继续增长（流式追加），不能被自动折叠回去。"""
    app = _CardHost(make_turn())
    async with app.run_test() as pilot:
        await pilot.pause()
        card = app.query_one(TurnCard)

        await pilot.click("#toggle-agent-msg")
        await pilot.pause()
        assert card.query_one("#agent-msg-content", Vertical).has_class("collapsed") is False

        longer = LONG_AGENT_MSG + "\n\n" + "追加：还在写。" * 100
        card.update_turn(
            make_turn(
                user_messages=[longer],
                user_message_from_agent=[True],
            )
        )
        await pilot.pause()

        assert card.query_one("#agent-msg-content", Vertical).has_class("collapsed") is False
        assert card.query_one("#toggle-agent-msg", Label).display is True


async def test_streaming_append_autofolds_before_manual_toggle():
    """没手动切过时，内容增长越过阈值 → 自动折叠（与 human 分区同一套规则）。"""
    app = _CardHost(
        make_turn(user_messages=["[Request from @explorer] 开始"], user_message_from_agent=[True])
    )
    async with app.run_test() as pilot:
        await pilot.pause()
        card = app.query_one(TurnCard)
        assert card.query_one("#agent-msg-content", Vertical).has_class("collapsed") is False

        card.update_turn(
            make_turn(user_messages=[LONG_AGENT_MSG], user_message_from_agent=[True])
        )
        await pilot.pause()

        assert card.query_one("#agent-msg-content", Vertical).has_class("collapsed") is True
        assert card.query_one("#toggle-agent-msg", Label).display is True
