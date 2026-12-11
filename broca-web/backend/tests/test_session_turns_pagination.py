"""`GET /session/{id}/turns` 必须把分页游标（`next_skip`）透传给客户端。

回归（session_14b7783a31cb490b「有些 main-agent 的 turn 在前端看不到」）：
后端默认把框架内部 agent（session-memory / skill-evolution）的 turn **附加**在每页
结果里但不占 `limit` 配额，于是 `turns.length > limit`。前端旧逻辑用
`skip + turns.length` 推进游标，每个附加行都让游标多前进一格 → 每翻一页就整页
跳过主 agent 的 turn（真实会话 73 个主 turn 只翻出 15 个）。

注意：用户可见的协作子 agent（`role="sub-agent"`，如 explorer）**不**走附加通道，
它们与主 agent 同口径分页（见 `TestSubAgentTurnPagination`）。

修复：service 返回 `TurnPage`（turns/total/consumed/next_skip），API 把
`next_skip` 透传到响应里，客户端按它翻页。本测试锁住这条契约。
"""

import pytest

from app.api import session as session_api
from broca.session.service import TurnPage, TurnSummaryBundle


class _FakeSessionService:
    async def get(self, session_id):
        return {"session_id": session_id}


class _FakeTurn:
    def __init__(self, turn_id: str, sequence_number: int, agent_id: str) -> None:
        self.turn_id = turn_id
        self.sequence_number = sequence_number
        self.agent_id = agent_id
        self.status = "completed"
        self.created_at = None


class _FakeTurnService:
    def __init__(self, page: TurnPage, total_main: int) -> None:
        self.page = page
        self.total_main = total_main
        self.page_kwargs = None

    async def get_turn_page(self, session_id, **kwargs):
        self.page_kwargs = {"session_id": session_id, **kwargs}
        return self.page

    async def get_turn_page_summaries(self, turn_ids):
        # 真实实现保证每个 turn_id 都有 bundle（无消息时全默认 stats）
        return {turn_id: TurnSummaryBundle() for turn_id in turn_ids}


class _FakeAgentService:
    async def get_batch(self, filters=None):
        return []


def _patch(monkeypatch, service):
    monkeypatch.setattr(session_api, "get_session_service", lambda: _FakeSessionService())
    monkeypatch.setattr(session_api, "get_turn_service", lambda: service)
    monkeypatch.setattr(session_api, "get_agent_service", lambda: _FakeAgentService())


@pytest.mark.asyncio
async def test_turns_response_exposes_next_skip_not_row_count(monkeypatch):
    """默认模式下附加的内部 agent 行不推进游标：next_skip = skip + 消耗配额行数"""
    # 5 个占配额的 turn + 2 个附加的内部 agent turn（不占配额）
    rows = [_FakeTurn(f"turn-main-{i}", 10 - i, "main-agent") for i in range(5)]
    rows += [_FakeTurn(f"turn-internal-{i}", 100 + i, "session_memory_manager") for i in range(2)]
    page = TurnPage(turns=rows, total=73, consumed=5, next_skip=5)
    service = _FakeTurnService(page, total_main=73)
    _patch(monkeypatch, service)

    response = await session_api.get_session_turns("s-1", skip=0, limit=5, execution_id=None)

    data = response.data
    assert data["next_skip"] == 5, f"Expected next_skip=5, got {data.get('next_skip')}"
    assert len(data["turns"]) == 7  # 行数 != 配额，这正是不能用 len(turns) 当游标的原因
    assert data["total"] == 73  # total 与 next_skip 同口径（只计可翻页的 turn）
    # service 必须收到分页参数，且 total 来自 TurnPage（不再额外 count 一次）
    assert service.page_kwargs == {
        "session_id": "s-1",
        "order_by": "sequence_number desc",
        "skip": 0,
        "limit": 5,
        "execution_id": None,
        "include_internal_agents": False,
    }


@pytest.mark.asyncio
async def test_turns_next_skip_follows_skip_after_paging(monkeypatch):
    """第 N 页的 next_skip 必须是 skip + 本页消耗配额行数（offset 语义）"""
    rows = [_FakeTurn(f"turn-main-{i}", 5 - i, "main-agent") for i in range(3)]
    page = TurnPage(turns=rows, total=73, consumed=3, next_skip=73)
    _patch(monkeypatch, _FakeTurnService(page, total_main=73))

    response = await session_api.get_session_turns("s-1", skip=70, limit=5, execution_id=None)

    assert response.data["next_skip"] == 73
    assert response.data["skip"] == 70
