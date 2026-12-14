"""左右侧栏与 Web 对齐（计划 Task 2.2 / G1 · F3 · G4 · F1 · F9）。

四条独立判据：

1. 左栏卡片字段齐备（名称 / **角色** / 状态 / 描述 / 4 个统计），主 Agent 置顶；
2. 过滤语义「空集合即全部可见」在**端到端**生效（store 级早有 3 条用例，
   但侧栏 → 消息区这条接线没有任何守门用例）；
3. 右栏顺序契约 Session Info → Runner Status → 扩展 ``right`` 槽（F3）；
4. chat 页不再渲染内建统计、也不再产生 ``/stats`` 请求（G4 / F1）。

第 5 条 AC（Tool Call Errors 危险色高亮未丢失）在 ``tests/test_stat_highlight.py``：
高亮语义已从内建统计迁到 ``widgets/common/stat_row.py`` 原语。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from textual.app import ComposeResult
from textual.widgets import Label

from broca_tui.core.models import TurnSummary
from broca_tui.screens.chat import ChatScreen
from broca_tui.stores.agent_store import AgentStore
from broca_tui.widgets.layout.agent_card import AgentCard
from broca_tui.widgets.layout.agent_sidebar import AgentSidebar
from broca_tui.widgets.layout.info_sidebar import InfoSidebar
from tests._themed_app import ThemedApp

CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")

AGENT = {
    "agent_id": "agent-main",
    "name": "Broca",
    "role": "main",
    "agent_status": "running",
    "description": "主 Agent，负责编排与最终回复。",
    "total_llm_calls": 12,
    "last_context_length": 3456,
    "total_input_tokens": 7890,
    "total_output_tokens": 4321,
}


class AgentCardApp(ThemedApp):
    CSS_PATH = CSS_PATH

    def __init__(self, agent: dict):
        super().__init__()
        self._agent = agent

    def compose(self) -> ComposeResult:
        yield AgentCard(self._agent)


class SidebarApp(ThemedApp):
    CSS_PATH = CSS_PATH

    def __init__(self, store: AgentStore | None = None):
        super().__init__()
        self._store = store or AgentStore()

    def compose(self) -> ComposeResult:
        yield AgentSidebar(store=self._store, id="agent-sidebar")


class InfoSidebarApp(ThemedApp):
    CSS_PATH = CSS_PATH

    def compose(self) -> ComposeResult:
        yield InfoSidebar(session_id="sess-alpha", id="info-sidebar")


class ChatApp(ThemedApp):
    CSS_PATH = CSS_PATH

    def compose(self) -> ComposeResult:
        return iter(())

    def on_mount(self) -> None:
        self.push_screen(ChatScreen(session_id="sess-alpha"))


async def _settle(pilot, times: int = 4) -> None:
    for _ in range(times):
        await pilot.pause()


def _text(widget) -> str:
    rendered = widget.render()
    plain = getattr(rendered, "plain", None)
    return plain if isinstance(plain, str) else str(rendered)


def _turns_for(agent_id: str, count: int, offset: int = 0) -> list[TurnSummary]:
    return [
        TurnSummary(
            turn_id=f"{agent_id}-turn-{i}",
            sequence_number=offset + i,
            agent_id=agent_id,
            agent_name=agent_id,
            user_message=f"{agent_id} 问题 {i}",
            final_response=f"{agent_id} 回答 {i}",
            status="completed",
            is_active=False,
            started_at=1_700_000_000_000 + (offset + i) * 1000,
            total_duration=1.0,
        )
        for i in range(1, count + 1)
    ]


# ---------------------------------------------------------------------------
# AC1：卡片字段齐备 + 主 Agent 置顶
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_agent_card_shows_all_fields():
    """名称、角色、状态、描述、4 个统计同屏；角色不再是缺失字段。"""
    app = AgentCardApp(AGENT)
    async with app.run_test(size=(40, 30)) as pilot:
        await _settle(pilot)
        card = app.query_one(AgentCard)

        assert _text(card.query_one(".agent-name")) == "Broca"
        assert _text(card.query_one(".agent-role")) == "main"
        assert "运行中" in _text(card.query_one(".agent-status"))
        assert "主 Agent" in _text(card.query_one(".agent-description"))

        for stat_id, expected in (
            ("#stat-calls-agent-main", "12"),
            ("#stat-ctx-agent-main", "3456"),
            ("#stat-input-agent-main", "7890"),
            ("#stat-output-agent-main", "4321"),
        ):
            assert _text(card.query_one(stat_id)) == expected, stat_id


@pytest.mark.asyncio
async def test_agent_card_role_falls_back_when_missing():
    """没有 role 的 Agent 显示「未指定」，而不是空白（对齐 Web）。"""
    agent = {**AGENT, "role": None}
    app = AgentCardApp(agent)
    async with app.run_test(size=(40, 30)) as pilot:
        await _settle(pilot)
        assert _text(app.query_one(".agent-role")) == "未指定"


@pytest.mark.asyncio
async def test_main_agent_is_listed_first(offline_backend):
    """主 Agent 排在最前（FakeBackend 的 agents 顺序是 main, sub）。"""
    store = AgentStore()
    app = SidebarApp(store)
    async with app.run_test(size=(40, 30)) as pilot:
        await _settle(pilot)
        sidebar = app.query_one("#agent-sidebar", AgentSidebar)
        await sidebar.load_agents("sess-alpha")
        await _settle(pilot)

        names = [_text(card.query_one(".agent-name")) for card in sidebar.query(AgentCard)]
        assert names[0] == "Broca"


# ---------------------------------------------------------------------------
# AC2：过滤语义（端到端）
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_unchecking_agent_filters_message_list(offline_backend):
    """取消勾选某 Agent → 消息区只剩其他 Agent 的轮次；全部取消 → 全部可见。"""
    app = ChatApp()
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot)
        screen = app.screen
        assert isinstance(screen, ChatScreen)

        screen._chat_store.turn_summaries = _turns_for("agent-main", 2) + _turns_for(
            "agent-sub", 0
        )
        screen._chat_store.turn_summaries += _turns_for("agent-sub", 1, offset=10)
        screen._on_chat_change()
        await _settle(pilot)

        area = screen.query_one("#turn-area")
        assert len(list(area.children)) == 3

        # 只留 agent-sub
        screen._agent_store.set_visible_agent_ids(["agent-sub"])
        await _settle(pilot)
        area = screen.query_one("#turn-area")
        assert len(list(area.children)) == 1, "取消勾选后消息区没有只剩该 Agent 的轮次"

        # 全部取消勾选 → 空集合即全部可见
        screen._agent_store.set_visible_agent_ids([])
        await _settle(pilot)
        area = screen.query_one("#turn-area")
        assert len(list(area.children)) == 3, "空集合应等价于全部可见"


# ---------------------------------------------------------------------------
# AC3：右栏顺序契约
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_right_sidebar_section_order(offline_backend):
    """Session Info → Runner Status → 扩展 right 槽；刷新仍会重新拉状态。"""
    app = InfoSidebarApp()
    async with app.run_test(size=(40, 40)) as pilot:
        await _settle(pilot)
        sidebar = app.query_one("#info-sidebar", InfoSidebar)
        content = sidebar.query_one("#info-sidebar-content")

        titles = [
            _text(label)
            for label in content.query(".section-title")
        ]
        assert titles[:2] == ["Session Info", "Runner Status"], titles
        assert "Message Statistics" not in titles

        children = list(content.children)
        right_slot = sidebar.query_one("#right-slot")
        assert right_slot.parent is content
        assert children.index(right_slot) == len(children) - 1, (
            "扩展 right 槽必须是右栏最后一个分区（在 Runner Status 与刷新按钮之后）"
        )

        # 刷新按钮属于 Runner Status 分区，且位于 right 槽之前
        refresh = sidebar.query_one("#btn-refresh-runner")
        refresh_section = refresh.parent.parent  # section-title-bar → info-section
        assert children.index(refresh_section) < children.index(right_slot)

        # 点刷新会重新拉一次 runner 状态
        before = sum(1 for path in offline_backend.paths() if path.endswith("/runner/status"))
        await pilot.click("#btn-refresh-runner")
        await _settle(pilot, 6)
        after = sum(1 for path in offline_backend.paths() if path.endswith("/runner/status"))
        assert after > before


# ---------------------------------------------------------------------------
# AC4：不再渲染内建统计、不再请求 /stats
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_no_builtin_stats_and_no_stats_request(offline_backend):
    """chat 页没有内建统计块，停留期间也不产生 /stats 请求。"""
    app = ChatApp()
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, 6)
        screen = app.screen
        assert isinstance(screen, ChatScreen)

        # 轮询确实跑过（否则「没有 /stats 请求」是假绿）
        assert offline_backend.called("/runner/status")

        for selector in ("#stat-user", "#stat-agent", "#stat-tool-calls", "#stat-errors"):
            assert not screen.query(selector), f"{selector} 仍然存在于 chat 页"

        assert not offline_backend.called("/stats"), (
            "chat 页仍在请求 /stats —— 内建统计没有真正删除（G4 / F1）"
        )


@pytest.mark.asyncio
async def test_info_sidebar_never_requests_stats(offline_backend):
    """右栏单独挂载时也不请求 /stats。"""
    app = InfoSidebarApp()
    async with app.run_test(size=(40, 40)) as pilot:
        sidebar = app.query_one("#info-sidebar", InfoSidebar)
        sidebar.set_session("sess-alpha", workspace="/tmp/ws-alpha")
        await _settle(pilot, 6)

        assert offline_backend.called("/runner/status")
        assert not offline_backend.called("/stats")
        # Session Info 的计数仍然在（只是统计分区没了）
        assert sidebar.query_one("#info-jobs", Label) is not None
        assert sidebar.query_one("#info-tasks", Label) is not None
