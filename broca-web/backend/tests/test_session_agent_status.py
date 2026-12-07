"""`GET /session/{id}/agents` 必须把库里的 `agent_status` 原样透出（含 `paused`）。

背景（agent-pause-mechanism / Task 3.3）：显式暂停后 `agent.agent_status` 会落成
`"paused"`，Web / TUI 全靠这个字段判断"暂停中 vs 空闲"。前端映射与 TUI 文案都有
单测，但如果后端把它吞掉（例如写成 status 白名单、只放行 idle/running/disconnected），
前端再怎么渲染也只是"绿而不达"——用户看到的永远是"空闲"。

所以这里锁死后端契约：DB 行 `agent_status == "paused"` ⇒ 响应项 `status == "paused"`
（同时保留 `agent_status` 别名，TUI 读的是它）。
"""

from datetime import UTC, datetime

import pytest
from broca.session.models import Agent

from app.api import session as session_api


class _FakeAgentService:
    """替代 DB 查询：返回真实的 `Agent` 行对象（含 agent_status 列）。"""

    def __init__(self, rows):
        self.rows = rows
        self.requested_session_id = None

    async def get_agents_by_session(self, session_id):
        self.requested_session_id = session_id
        return list(self.rows)


def _agent(agent_id: str, status: str) -> Agent:
    """构造一行 agent（字段与 DB 中一致；FK 仅在真实写入时才生效）。"""
    return Agent(
        agent_id=agent_id,
        config_id=f"cfg-{agent_id}",
        session_id="s-pause",
        name=f"Agent {agent_id}",
        role="main_agent" if agent_id == "a-main" else "code_assistant",
        agent_status=status,
        created_at=datetime(2025, 1, 1, tzinfo=UTC),
    )


@pytest.mark.asyncio
async def test_paused_agent_status_is_passed_through(monkeypatch):
    """agent_status="paused" 的行必须返回 status == "paused"（不被白名单吞掉）。"""
    service = _FakeAgentService([_agent("a-main", "paused")])
    monkeypatch.setattr(session_api, "get_agent_service", lambda: service)

    response = await session_api.get_session_agents("s-pause", req=None)

    assert service.requested_session_id == "s-pause"
    items = response.data
    assert len(items) == 1
    assert items[0]["status"] == "paused"
    # TUI 侧读的是 agent_status 别名，两边都不能丢
    assert items[0]["agent_status"] == "paused"


@pytest.mark.asyncio
async def test_other_statuses_still_pass_through(monkeypatch):
    """Paused 不是特例：idle/running/disconnected 仍然一一透传。"""
    service = _FakeAgentService(
        [
            _agent("a-idle", "idle"),
            _agent("a-run", "running"),
            _agent("a-gone", "disconnected"),
        ]
    )
    monkeypatch.setattr(session_api, "get_agent_service", lambda: service)

    response = await session_api.get_session_agents("s-pause", req=None)

    assert [item["status"] for item in response.data] == ["idle", "running", "disconnected"]
