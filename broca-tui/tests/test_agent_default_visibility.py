"""默认过滤框架内部 agent 的消息（对齐 Web 版首屏）。

Web 打开会话时**不是「全选」**：`packages/features/src/stores/agentSlice.ts` 的
``INTERNAL_ROLES``（session_memory_manager / persistent_memory_manager /
skill_evolution）默认不勾选，所以首屏只有主线对话。TUI 曾经默认全选，同一个会话在
Web 上干净、在 TUI 上却混进若干记忆提取轮次。

本文件守住四条判据：

1. 角色集合三处一致：TUI ``INTERNAL_AGENT_ROLES`` ↔ 后端 ``SUBAGENT_ROLES`` ↔
   Web ``INTERNAL_ROLES``。任何一处改动而另两处没跟上，这里先红；
2. 只按 ``role`` 判定，不按 ``name``：``explorer``（``role="sub-agent"``）必须默认可见，
   否则它的轮次会吃掉分页配额（Web 曾因硬编码隐藏 explorer 踩坑）；
3. 用户手动勾上的内部 agent 在刷新（``fetch_agents`` 再次调用）后仍然可见——
   默认值只在「本会话没有保存过勾选」时生效；
4. 端到端：内部 agent 的轮次默认不渲染，下拉里勾上后才出现。
"""

from __future__ import annotations

import re
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from textual.app import ComposeResult

from broca_tui.core.agent_roles import (
    INTERNAL_AGENT_ROLES,
    default_visible_agent_ids,
    is_internal_agent,
)
from broca_tui.core.models import TurnSummary
from broca_tui.screens.chat import ChatScreen
from broca_tui.stores.agent_store import AgentStore
from broca_tui.widgets.layout.agent_filter_menu import AgentFilterMenu
from broca_tui.widgets.layout.agent_sidebar import AgentSidebar
from tests._themed_app import ThemedApp

CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")
REPO_ROOT = Path(__file__).resolve().parents[2]
WEB_SLICE = REPO_ROOT / "packages" / "features" / "src" / "stores" / "agentSlice.ts"

#: 与 conftest ``SAMPLE_AGENTS`` 同形状，额外带一个框架内部 agent。
AGENTS = [
    {"agent_id": "agent-main", "name": "Broca", "role": "main", "agent_status": "idle"},
    {"agent_id": "agent-sub", "name": "explorer", "role": "sub-agent", "agent_status": "idle"},
    {
        "agent_id": "agent-memory",
        "name": "session-memory-agent",
        "role": "session_memory_manager",
        "agent_status": "idle",
    },
]


# ---------------------------------------------------------------------------
# AC1：三处角色集合一致（不变量守卫）
# ---------------------------------------------------------------------------


def test_internal_roles_match_backend_subagent_roles() -> None:
    """TUI 内部角色集合必须与后端 ``SUBAGENT_ROLES`` 完全一致。

    后端按这份集合决定哪些 turn「附加返回但不占分页配额」
    （``broca/session/service.py::_get_internal_agent_ids``）。TUI 少藏一个角色会让
    首屏混进内部轮次；多藏一个角色会造成「后端算进 total、TUI 不显示」的分页黑洞。
    """
    from broca.loop_engine.hooks.factory import SUBAGENT_ROLES

    assert set(INTERNAL_AGENT_ROLES) == set(SUBAGENT_ROLES), (
        "broca_tui.core.agent_roles.INTERNAL_AGENT_ROLES 与后端 SUBAGENT_ROLES 必须一致："
        f"TUI={sorted(INTERNAL_AGENT_ROLES)} backend={sorted(SUBAGENT_ROLES)}"
    )


def test_internal_roles_match_web_internal_roles() -> None:
    """TUI 内部角色集合必须与 Web ``agentSlice.ts`` 的 ``INTERNAL_ROLES`` 完全一致。"""
    source = WEB_SLICE.read_text(encoding="utf-8")
    match = re.search(
        r"const INTERNAL_ROLES = new Set\(\[(.*?)\]\)", source, re.DOTALL
    )
    assert match, f"没在 {WEB_SLICE} 里找到 INTERNAL_ROLES 定义（Web 侧改了写法？）"
    web_roles = set(re.findall(r"'([^']+)'", match.group(1)))

    assert web_roles == set(INTERNAL_AGENT_ROLES), (
        "broca_tui.core.agent_roles.INTERNAL_AGENT_ROLES 与 Web INTERNAL_ROLES 必须一致："
        f"TUI={sorted(INTERNAL_AGENT_ROLES)} web={sorted(web_roles)}"
    )


# ---------------------------------------------------------------------------
# AC2：纯逻辑 —— 只按 role 判定
# ---------------------------------------------------------------------------


def test_default_visible_excludes_internal_roles_only() -> None:
    """默认可见 = 全部 - 内部角色；``explorer``（sub-agent）与无 role 的都必须保留。"""
    agents = [
        *AGENTS,
        {"agent_id": "agent-unknown"},  # 无 role：不能因为读不到 role 就被埋掉
    ]
    assert default_visible_agent_ids(agents) == [
        "agent-main",
        "agent-sub",
        "agent-unknown",
    ]


def test_is_internal_agent_ignores_name() -> None:
    """判据只看 ``role``，不看 ``name``（曾经按名字藏 explorer 导致分页失真）。"""
    assert is_internal_agent({"agent_id": "x", "role": "skill_evolution"}) is True
    assert is_internal_agent({"agent_id": "x", "role": "sub-agent"}) is False
    assert is_internal_agent({"agent_id": "x", "name": "session-memory-agent"}) is False


# ---------------------------------------------------------------------------
# AC3：store 层默认值 + 保存过的勾选优先
# ---------------------------------------------------------------------------


def _store(agents: list[dict]) -> AgentStore:
    store = AgentStore()
    store._api = AsyncMock()
    store._api.get_session_agents.return_value = agents
    return store


@pytest.mark.asyncio
async def test_fetch_agents_defaults_to_non_internal() -> None:
    """首次加载：内部 agent 默认不勾选（同 Web 首屏）。"""
    store = _store(AGENTS)

    await store.fetch_agents("sess-alpha")

    assert store.visible_agent_ids == ["agent-main", "agent-sub"]
    assert "agent-memory" not in store.visible_agent_ids
    # 内部 agent 仍在列表里（用户可在下拉手动勾上），只是默认不可见
    assert [a["agent_id"] for a in store.agents] == [
        "agent-main",
        "agent-sub",
        "agent-memory",
    ]


@pytest.mark.asyncio
async def test_saved_visibility_survives_refetch() -> None:
    """用户手动勾上内部 agent → 再次 ``fetch_agents`` 不得被默认值抹掉。"""
    store = _store(AGENTS)
    await store.fetch_agents("sess-alpha")

    store.set_visible_agent_ids(["agent-main", "agent-memory"])
    await store.fetch_agents("sess-alpha")

    assert store.visible_agent_ids == ["agent-main", "agent-memory"], (
        "保存过的勾选必须优先于「默认排除内部 agent」"
    )


@pytest.mark.asyncio
async def test_realtime_internal_message_does_not_leak_into_first_screen() -> None:
    """内部 agent 的轮次默认不进入渲染列表（store 的可见性判据同源）。"""
    store = _store(AGENTS)
    await store.fetch_agents("sess-alpha")
    turns = [
        TurnSummary(
            turn_id="t-main",
            sequence_number=1,
            agent_id="agent-main",
            agent_name="Broca",
            user_message="你好",
            final_response="hi",
            status="completed",
            is_active=False,
            started_at=1_700_000_000_000,
            total_duration=1.0,
        ),
        TurnSummary(
            turn_id="t-memory",
            sequence_number=2,
            agent_id="agent-memory",
            agent_name="session-memory-agent",
            user_message="提取记忆",
            final_response="done",
            status="completed",
            is_active=False,
            started_at=1_700_000_001_000,
            total_duration=1.0,
        ),
    ]
    all_ids = [a["agent_id"] for a in store.agents]

    from broca_tui.stores.chat_store import ChatStore

    chat = ChatStore()
    chat.turn_summaries = turns
    chat.set_visible_agents(store.visible_agent_ids, all_ids)

    assert [t.turn_id for t in chat.get_filtered_turns()] == ["t-main"]


# ---------------------------------------------------------------------------
# AC4：端到端 —— 下拉勾上后才渲染内部 agent 的轮次
# ---------------------------------------------------------------------------


class ChatApp(ThemedApp):
    """真聊天页（走 ChatScreen 的侧栏 → 消息区接线）。"""

    CSS_PATH = CSS_PATH

    def compose(self) -> ComposeResult:
        return iter(())

    def on_mount(self) -> None:
        self.push_screen(ChatScreen(session_id="sess-alpha"))


async def _settle(pilot, times: int = 4) -> None:
    for _ in range(times):
        await pilot.pause()


def _turns_for(agent_id: str) -> TurnSummary:
    return TurnSummary(
        turn_id=f"{agent_id}-turn-1",
        sequence_number=1,
        agent_id=agent_id,
        agent_name=agent_id,
        user_message=f"{agent_id} 问题",
        final_response=f"{agent_id} 回答",
        status="completed",
        is_active=False,
        started_at=1_700_000_000_000,
        total_duration=1.0,
    )


@pytest.mark.asyncio
async def test_internal_agent_turn_hidden_until_ticked_in_dropdown(offline_backend):
    """默认只渲染主 agent 的轮次；下拉勾上内部 agent 后它才出现。"""
    offline_backend.agents = [dict(a) for a in AGENTS]

    app = ChatApp()
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot)
        screen = app.screen
        assert isinstance(screen, ChatScreen)

        screen._chat_store.turn_summaries = [
            _turns_for("agent-main"),
            _turns_for("agent-memory"),
        ]
        screen._on_chat_change()
        await _settle(pilot)

        sidebar = screen.query_one("#agent-sidebar", AgentSidebar)
        await sidebar.load_agents("sess-alpha")
        await _settle(pilot)

        area = screen.query_one("#turn-area")
        assert len(list(area.children)) == 1, (
            "内部 agent（session_memory_manager）的轮次默认不应渲染"
        )

        # 下拉最后一行是那个内部 agent：勾上 → 立刻出现
        assert await pilot.click("#btn-filter-agents")
        await _settle(pilot)
        menu = sidebar.query_one("#agent-filter-menu", AgentFilterMenu)
        assert "session-memory-agent" in str(menu.options[-1].prompt)

        assert await pilot.click(offset=(menu.region.x + 3, menu.region.y + 1 + 3))
        await _settle(pilot)

        assert len(list(area.children)) == 2, (
            "勾上内部 agent 后它的轮次应当出现（下拉是唯一开关）"
        )
