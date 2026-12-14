"""简洁模式卡片「任务列表 / 变更文件」真的渲染出来的回归。

背景（本轮修复的 bug）：``TurnCard.compose()`` 为了不重建 DOM，把
``#todo-item-*`` / ``#cf-file-*`` / ``#changed-files-summary`` 全部**预先造空**，
内容只在 ``update_turn`` 里填。历史加载（``/turns`` → ``TurnCard(turn)``）与首帧渲染
根本不走 ``update_turn``，于是「📝 任务」「📁 变更文件」只剩标题、下面一片空白 ——
而这两块恰恰是简洁模式最主要的执行摘要信息。

覆盖：
1. 直接 compose 出的卡片（历史快照路径）就有任务项 / 变更文件统计 / 分组文件名；
2. 只有真实存在的条目可见，预创建的空 Label 全部隐藏（不留空行）；
3. 点统计行展开变更文件明细，箭头同步从 ▶ 变 ▲；
4. 超出预创建容量（50）的条目被截断而不是崩掉；
5. ``update_turn`` 之后内容跟着变（流式路径仍然有效）。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from textual.containers import Vertical
from textual.widgets import Label

from broca_tui.core.models import TurnSummary
from broca_tui.widgets.message.turn_card import TurnCard
from broca_tui.widgets.message.turn_card_sections import todo_icon
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio
CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")


def make_turn(**kwargs) -> TurnSummary:
    """带一段「有任务列表 + 有文件变更」的 turn（默认值即可触发两个分区）。"""
    defaults = {
        "turn_id": "turn-1",
        "sequence_number": 1,
        "agent_id": "agent-main",
        "agent_name": "Broca",
        "user_message": "帮我把 todo 和变更文件显示出来",
        "status": "completed",
        "total_steps": 3,
        "tool_call_stats": [{"tool_name": "todo_management", "count": 2}],
        "current_todo_list": [
            {"name": "读代码", "status": "completed"},
            {"name": "写修复", "status": "in_progress"},
            {"name": "跑测试", "status": "pending"},
        ],
        "changed_files": {
            "total_added": 1,
            "total_deleted": 0,
            "total_modified": 1,
            "files_added": ["new_module.py"],
            "files_deleted": [],
            "files_modified": ["old_module.py"],
        },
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


def _label_text(card: TurnCard, selector: str) -> str:
    return str(card.query_one(selector, Label).render())


async def _mount_card(turn: TurnSummary):
    app = _CardHost(turn)
    return app, app.run_test()


# ---------------------------------------------------------------------------
# 1. 历史快照路径：compose 完就有内容
# ---------------------------------------------------------------------------


async def test_todo_items_render_on_first_compose():
    """不经过 ``update_turn``，任务项也必须已经有文本（bug 的直接回归）。"""
    app = _CardHost(make_turn())
    async with app.run_test() as pilot:
        await pilot.pause()
        card = app.query_one(TurnCard)

        assert _label_text(card, "#todo-item-0") == "✅ 读代码"
        assert _label_text(card, "#todo-item-1") == "⏳ 写修复"
        assert _label_text(card, "#todo-item-2") == "⬜️ 跑测试"
        # 空槽位**根本不创建**（懒创建：每卡少 47 个 widget = 每帧少一次布局开销）
        assert not card.query("#todo-item-3")


async def test_todo_icon_mapping_matches_web():
    """状态 → 图标映射与 Web ``TurnCard.vue`` 一致。"""
    assert todo_icon("completed") == "✅"
    assert todo_icon("in_progress") == "⏳"
    assert todo_icon("pending") == "⬜️"
    assert todo_icon(None) == "⬜️"


async def test_changed_files_render_on_first_compose():
    """变更文件的统计行与分组文件名同样要在首帧就有内容。"""
    app = _CardHost(make_turn())
    async with app.run_test() as pilot:
        await pilot.pause()
        card = app.query_one(TurnCard)

        assert _label_text(card, "#changed-files-summary") == "+1 -0 ~1 ▶"
        assert _label_text(card, "#cf-file-0") == "new_module.py"  # 新增组
        assert _label_text(card, "#cf-file-100") == "old_module.py"  # 修改组
        assert not card.query("#cf-file-1"), "空槽位不创建（懒创建）"
        # 空分组（删除）的组标题必须隐藏
        assert card.query_one("#cf-head-deleted", Label).display is False


async def test_todo_section_hidden_without_todos():
    """没有任务 / 没有变更文件时不显示这两个分区（不留空标题）。"""
    turn = make_turn(
        current_todo_list=[],
        changed_files=None,
        tool_call_stats=[{"tool_name": "read_file", "count": 1}],
    )
    app = _CardHost(turn)
    async with app.run_test() as pilot:
        await pilot.pause()
        card = app.query_one(TurnCard)

        assert card.query_one("#todo-list").display is False
        assert card.query_one("#changed-files-row").display is False


# ---------------------------------------------------------------------------
# 2. 展开 / 折叠
# ---------------------------------------------------------------------------


async def test_toggle_changed_files_detail_updates_arrow():
    """点统计行 → 明细展开，且箭头从 ▶ 变 ▼（否则展开后仍显示折叠态）。

    箭头约定跟 TUI 其它折叠区块一致（▶ 收起 / ▼ 展开），Web 用的是 ▼/▲，
    这里刻意保留 TUI 内部统一的三角约定。
    """
    app = _CardHost(make_turn())
    async with app.run_test() as pilot:
        await pilot.pause()
        card = app.query_one(TurnCard)

        assert card.query_one("#changed-files-detail").display is False
        await pilot.click("#changed-files-summary")  # 点统计行 = 展开/折叠明细
        await pilot.pause()

        assert card.query_one("#changed-files-detail").display is True
        assert _label_text(card, "#changed-files-summary") == "+1 -0 ~1 ▼"


# ---------------------------------------------------------------------------
# 3. 容量边界与更新
# ---------------------------------------------------------------------------


async def test_more_than_capacity_items_are_truncated():
    """超过 50 条时截断（不抛异常，也不复用错行）。"""
    turn = make_turn(current_todo_list=[{"name": f"任务{i}", "status": "pending"} for i in range(80)])
    app = _CardHost(turn)
    async with app.run_test() as pilot:
        await pilot.pause()
        card = app.query_one(TurnCard)

        assert _label_text(card, "#todo-item-0") == "⬜️ 任务0"
        assert _label_text(card, "#todo-item-49") == "⬜️ 任务49"
        assert len(card.query(".turn-todo-item")) == 50


async def test_update_turn_refreshes_todo_and_changed_files():
    """流式路径仍有效：``update_turn`` 后内容跟着数据变。"""
    app = _CardHost(make_turn())
    async with app.run_test() as pilot:
        await pilot.pause()
        card = app.query_one(TurnCard)

        card.update_turn(
            make_turn(
                current_todo_list=[{"name": "只剩一条", "status": "completed"}],
                changed_files={
                    "total_added": 0,
                    "total_deleted": 2,
                    "total_modified": 0,
                    "files_added": [],
                    "files_deleted": ["gone1.py", "gone2.py"],
                    "files_modified": [],
                },
            )
        )
        await pilot.pause()

        assert _label_text(card, "#todo-item-0") == "✅ 只剩一条"
        assert card.query_one("#todo-item-1", Label).display is False
        assert _label_text(card, "#changed-files-summary") == "+0 -2 ~0 ▶"
        assert _label_text(card, "#cf-file-50") == "gone1.py"  # 删除组
        assert card.query_one("#cf-head-added", Label).display is False


async def test_card_keeps_its_widget_count_small():
    """每张卡的 widget 数量必须跟着内容走（性能红线，见 docs/tui-coding-standards.md）。

    历史包袱：``compose()`` 曾一次性预创建 50 个 ``#todo-item-*`` + 150 个
    ``#cf-file-*``，即**每张卡 250 个 widget**。而 Textual 一帧整屏 re-arrange 实测
    ~0.35µs/widget —— 200 张卡就是 50 000 widget、70ms/帧，简洁模式长会话因此完全
    跟不上流式更新。这里把「内容 3 条任务 + 2 个变更文件」的卡片钉在 60 个 widget
    以内（懒创建前是 250+）。
    """
    app = _CardHost(make_turn())
    async with app.run_test() as pilot:
        await pilot.pause()
        card = app.query_one(TurnCard)
        widgets = sum(1 for _ in card.walk_children())
        assert widgets <= 60, f"卡片带了 {widgets} 个 widget（预创建池回来了？）"
        # 上限仍然生效：条目再多也只会造到 50
        card.update_turn(
            make_turn(
                current_todo_list=[
                    {"name": f"任务{i}", "status": "pending"} for i in range(50)
                ]
            )
        )
        await pilot.pause()
        assert len(card.query(".turn-todo-item")) == 50
