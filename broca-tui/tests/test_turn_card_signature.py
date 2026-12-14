"""简洁模式 TurnCard「渲染指纹」的单元回归（纯函数，无 UI）。

指纹是整个增量重绘的判据：**只有真正会影响显示的字段变了**，卡片才允许重画
（``update_turn`` 里每一次 ``Label.update`` 都会把整屏布局标脏）。
所以这里做两件事：

1. 每个「画在卡上」的字段变化都必须改变指纹（漏一个 = 卡片僵住不更新）；
2. 与显示无关 / 只是重复推送时指纹必须稳定（多一个 = 白烧一帧全屏 reflow）。
"""

from __future__ import annotations

import pytest

from broca_tui.core.models import TurnSummary
from broca_tui.widgets.message.turn_card_signature import turn_render_signature


def make_turn(**kwargs) -> TurnSummary:
    defaults = {
        "turn_id": "turn-1",
        "sequence_number": 1,
        "agent_id": "agent-main",
        "agent_name": "Broca",
        "user_message": "帮我看下渲染",
        "status": "completed",
        "is_active": False,
        "total_steps": 3,
        "started_at": 1_700_000_000_000.0,
        "total_duration": 12.0,
        "tool_call_stats": [{"tool_name": "read_file", "count": 2}],
        "current_todo_list": [{"name": "读代码", "status": "completed"}],
        "changed_files": {
            "total_added": 1,
            "total_deleted": 0,
            "total_modified": 0,
            "files_added": ["new_module.py"],
            "files_deleted": [],
            "files_modified": [],
        },
        "final_response": "done",
        "last_message_id": "msg-1",
    }
    defaults.update(kwargs)
    return TurnSummary(**defaults)


# ---------------------------------------------------------------------------
# 1. 指纹本身：只包含「会影响显示」的东西
# ---------------------------------------------------------------------------


def test_signature_is_stable_for_unchanged_turn():
    turn = make_turn()
    first = turn_render_signature(turn, now=1_700_000_012.0)
    assert first == turn_render_signature(turn, now=1_700_000_012.0)


@pytest.mark.parametrize(
    "mutate",
    [
        lambda t: setattr(t, "final_response", "done + 更多正文"),
        lambda t: setattr(t, "reasoning_content", "思考"),
        lambda t: setattr(t, "status", "error"),
        lambda t: setattr(t, "agent_name", "别的 Agent"),
        lambda t: setattr(t, "current_tool", "bash"),
        lambda t: setattr(t, "total_steps", 9),
        lambda t: t.tool_call_stats[0].__setitem__("count", 5),
        lambda t: t.current_todo_list.append({"name": "跑测试", "status": "pending"}),
        lambda t: t.user_messages.append("第二条注入"),
        # 附件 chips 也画在卡上：漏进指纹会让「只发附件」的卡片永远停在旧内容
        lambda t: t.user_files.append(
            {"name": "shot.png", "size": 1234, "type": "image/png"}
        ),
        lambda t: setattr(t, "total_duration", 30.0),
        lambda t: setattr(t, "last_message_id", "msg-2"),
    ],
)
def test_signature_changes_when_displayed_field_changes(mutate):
    """任何一个「画在卡上」的字段变了，指纹都必须跟着变（否则卡片会僵住）。"""
    turn = make_turn()
    before = turn_render_signature(turn, now=1_700_000_012.0)
    mutate(turn)
    assert turn_render_signature(turn, now=1_700_000_012.0) != before


def test_signature_includes_agent_name_map_and_undo_state():
    turn = make_turn()
    base = turn_render_signature(turn, undo_enabled=True)
    assert turn_render_signature(turn, undo_enabled=False) != base
    assert turn_render_signature(turn, agent_name_map={"agent-main": "改名"}) != base
    assert turn_render_signature(turn, consecutive_agent=True) != base


def test_signature_ticks_duration_once_per_second():
    """进行中的卡片靠「秒桶」走字：同秒内不变，跨秒必变（否则耗时永远停在 12s）。"""
    turn = make_turn(status="active", is_active=True)
    t0 = 1_700_000_012.1
    assert turn_render_signature(turn, now=t0) == turn_render_signature(turn, now=t0 + 0.3)
    assert turn_render_signature(turn, now=t0) != turn_render_signature(turn, now=t0 + 0.9)


