"""简洁模式卡片「任务列表 / 工具调用」必须按卡片宽度折行的回归。

回归过的真实问题：``.turn-todo-item`` 与 ``.turn-tool-stats`` 是 ``Label``，而
``Label`` 默认 ``width: auto`` —— 宽度取**单行内禀宽度**，不受容器约束。于是：

* 任务名是一整句中文/英文时，``#todo-item-*`` 自己撑到 129 列（卡片里只有 68 列），
  ``.message-scroll`` 的 ``overflow-x: hidden`` 直接把它裁掉，用户看到的是被切一半的任务；
* 工具调用统计（``read_file (8次), bash (3次), ...``）同理，工具越多尾巴丢得越多。

两者都是「不换行 + 横向溢出 = 显示不全」。修法是把宽度交回容器（``width: 1fr``），
让 Textual 默认的 ``text-wrap: wrap`` 真的生效。本文件钉住这条口径：

1. 长任务名 / 多工具统计在窄屏（80 列）下折行，且**不越出卡片右边界**；
2. 折行后高度真的变大（不是裁掉多出来的行）；
3. 短内容保持单行（不是无条件折行把卡片撑高）；
4. 宽屏（140 列）下同样不溢出。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from rich.cells import cell_len
from textual.containers import Vertical
from textual.widgets import Label

from broca_tui.core.models import TurnSummary
from broca_tui.widgets.message.turn_card import TurnCard
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio
CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")

#: 一整句任务名（远超 80 列卡片的内容宽度）。
LONG_TODO = "读代码 " + "read the whole repository and understand every single module " * 2
#: 一堆工具统计（远超 80 列卡片的内容宽度）。
MANY_TOOLS = [
    {"tool_name": "todo_management", "count": 12},
    {"tool_name": "read_file", "count": 8},
    {"tool_name": "edit_file", "count": 5},
    {"tool_name": "grep", "count": 4},
    {"tool_name": "bash", "count": 3},
    {"tool_name": "web_search", "count": 2},
    {"tool_name": "communicate", "count": 2},
    {"tool_name": "agent_pause", "count": 1},
    {"tool_name": "write_file", "count": 1},
    {"tool_name": "glob", "count": 1},
]


def make_turn(**kwargs) -> TurnSummary:
    defaults = {
        "turn_id": "turn-1",
        "sequence_number": 1,
        "agent_id": "agent-main",
        "agent_name": "Broca",
        "user_message": "hi",
        "status": "completed",
        "total_steps": 3,
        "tool_call_stats": [{"tool_name": "bash", "count": 1}],
        "current_todo_list": [{"name": "写修复", "status": "in_progress"}],
        "final_response": "done",
        "is_active": False,
        "started_at": 0.0,
        "last_message_id": "msg-1",
    }
    defaults.update(kwargs)
    return TurnSummary(**defaults)


class _CardHost(ThemedApp):
    CSS_PATH = CSS_PATH

    def __init__(self, turn: TurnSummary, **kwargs) -> None:
        super().__init__(**kwargs)
        self._turn = turn

    def compose(self):
        yield Vertical(TurnCard(self._turn), id="wrap")


def _plain(widget) -> str:
    """取 ``Label`` 的纯文本（Textual 8 的 ``render()`` 返回 rich ``Content``）。"""
    rendered = widget.render()
    plain = getattr(rendered, "plain", None)
    return plain if isinstance(plain, str) else str(rendered)


def _assert_wraps_not_clipped(label: Label, card: TurnCard, what: str) -> None:
    """正文不许横向溢出，且**溢出的部分必须变成额外的行**（不是被裁掉）。

    判据：``ceil(文本单元格宽度 / 标签可用宽度)`` 是「不丢字」所需的最少行数。
    ``width: auto`` 的老写法下标签宽度 = 单行内禀宽度、行数恒为 1，
    只有真文本超过一行时这条断言才会红 —— 正好是用户看到的「显示不全」。
    """
    assert label.region.width > 0, f"{what} 被压成 0 宽"
    assert label.region.right <= card.region.right, (
        f"{what} 越出卡片右边界：label.right={label.region.right} > "
        f"card.right={card.region.right}（横向溢出会被裁掉）"
    )
    needed_lines = -(-cell_len(_plain(label)) // max(label.size.width, 1))
    assert label.size.height >= needed_lines, (
        f"{what} 只占 {label.size.height} 行，至少需要 {needed_lines} 行"
        f"（文本 {cell_len(_plain(label))} 列 / 标签 {label.size.width} 列）"
    )


@pytest.mark.parametrize("columns", [80, 100, 140])
async def test_long_todo_item_wraps_inside_card(columns: int):
    """长任务名按卡片宽度折行：不溢出、且真的多占了几行。"""
    turn = make_turn(current_todo_list=[{"name": LONG_TODO, "status": "in_progress"}])
    app = _CardHost(turn)
    async with app.run_test(size=(columns, 40)) as pilot:
        await pilot.pause()
        await pilot.pause()
        card = app.query_one(TurnCard)
        item = card.query_one("#todo-item-0", Label)

        _assert_wraps_not_clipped(item, card, "任务项")
        assert item.size.height >= 2, (
            f"{columns} 列下长任务名没有折行（height={item.size.height}，"
            f"width={item.size.width}）"
        )


@pytest.mark.parametrize("columns", [80, 100, 140])
async def test_many_tool_stats_wrap_inside_card(columns: int):
    """工具调用统计同样折行，不许横向溢出。"""
    turn = make_turn(tool_call_stats=MANY_TOOLS)
    app = _CardHost(turn)
    async with app.run_test(size=(columns, 40)) as pilot:
        await pilot.pause()
        await pilot.pause()
        card = app.query_one(TurnCard)
        stats = card.query_one("#tool-stats-text", Label)

        _assert_wraps_not_clipped(stats, card, "工具调用统计")
        assert stats.size.height >= 2, (
            f"{columns} 列下工具统计没有折行（height={stats.size.height}，"
            f"width={stats.size.width}）"
        )


async def test_short_todo_and_single_tool_stay_single_line():
    """短内容不许被无条件撑高（``1fr`` 只负责「不溢出」，不该多出行）。"""
    turn = make_turn(
        current_todo_list=[{"name": "写修复", "status": "in_progress"}],
        tool_call_stats=[{"tool_name": "bash", "count": 1}],
    )
    app = _CardHost(turn)
    async with app.run_test(size=(100, 40)) as pilot:
        await pilot.pause()
        await pilot.pause()
        card = app.query_one(TurnCard)
        assert card.query_one("#todo-item-0", Label).size.height == 1
        assert card.query_one("#tool-stats-text", Label).size.height == 1
