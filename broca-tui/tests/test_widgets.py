"""
Tests for broca_tui.widgets module — Updated for 简洁模式 (TurnCard).

Covers:
- TurnCard: rendering with various TurnSummary states
- TurnCard: simplified status mapping (active/completed/error)
- TurnCard: formatting (duration, tool stats, agent name)
- ChatInput: _send_message @mention parsing
"""



import pytest

from broca_tui.stores.chat_store import TurnSummary
from broca_tui.widgets.message.turn_card import TurnCard
from tests._themed_app import ThemedApp

# ============================================================================
# TurnSummary creation helper
# ============================================================================

def make_turn(**kwargs):
    """Create a TurnSummary with sensible defaults."""
    defaults = {
        "turn_id": "test-turn-1",
        "sequence_number": 1,
        "agent_id": "agent-1",
        "agent_name": "TestAgent",
        "user_message": "Hello",
        "status": "completed",
        "current_tool": None,
        "current_file_path": None,
        "current_todo_list": [],
        "total_duration": 12.5,
        "total_steps": 5,
        "tool_call_stats": [],
        "final_response": "Here is the result.",
        "reasoning_content": "",
        "is_active": False,
        "started_at": 0.0,
        "created_at": "2024-01-01T00:00:00",
        "last_message_id": "msg-1",
    }
    defaults.update(kwargs)
    return TurnSummary(**defaults)


# ============================================================================
# TurnCard static/helper method tests
# ============================================================================

class TestTurnCardStatus:
    """Test TurnCard status simplification logic."""

    def test_status_completed(self):
        """Completed turn should return 'completed'."""
        turn = make_turn(status="completed")
        card = TurnCard(turn)
        assert card._get_simplified_status() == "completed"
        assert card._get_status_text() == "已完成"

    def test_status_error(self):
        """Error turn should return 'error'."""
        turn = make_turn(status="error")
        card = TurnCard(turn)
        assert card._get_simplified_status() == "error"
        assert card._get_status_text() == "中断"

    def test_status_active(self):
        """Active/thinking/calling_tool all simplify to 'active'."""
        for status in ("active", "thinking", "calling_tool"):
            turn = make_turn(status=status)
            card = TurnCard(turn)
            assert card._get_simplified_status() == "active", f"Status '{status}' should simplify to 'active'"
            assert card._get_status_text() == "进行中"

    def test_status_unknown(self):
        """Unknown status should fall back to '未知'."""
        turn = make_turn(status="unknown_status")
        card = TurnCard(turn)
        assert card._get_simplified_status() == "active"
        assert card._get_status_text() == "进行中"


class TestTurnCardDuration:
    """Test TurnCard duration formatting."""

    def test_duration_seconds(self):
        """Less than 60 seconds shows 'Xs'."""
        turn = make_turn(total_duration=5.2)
        card = TurnCard(turn)
        assert card._get_formatted_duration() == "5s"

    def test_duration_exact_minute(self):
        """Exactly 60 seconds shows '1分0秒'."""
        turn = make_turn(total_duration=60.0)
        card = TurnCard(turn)
        assert card._get_formatted_duration() == "1分0秒"

    def test_duration_minutes_seconds(self):
        """Minutes and seconds format."""
        turn = make_turn(total_duration=125.7)
        card = TurnCard(turn)
        assert card._get_formatted_duration() == "2分6秒"


class TestTurnCardToolExecution:
    """Test TurnCard tool execution detection and formatting."""

    def test_no_tool_execution(self):
        """Turn without tool calls should not show execution section."""
        turn = make_turn(tool_call_stats=[], current_tool=None,
                         current_file_path=None, current_todo_list=[])
        card = TurnCard(turn)
        assert card._has_tool_execution() is False

    def test_has_tool_stats(self):
        """Turn with tool call stats should show execution section."""
        turn = make_turn(tool_call_stats=[{"toolName": "read_file", "count": 2}])
        card = TurnCard(turn)
        assert card._has_tool_execution() is True

    def test_has_current_tool(self):
        """Turn with current tool should show execution section."""
        turn = make_turn(current_tool="read_file")
        card = TurnCard(turn)
        assert card._has_tool_execution() is True

    def test_tool_stats_text(self):
        """Tool stats formatting."""
        turn = make_turn(tool_call_stats=[
            {"toolName": "read_file", "count": 2},
            {"toolName": "edit_file", "count": 1},
        ])
        card = TurnCard(turn)
        assert card._get_tool_stats_text() == "read_file (2次), edit_file (1次)"

    def test_file_path_shown_for_file_tools(self):
        """File path shown only for read_file/edit_file/write_file tools."""
        for tool in ("read_file", "edit_file", "write_file"):
            turn = make_turn(current_tool=tool, current_file_path="/path/to/file.py")
            card = TurnCard(turn)
            assert card._show_file_path() is True

    def test_file_path_hidden_for_other_tools(self):
        """File path hidden for non-file tools."""
        turn = make_turn(current_tool="web_search", current_file_path="/path/to/file.py")
        card = TurnCard(turn)
        assert card._show_file_path() is False

    def test_todo_list_shown(self):
        """Todo list shown when todos exist."""
        turn = make_turn(current_todo_list=[
            {"name": "Task 1", "status": "completed"},
            {"name": "Task 2", "status": "pending"},
        ])
        card = TurnCard(turn)
        assert card._show_todo_list() is True

    def test_todo_list_hidden_when_empty(self):
        """Todo list hidden when empty."""
        turn = make_turn(current_todo_list=[])
        card = TurnCard(turn)
        assert card._show_todo_list() is False


class TestTurnCardAgentName:
    """Test TurnCard agent name resolution."""

    def test_name_from_map(self):
        """Agent name from agent_name_map should take priority."""
        turn = make_turn(agent_id="agent-1", agent_name="BackendAgent")
        card = TurnCard(turn, agent_name_map={"agent-1": "FrontendAgent"})
        assert card._get_agent_display_name() == "FrontendAgent"

    def test_name_from_turn(self):
        """Agent name from turn when map has no entry."""
        turn = make_turn(agent_id="agent-1", agent_name="BackendAgent")
        card = TurnCard(turn, agent_name_map={})
        assert card._get_agent_display_name() == "BackendAgent"

    def test_name_fallback_to_id(self):
        """Agent ID when no name is available."""
        turn = make_turn(agent_id="agent-1", agent_name="")
        card = TurnCard(turn, agent_name_map={})
        assert card._get_agent_display_name() == "agent-1"

    def test_empty_agent_name_map(self):
        """Empty agent_name_map should not cause errors."""
        turn = make_turn(agent_id="agent-1", agent_name="Agent")
        card = TurnCard(turn, agent_name_map=None)
        assert card._get_agent_display_name() == "Agent"


class TestTurnCardUndo:
    """Test TurnCard undo capability detection."""

    def test_can_undo_completed_with_last_message(self):
        """Completed turn with last_message_id should be undoable."""
        turn = make_turn(status="completed", last_message_id="msg-1")
        card = TurnCard(turn)
        assert card._can_undo() is True

    def test_cannot_undo_no_last_message(self):
        """Completed turn without last_message_id should not be undoable."""
        turn = make_turn(status="completed", last_message_id=None)
        card = TurnCard(turn)
        assert card._can_undo() is False

    def test_cannot_undo_active(self):
        """Active turn should not be undoable."""
        turn = make_turn(status="active", last_message_id="msg-1")
        card = TurnCard(turn)
        assert card._can_undo() is False

    def test_error_turn_with_last_message_is_undoable(self):
        """Error turn with last_message_id should be undoable.

        与 Web 端（packages/features/src/components/message/TurnCard.vue 的
        canUndo）保持一致：status 为 completed **或** error 且存在
        last_message_id 时可撤销——失败轮次同样需要能回退。
        """
        turn = make_turn(status="error", last_message_id="msg-1")
        card = TurnCard(turn)
        assert card._can_undo() is True


# ============================================================================
# OrchestrationBanner tests
# ============================================================================

class TestOrchestrationBanner:
    """Test OrchestrationBanner widget."""

    def test_banner_imports(self):
        """Test that OrchestrationBanner can be imported."""
        from broca_tui.widgets.layout.orchestration_banner import OrchestrationBanner
        assert OrchestrationBanner is not None

    def test_banner_has_navigate_message(self):
        """Test that OrchestrationBanner has NavigateToCrew message."""
        from broca_tui.widgets.layout.orchestration_banner import OrchestrationBanner
        assert hasattr(OrchestrationBanner, 'NavigateToCrew')

    def test_banner_has_css(self):
        """Test that OrchestrationBanner has DEFAULT_CSS defined."""
        from broca_tui.widgets.layout.orchestration_banner import OrchestrationBanner
        assert OrchestrationBanner.DEFAULT_CSS is not None
        assert len(OrchestrationBanner.DEFAULT_CSS) > 0

    def test_banner_accepts_session_id(self):
        """Test that OrchestrationBanner accepts session_id."""
        from broca_tui.widgets.layout.orchestration_banner import OrchestrationBanner
        banner = OrchestrationBanner(session_id="test-session")
        assert banner._session_id == "test-session"

    def test_banner_compose_structure(self):
        """Test that OrchestrationBanner compose method exists and yields widgets."""
        import inspect

        from broca_tui.widgets.layout.orchestration_banner import OrchestrationBanner
        # Verify compose is a generator (yields widgets)
        assert inspect.isgeneratorfunction(OrchestrationBanner.compose)
        # Verify it composes correctly by checking the source
        src = inspect.getsource(OrchestrationBanner.compose)
        assert "btn-view-crew" in src
        assert "Agent 编排会话" in src
        assert "只读模式" in src

    def test_banner_navigate_message(self):
        """Test that NavigateToCrew message carries session_id."""
        from broca_tui.widgets.layout.orchestration_banner import OrchestrationBanner
        msg = OrchestrationBanner.NavigateToCrew(session_id="test-session")
        assert msg.session_id == "test-session"


# ============================================================================
# AgentConfigDialog tests (dynamic provider/model loading)
# ============================================================================

class TestAgentConfigDialog:
    """Test that AgentConfigDialog loads provider/model from backend config.

    对应 bug 修复：provider / model 下拉列表必须来自后端
    GET /api/config/llm/providers 与 /api/config/llm/models/{provider}，
    而不是硬编码的固定列表。
    """

    def test_compose_no_legacy_hardcoded_values(self):
        """Dialog compose 中不应再包含旧的硬编码 provider/model 列表。"""
        import inspect

        from broca_tui.widgets.dialogs.agent_config import AgentConfigDialog

        src = inspect.getsource(AgentConfigDialog.compose)
        # 旧的硬编码 provider / model 不应再出现
        for old in ("openai", "anthropic", "google", "azure",
                    "gpt-4", "gpt-3.5-turbo", "claude-3-opus", "claude-3-sonnet"):
            assert old not in src, f"硬编码 '{old}' 仍存在于 compose 源码中"

    @pytest.mark.asyncio
    async def test_on_mount_loads_providers_from_api(self):
        """on_mount 应从 get_llm_providers 动态加载 provider 选项。"""
        from unittest.mock import AsyncMock, patch

        from broca_tui.widgets.dialogs.agent_config import AgentConfigDialog

        provider_data = [
            {"id": "deepseek", "name": "DeepSeek"},
            {"id": "nvidia", "name": "NVIDIA"},
            {"id": "z-ai", "name": "Z-AI"},
        ]
        model_data = [
            {"id": "deepseek-v4-flash", "name": "deepseek-v4-flash"},
            {"id": "deepseek-v4-pro", "name": "deepseek-v4-pro"},
        ]

        class DialogApp(ThemedApp):
            def on_mount(self):
                self.push_screen(
                    AgentConfigDialog({"name": "TestAgent", "agent_id": "ag-1"})
                )

        with patch("broca_tui.api.session.SessionAPI.get_llm_providers",
                   AsyncMock(return_value=provider_data)), \
             patch("broca_tui.api.session.SessionAPI.get_llm_models",
                   AsyncMock(return_value=model_data)):
            app = DialogApp()
            async with app.run_test() as pilot:
                await pilot.pause()
                dialog = app.screen
                from textual.widgets import Select
                provider_select = dialog.query_one("#provider-select", Select)
                options = provider_select._options
                ids = [o[1] if isinstance(o, tuple) else o.value
                       for o in options]
                # 选项来自后端 API，且包含 deepseek / nvidia / z-ai
                assert "deepseek" in ids
                assert "nvidia" in ids
                assert "z-ai" in ids
                # 不应包含旧的硬编码 provider
                assert "openai" not in ids

    @pytest.mark.asyncio
    async def test_provider_change_loads_models(self):
        """切换 provider 时应动态加载对应模型的列表。"""
        from unittest.mock import AsyncMock, patch

        from textual.widgets import Select

        from broca_tui.widgets.dialogs.agent_config import AgentConfigDialog

        provider_data = [
            {"id": "nvidia", "name": "NVIDIA"},
            {"id": "z-ai", "name": "Z-AI"},
        ]
        # z-ai 的模型列表
        zai_models = [
            {"id": "glm-4.7", "name": "glm-4.7"},
        ]

        class DialogApp(ThemedApp):
            def on_mount(self):
                self.push_screen(AgentConfigDialog({"name": "A", "agent_id": "a1"}))

        with patch("broca_tui.api.session.SessionAPI.get_llm_providers",
                   AsyncMock(return_value=provider_data)), \
             patch("broca_tui.api.session.SessionAPI.get_llm_models",
                   AsyncMock(return_value=zai_models)) as mock_models:
            app = DialogApp()
            async with app.run_test() as pilot:
                await pilot.pause()
                dialog = app.screen
                provider_select = dialog.query_one("#provider-select", Select)
                # 切换到 z-ai provider
                provider_select.value = "z-ai"
                await pilot.pause()
                model_select = dialog.query_one("#model-select", Select)
                assert mock_models.await_count >= 1
                # 最近一次调用使用 z-ai provider
                assert mock_models.await_args.args[0] == "z-ai"
                # 模型选项包含 glm-4.7
                ids = [o[1] if isinstance(o, tuple) else o.value
                       for o in model_select._options]
                assert "glm-4.7" in ids


# ============================================================================
# AgentCard paused visibility (agent-pause-mechanism / Task 3.3)
# ============================================================================

def make_agent_card(**kwargs):
    """Create an AgentCard payload with sensible defaults."""
    defaults = {
        "agent_id": "a-paused",
        "session_id": "s-1",
        "name": "Paused Agent",
        "role": "code_assistant",
        "description": "",
        "agent_status": "paused",
        "total_llm_calls": 3,
        "last_context_length": 1024,
        "total_input_tokens": 10,
        "total_output_tokens": 20,
    }
    defaults.update(kwargs)
    return defaults


class TestAgentCardPausedStatus:
    """暂停状态必须「看得见」：文案 + 真的挂上的 CSS 类。

    只加 `.agent-status.paused` 配色规则不够 —— 若 compose 没把 `paused` 拼进
    `classes`，规则就是死代码，用户看到的还是默认颜色。这里把两者一起固定。
    """

    def test_status_display_text(self):
        """`_get_status_display("paused")` 返回「已暂停」（不带前缀符号）。"""
        from broca_tui.widgets.layout.agent_card import AgentCard

        assert AgentCard._get_status_display("paused") == "已暂停"
        # 状态文案不再带 ●/▶/⏸ 之类的前缀符号（Web 的圆点是独立的 span，
        # 终端里靠文字颜色 + tint 底色区分）。这条断言防止符号被悄悄加回来。
        for status in ("idle", "running", "busy", "connecting", "paused", "disconnected"):
            text = AgentCard._get_status_display(status)
            assert text[0].isalnum() or "\u4e00" <= text[0] <= "\u9fff", (status, text)

    def test_theme_has_paused_rule(self):
        """主题里必须有 `.agent-status.paused` 的配色规则（配合上面的挂类断言）。"""
        from pathlib import Path

        import broca_tui

        tcss = Path(broca_tui.__file__).parent / "theme" / "app.tcss"
        assert ".agent-status.paused" in tcss.read_text(encoding="utf-8")

    @pytest.mark.asyncio
    async def test_paused_card_mounts_label_and_class(self):
        """挂载 1 个 paused 卡片：Label 文案为「已暂停」且带 `paused` 类。"""
        from textual.widgets import Label

        from broca_tui.widgets.layout.agent_card import AgentCard

        class CardApp(ThemedApp):
            def compose(self):
                yield AgentCard(make_agent_card())

        app = CardApp()
        async with app.run_test() as pilot:
            await pilot.pause()
            card = app.query_one(AgentCard)
            label = card.query_one(".agent-status", Label)
            assert str(label.render()) == "已暂停"
            assert "paused" in label.classes
            # 旧状态类不能残留（classes 是整体替换的）
            assert "idle" not in label.classes

    @pytest.mark.asyncio
    async def test_status_update_switches_class_to_paused(self):
        """运行中 → 暂停时，in-place 更新也要切文案 + 换类。"""
        from textual.widgets import Label

        from broca_tui.widgets.layout.agent_card import AgentCard

        agent = make_agent_card(agent_status="running")

        class CardApp(ThemedApp):
            def compose(self):
                yield AgentCard(agent)

        app = CardApp()
        async with app.run_test() as pilot:
            await pilot.pause()
            card = app.query_one(AgentCard)
            label = card.query_one(".agent-status", Label)
            assert "running" in label.classes

            card._agent["agent_status"] = "paused"
            card._update_status_display()
            await pilot.pause()

            assert str(label.render()) == "已暂停"
            assert "paused" in label.classes
            assert "running" not in label.classes
