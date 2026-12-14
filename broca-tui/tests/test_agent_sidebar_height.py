"""左栏高度分配：空的扩展槽 **不得** 抢走 Agent 列表的高度。

历史 bug（重构加 ``#left-slot`` 时引入）：左栏内层 ``Vertical`` 依次放
标题栏 / ``#agent-list`` / ``#left-slot``，而 Textual 的 ``Vertical`` 默认
``height: 1fr``。``.left-slot`` 当时没写 CSS，于是空槽和 Agent 列表**各拿一半**
侧栏高度 —— 4 个 Agent 的会话里列表只剩十几行，用户只看得到 1~2 张卡片，其余的
"消失"在滚动区外面，看起来就像"侧栏只加载了两个 Agent"。

本文件守住三件事：

1. 空槽高度必须是 0，``#agent-list`` 拿走标题栏以外的**全部**侧栏高度；
2. 侧栏该显示几张卡片由视口高度决定，且卡片不会因为"看不见"而被丢掉（可滚动到达）；
3. 槽位契约没被破坏：插件真的往 ``#left-slot`` 里挂内容时，槽位按内容撑开
   （``height: auto``），不是永远 0。
"""

from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path

import pytest
from textual.app import ComposeResult
from textual.containers import ScrollableContainer
from textual.widgets import Static

from broca_tui.stores.agent_store import AgentStore
from broca_tui.widgets.layout.agent_card import AgentCard
from broca_tui.widgets.layout.agent_sidebar import AgentSidebar
from tests._themed_app import ThemedApp

CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")

TITLE_BAR_HEIGHT = 3


def _agent(agent_id: str, name: str, role: str = "sub-agent") -> dict:
    return {
        "agent_id": agent_id,
        "session_id": "sess-alpha",
        "name": name,
        "role": role,
        "agent_status": "idle",
        # 与后端返回的真实字段一致：卡片上的 2x2 统计网格靠这几个数
        "total_llm_calls": 69,
        "total_input_tokens": 5_921_458,
        "total_output_tokens": 31_040,
        "last_context_length": 29_713,
    }


#: 真实会话的 4 个 Agent（主 Agent + explorer / assistant + 会话记忆管理器）。
FOUR_AGENTS = [
    _agent("a-explorer", "explorer"),
    _agent("a-main", "Broca", role="main-agent"),
    _agent("a-assistant", "assistant"),
    _agent("a-memory", "session-memory-agent", role="session_memory_manager"),
]


class SidebarApp(ThemedApp):
    """只挂左栏的最小宿主（继承 ThemedApp，app.tcss 的 ``$broca-*`` 才不会炸）。"""

    CSS_PATH = CSS_PATH

    def __init__(self, agents: list[dict] | None = None) -> None:
        super().__init__()
        self.store = AgentStore()
        if agents is not None:
            self.store.agents = [dict(a) for a in agents]
        self.store.current_agent_id = next(
            (a["agent_id"] for a in self.store.agents if a["role"] == "main-agent"),
            None,
        )

    def compose(self) -> ComposeResult:
        yield AgentSidebar(store=self.store, id="agent-sidebar", classes="sidebar")


async def _settle(pilot, times: int = 4) -> None:
    for _ in range(times):
        await pilot.pause()


@asynccontextmanager
async def _mounted_sidebar(size: tuple[int, int], agents: list[dict]):
    """启动宿主、渲染卡片，产出 ``(app, sidebar, pilot)``。"""
    app = SidebarApp(agents)
    async with app.run_test(size=size) as pilot:
        await _settle(pilot)
        sidebar = app.query_one("#agent-sidebar", AgentSidebar)
        sidebar._render_agents()
        await _settle(pilot)
        yield app, sidebar, pilot


def _fully_visible_count(sidebar: AgentSidebar) -> int:
    """完整落在 ``#agent-list`` 视口里的卡片数（被裁掉一半的不算）。"""
    list_region = sidebar.query_one("#agent-list").region

    def inside(card: AgentCard) -> bool:
        r = card.region
        return (
            r.y >= list_region.y
            and r.height > 0
            and r.y + r.height <= list_region.y + list_region.height
        )

    return sum(1 for card in sidebar.query(AgentCard) if inside(card))


# ---------------------------------------------------------------------------
# AC1：空槽不占高度，列表拿满剩余高度
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_empty_left_slot_has_zero_height():
    """``#left-slot`` 空着时高度必须是 0（Vertical 默认 1fr 会抢走一半侧栏）。"""
    async with _mounted_sidebar((120, 40), FOUR_AGENTS) as (_app, sidebar, _pilot):
        slot = sidebar.query_one("#left-slot")
        assert slot.region.height == 0, (
            "#left-slot 空着却占了高度：空扩展槽会把 #agent-list 挤成半高，"
            f"用户只能看到 1~2 张 Agent 卡片（实际高度 {slot.region.height}）"
        )


@pytest.mark.asyncio
async def test_agent_list_takes_all_height_below_title_bar():
    """``#agent-list`` 高度 = 侧栏高度 - 标题栏，中间不给其它容器留空。"""
    async with _mounted_sidebar((120, 40), FOUR_AGENTS) as (_app, sidebar, _pilot):
        sidebar_region = sidebar.query_one(".sidebar-title-bar").parent.region
        list_region = sidebar.query_one("#agent-list").region

        assert list_region.height == sidebar_region.height - TITLE_BAR_HEIGHT, (
            "Agent 列表没有拿满侧栏剩余高度："
            f"侧栏 {sidebar_region.height} 行、列表 {list_region.height} 行"
        )


@pytest.mark.asyncio
async def test_sidebar_shows_three_cards_at_typical_size():
    """120x55 的终端里应能完整看到 3 张卡片（半高 bug 下只有 1 张半）。"""
    async with _mounted_sidebar((120, 55), FOUR_AGENTS) as (_app, sidebar, _pilot):
        assert len(sidebar.query(AgentCard)) == len(FOUR_AGENTS), "4 个 Agent 都应生成卡片"
        assert _fully_visible_count(sidebar) >= 3, (
            f"120x55 只完整显示 {_fully_visible_count(sidebar)} 张卡片 —— "
            "侧栏高度被别的容器分走了"
        )


@pytest.mark.asyncio
async def test_hidden_cards_are_reachable_by_scrolling():
    """视口外的卡片不是"丢了"：滚动到底能看到最后一张。"""
    async with _mounted_sidebar((120, 40), FOUR_AGENTS) as (_app, sidebar, _pilot):
        container = sidebar.query_one("#agent-list", ScrollableContainer)
        container.scroll_end(animate=False, immediate=True)
        await _pilot.pause()

        last = sidebar.query(AgentCard)[-1]
        list_region = container.region
        assert last.region.y + last.region.height <= list_region.y + list_region.height, (
            "滚到底后最后一张卡片仍在视口外（虚拟高度算错？）"
        )


# ---------------------------------------------------------------------------
# AC3：槽位契约仍然有效（插件挂内容时按内容撑开）
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_left_slot_grows_when_content_is_mounted():
    """插件往 ``#left-slot`` 挂内容时，槽位按内容撑开且列表让位，不重叠。"""
    async with _mounted_sidebar((120, 55), FOUR_AGENTS) as (_app, sidebar, pilot):
        slot = sidebar.query_one("#left-slot")
        slot.mount(Static("插件卡片", classes="plugin-card"))
        await _settle(pilot)

        list_region = sidebar.query_one("#agent-list").region
        assert slot.region.height > 0, "挂了内容的 left 槽高度仍为 0（插件内容会被裁掉）"
        assert list_region.y + list_region.height <= slot.region.y, (
            "Agent 列表和 left 槽重叠了：列表没给插件让出空间"
        )
