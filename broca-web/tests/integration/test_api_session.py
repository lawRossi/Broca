"""Integration tests for session API endpoints.

Tests /api/session/* endpoints for CRUD operations, message queries, and stats.
"""

from __future__ import annotations

from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from httpx import AsyncClient

from broca.session.models import Message, MessageRole, MessageType


def _extension_module(extension_id: str):
    """取出生产装配里**已经加载**的扩展后端模块。

    `app/api/__init__.py` 在 import 时就通过 `ExtensionHost` 把扩展 router 挂到了
    `/api` 之下，所以这些端点在本套件里是"真装配"的；但扩展在 import 时把
    `get_session_service` 等工厂绑定进了**自己的**模块命名空间，patch
    `app.api.session.*` 对它毫无影响（症状：500 或静默打真实 DB）。
    因此必须按扩展 id 找到那个已加载的模块，再 patch 它的属性。
    """
    from app.extensions.host import get_extension_host

    for entry in get_extension_host().load():
        if entry.id == extension_id:
            assert entry.module is not None, f"{extension_id} 加载失败: {entry.error}"
            return entry.module
    raise AssertionError(f"扩展未加载: {extension_id}（检查 extensions.json 的启停状态）")


class TestCreateSessionAPI:
    """Test POST /api/session/sessions."""

    @pytest.mark.asyncio
    async def test_create_session_success(self, async_client: AsyncClient, auth_headers: dict):
        """Create a new session successfully."""
        with (
            patch("app.api.session.AgentFactory") as mock_agent_factory_cls,
            patch("app.api.session.get_session_service") as mock_get_session_service,
            patch("app.api.session.asyncio.create_task") as mock_create_task,
        ):
            mock_factory = MagicMock()
            mock_agent_factory_cls.return_value = mock_factory
            # 实现已从 init_session_agents 演进为 create_session_records
            mock_factory.create_session_records = AsyncMock(
                return_value=([MagicMock()], "test-session-001")
            )

            mock_session_svc = MagicMock()
            mock_session_svc.update = AsyncMock()
            mock_get_session_service.return_value = mock_session_svc

            # Mock background task
            mock_task = MagicMock()
            mock_create_task.return_value = mock_task
            mock_task.add_done_callback = MagicMock()

            response = await async_client.post(
                "/api/session/sessions",
                headers=auth_headers,
                json={"description": "Test session", "category": "normal"},
            )

            assert response.status_code == 200
            data = response.json()
            assert data["code"] == 200
            assert data["data"]["session_id"] == "test-session-001"
            assert data["data"]["description"] == "Test session"
            assert data["data"]["category"] == "normal"

    @pytest.mark.asyncio
    async def test_create_session_no_agents(self, async_client: AsyncClient, auth_headers: dict):
        """Creating session without agents should fail."""
        with patch("app.api.session.AgentFactory") as mock_agent_factory_cls:
            mock_factory = MagicMock()
            mock_agent_factory_cls.return_value = mock_factory
            mock_factory.init_session_agents = AsyncMock(return_value=([], "test-session-001"))

            with patch("app.api.session.get_session_service") as mock_get_session_service:
                mock_session_svc = MagicMock()
                mock_session_svc.delete = AsyncMock()
                mock_get_session_service.return_value = mock_session_svc

                response = await async_client.post(
                    "/api/session/sessions",
                    headers=auth_headers,
                    json={"description": "Empty session"},
                )

                assert response.status_code == 500

    @pytest.mark.asyncio
    async def test_create_session_invalid_workspace(self, async_client: AsyncClient, auth_headers: dict):
        """Invalid workspace path should return 400."""
        response = await async_client.post(
            "/api/session/sessions",
            headers=auth_headers,
            json={"workspace": "/nonexistent/path"},
        )

        assert response.status_code == 400


class TestListSessionsAPI:
    """Test GET /api/session/sessions."""

    @pytest.mark.asyncio
    async def test_list_sessions(self, async_client: AsyncClient, auth_headers: dict, sample_session):
        """List sessions should return paginated results."""
        with (
            patch("app.api.session.get_session_service") as mock_get_session_service,
            patch("app.api.session.RunnerManager") as mock_runner_manager_cls,
        ):
            mock_session_svc = MagicMock()
            mock_session_svc.get_batch = AsyncMock(return_value=[sample_session])
            mock_get_session_service.return_value = mock_session_svc

            mock_runner_manager = MagicMock()
            mock_runner_manager.get_status.return_value = {"status": "running"}
            mock_runner_manager_cls.return_value = mock_runner_manager

            response = await async_client.get(
                "/api/session/sessions?skip=0&limit=20",
                headers=auth_headers,
            )

            assert response.status_code == 200
            data = response.json()
            assert data["code"] == 200
            assert len(data["data"]["sessions"]) == 1
            assert data["data"]["total"] == 1

    @pytest.mark.asyncio
    async def test_list_sessions_with_keyword(self, async_client: AsyncClient, auth_headers: dict, sample_session):
        """Keyword filter should work."""
        with (
            patch("app.api.session.get_session_service") as mock_get_session_service,
            patch("app.api.session.RunnerManager") as mock_runner_manager_cls,
        ):
            mock_session_svc = MagicMock()
            mock_session_svc.get_batch = AsyncMock(return_value=[sample_session])
            mock_get_session_service.return_value = mock_session_svc

            mock_runner_manager = MagicMock()
            mock_runner_manager.get_status.return_value = {"status": "running"}
            mock_runner_manager_cls.return_value = mock_runner_manager

            # Search with matching keyword
            response = await async_client.get(
                "/api/session/sessions?keyword=Test+session",
                headers=auth_headers,
            )
            assert response.status_code == 200

            # Search with non-matching keyword
            response = await async_client.get(
                "/api/session/sessions?keyword=nonexistent",
                headers=auth_headers,
            )
            assert response.status_code == 200
            assert len(response.json()["data"]["sessions"]) == 0


class TestGetSessionAPI:
    """Test GET /api/session/{session_id}."""

    @pytest.mark.asyncio
    async def test_get_session_found(self, async_client: AsyncClient, auth_headers: dict, sample_session):
        """Existing session should be returned."""
        with (
            patch("app.api.session.get_session_service") as mock_get_session_service,
            patch("app.api.session.RunnerManager") as mock_runner_manager_cls,
        ):
            mock_session_svc = MagicMock()
            mock_session_svc.get = AsyncMock(return_value=sample_session)
            mock_get_session_service.return_value = mock_session_svc

            mock_runner_manager = MagicMock()
            mock_runner_manager.get_status.return_value = {"status": "running"}
            mock_runner_manager_cls.return_value = mock_runner_manager

            response = await async_client.get(
                "/api/session/test-session-001",
                headers=auth_headers,
            )

            assert response.status_code == 200
            data = response.json()
            assert data["data"]["session_id"] == "test-session-001"
            assert data["data"]["runner_status"] == "running"

    @pytest.mark.asyncio
    async def test_get_session_not_found(self, async_client: AsyncClient, auth_headers: dict):
        """Non-existent session should return 404."""
        with patch("app.api.session.get_session_service") as mock_get_session_service:
            mock_session_svc = MagicMock()
            mock_session_svc.get = AsyncMock(return_value=None)
            mock_get_session_service.return_value = mock_session_svc

            response = await async_client.get(
                "/api/session/nonexistent",
                headers=auth_headers,
            )

            assert response.status_code == 404


class TestDeleteSessionAPI:
    """Test DELETE /api/session/{session_id} and /api/session/sessions."""

    @pytest.mark.asyncio
    async def test_delete_session_success(self, async_client: AsyncClient, auth_headers: dict, sample_session):
        """Delete session should stop runner and remove from DB."""
        with (
            patch("app.api.session.get_session_service") as mock_get_session_service,
            patch("app.api.session.RunnerManager") as mock_runner_manager_cls,
        ):
            mock_session_svc = MagicMock()
            mock_session_svc.get = AsyncMock(return_value=sample_session)
            mock_session_svc.delete = AsyncMock(return_value=True)
            mock_get_session_service.return_value = mock_session_svc

            mock_runner_manager = MagicMock()
            mock_runner_manager.stop_session = AsyncMock(return_value=True)
            mock_runner_manager_cls.return_value = mock_runner_manager

            response = await async_client.delete(
                "/api/session/test-session-001",
                headers=auth_headers,
            )

            assert response.status_code == 200
            assert mock_runner_manager.stop_session.called
            assert mock_session_svc.delete.called

    @pytest.mark.asyncio
    async def test_delete_session_not_found(self, async_client: AsyncClient, auth_headers: dict):
        """Delete non-existent session should return 404."""
        with patch("app.api.session.get_session_service") as mock_get_session_service:
            mock_session_svc = MagicMock()
            mock_session_svc.get = AsyncMock(return_value=None)
            mock_get_session_service.return_value = mock_session_svc

            response = await async_client.delete(
                "/api/session/nonexistent",
                headers=auth_headers,
            )
            assert response.status_code == 404

    @pytest.mark.asyncio
    async def test_batch_delete_sessions(self, async_client: AsyncClient, auth_headers: dict):
        """Batch delete should work."""
        with (
            patch("app.api.session.get_session_service") as mock_get_session_service,
            patch("app.api.session.RunnerManager") as mock_runner_manager_cls,
            patch("broca.session.database.db_manager") as mock_db_manager,
            patch(
                "broca.session.cleanup_service.SessionCleanupService"
            ) as mock_cleanup_cls,
        ):
            mock_session_svc = MagicMock()
            mock_session_svc.delete_batch = AsyncMock(return_value=2)
            mock_get_session_service.return_value = mock_session_svc

            mock_runner_manager = MagicMock()
            mock_runner_manager.stop_session = AsyncMock(return_value=True)
            mock_runner_manager_cls.return_value = mock_runner_manager

            # 批量查询 workspace 用的 DB 会话
            mock_db_session = MagicMock()
            mock_db_session.exec = AsyncMock(
                return_value=MagicMock(all=MagicMock(return_value=[]))
            )
            mock_db_manager.get_session.return_value.__aenter__ = AsyncMock(
                return_value=mock_db_session
            )
            mock_db_manager.get_session.return_value.__aexit__ = AsyncMock(
                return_value=False
            )

            mock_cleanup_cls.return_value.cleanup_session = AsyncMock()

            response = await async_client.request(
                "DELETE",
                "/api/session/sessions",
                headers=auth_headers,
                json={"session_ids": ["session-1", "session-2"]},
            )

            assert response.status_code == 200
            data = response.json()
            assert data["data"]["deleted_count"] == 2


class TestUpdateSessionAPI:
    """Test PUT /api/session/{session_id}."""

    @pytest.mark.asyncio
    async def test_update_session_description(self, async_client: AsyncClient, auth_headers: dict, sample_session):
        """Update session description."""
        with patch("app.api.session.get_session_service") as mock_get_session_service:
            mock_session_svc = MagicMock()
            mock_session_svc.get = AsyncMock(return_value=sample_session)
            mock_session_svc.update = AsyncMock()
            mock_get_session_service.return_value = mock_session_svc

            response = await async_client.put(
                "/api/session/test-session-001",
                headers=auth_headers,
                json={"description": "Updated description"},
            )

            assert response.status_code == 200
            data = response.json()
            assert data["data"]["description"] == "Updated description"


class TestSessionMessagesAPI:
    """Test GET /api/session/{session_id}/messages."""

    @pytest.mark.asyncio
    async def test_get_messages(self, async_client: AsyncClient, auth_headers: dict, sample_session):
        """Get messages should return paginated results."""
        with (
            patch("app.api.session.get_session_service") as mock_get_session_service,
            patch("app.api.session.get_message_service") as mock_get_message_service,
        ):
            mock_session_svc = MagicMock()
            mock_session_svc.get = AsyncMock(return_value=sample_session)
            mock_get_session_service.return_value = mock_session_svc

            mock_msg_svc = MagicMock()
            mock_msg_svc.count = AsyncMock(return_value=0)
            mock_msg_svc.get_messages_by_session = AsyncMock(return_value=[])
            mock_get_message_service.return_value = mock_msg_svc

            response = await async_client.get(
                "/api/session/test-session-001/messages",
                headers=auth_headers,
            )

            assert response.status_code == 200

    @pytest.mark.asyncio
    async def test_get_messages_includes_tool_injected(
        self, async_client: AsyncClient, auth_headers: dict, sample_session
    ):
        """Regression: tool-injected internal messages must NOT be filtered out."""
        injected = Message(
            message_id="m-injected",
            message_type=MessageType.USER_MESSAGE,
            role=MessageRole.USER,
            session_id="test-session-001",
            data={"content": "image", "tool_injected": True},
        )
        normal = Message(
            message_id="m-normal",
            message_type=MessageType.USER_MESSAGE,
            role=MessageRole.USER,
            session_id="test-session-001",
            data={"content": "hi"},
        )
        with (
            patch("app.api.session.get_session_service") as mock_get_session_service,
            patch("app.api.session.get_message_service") as mock_get_message_service,
        ):
            mock_session_svc = MagicMock()
            mock_session_svc.get = AsyncMock(return_value=sample_session)
            mock_get_session_service.return_value = mock_session_svc

            mock_msg_svc = MagicMock()
            mock_msg_svc.count = AsyncMock(return_value=2)
            mock_msg_svc.get_messages_by_session = AsyncMock(return_value=[normal, injected])
            mock_get_message_service.return_value = mock_msg_svc

            response = await async_client.get(
                "/api/session/test-session-001/messages",
                headers=auth_headers,
            )

            assert response.status_code == 200
            data = response.json()
            ids = {m["message_id"] for m in data["data"]["messages"]}
            assert ids == {"m-injected", "m-normal"}
            assert data["data"]["total"] == 2

    @pytest.mark.asyncio
    async def test_get_messages_not_found(self, async_client: AsyncClient, auth_headers: dict):
        """Non-existent session should return 404."""
        with patch("app.api.session.get_session_service") as mock_get_session_service:
            mock_session_svc = MagicMock()
            mock_session_svc.get = AsyncMock(return_value=None)
            mock_get_session_service.return_value = mock_session_svc

            response = await async_client.get(
                "/api/session/nonexistent/messages",
                headers=auth_headers,
            )
            assert response.status_code == 404


class TestSessionSearchAPI:
    """Test GET /api/session/{session_id}/messages/search.

    路由属于 `extensions/message-search`（Phase 3 迁移），因此 patch 的必须是扩展模块。
    """

    @pytest.mark.asyncio
    async def test_search_messages(self, async_client: AsyncClient, auth_headers: dict, sample_session):
        """Search messages should return results."""
        ext = _extension_module("message-search")
        with (
            patch.object(ext, "get_session_service") as mock_get_session_service,
            patch.object(ext, "get_message_service") as mock_get_message_service,
        ):
            mock_session_svc = MagicMock()
            mock_session_svc.get = AsyncMock(return_value=sample_session)
            mock_get_session_service.return_value = mock_session_svc

            mock_msg_svc = MagicMock()
            mock_msg_svc.search_messages = AsyncMock(return_value=([], 0))
            mock_get_message_service.return_value = mock_msg_svc

            response = await async_client.get(
                "/api/session/test-session-001/messages/search?keyword=hello",
                headers=auth_headers,
            )

            assert response.status_code == 200

    @pytest.mark.asyncio
    async def test_search_includes_tool_injected(
        self, async_client: AsyncClient, auth_headers: dict, sample_session
    ):
        """Regression: search must NOT filter out tool-injected internal messages."""
        injected = Message(
            message_id="m-injected",
            message_type=MessageType.USER_MESSAGE,
            role=MessageRole.USER,
            session_id="test-session-001",
            data={"content": "image", "tool_injected": True},
        )
        normal = Message(
            message_id="m-normal",
            message_type=MessageType.USER_MESSAGE,
            role=MessageRole.USER,
            session_id="test-session-001",
            data={"content": "hello"},
        )
        ext = _extension_module("message-search")
        with (
            patch.object(ext, "get_session_service") as mock_get_session_service,
            patch.object(ext, "get_message_service") as mock_get_message_service,
        ):
            mock_session_svc = MagicMock()
            mock_session_svc.get = AsyncMock(return_value=sample_session)
            mock_get_session_service.return_value = mock_session_svc

            mock_msg_svc = MagicMock()
            mock_msg_svc.search_messages = AsyncMock(return_value=([normal, injected], 2))
            mock_get_message_service.return_value = mock_msg_svc

            response = await async_client.get(
                "/api/session/test-session-001/messages/search?keyword=hello",
                headers=auth_headers,
            )

            assert response.status_code == 200
            data = response.json()
            ids = {m["message_id"] for m in data["data"]["messages"]}
            assert ids == {"m-injected", "m-normal"}
            assert data["data"]["total"] == 2

    @pytest.mark.asyncio
    async def test_search_filters(self, async_client: AsyncClient, auth_headers: dict, sample_session):
        """Search filters should return available options."""
        ext = _extension_module("message-search")
        with (
            patch.object(ext, "get_session_service") as mock_get_session_service,
            patch.object(ext, "get_message_service") as mock_get_message_service,
        ):
            mock_session_svc = MagicMock()
            mock_session_svc.get = AsyncMock(return_value=sample_session)
            mock_get_session_service.return_value = mock_session_svc

            mock_msg_svc = MagicMock()
            mock_msg_svc.get_distinct_tool_names = AsyncMock(return_value=["bash", "read_file"])
            mock_get_message_service.return_value = mock_msg_svc

            response = await async_client.get(
                "/api/session/test-session-001/messages/search/filters",
                headers=auth_headers,
            )

            assert response.status_code == 200
            data = response.json()
            assert "tool_names" in data["data"]


class TestSessionStatsAPI:
    """Test GET /api/session/{session_id}/stats.

    路由属于 `extensions/message-stats`（右侧栏卡片与取数一起迁出核心），URL 与迁移前
    完全一致（扩展声明 `backend.prefix = "/session"`）。
    """

    @pytest.mark.asyncio
    async def test_get_stats(self, async_client: AsyncClient, auth_headers: dict, sample_session):
        """Get session stats."""
        ext = _extension_module("message-stats")
        with (
            patch.object(ext, "get_session_service") as mock_get_session_service,
            patch.object(ext, "get_message_service") as mock_get_message_service,
            patch.object(ext, "RunnerManager") as mock_runner_manager_cls,
        ):
            mock_session_svc = MagicMock()
            mock_session_svc.get = AsyncMock(return_value=sample_session)
            mock_get_session_service.return_value = mock_session_svc

            mock_msg_svc = MagicMock()
            mock_msg_svc.get_message_stats_by_session = AsyncMock(
                return_value={"total_messages": 10, "user_messages": 5}
            )
            mock_get_message_service.return_value = mock_msg_svc

            mock_runner_manager = MagicMock()
            mock_runner_manager.get_status.return_value = {"status": "running"}
            mock_runner_manager_cls.return_value = mock_runner_manager

            response = await async_client.get(
                "/api/session/test-session-001/stats",
                headers=auth_headers,
            )

            assert response.status_code == 200
            data = response.json()
            assert data["data"]["total_messages"] == 10
            assert data["data"]["runner"]["status"] == "running"


class TestSessionTurnsAPI:
    """Test GET /api/session/{session_id}/turns."""

    @pytest.mark.asyncio
    async def test_get_turns(self, async_client: AsyncClient, auth_headers: dict, sample_session):
        """Get turns should return turn list."""
        with (
            patch("app.api.session.get_session_service") as mock_get_session_service,
            patch("app.api.session.get_turn_service") as mock_get_turn_service,
            patch("app.api.session.get_agent_service") as mock_get_agent_service,
        ):
            mock_session_svc = MagicMock()
            mock_session_svc.get = AsyncMock(return_value=sample_session)
            mock_get_session_service.return_value = mock_session_svc

            mock_turn_svc = MagicMock()
            mock_turn_svc.count_turns_by_session = AsyncMock(return_value=0)
            mock_turn_svc.get_turns_by_session = AsyncMock(return_value=[])
            mock_turn_svc.get_turn_time_range = AsyncMock(return_value=(None, None))
            mock_turn_svc.get_turn_stats = AsyncMock(
                return_value={
                    "is_reverted": False,
                    "user_message": None,
                    "total_steps": 0,
                    "tool_call_stats": {},
                    "current_file_path": None,
                    "current_todo_list": [],
                    "final_response": None,
                    "last_message_id": None,
                    "changed_files": {},
                }
            )
            mock_get_turn_service.return_value = mock_turn_svc

            mock_agent_svc = MagicMock()
            mock_agent_svc.get = AsyncMock(return_value=None)
            mock_get_agent_service.return_value = mock_agent_svc

            response = await async_client.get(
                "/api/session/test-session-001/turns",
                headers=auth_headers,
            )
            assert response.status_code == 200


    @pytest.mark.asyncio
    async def test_get_turns_uses_batch_and_preserves_contract(
        self, async_client: AsyncClient, auth_headers: dict, sample_session
    ):
        """非空 turn 页：一次批量摘要 + 一次 agent 批量查询，响应字段逐项保留。

        回归点：旧实现在循环内 per-turn 调 get_turn_time_range/get_turn_stats/
        agent_service.get；若退回旧实现，本用例的 assert_not_called 与
        assert_awaited_once_with 会失败。
        """
        from broca.session.service import TurnSummaryBundle

        t1 = MagicMock()
        t1.turn_id = "turn-001"
        t1.sequence_number = 2
        t1.agent_id = "agent-001"
        t1.status = "completed"
        t1.created_at = datetime.now(UTC)

        t2 = MagicMock()
        t2.turn_id = "turn-002"
        t2.sequence_number = 1
        t2.agent_id = None
        t2.status = None  # -> "active"
        t2.created_at = datetime.now(UTC)

        start = datetime(2026, 1, 1, 0, 0, tzinfo=UTC)
        end = datetime(2026, 1, 1, 0, 0, 30, tzinfo=UTC)
        stats_1 = {
            "is_reverted": False,
            "user_message": "question",
            "user_messages": ["question"],
            "user_messages_from_agent": [False],
            "total_steps": 3,
            "tool_call_stats": [{"tool_name": "bash", "count": 2}],
            "current_file_path": "/tmp/a.py",
            "current_todo_list": [{"name": "T", "status": "done"}],
            "final_response": "answer",
            "last_message_id": "msg-9",
            "changed_files": {"modified": ["/tmp/a.py"]},
            "user_files": [{"name": "a.png"}],
        }
        stats_2 = {
            "is_reverted": True,
            "user_message": None,
            "user_messages": [],
            "user_messages_from_agent": [],
            "total_steps": 0,
            "tool_call_stats": [],
            "current_file_path": None,
            "current_todo_list": [],
            "final_response": "",
            "last_message_id": None,
            "changed_files": {},
            "user_files": [],
        }
        bundles = {
            "turn-001": TurnSummaryBundle(start_time=start, end_time=end, stats=stats_1),
            "turn-002": TurnSummaryBundle(start_time=None, end_time=None, stats=stats_2),
        }

        agent = MagicMock()
        agent.agent_id = "agent-001"
        agent.name = "Test Agent"

        with (
            patch("app.api.session.get_session_service") as mock_get_session_service,
            patch("app.api.session.get_turn_service") as mock_get_turn_service,
            patch("app.api.session.get_agent_service") as mock_get_agent_service,
        ):
            mock_session_svc = MagicMock()
            mock_session_svc.get = AsyncMock(return_value=sample_session)
            mock_get_session_service.return_value = mock_session_svc

            mock_turn_svc = MagicMock()
            mock_turn_svc.count_turns_by_session = AsyncMock(return_value=2)
            mock_turn_svc.get_turns_by_session = AsyncMock(return_value=[t1, t2])
            mock_turn_svc.get_turn_page_summaries = AsyncMock(return_value=bundles)
            mock_get_turn_service.return_value = mock_turn_svc

            mock_agent_svc = MagicMock()
            mock_agent_svc.get_batch = AsyncMock(return_value=[agent])
            mock_get_agent_service.return_value = mock_agent_svc

            response = await async_client.get(
                "/api/session/test-session-001/turns",
                headers=auth_headers,
            )
            assert response.status_code == 200
            payload = response.json()["data"]
            assert payload["total"] == 2
            turns = payload["turns"]
            assert len(turns) == 2

            # turn_list.reverse() 保留：sequence_number 小的在前
            assert turns[0]["turn_id"] == "turn-002"
            assert turns[1]["turn_id"] == "turn-001"

            # 契约字段集合保持（含 TUI 依赖字段）
            expected_keys = {
                "turn_id", "sequence_number", "agent_id", "agent_name", "status",
                "is_active", "started_at", "ended_at", "duration_seconds",
                "created_at", "is_reverted", "user_message", "user_messages",
                "user_messages_from_agent", "total_steps", "tool_call_stats",
                "current_file_path", "current_todo_list", "final_response",
                "last_message_id", "changed_files", "user_files",
            }
            assert set(turns[0]) == expected_keys
            assert set(turns[1]) == expected_keys

            # 取值语义不变
            assert turns[1]["is_active"] is False  # completed 且有 end_time
            assert turns[0]["is_active"] is True   # status None -> active, end_time None
            assert turns[1]["started_at"] is not None
            assert turns[1]["ended_at"] is not None
            assert turns[1]["duration_seconds"] == 30.0
            assert turns[1]["agent_name"] == "Test Agent"
            assert turns[0]["agent_name"] is None
            assert turns[1]["user_messages_from_agent"] == [False]
            assert turns[1]["changed_files"] == {"modified": ["/tmp/a.py"]}

            # 批量调用：各一次；per-turn 调用：零次
            mock_turn_svc.get_turn_page_summaries.assert_awaited_once_with(
                ["turn-001", "turn-002"]
            )
            mock_agent_svc.get_batch.assert_awaited_once_with(
                filters={"agent_id": ["agent-001"]}
            )
            mock_turn_svc.get_turn_stats.assert_not_called()
            mock_turn_svc.get_turn_time_range.assert_not_called()
            mock_agent_svc.get.assert_not_called()


class TestSessionAgentsAPI:
    """Test GET /api/session/{session_id}/agents."""

    @pytest.mark.asyncio
    async def test_get_agents(self, async_client: AsyncClient, auth_headers: dict, sample_agent):
        """Get agents should return agent list."""
        with patch("app.api.session.get_agent_service") as mock_get_agent_service:
            mock_agent_svc = MagicMock()
            # Create an agent with proper model_dump
            agent_mock = MagicMock()
            agent_mock.model_dump.return_value = {
                "agent_id": "agent-001",
                "session_id": "test-session-001",
                "name": "Test Agent",
                "role": "assistant",
                "config_id": "config-001",
                "agent_status": "idle",
            }
            # Also support dict access for the "agent_status" fallback
            agent_mock.agent_status = "idle"
            mock_agent_svc.get_agents_by_session = AsyncMock(return_value=[agent_mock])
            mock_get_agent_service.return_value = mock_agent_svc

            response = await async_client.get(
                "/api/session/test-session-001/agents",
                headers=auth_headers,
            )
            assert response.status_code == 200
            data = response.json()
            assert len(data["data"]) == 1
            assert data["data"][0]["status"] == "idle"


class TestSessionAgentConfigAPI:
    """Test agent config endpoints."""

    @pytest.mark.asyncio
    async def test_get_agent_config(
        self, async_client: AsyncClient, auth_headers: dict, sample_session, sample_agent, sample_agent_config
    ):
        """Get agent config should return config details."""
        with (
            patch("app.api.session.get_session_service") as mock_get_session_service,
            patch("app.api.session.get_agent_service") as mock_get_agent_service,
            patch("app.api.session.get_agent_config_service") as mock_get_agent_config_service,
        ):
            mock_session_svc = MagicMock()
            mock_session_svc.get = AsyncMock(return_value=sample_session)
            mock_get_session_service.return_value = mock_session_svc

            mock_agent_svc = MagicMock()
            mock_agent_svc.get = AsyncMock(return_value=sample_agent)
            mock_get_agent_service.return_value = mock_agent_svc

            mock_config_svc = MagicMock()
            mock_config_svc.get = AsyncMock(return_value=sample_agent_config)
            mock_get_agent_config_service.return_value = mock_config_svc

            response = await async_client.get(
                "/api/session/test-session-001/agents/agent-001/config",
                headers=auth_headers,
            )
            assert response.status_code == 200
            data = response.json()
            assert "config_content" in data["data"]
            assert data["data"]["agent_id"] == "agent-001"

    @pytest.mark.asyncio
    async def test_get_agent_config_wrong_session(
        self, async_client: AsyncClient, auth_headers: dict, sample_session
    ):
        """Agent from wrong session should return 400."""
        with (
            patch("app.api.session.get_session_service") as mock_get_session_service,
            patch("app.api.session.get_agent_service") as mock_get_agent_service,
        ):
            mock_session_svc = MagicMock()
            mock_session_svc.get = AsyncMock(return_value=sample_session)
            mock_get_session_service.return_value = mock_session_svc

            wrong_agent = MagicMock()
            wrong_agent.session_id = "different-session"
            mock_agent_svc = MagicMock()
            mock_agent_svc.get = AsyncMock(return_value=wrong_agent)
            mock_get_agent_service.return_value = mock_agent_svc

            response = await async_client.get(
                "/api/session/test-session-001/agents/agent-001/config",
                headers=auth_headers,
            )
            assert response.status_code == 400


class TestSessionFileDiffAPI:
    """Test GET /api/session/{session_id}/turns/{turn_id}/file-diff."""

    @pytest.mark.asyncio
    async def test_get_file_diff(
        self, async_client: AsyncClient, auth_headers: dict, sample_session
    ):
        """Get file diff should return diff content."""
        with (
            patch("app.api.session.get_session_service") as mock_get_session_service,
            patch("app.api.session.get_turn_service") as mock_get_turn_service,
        ):
            mock_session_svc = MagicMock()
            mock_session_svc.get = AsyncMock(return_value=sample_session)
            mock_get_session_service.return_value = mock_session_svc

            mock_turn_svc = MagicMock()
            mock_turn_svc.get_file_diff = AsyncMock(
                return_value="--- a/file.py\n+++ b/file.py\n@@ -1 +1 @@\n-old\n+new"
            )
            mock_get_turn_service.return_value = mock_turn_svc

            response = await async_client.get(
                "/api/session/test-session-001/turns/turn-001/file-diff?path=/tmp/file.py",
                headers=auth_headers,
            )
            assert response.status_code == 200
            data = response.json()
            assert "diff" in data["data"]
            assert "+new" in data["data"]["diff"]
