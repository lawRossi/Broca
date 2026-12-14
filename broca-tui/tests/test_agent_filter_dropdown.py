"""Agent 可见性过滤：下拉菜单（对齐 Web 的 🎛️ dropdown）。

旧实现是居中模态弹窗（☰ → ``VisibilityFilterDialog``）：点一下盖住整屏、选完还要
再点「确定」。Web 版是侧栏标题右侧 🎛️ 按钮 + 浮层勾选菜单（首行「全部」+ 每个
Agent 一行），勾选**即时生效**，点菜单外 / ``Esc`` 收起。

本文件守住这次改造的四条判据：

1. 触发按钮图标与 Web 一致（``🎛️``，不再是 ``☰``）；
2. 点按钮弹出的是**浮层**：不压模态屏、不挤动 agent 列表，位置在标题栏下方且右边缘
   与按钮对齐（Web 的 ``right: 0``）；
3. 每行勾选即时生效（没有「确定 / 取消」）且菜单保持打开，消息区跟着过滤；
4. ``Esc`` / 点别处收起，``Esc`` 收起后焦点回到触发按钮。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from rich.cells import cell_len
from textual.app import ComposeResult
from textual.widgets import Button

from broca_tui.core.models import TurnSummary
from broca_tui.screens.chat import ChatScreen
from broca_tui.stores.agent_store import AgentStore
from broca_tui.widgets.layout.agent_filter_menu import (
    ALL_OPTION_ID,
    MAX_WIDTH,
    AgentFilterMenu,
)
from broca_tui.widgets.layout.agent_sidebar import AgentSidebar
from tests._themed_app import ThemedApp

CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")

TRIGGER_ID = "#btn-filter-agents"


class SidebarApp(ThemedApp):
    """只挂左栏的最小宿主（继承 ThemedApp：app.tcss 的 ``$broca-*`` 才不会炸）。"""

    CSS_PATH = CSS_PATH

    def __init__(self) -> None:
        super().__init__()
        self.store = AgentStore()

    def compose(self) -> ComposeResult:
        yield AgentSidebar(store=self.store, id="agent-sidebar", classes="sidebar")


class ChatApp(ThemedApp):
    """真聊天页（端到端判据：下拉勾选 → 消息区只剩该 Agent 的轮次）。"""

    CSS_PATH = CSS_PATH

    def compose(self) -> ComposeResult:
        return iter(())

    def on_mount(self) -> None:
        self.push_screen(ChatScreen(session_id="sess-alpha"))


async def _settle(pilot, times: int = 4) -> None:
    for _ in range(times):
        await pilot.pause()


def _prompts(menu: AgentFilterMenu) -> list[str]:
    return [str(option.prompt) for option in menu.options]


def _option_row_y(menu: AgentFilterMenu, index: int) -> int:
    """第 ``index`` 行在屏幕上的 y（OptionList 上边框占 1 行）。"""
    return menu.region.y + 1 + index


def _turns_for(agent_id: str, count: int) -> list[TurnSummary]:
    return [
        TurnSummary(
            turn_id=f"{agent_id}-turn-{i}",
            sequence_number=i,
            agent_id=agent_id,
            agent_name=agent_id,
            user_message=f"{agent_id} 问题 {i}",
            final_response=f"{agent_id} 回答 {i}",
            status="completed",
            is_active=False,
            started_at=1_700_000_000_000 + i * 1000,
            total_duration=1.0,
        )
        for i in range(1, count + 1)
    ]


async def _open_menu(pilot, sidebar: AgentSidebar) -> AgentFilterMenu:
    """点 🎛️ 打开下拉，返回菜单控件（点击必须真的落在按钮上，不要吞返回值）。"""
    assert await pilot.click(TRIGGER_ID), "点击没落在触发按钮上（布局还没算完？）"
    await _settle(pilot)
    return sidebar.query_one("#agent-filter-menu", AgentFilterMenu)


# ---------------------------------------------------------------------------
# AC1：触发按钮图标对齐 Web
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_trigger_icon_matches_web(offline_backend):
    """🎛️ 与 Web 的 ``agent-filter-trigger`` 同图标（旧版是 ☰，容易被读成菜单）。"""
    app = SidebarApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        sidebar = app.query_one("#agent-sidebar", AgentSidebar)
        await sidebar.load_agents("sess-alpha")
        await _settle(pilot)

        label = sidebar.query_one(TRIGGER_ID, Button).label.plain
        assert label == "🎛️", f"过滤触发按钮图标应与 Web 一致（🎛️），实际 {label!r}"


# ---------------------------------------------------------------------------
# AC2：浮层（不压屏、不挤列表、位置在按钮下方）
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_click_opens_floating_dropdown_without_modal(offline_backend):
    """点按钮 → 弹的是浮层：屏幕栈不变（没有模态弹窗），agent 列表位置不动。"""
    app = SidebarApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        sidebar = app.query_one("#agent-sidebar", AgentSidebar)
        await sidebar.load_agents("sess-alpha")
        await _settle(pilot)

        list_before = sidebar.query_one("#agent-list").region
        stack_before = len(app.screen_stack)

        menu = await _open_menu(pilot, sidebar)

        assert menu.display is True, "点 🎛️ 后下拉菜单应当展开"
        assert len(app.screen_stack) == stack_before, "不应再压一个模态屏（旧版弹窗行为）"
        assert sidebar.query_one("#agent-list").region == list_before, (
            "浮层不应挤动 agent 列表（旧版弹窗会整屏盖住）"
        )


@pytest.mark.asyncio
async def test_dropdown_is_anchored_under_trigger_button(offline_backend):
    """菜单紧贴标题栏下方，且右边缘与触发按钮右边缘对齐（Web 的 ``right: 0``）。"""
    app = SidebarApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        sidebar = app.query_one("#agent-sidebar", AgentSidebar)
        await sidebar.load_agents("sess-alpha")
        await _settle(pilot)

        menu = await _open_menu(pilot, sidebar)
        button = sidebar.query_one(TRIGGER_ID, Button)
        title_bar = sidebar.query_one(".sidebar-title-bar")

        assert menu.region.y == title_bar.region.bottom, (
            f"菜单应贴着标题栏下方展开，menu.y={menu.region.y} "
            f"title.bottom={title_bar.region.bottom}"
        )
        assert menu.region.right == button.region.right, (
            f"菜单右边缘应对齐触发按钮，menu.right={menu.region.right} "
            f"button.right={button.region.right}"
        )
        # 浮层必须盖在列表上方（可见且高度足够放下全部行）
        assert menu.region.height == len(menu.options) + 2


async def _open_menu_with_agents(pilot, app: SidebarApp, agents: list[dict]):
    """装好指定 Agent 列表后点 🎛️ 展开菜单（Agent 直接塞 store，不经过假后端）。"""
    sidebar = app.query_one("#agent-sidebar", AgentSidebar)
    await sidebar.load_agents("sess-alpha")
    app.store.agents = agents
    await _settle(pilot)
    return await _open_menu(pilot, sidebar)


@pytest.mark.asyncio
async def test_longest_agent_name_is_not_wrapped(offline_backend):
    """最长名字那一行必须仍是单行（勾选圈和名字同行，菜单底部不能凭空多一行）。

    回归：``_menu_width()`` 旧实现按 ``widest + 4`` 算总宽，只减掉了边框 2 和菜单
    自身 ``padding: 0 1`` 的 2，漏了每行 ``option-list--option`` 的 ``padding: 0 1``。
    于是 ``○ session-memory-agent``（22 cell）只拿到 20 cell 的可用行宽，被折成两行：
    截图里「○」独占一行、名字掉到下一行，菜单高度也比行数多 1。
    """
    app = SidebarApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        menu = await _open_menu_with_agents(
            pilot,
            app,
            [
                {"agent_id": "agent-main", "name": "Broca"},
                {"agent_id": "agent-sub", "name": "explorer"},
                {"agent_id": "agent-memory", "name": "session-memory-agent"},
            ],
        )

        # 「高度 = 行数 + 上下边框」等价于「每个 Agent 只占一行」
        assert menu.region.height == menu.option_count + 2, (
            f"最长名字被折行了：height={menu.region.height} options={menu.option_count}"
        )
        longest = "○ session-memory-agent"
        assert menu.region.width > cell_len(longest), (
            f"菜单宽 {menu.region.width} 放不下最长一行（{cell_len(longest)} cell + 边框/内边距）"
        )


@pytest.mark.asyncio
async def test_overlong_agent_name_is_truncated_instead_of_wrapped(offline_backend):
    """名字长到超过 ``MAX_WIDTH`` 时截断而不是折行（兜底，保证行高恒为 1）。"""
    app = SidebarApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        menu = await _open_menu_with_agents(
            pilot,
            app,
            [
                {"agent_id": "agent-main", "name": "Broca"},
                {"agent_id": "agent-long", "name": "a" * 60},
            ],
        )

        assert menu.region.width == MAX_WIDTH, "超长名字应顶到宽度上限"
        assert menu.region.height == menu.option_count + 2, (
            f"超长名字被折行了：height={menu.region.height} options={menu.option_count}"
        )


# ---------------------------------------------------------------------------
# AC3：勾选即时生效（无「确定 / 取消」），菜单保持打开
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_menu_lists_all_row_plus_each_agent_main_first(offline_backend):
    """首行「全部」+ 每个 Agent 一行，主 Agent 置顶（同 Web 的 ``sortedAgents``）。"""
    app = SidebarApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        sidebar = app.query_one("#agent-sidebar", AgentSidebar)
        await sidebar.load_agents("sess-alpha")
        await _settle(pilot)

        menu = await _open_menu(pilot, sidebar)

        assert menu.options[0].id == ALL_OPTION_ID
        assert _prompts(menu) == ["● 全部", "● Broca", "● explorer"], (
            f"默认全部可见时每行都应打勾，实际 {_prompts(menu)}"
        )


@pytest.mark.asyncio
async def test_unchecking_agent_applies_immediately_and_keeps_menu_open(offline_backend):
    """点某一行 → store 立刻更新、菜单不关（旧版要点「确定」才生效）。"""
    app = SidebarApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        sidebar = app.query_one("#agent-sidebar", AgentSidebar)
        await sidebar.load_agents("sess-alpha")
        await _settle(pilot)

        menu = await _open_menu(pilot, sidebar)
        # 鼠标点第 1 行 Agent（agent-main）——Web 里就是点 checkbox
        assert await pilot.click(offset=(menu.region.x + 3, _option_row_y(menu, 1))), (
            "点击没落在菜单行上"
        )
        await _settle(pilot)

        assert app.store.visible_agent_ids == ["agent-sub"]
        assert menu.display is True, "勾选后面板应保持展开（同 Web，可连续勾选）"
        assert _prompts(menu) == ["○ 全部", "○ Broca", "● explorer"]


@pytest.mark.asyncio
async def test_toggle_all_switches_between_none_and_all(offline_backend):
    """「全部」行：全部可见 ↔ 不过滤（空集合，同 Web 的 ``toggleAll``）。"""
    app = SidebarApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        sidebar = app.query_one("#agent-sidebar", AgentSidebar)
        await sidebar.load_agents("sess-alpha")
        await _settle(pilot)

        menu = await _open_menu(pilot, sidebar)

        assert await pilot.click(offset=(menu.region.x + 3, _option_row_y(menu, 0)))
        await _settle(pilot)
        assert app.store.visible_agent_ids == [], "取消「全部」= 空集合（不过滤）"
        # 空集合在 Web 语义里仍是「全部可见」，勾选状态随之保持一致
        assert _prompts(menu) == ["● 全部", "● Broca", "● explorer"]

        assert await pilot.click(offset=(menu.region.x + 3, _option_row_y(menu, 1)))
        await _settle(pilot)
        assert app.store.visible_agent_ids == ["agent-sub"]
        assert _prompts(menu)[0] == "○ 全部"

        assert await pilot.click(offset=(menu.region.x + 3, _option_row_y(menu, 0)))
        await _settle(pilot)
        assert app.store.visible_agent_ids == ["agent-main", "agent-sub"]
        assert _prompts(menu) == ["● 全部", "● Broca", "● explorer"]


# ---------------------------------------------------------------------------
# AC4：收起（Esc / 点别处 / 再点按钮）
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_escape_closes_menu_and_returns_focus_to_trigger(offline_backend):
    """Esc 收起并把焦点还给触发按钮（否则键盘焦点会留在隐藏控件上）。"""
    app = SidebarApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        sidebar = app.query_one("#agent-sidebar", AgentSidebar)
        await sidebar.load_agents("sess-alpha")
        await _settle(pilot)

        menu = await _open_menu(pilot, sidebar)
        assert app.focused is menu

        await pilot.press("escape")
        await _settle(pilot)

        assert menu.display is False
        assert app.focused is sidebar.query_one(TRIGGER_ID, Button)


@pytest.mark.asyncio
async def test_click_outside_closes_menu(offline_backend):
    """点菜单外面（这里点聊天输入框）收起，等价于 Web 的「点外部关闭」。"""
    app = ChatApp()
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot)
        screen = app.screen
        sidebar = screen.query_one("#agent-sidebar", AgentSidebar)
        await sidebar.load_agents("sess-alpha")
        await _settle(pilot)

        menu = await _open_menu(pilot, sidebar)
        field = screen.query_one("#chat-input-field")
        assert field.region.x > menu.region.right, "落点必须在菜单外面，否则测的是误触"

        assert await pilot.click("#chat-input-field"), "点击没落在输入框上（布局还没算完？）"
        await _settle(pilot)

        assert menu.display is False


@pytest.mark.asyncio
async def test_clicking_trigger_again_closes_menu(offline_backend):
    """再点一次 🎛️ 收起（toggle 语义，同 Web 的 ``showFilter = !showFilter``）。"""
    app = SidebarApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        sidebar = app.query_one("#agent-sidebar", AgentSidebar)
        await sidebar.load_agents("sess-alpha")
        await _settle(pilot)

        menu = await _open_menu(pilot, sidebar)
        assert await pilot.click(TRIGGER_ID)
        await _settle(pilot)

        assert menu.display is False
        assert app.store.visible_agent_ids == ["agent-main", "agent-sub"], (
            "开合菜单不应改变可见性"
        )


@pytest.mark.asyncio
async def test_hiding_sidebar_closes_menu(offline_backend):
    """侧栏被隐藏（``Ctrl+L`` / 窄屏断点）时收起下拉，别把键盘焦点留在看不见的浮层上。"""
    app = SidebarApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        sidebar = app.query_one("#agent-sidebar", AgentSidebar)
        await sidebar.load_agents("sess-alpha")
        await _settle(pilot)

        menu = await _open_menu(pilot, sidebar)
        assert menu.display is True

        sidebar.display = False
        await _settle(pilot)

        assert menu.display is False


@pytest.mark.asyncio
async def test_no_agents_keeps_menu_closed(offline_backend):
    """没有 Agent 时按钮不弹空菜单（Web 用 ``v-if="agents.length"`` 同样的守门）。"""
    app = SidebarApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        sidebar = app.query_one("#agent-sidebar", AgentSidebar)
        menu = sidebar.query_one("#agent-filter-menu", AgentFilterMenu)
        assert app.store.agents == []

        assert await pilot.click(TRIGGER_ID)
        await _settle(pilot)

        assert menu.display is False


# ---------------------------------------------------------------------------
# 端到端：下拉勾选 → 消息区过滤（侧栏 → 消息区这条接线）
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_dropdown_toggle_filters_turn_area(offline_backend):
    """下拉里取消勾选 agent-main → 消息区只剩 explorer 的轮次。"""
    app = ChatApp()
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot)
        screen = app.screen
        assert isinstance(screen, ChatScreen)

        screen._chat_store.turn_summaries = _turns_for("agent-main", 2) + _turns_for(
            "agent-sub", 1
        )
        screen._on_chat_change()
        await _settle(pilot)
        assert len(list(screen.query_one("#turn-area").children)) == 3

        sidebar = screen.query_one("#agent-sidebar", AgentSidebar)
        await sidebar.load_agents("sess-alpha")
        await _settle(pilot)

        menu = await _open_menu(pilot, sidebar)
        assert await pilot.click(offset=(menu.region.x + 3, _option_row_y(menu, 1)))
        await _settle(pilot)

        area = screen.query_one("#turn-area")
        assert len(list(area.children)) == 1, (
            "取消勾选 agent-main 后消息区应只剩 agent-sub 的轮次"
        )
