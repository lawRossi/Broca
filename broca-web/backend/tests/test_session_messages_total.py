"""`GET /session/{id}/messages` 的 `total` 必须与它返回的行对齐。

回归（明细模式「加载更多」翻不到底）：非 execution 分支用
`count({"session_id": ...})` 统计总数，把撤销 / 清空历史后标记为 `reverted`
的消息也算了进去，而列表查询本身会过滤 reverted。前端用 `skip < total` 判断
「还有更多」，于是顶部一直显示「加载更多」，点下去却返回空页 / 半页，
列表停在原地不动（execution 分支早就排除了 reverted，两个分支语义不一致）。
"""

import pytest

from app.api import session as session_api


class _FakeSessionService:
    async def get(self, session_id):
        return {"session_id": session_id}


class _FakeMessageService:
    def __init__(self, rows, total):
        self.rows = rows
        self.total = total
        self.count_filters = None
        self.list_kwargs = None

    async def count(self, filters=None):
        self.count_filters = filters
        return self.total

    async def get_messages_by_session(self, session_id, order_by=None, skip=None, limit=None):
        self.list_kwargs = {"session_id": session_id, "order_by": order_by, "skip": skip, "limit": limit}
        return list(self.rows)

    async def count_messages_by_execution(self, session_id, execution_id):  # pragma: no cover
        return self.total


def _patch(monkeypatch, service):
    monkeypatch.setattr(session_api, "get_session_service", lambda: _FakeSessionService())
    monkeypatch.setattr(session_api, "get_message_service", lambda: service)


@pytest.mark.asyncio
async def test_total_count_excludes_reverted_messages(monkeypatch):
    service = _FakeMessageService(rows=[], total=0)
    _patch(monkeypatch, service)

    response = await session_api.get_session_messages("s-1", skip=0, limit=50, execution_id=None)

    # 统计口径必须和列表查询一致（列表默认 ignore_reverted=True）
    assert service.count_filters == {"session_id": "s-1", "reverted": False}
    assert response.data["total"] == 0
    assert service.list_kwargs == {
        "session_id": "s-1", "order_by": "sequence_number desc", "skip": 0, "limit": 50,
    }


@pytest.mark.asyncio
async def test_paged_request_forwards_skip_and_limit(monkeypatch):
    service = _FakeMessageService(rows=[], total=12)
    _patch(monkeypatch, service)

    response = await session_api.get_session_messages("s-1", skip=50, limit=50, execution_id=None)

    assert service.list_kwargs["skip"] == 50
    assert response.data == {"messages": [], "total": 12, "skip": 50, "limit": 50}
