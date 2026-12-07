"""Phase 3 / Task 3.2：``/pause`` 与 ``/resume`` 内置命令。

对应 plans/agent-pause-mechanism-plan.md Task 3.2：

* ``/pause`` 无条件把状态置为 ``paused`` 并**落库**（不是只改内存）；
* 下限语义：不传参用全局下限，``/pause 1``（下限 3）⇒ 3，``/pause 5``（下限 3）⇒ 5；
* ``/resume`` 是唯一回落点：``is_paused=False``、``status=idle``、reason 清空；
* 开关关闭时明确拒绝；两个命令都被命令加载器自动发现。
"""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, MagicMock

import pytest

from broca.agent_pause import PauseController, WakeSource
from broca.commands.base import CommandContext


# ══════════════════════════════════════════════════════════════════════
# Helpers
# ══════════════════════════════════════════════════════════════════════


def _make_agent(
    *,
    agent_id: str = "agent-cmd-test",
    min_timeout: float = 0.5,
    enabled: bool = True,
):
    """最小 Agent（跳过 create()，不连 socket），status 落库可读回。"""
    from broca.agent import Agent

    agent = Agent.__new__(Agent)
    agent.config = MagicMock()
    agent.config.execution_config.agent_pause_min_timeout = min_timeout
    agent.config.execution_config.agent_pause_enabled = enabled
    agent.config.execution_config.bash_background_auto_notify = True
    agent.config.execution_config.execution_mode = "non_blocking"
    agent.config.save_history = True
    agent.llm_client = MagicMock()
    agent.session_manager = MagicMock()
    agent.session_manager.session_id = "sess-cmd-test"

    status_store: dict[str, str] = {}

    async def _update_status(aid, new_status):
        status_store[aid] = new_status

    agent.session_manager.agent_service.update_agent_status = AsyncMock(
        side_effect=_update_status
    )
    agent._status_store = status_store
    agent.agent_id = agent_id
    agent.name = "cmd-test-agent"
    agent.role = "assistant"
    agent.status = Agent.STATUS_IDLE
    agent.session_id = "sess-cmd-test"
    agent.turn_id = None
    agent.message_queue = asyncio.Queue(maxsize=5)
    agent._abort_task = None
    agent.running = False
    agent._run_lock = asyncio.Lock()
    agent.context_compressor = None
    agent.persistent_memory_manager = None
    agent.messenger = None
    agent._seen_message_ids = set()
    agent._DEDUP_MAX_SIZE = 2000
    agent.pause_controller = PauseController(agent.agent_id, min_timeout=min_timeout)
    return agent


def _ctx(agent) -> CommandContext:
    return CommandContext(
        workspace=".",
        session_id=agent.session_id,
        agent_id=agent.agent_id,
        agent=agent,
        context=None,
    )


def _persisted_status(agent) -> str | None:
    return agent._status_store.get(agent.agent_id)


async def _expire_now(agent) -> str:
    """把 deadline 拉到"此刻"，等价于"到点了"，避免测试真的睡好几秒。

    ``effective_timeout`` 的决定性断言已经在前面完成；这里只验证
    "到点 ⇒ 回到 idle" 这条路径。
    """
    loop = asyncio.get_running_loop()
    agent.pause_controller._deadline = loop.time()
    source = await agent.pause_controller.wait_for_wakeup()
    await agent.resume(source=source)
    return source


# ══════════════════════════════════════════════════════════════════════
# A. /pause
# ══════════════════════════════════════════════════════════════════════


class TestPauseCommand:
    @pytest.mark.asyncio
    async def test_pause_command_sets_paused_flag_and_status(self):
        """AC: `is_paused is True` **且** DB `agent_status == "paused"`。"""
        from broca.commands.builtin.pause import PauseCommand

        agent = _make_agent(min_timeout=0.5)
        result = await PauseCommand().execute("2", _ctx(agent))

        assert result.type == "text"
        assert result.value == "Agent paused for 2s"
        assert agent.pause_controller.is_paused is True
        assert agent.status == "paused"
        assert _persisted_status(agent) == "paused"
        agent.session_manager.agent_service.update_agent_status.assert_awaited_once_with(
            agent.agent_id, "paused"
        )

    @pytest.mark.asyncio
    async def test_pause_command_uses_min_timeout_when_no_arg(self):
        """AC: 不带参 ⇒ 用全局下限（2s），约 2s 后恢复 idle（真实等待到点路径）。"""
        from broca.commands.builtin.pause import PauseCommand

        agent = _make_agent(min_timeout=2.0)
        result = await PauseCommand().execute("", _ctx(agent))

        assert result.value == "Agent paused for 2s"
        assert agent.pause_controller.effective_timeout == 2.0
        assert _persisted_status(agent) == "paused"

        source = await asyncio.wait_for(
            agent.pause_controller.wait_for_wakeup(), timeout=4.0
        )
        await agent.resume(source=source)

        assert source == WakeSource.TIMEOUT
        assert agent.pause_controller.is_paused is False
        assert agent.pause_controller.reasons == frozenset()
        assert agent.status == "idle"
        assert _persisted_status(agent) == "idle"

    @pytest.mark.asyncio
    async def test_pause_command_argument_below_min_is_raised_to_min(self):
        """AC: `/pause 1`（下限 3）⇒ `effective_timeout == 3`，回显 3s（不是 1s）。"""
        from broca.commands.builtin.pause import PauseCommand

        agent = _make_agent(min_timeout=3.0)
        result = await PauseCommand().execute("1", _ctx(agent))

        assert agent.pause_controller.effective_timeout == 3.0
        assert result.value == "Agent paused for 3s"
        assert 2.5 <= agent.pause_controller.remaining_seconds <= 3.0

        source = await _expire_now(agent)
        assert source == WakeSource.TIMEOUT
        assert agent.status == "idle"
        assert _persisted_status(agent) == "idle"

    @pytest.mark.asyncio
    async def test_pause_command_argument_above_min_is_used(self):
        """AC: `/pause 5`（下限 3）⇒ `effective_timeout == 5`。"""
        from broca.commands.builtin.pause import PauseCommand

        agent = _make_agent(min_timeout=3.0)
        result = await PauseCommand().execute("5", _ctx(agent))

        assert agent.pause_controller.effective_timeout == 5.0
        assert result.value == "Agent paused for 5s"
        assert 4.5 <= agent.pause_controller.remaining_seconds <= 5.0

        source = await _expire_now(agent)
        assert source == WakeSource.TIMEOUT
        assert _persisted_status(agent) == "idle"

    @pytest.mark.asyncio
    async def test_pause_command_refuses_when_disabled(self):
        """AC: 开关关闭 ⇒ 明确拒绝 + 状态未变。"""
        from broca.commands.builtin.pause import PauseCommand

        agent = _make_agent(enabled=False)
        result = await PauseCommand().execute("5", _ctx(agent))

        assert result.type == "error"
        assert "disabled by configuration" in result.value
        assert agent.pause_controller.is_paused is False
        assert agent.status == "idle"
        assert _persisted_status(agent) is None
        agent.session_manager.agent_service.update_agent_status.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_pause_command_rejects_non_numeric_argument(self):
        """防御：非数字参数给出用法提示，不进入暂停。"""
        from broca.commands.builtin.pause import PauseCommand

        agent = _make_agent()
        result = await PauseCommand().execute("soon", _ctx(agent))

        assert result.type == "error"
        assert "Usage: /pause [seconds]" in result.value
        assert agent.pause_controller.is_paused is False


# ══════════════════════════════════════════════════════════════════════
# B. /resume
# ══════════════════════════════════════════════════════════════════════


class TestResumeCommand:
    @pytest.mark.asyncio
    async def test_resume_command_clears_paused_and_sets_idle(self):
        """AC: `/resume` 后 `is_paused False`、`status idle`、reason 清空。"""
        from broca.commands.builtin.resume import ResumeCommand

        agent = _make_agent(min_timeout=5.0)
        await agent.pause("manual", timeout=5, detail="user command")
        assert agent.pause_controller.is_paused is True
        assert _persisted_status(agent) == "paused"

        result = await ResumeCommand().execute("", _ctx(agent))

        assert result.value == "Agent resumed"
        assert agent.pause_controller.is_paused is False
        assert agent.pause_controller.reasons == frozenset()
        assert agent.pause_controller.paused_since is None
        assert agent.pause_controller.last_wake_source == WakeSource.MANUAL
        assert agent.status == "idle"
        assert _persisted_status(agent) == "idle"

    @pytest.mark.asyncio
    async def test_resume_command_is_idempotent_when_not_paused(self):
        """未暂停时 `/resume` 不报错、不变状态。"""
        from broca.commands.builtin.resume import ResumeCommand

        agent = _make_agent()
        result = await ResumeCommand().execute("", _ctx(agent))

        assert result.value == "Agent resumed"
        assert agent.pause_controller.is_paused is False
        assert agent.status == "idle"


# ══════════════════════════════════════════════════════════════════════
# C. 命令自动发现
# ══════════════════════════════════════════════════════════════════════


class TestCommandDiscovery:
    def test_pause_resume_commands_are_discovered(self, tmp_path):
        """AC: 两个命令都被 loader 自动发现（name/type/描述来自 command.md）。"""
        from broca.commands.loader import load_all_commands
        from broca.commands.registry import CommandRegistry

        registry = CommandRegistry()
        load_all_commands(registry, str(tmp_path))

        assert registry.has("pause"), "pause command was not discovered"
        assert registry.has("resume"), "resume command was not discovered"

        pause_cmd = registry.get("pause")
        resume_cmd = registry.get("resume")

        assert pause_cmd.type == "local"
        assert resume_cmd.type == "local"
        assert pause_cmd.is_hidden is False
        assert resume_cmd.is_hidden is False
        # 文档要写明"暂停时长不短于全局下限"，否则用户不知道 /pause 1 会被抬到 3
        assert "execution.agent_pause_min_timeout" in pause_cmd.description
        assert pause_cmd.show_result is True
        assert resume_cmd.show_result is True
