"""Task 4.1 / G4：`paused` 真的落进 SQLite，真的被 API 透出（真实 DB，无替身）。

Phase 1–3 把这条链拆成两半分别守：
- `broca/tests/test_agent_pause_state_machine.py`：断言 ``pause()`` 会调用
  ``agent_service.update_agent_status(id, "paused")``（服务层是替身，落库只是 dict）；
- `broca-web/backend/tests/test_session_agent_status.py`：断言库里
  ``agent_status == "paused"`` 的行 ⇒ 响应 ``status == "paused"``（服务是替身，
  ``Agent`` 行对象是手搓的）。

**中间那一段没人验证**：``AgentService.update_agent_status`` 是否真的写进了
``agent.agent_status`` 列、``get_agents_by_session`` 是否能读回。若这里写错列名、
被 ORM 默认值覆盖、或事务没提交，两侧用例都绿而用户永远看不到「已暂停」——
正是计划里"绿而不达"的高风险项。

本文件用**真实 SQLite + 真实 AgentService + 真实 API 路由**把这一段跑通。
"""

from __future__ import annotations

from pathlib import Path

import pytest
import pytest_asyncio
from broca.session import database as db_module
from broca.session.database import db_manager
from broca.session.models import BaseModel
from broca.session.service import AgentConfigService, AgentService, SessionService

from app.api import session as session_api


@pytest_asyncio.fixture
async def real_db(tmp_path, monkeypatch):
    """把 DB 指到 tmp 下的真实 SQLite 文件，并建表（不碰生产库）。"""
    db_dir = tmp_path / "data"
    db_dir.mkdir(parents=True, exist_ok=True)
    db_path = db_dir / "sessions.db"
    monkeypatch.setattr(
        db_module, "_database_config_cache", (str(db_dir), str(db_path)), raising=False
    )
    db_manager._engine = None
    db_manager._session_factory = None
    db_manager._ensure_initialized()
    async with db_manager._engine.begin() as conn:
        await conn.run_sync(BaseModel.metadata.create_all)
    try:
        yield db_path
    finally:
        if db_manager._engine is not None:
            await db_manager._engine.dispose()
        db_manager._engine = None
        db_manager._session_factory = None


async def _seed_agent(session_id: str, agent_id: str) -> None:
    session_service = SessionService()
    config_service = AgentConfigService()
    agent_service = AgentService()

    await session_service.create_session(session_id, description="g4", workspace="/tmp/ws")
    config = await config_service.create_config(session_id, f"cfg-{agent_id}", "{}")
    await agent_service.create_agent(
        agent_id=agent_id,
        config_id=config.config_id,
        session_id=session_id,
        name=f"Agent {agent_id}",
        role="main-agent",
    )


@pytest.mark.asyncio
async def test_paused_status_persists_in_real_db_and_reaches_api(real_db):
    """链路：``update_agent_status(paused)`` → SQLite 列 → ``GET .../agents`` 的 ``status``。"""
    await _seed_agent("s-g4", "a-g4")
    agent_service = AgentService()

    before = await agent_service.get_agents_by_session("s-g4")
    # 模型默认值是 disconnected（runner 尚未心跳置 idle）；只要求"不是 paused"
    assert before[0].agent_status != "paused", before[0].agent_status

    assert await agent_service.update_agent_status("a-g4", "paused") is True

    # ① 真的写进了列（重新查库，不是读内存对象）
    rows = await agent_service.get_agents_by_session("s-g4")
    assert rows[0].agent_status == "paused"

    # ② 真的被 API 透出
    response = await session_api.get_session_agents("s-g4", req=None)
    item = response.data[0]
    assert item["status"] == "paused"
    assert item["agent_status"] == "paused"

    # ③ 恢复后能读回 idle（paused 不是粘死的）
    assert await agent_service.update_agent_status("a-g4", "idle") is True
    response = await session_api.get_session_agents("s-g4", req=None)
    assert response.data[0]["status"] == "idle"


@pytest.mark.asyncio
async def test_paused_status_is_not_swallowed_by_orm_defaults(real_db):
    """多次写入以最后一次为准：paused 不被 ``default='idle'`` 覆盖。"""
    await _seed_agent("s-g4-b", "a-g4-b")
    agent_service = AgentService()

    for status in ("running", "paused", "paused", "idle", "paused"):
        assert await agent_service.update_agent_status("a-g4-b", status) is True
        rows = await agent_service.get_agents_by_session("s-g4-b")
        assert rows[0].agent_status == status

    response = await session_api.get_session_agents("s-g4-b", req=None)
    assert response.data[0]["status"] == "paused"


@pytest.mark.asyncio
async def test_real_db_file_is_isolated(real_db):
    """守卫：本文件的 DB 必须是 tmp 下的文件，不是生产 ``~/.broca/data/sessions.db``。"""
    assert str(real_db).startswith("/") and "broca_test" not in str(real_db)
    assert Path(real_db).exists()
    assert ".broca" not in str(real_db), f"DB 未隔离，落到了生产路径：{real_db}"
