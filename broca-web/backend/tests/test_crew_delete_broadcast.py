"""`CrewService.delete_execution()` 必须向 `crew:<session_id>` 广播 `deleted`。

回归（多端僵尸行）：删除只落库、不广播，于是 A 端删掉之后，B 端（Web 多标签页 /
VS Code 编排面板）仍然留着那一行。点进去 `getDetail` 拿到 404，用户看到的是
「删不掉的记录」，而 DB 里其实已经没了 —— 只有刷新页面才恢复。

广播载荷是删除**前**的快照（`_execution_to_dict`）；前端 `crewSlice` 只用其中的
`execution_id` 做移除（其余字段用于保持形状一致）。
"""

from types import SimpleNamespace

import pytest

from app.services import crew_service as crew_service_module
from app.services.crew_service import CrewService


class _FakeSession:
    def __init__(self, record):
        self.record = record
        self.deleted = []
        self.committed = False

    async def get(self, model, pk):  # noqa: ARG002
        return self.record

    async def delete(self, obj):
        self.deleted.append(obj)

    async def commit(self):
        self.committed = True


class _FakeSessionContext:
    def __init__(self, session):
        self.session = session

    async def __aenter__(self):
        return self.session

    async def __aexit__(self, *exc):  # noqa: ARG002
        return False


class _FakeSocketServer:
    def __init__(self):
        self.sent = []

    async def send_message(self, message, subscription=None):
        self.sent.append((message, subscription))


def _record(execution_id="e-1", session_id="s-1"):
    return SimpleNamespace(
        execution_id=execution_id,
        session_id=session_id,
        crew_name="demo",
        yaml_content="name: demo\nagents: []\n",
        orchestrator_type="pipeline",
        status="running",
        error_message=None,
        result_json=None,
        phases_json=None,
        phases_total=0,
        progress=0.0,
        started_at=None,
        completed_at=None,
    )


def _wire(monkeypatch, session):
    monkeypatch.setattr(
        crew_service_module.db_manager, "get_session", lambda: _FakeSessionContext(session)
    )
    server = _FakeSocketServer()
    monkeypatch.setattr(crew_service_module, "_socketio_server", server)
    return server


@pytest.mark.asyncio
async def test_delete_execution_broadcasts_deleted(monkeypatch):
    record = _record()
    session = _FakeSession(record)
    server = _wire(monkeypatch, session)

    ok = await CrewService().delete_execution("e-1")

    assert ok is True
    assert session.deleted == [record]
    assert session.committed is True
    assert len(server.sent) == 1, "delete must broadcast exactly one crew event"

    message, subscription = server.sent[0]
    assert subscription == "crew:s-1", "broadcast must stay on the isolated crew channel"
    assert message.data["crew_event"] == "deleted"
    assert message.data["payload"]["execution_id"] == "e-1"


@pytest.mark.asyncio
async def test_delete_execution_missing_record_is_a_noop(monkeypatch):
    session = _FakeSession(None)
    server = _wire(monkeypatch, session)

    ok = await CrewService().delete_execution("does-not-exist")

    assert ok is False
    assert session.deleted == []
    assert session.committed is False
    assert server.sent == [], "nothing was deleted, so nothing should be broadcast"


@pytest.mark.asyncio
async def test_delete_execution_survives_a_broken_socket(monkeypatch):
    """广播失败不能让删除本身失败（DB 已经提交了）。"""

    session = _FakeSession(_record())
    monkeypatch.setattr(
        crew_service_module.db_manager, "get_session", lambda: _FakeSessionContext(session)
    )

    class _ExplodingServer:
        async def send_message(self, message, subscription=None):  # noqa: ARG002
            raise RuntimeError("socket down")

    monkeypatch.setattr(crew_service_module, "_socketio_server", _ExplodingServer())

    assert await CrewService().delete_execution("e-1") is True
    assert session.committed is True
