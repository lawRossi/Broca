"""Phase 3 / Task 3.1：``agent_pause`` 工具（唯一动作 wait，自管理超时）。

对应 plans/agent-pause-mechanism-plan.md Task 3.1：

* **下限语义**：``effective = max(agent_pause_min_timeout, timeout)``，工具值只能往上抬；
* **工具自管理超时**：``_should_skip_timeout("agent_pause", ...) is True``，外层
  ``tool_call_timeout`` 不得掐断一次合法等待；
* **落库可见**：等待期间 DB ``agent_status == "paused"``（不是只改 controller 标志）；
* **不吞不重**：``USER_MESSAGE`` 唤醒后消息仍在队列（``message_source.drain()`` 取得到），
  ``AGENT_NOTIFY(background_job)`` 唤醒后已被工具消费、无残留；
* **无死循环豁免**：同 turn 内 3 次**参数完全相同**的调用 ⇒ ``DEAD_LOOP``；
  ``reason`` 不同 ⇒ ``COMPLETED``（重复的是"参数"，不是"同一个工具"）；
* **集成缝**：真实 ``Scheduler`` 起的后台命令结束能唤醒真实的 ``agent_pause(wait)``。
"""

from __future__ import annotations

import asyncio
import json
import re
import shlex
import sys
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
import pytest_asyncio

from broca.agent_pause import PauseController, PauseReason, WakeSource, agent_wake_registry
from broca.components.loop_engine import ExecutionStatus
from broca.loop_engine.hooks.dead_loop_hook import DeadLoopHook
from broca.process_manager import ProcessManager
from broca.session.models import Message, MessageRole, MessageType
from broca.tests.test_engine_dispatch import TOOL_OK, _engine
from broca.tests.test_engine_orchestration import _llm_ok, _tool_call, _user_message
from broca.tools.agent_pause import AgentPause
from broca.tools.tool import ToolCallContext, ToolStatus


# ══════════════════════════════════════════════════════════════════════
# Helpers / fixtures
# ══════════════════════════════════════════════════════════════════════


def _python(code: str) -> str:
    """构造跨平台 ``python -c "<code>"``（用当前解释器，保证 venv 可用）。"""
    return f"{shlex.quote(sys.executable)} -c {shlex.quote(code)}"


@pytest.fixture(autouse=True)
def _isolate_process_outputs(tmp_path, monkeypatch):
    """把 ProcessManager 输出目录挪到 tmp，避免污染仓库 ``.broca/``。"""
    out = tmp_path / "process_outputs"
    out.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(ProcessManager, "OUTPUT_DIR", out, raising=False)
    return out


def _make_agent(
    *,
    agent_id: str = "agent-pause-tool",
    min_timeout: float = 0.5,
    queue_size: int = 5,
    enabled: bool = True,
    notifications: bool = True,
    tool_call_timeout: float = 120,
):
    """最小 Agent（跳过 create()，不连 socket），status 落库可读回。"""
    from broca.agent import Agent

    agent = Agent.__new__(Agent)
    agent.config = MagicMock()
    agent.config.execution_config.agent_pause_min_timeout = min_timeout
    agent.config.execution_config.agent_pause_enabled = enabled
    agent.config.execution_config.bash_background_auto_notify = notifications
    agent.config.execution_config.execution_mode = "non_blocking"
    agent.config.execution_config.tool_call_timeout = tool_call_timeout
    agent.config.save_history = True
    agent.llm_client = MagicMock()
    agent.session_manager = MagicMock()
    agent.session_manager.session_id = "sess-pause-tool"

    status_store: dict[str, str] = {}

    async def _update_status(aid, new_status):
        status_store[aid] = new_status

    agent.session_manager.agent_service.update_agent_status = AsyncMock(
        side_effect=_update_status
    )
    agent._status_store = status_store
    agent.agent_id = agent_id
    agent.name = "pause-tool-agent"
    agent.role = "assistant"
    agent.status = Agent.STATUS_IDLE
    agent.session_id = "sess-pause-tool"
    agent.turn_id = None
    agent.message_queue = asyncio.Queue(maxsize=queue_size)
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


def _ctx(agent):
    ctx = ToolCallContext()
    ctx.agent = agent
    ctx.workspace = "."
    ctx.session_id = getattr(agent, "session_id", None) if agent else None
    ctx.agent_id = getattr(agent, "agent_id", None) if agent else None
    ctx.turn_id = "turn-1"
    return ctx


def _persisted_status(agent) -> str | None:
    return agent._status_store.get(agent.agent_id)


def _user_message(content: str = "hi there", msg_id: str = "msg-user-1"):
    return Message(
        message_id=msg_id,
        message_type=MessageType.USER_MESSAGE,
        role=MessageRole.USER,
        data={"content": content},
    )


def _agent_notify(content: str = "peer ready", msg_id: str = "msg-peer-1"):
    return Message(
        message_id=msg_id,
        message_type=MessageType.AGENT_NOTIFY,
        role=MessageRole.USER,
        data={"source_agent": "peer", "content": content},
    )


def _wait_args(reason: str = "waiting for peer reply", timeout=None) -> str:
    # 新 schema 没有 ``action`` 了：常规调用只传 reason（+ 可选 timeout）。
    # 遗留的 ``action="wait"`` 容忍性由 TestAgentPauseHasNoStatusAction 单独守。
    payload = {"reason": reason}
    if timeout is not None:
        payload["timeout"] = timeout
    return json.dumps(payload)


async def _await_job_finished(scheduler, job_id: str, timeout: float = 20.0) -> None:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while job_id in scheduler._job_process_map:
        if loop.time() > deadline:
            raise AssertionError(f"background job {job_id} did not finish in {timeout}s")
        await asyncio.sleep(0.02)


@pytest_asyncio.fixture
async def scheduler_ctx():
    """真实 Scheduler 单例（服务层替身）：用于后台 job 唤醒的集成缝。"""
    import broca.scheduler as scheduler_module

    s = scheduler_module.Scheduler()
    s.__dict__.pop("_send_message_to_agent", None)
    s.job_service = MagicMock()
    s.job_service.create_job = AsyncMock()
    s.job_service.update_next_run_time = AsyncMock()
    s.job_service.get = AsyncMock(return_value=None)
    s.execution_service = MagicMock()
    s.execution_service.create_execution = AsyncMock()
    s._job_process_map.clear()
    s._job_notify_map.clear()
    s._job_agent_map.clear()

    created = []

    def _register(agent):
        agent_wake_registry.register(agent)
        created.append(agent)
        return agent

    try:
        yield s, _register
    finally:
        pm = ProcessManager()
        for process_id in list(s._job_process_map.values()):
            try:
                await pm.stop_process(process_id, force=True)
            except Exception:
                pass
        for agent in created:
            agent_wake_registry.unregister(agent.agent_id)
        s._job_process_map.clear()
        s._job_notify_map.clear()
        s._job_agent_map.clear()


# ══════════════════════════════════════════════════════════════════════
# A. action=wait —— 阻塞 / 唤醒 / 落库 / 不吞消息
# ══════════════════════════════════════════════════════════════════════


class TestAgentPauseWait:
    @pytest.mark.asyncio
    async def test_wait_blocks_until_woken(self):
        """AC: 无事件时持续阻塞；收到一条 agent 消息后 1s 内返回，含来源。"""
        agent = _make_agent(min_timeout=5.0)
        tool = AgentPause()
        loop = asyncio.get_running_loop()

        started = loop.time()
        task = asyncio.create_task(
            tool.execute(_wait_args("waiting for peer reply", 5), _ctx(agent))
        )

        await asyncio.sleep(0.2)
        assert task.done() is False, "agent_pause(wait) returned before any wake-up"
        assert agent.pause_controller.is_paused is True

        await agent._receive_message(_agent_notify("peer ready"))
        result = await asyncio.wait_for(task, timeout=2.0)
        elapsed = loop.time() - started

        assert result.status == ToolStatus.SUCCESS
        assert "Woke up: agent_message" in result.content
        assert elapsed < 1.0, f"wake-up took {elapsed:.2f}s (AC: < 1s)"
        assert agent.pause_controller.is_paused is False

    @pytest.mark.asyncio
    async def test_result_does_not_echo_reason_or_queue_size(self):
        """★ AC: 结果只回「为什么醒 / 等了多久」。

        ``reason`` 已经在调用参数里，回显纯属重复；``queued_messages``（消息队列
        积压条数）与「这次等待是否值得」无关，已删除 —— 两者都不许回到结果里。
        """
        agent = _make_agent(min_timeout=5.0)
        tool = AgentPause()
        # 队列里压几条消息，确保「排队条数」真有可报的值（否则断言是空转）
        for i in range(3):
            await agent.message_queue.put(_user_message(f"queued-{i}", msg_id=f"q-{i}"))
        assert agent.message_queue.qsize() == 3

        reason = "waiting for the build of module X"
        task = asyncio.create_task(tool.execute(_wait_args(reason, 5), _ctx(agent)))
        await asyncio.sleep(0.05)
        await agent._receive_message(_agent_notify("peer ready"))
        result = await asyncio.wait_for(task, timeout=2.0)

        assert result.status == ToolStatus.SUCCESS
        assert result.content.startswith("Woke up: agent_message")
        assert reason not in result.content
        assert "reason:" not in result.content
        assert "queued_messages" not in result.content
        assert "qsize" not in result.content

    @pytest.mark.asyncio
    async def test_wait_returns_background_notice_content(self):
        """AC: 后台通知唤醒 ⇒ 结果含 job_id + 输出预览，且通知已被摘走。"""
        agent = _make_agent(min_timeout=5.0)
        tool = AgentPause()
        loop = asyncio.get_running_loop()

        task = asyncio.create_task(
            tool.execute(_wait_args("waiting for job job-42", 5), _ctx(agent))
        )
        await asyncio.sleep(0.05)

        wake_started = loop.time()
        await agent.deliver_background_notice(
            job_id="job-42",
            content=(
                "[Background job finished] job_id: job-42\nexit_code: 0\n"
                "output_preview: DONE"
            ),
            payload={"exit_code": 0},
        )
        result = await asyncio.wait_for(task, timeout=2.0)
        elapsed = loop.time() - wake_started

        assert result.status == ToolStatus.SUCCESS
        assert "Woke up: background_job" in result.content
        assert "job-42" in result.content
        assert "DONE" in result.content
        # 内容已经作为工具结果返回 ⇒ 队列里不得残留（否则 turn 结束后会再开一轮）
        assert agent._take_background_notices() == []
        assert elapsed < 2.0

    @pytest.mark.asyncio
    async def test_wait_sets_persisted_paused_status(self):
        """★ AC: 等待期间 DB ``agent_status == "paused"``（不是只断言 controller 标志）。

        语境必须与生产一致：``agent_pause(wait)`` 只在 turn 内被调用，此时
        ``agent.status == running``。这一点是**撤销测试**的前提——``pause()`` 若被
        改回"仅非 running 时置位"（v3 的真实 bug），本用例必须变红；若这里把 agent
        置于 idle，那个 bug 会被掩盖（Task 4.1 变异 M1 揭示）。
        """
        agent = _make_agent(min_timeout=5.0)
        agent.status = agent.STATUS_RUNNING
        tool = AgentPause()

        task = asyncio.create_task(
            tool.execute(_wait_args("waiting for job", 5), _ctx(agent))
        )
        await asyncio.sleep(0.15)

        assert agent.pause_controller.is_paused is True
        first_calls = agent.session_manager.agent_service.update_agent_status.call_args_list
        assert first_calls, "pause() must persist the status"
        assert first_calls[0].args == (agent.agent_id, "paused")
        assert _persisted_status(agent) == "paused"

        await agent._receive_message(_agent_notify("done"))
        await asyncio.wait_for(task, timeout=2.0)

        # 唤醒后回落 idle（没有 turn 在执行）
        assert _persisted_status(agent) == "idle"

    @pytest.mark.asyncio
    async def test_wait_does_not_swallow_message_source_messages(self):
        """AC: USER_MESSAGE 唤醒后仍能被 drain 取到；后台通知唤醒后无残留。"""
        tool = AgentPause()

        # 1) 用户消息：唤醒但不消费，消息留在队列里
        agent = _make_agent(min_timeout=5.0)
        task = asyncio.create_task(
            tool.execute(_wait_args("waiting for user", 5), _ctx(agent))
        )
        await asyncio.sleep(0.1)
        await agent._receive_message(_user_message("hi there"))
        result = await asyncio.wait_for(task, timeout=2.0)

        assert "Woke up: user_message" in result.content
        drained = await agent._make_message_source().drain()
        assert [m.data.get("content") for m in drained] == ["hi there"]

        # 2) 后台通知：工具已消费（内容进了结果），drain 无残留
        agent2 = _make_agent(agent_id="agent-pause-tool-2", min_timeout=5.0)
        task2 = asyncio.create_task(
            tool.execute(_wait_args("waiting for job bg-1", 5), _ctx(agent2))
        )
        await asyncio.sleep(0.1)
        await agent2.deliver_background_notice(
            job_id="bg-1", content="[Background job finished] job_id: bg-1", payload={}
        )
        result2 = await asyncio.wait_for(task2, timeout=2.0)

        assert "Woke up: background_job" in result2.content
        assert await agent2._make_message_source().drain() == []

    # ── 竞态回归：通知比"进入暂停"更早（真实事故 session_96512be531474288）──────

    @pytest.mark.asyncio
    async def test_wait_returns_immediately_when_notice_arrived_before_pause(self):
        """★ 回归：后台完成通知在 pause **之前**入队 ⇒ 必须立即返回，不得白等满下限。

        生产事故时序：bash 后台 job 秒级完成，``deliver_background_notice`` 入队时
        agent 还没 paused（只入队、不唤醒），约 100ms 后模型才调用
        ``agent_pause(wait)`` —— 修复前会白等满 ``agent_pause_min_timeout``
        （实测 60s），修复后应立即返回并把通知正文作为结果给出。
        """
        agent = _make_agent(min_timeout=3.0)
        tool = AgentPause()
        loop = asyncio.get_running_loop()

        # 通知先到（此刻 is_paused 仍为 False ⇒ deliver 只入队，不 wake）
        await agent.deliver_background_notice(
            job_id="job-race",
            content=(
                "[Notify from process_manager]: [Background job finished] "
                "job_id: job-race\nexit_code: 0"
            ),
            payload={"exit_code": 0},
        )
        assert agent.pause_controller.is_paused is False
        assert agent.message_queue.qsize() == 1

        started = loop.time()
        result = await tool.execute(
            _wait_args("waiting for job job-race", 3), _ctx(agent)
        )
        elapsed = loop.time() - started

        assert result.status == ToolStatus.SUCCESS
        assert elapsed < 0.5, f"白等了 {elapsed:.2f}s（修复前 = 满 min_timeout）"
        assert "Woke up: background_job" in result.content
        assert "job-race" in result.content
        # 通知内容已进结果 ⇒ 队列不得残留（否则 turn 结束后再开一轮）
        assert agent._take_background_notices() == []
        assert agent.pause_controller.is_paused is False
        assert _persisted_status(agent) == "idle"

    @pytest.mark.asyncio
    async def test_wait_returns_immediately_when_woken_at_pause_await_point(self):
        """守护：唤醒恰好落在 ``await agent.pause(...)`` 内部 ⇒ 仍要立即返回带来源。

        ``pause()`` 是 await 点，通知可能在它执行期间到达并已把 agent 唤醒
        （``_paused`` 为 False、``_wake_event`` 已 set）。``wait_for_wakeup()`` 首行
        的 ``if not self._paused`` 早返回本身就覆盖了这条路径，本用例防止将来有人
        把它删掉、或把通知检查挪到等待之后（那样就会白等满下限）。
        """
        agent = _make_agent(min_timeout=3.0)
        tool = AgentPause()
        loop = asyncio.get_running_loop()

        original_pause = agent.pause

        async def _pause_then_get_woken(*a, **kw):
            returned = await original_pause(*a, **kw)
            # 模拟"通知正好在 pause() 的 await 点到达"
            await agent.deliver_background_notice(
                job_id="job-inawait",
                content="[Background job finished] job_id: job-inawait",
                payload={"exit_code": 0},
            )
            return returned

        agent.pause = _pause_then_get_woken  # type: ignore[method-assign]

        started = loop.time()
        result = await tool.execute(
            _wait_args("waiting for job job-inawait", 3), _ctx(agent)
        )
        elapsed = loop.time() - started

        assert elapsed < 0.5, f"白等了 {elapsed:.2f}s（pause await 点的唤醒被丢掉）"
        assert "Woke up: background_job" in result.content
        # 通知仍必须作为工具结果返回（不能只唤醒不交代内容）
        assert "job-inawait" in result.content
        assert agent.pause_controller.is_paused is False

    @pytest.mark.asyncio
    async def test_wait_timeout_explains_empty_running_jobs_and_floor_uplift(self):
        """★ 回归：超时结果必须自述两件事，否则模型会重复对已结束的 job 空等。

        ① 进入等待时 ``running_job_ids`` 为空（说明要等的 job 早就结束了）；
        ② 请求的 ``timeout`` 被全局下限抬升（生产里模型要 30s、实际 60s）。
        """
        agent = _make_agent(min_timeout=0.3)
        tool = AgentPause()

        result = await tool.execute(
            _wait_args("waiting for a job that already finished", 0.1), _ctx(agent)
        )

        assert result.status == ToolStatus.SUCCESS
        assert result.content.startswith("Wait ended: timeout after 0.3s.")
        assert "no background job was running when this wait started" in result.content
        assert (
            "requested timeout=0.1s was raised to the global floor "
            "execution.agent_pause_min_timeout=0.3s." in result.content
        )

    @pytest.mark.asyncio
    async def test_wait_still_waits_when_only_human_messages_are_expected(self):
        """非回归守护：没有在跑 job 时**仍然照常等待**（等人类/agent 消息是合法用法）。

        上面两条"立即返回"的收口只看**已到达的通知**与**pause 的 await 点**，
        绝不能把"没有 running job"当成拒绝等待的理由。
        """
        agent = _make_agent(min_timeout=3.0)
        tool = AgentPause()
        loop = asyncio.get_running_loop()

        started = loop.time()
        task = asyncio.create_task(
            tool.execute(_wait_args("waiting for user confirmation", 3), _ctx(agent))
        )
        await asyncio.sleep(0.15)
        assert task.done() is False, "没有在跑 job 不等于可以拒绝等待"
        assert agent.pause_controller.is_paused is True

        await agent._receive_message(_user_message("确认了"))
        result = await asyncio.wait_for(task, timeout=2.0)

        assert "Woke up: user_message" in result.content
        assert loop.time() - started < 1.0

    @pytest.mark.asyncio
    async def test_wait_timeout_returns_success_with_timed_out(self):
        """超时也返回 SUCCESS + `Wait ended: timeout after Ns.`，状态回 idle。"""
        agent = _make_agent(min_timeout=0.3)
        tool = AgentPause()

        result = await tool.execute(_wait_args("waiting for nothing", None), _ctx(agent))

        assert result.status == ToolStatus.SUCCESS
        assert result.content.startswith("Wait ended: timeout after ")
        assert agent.pause_controller.is_paused is False
        assert _persisted_status(agent) == "idle"

    @pytest.mark.asyncio
    async def test_wait_refuses_when_disabled_by_config(self):
        """AC: `agent_pause_enabled=false` ⇒ ERROR 且明确提到配置项，状态从不 paused。"""
        agent = _make_agent(enabled=False)
        tool = AgentPause()

        result = await tool.execute(_wait_args("waiting", 5), _ctx(agent))

        assert result.status == ToolStatus.ERROR
        assert "execution.agent_pause_enabled=false" in result.content
        assert agent.pause_controller.is_paused is False
        assert _persisted_status(agent) is None
        agent.session_manager.agent_service.update_agent_status.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_wait_requires_reason(self):
        """`reason` 是必填项（schema 层 `required`）：缺失即参数错误，不进入暂停。"""
        agent = _make_agent()
        tool = AgentPause()

        result = await tool.execute(json.dumps({"action": "wait"}), _ctx(agent))

        assert result.status == ToolStatus.ERROR
        # 现在是 Tool.validate_arguments 在 _execute 之前拦下（schema required）
        assert "Missing required parameter: 'reason'" in result.content
        assert agent.pause_controller.is_paused is False

    @pytest.mark.asyncio
    async def test_wait_without_agent_context_errors(self):
        """防御：没有 agent context 时返回 ERROR，不抛异常。"""
        tool = AgentPause()
        result = await tool.execute(_wait_args(), _ctx(None))

        assert result.status == ToolStatus.ERROR
        assert "agent context" in result.content


# ══════════════════════════════════════════════════════════════════════
# B. 超时语义（下限 / 工具值 / 自管理超时 / 通知关闭）
# ══════════════════════════════════════════════════════════════════════


class TestAgentPauseTimeoutSemantics:
    @pytest.mark.asyncio
    async def test_wait_uses_min_timeout_floor(self):
        """AC: 不传 timeout ⇒ 用全局下限（0.5s）。"""
        agent = _make_agent(min_timeout=0.5)
        tool = AgentPause()
        loop = asyncio.get_running_loop()

        started = loop.time()
        result = await asyncio.wait_for(
            tool.execute(_wait_args("waiting", None), _ctx(agent)), timeout=3.0
        )
        waited = loop.time() - started

        assert result.status == ToolStatus.SUCCESS
        assert agent.pause_controller.effective_timeout == 0.5
        assert 0.4 <= waited <= 1.2, f"waited {waited:.2f}s, expected ~0.5s"
        assert "Wait ended: timeout" in result.content

    @pytest.mark.asyncio
    async def test_wait_raises_below_min_to_min(self):
        """AC: timeout < 下限 (0.1 < 0.5) ⇒ 被抬到 0.5s，0.3s 时仍在等。"""
        agent = _make_agent(min_timeout=0.5)
        tool = AgentPause()
        loop = asyncio.get_running_loop()

        started = loop.time()
        task = asyncio.create_task(
            tool.execute(_wait_args("waiting", 0.1), _ctx(agent))
        )
        await asyncio.sleep(0.3)
        assert task.done() is False, "timeout below the floor must be raised to the floor"
        assert agent.pause_controller.is_paused is True
        assert agent.pause_controller.effective_timeout == 0.5

        result = await asyncio.wait_for(task, timeout=3.0)
        waited = loop.time() - started

        assert result.status == ToolStatus.SUCCESS
        assert 0.45 <= waited <= 1.2, f"waited {waited:.2f}s, expected ~0.5s"
        assert "Wait ended: timeout" in result.content

    @pytest.mark.asyncio
    async def test_wait_uses_tool_timeout_above_min(self):
        """AC: timeout > 下限 (0.6 > 0.1) ⇒ 用工具值。"""
        agent = _make_agent(min_timeout=0.1)
        tool = AgentPause()
        loop = asyncio.get_running_loop()

        started = loop.time()
        result = await asyncio.wait_for(
            tool.execute(_wait_args("waiting", 0.6), _ctx(agent)), timeout=3.0
        )
        waited = loop.time() - started

        assert result.status == ToolStatus.SUCCESS
        assert agent.pause_controller.effective_timeout == 0.6
        assert 0.5 <= waited <= 1.4, f"waited {waited:.2f}s, expected ~0.6s"

    @pytest.mark.asyncio
    async def test_wait_self_managed_timeout_not_bound_by_tool_call_timeout(self):
        """★ AC: tool_call_timeout=0.1 时工具仍能等满下限 0.5s，且被豁免外层超时。"""
        agent = _make_agent(min_timeout=0.5, tool_call_timeout=0.1)
        tool = AgentPause()
        loop = asyncio.get_running_loop()

        from broca.tools.executor import DefaultToolExecutor

        executor = DefaultToolExecutor()
        assert executor._should_skip_timeout("agent_pause", _wait_args()) is True

        started = loop.time()
        result = await asyncio.wait_for(
            tool.execute(_wait_args("waiting", None), _ctx(agent)), timeout=3.0
        )
        waited = loop.time() - started

        assert result.status == ToolStatus.SUCCESS
        assert 0.45 <= waited <= 1.2, (
            f"waited {waited:.2f}s — the global tool_call_timeout (0.1s) must not "
            "truncate a legitimate pause"
        )
        assert "Wait ended: timeout" in result.content

    @pytest.mark.asyncio
    async def test_wait_message_format_uses_waited_seconds(self):
        """AC: 区间 + 正则断言（不断精确到小数点后一位的固定值）。"""
        agent = _make_agent(min_timeout=0.5)
        tool = AgentPause()

        result = await tool.execute(_wait_args("waiting", None), _ctx(agent))

        match = re.match(r"^Wait ended: timeout after (\d+\.\d)s\.", result.content)
        assert match is not None, f"unexpected format: {result.content!r}"
        assert 0.4 <= float(match.group(1)) <= 1.0

    @pytest.mark.asyncio
    async def test_wait_times_out_when_notifications_disabled(self):
        """★ AC: 通知关闭 ⇒ 只能超时，结果不含该 job 正文，含 disabled 提示。"""
        agent = _make_agent(min_timeout=0.1, notifications=False)
        tool = AgentPause()

        from broca.scheduler import Scheduler

        scheduler = Scheduler()
        scheduler.__dict__.pop("_send_message_to_agent", None)
        scheduler.job_service = MagicMock()
        scheduler.job_service.create_job = AsyncMock()
        scheduler.job_service.get = AsyncMock(return_value=None)
        scheduler.execution_service = MagicMock()
        scheduler.execution_service.create_execution = AsyncMock()
        scheduler._job_process_map.clear()
        scheduler._job_notify_map.clear()
        scheduler._job_agent_map.clear()
        agent_wake_registry.register(agent)

        job_id = "job_notify_disabled"
        scheduler._job_notify_map[job_id] = False
        try:
            await scheduler._execute_command(
                job_id, _python("import time;time.sleep(0.2);print('DONE_X')"), agent.agent_id
            )
            loop = asyncio.get_running_loop()
            started = loop.time()
            result = await asyncio.wait_for(
                tool.execute(_wait_args("waiting for job", 0.3), _ctx(agent)), timeout=3.0
            )
            waited = loop.time() - started

            assert result.status == ToolStatus.SUCCESS
            assert 0.2 <= waited <= 1.2, f"waited {waited:.2f}s, expected ~0.3s"
            assert result.content.startswith("Wait ended: timeout")
            assert "DONE_X" not in result.content
            assert "notifications are disabled" in result.content
            await _await_job_finished(scheduler, job_id)
        finally:
            agent_wake_registry.unregister(agent.agent_id)
            pm = ProcessManager()
            for process_id in list(scheduler._job_process_map.values()):
                try:
                    await pm.stop_process(process_id, force=True)
                except Exception:
                    pass
            scheduler._job_process_map.clear()
            scheduler._job_notify_map.clear()
            scheduler._job_agent_map.clear()


# ══════════════════════════════════════════════════════════════════════
# C. 注册 / 只读分类
# ══════════════════════════════════════════════════════════════════════


class TestAgentPauseRegistration:
    def test_builtin_agent_templates_expose_agent_pause(self):
        """★ 回归锁：内置 agent 模板的 `tools:` 白名单必须含 `agent_pause`。

        工具集是**显式白名单**（``config.tools`` → ``tool_manager.get_tools(tool_names=...)``）：
        只把工具注册进 ToolManager 而不写进模板，真实会话里的 agent 根本拿不到它
        —— 单测全绿但 G2/G3 不可达。这里同时用 YAML 解析（而不是字符串匹配），
        顺带防住 ``tools:`` 冒号后漏空格之类的格式错误。
        """
        import yaml

        from broca.tools.tool_manager import AutoDiscoverToolManager

        configs_dir = Path(__file__).resolve().parents[2] / "configs" / "agents"
        manager = AutoDiscoverToolManager()

        for template in ("Broca.md", "assistant.md"):
            raw = (configs_dir / template).read_text(encoding="utf-8")
            header = yaml.safe_load(raw.split("---", 2)[1])
            names = [n.strip() for n in header["tools"].split(",") if n.strip()]
            assert "agent_pause" in names, f"{template} 的 tools 白名单缺少 agent_pause"
            # 白名单里的每个名字都必须能在 ToolManager 里解析，否则起会话就炸
            unknown = [n for n in names if n not in manager.tools]
            assert unknown == [], f"{template} 引用了未注册工具: {unknown}"

    def test_agent_pause_is_readonly_and_registered(self):
        """AC: 自动发现 + `is_readonly` 与 READONLY_TOOLS 一致。"""
        from broca.tools.tool_manager import AutoDiscoverToolManager

        manager = AutoDiscoverToolManager()
        assert "agent_pause" in manager.tools
        assert manager.tools["agent_pause"].is_readonly is True
        assert "agent_pause" in AutoDiscoverToolManager.READONLY_TOOLS
        # 名字集合与 is_readonly 不得漂移
        mismatched = {
            name: tool.is_readonly
            for name, tool in manager.tools.items()
            if tool.is_readonly != (name in AutoDiscoverToolManager.READONLY_TOOLS)
        }
        assert mismatched == {}


# ══════════════════════════════════════════════════════════════════════
# D. 没有 status 动作（工具只有一个动作：wait）
# ══════════════════════════════════════════════════════════════════════


class TestAgentPauseHasNoStatusAction:
    """``action=status`` 已被移除。

    理由（决策锁）：暂停期间 ``Agent.start()`` 阻塞在 ``wait_for_wakeup()`` 上，
    既不消费 ``message_queue`` 也不跑 LLM step，模型**不可能**在暂停中调用工具 ⇒
    ``status`` 只会读到 ``is_paused=False``，没有诊断价值。想判断"值不值得等"，
    证据在 wait 结果自述与 ``[Notify from process_manager]`` 完成通知里。
    """

    def test_parameters_expose_only_wait(self):
        """schema 里不得再出现 action / status；reason 才是必填项。"""
        params = AgentPause().parameters

        assert "action" not in params["properties"]
        assert params["required"] == ["reason"]
        assert set(params["properties"]) == {"reason", "timeout"}
        assert "status" not in json.dumps(params, ensure_ascii=False)

    @pytest.mark.asyncio
    async def test_status_action_is_rejected_with_explanation(self):
        """遗留的 ``action=status`` 调用不得变成一次真等待。

        两条路径都要守住：
        * 没带 ``reason`` ⇒ schema 层就报参数错误（不会静默进入 60s 等待）；
        * 带了 ``reason`` ⇒ 明确回「status 动作已移除」+ 替代做法，且不进入暂停。
        """
        agent = _make_agent(min_timeout=2.0)
        tool = AgentPause()

        no_reason = await tool.execute(json.dumps({"action": "status"}), _ctx(agent))
        assert no_reason.status == ToolStatus.ERROR
        assert "Missing required parameter: 'reason'" in no_reason.content

        result = await tool.execute(
            json.dumps({"action": "status", "reason": "check whether job still runs"}),
            _ctx(agent),
        )

        assert result.status == ToolStatus.ERROR
        assert "'status' action was removed" in result.content
        assert "running_job_ids" in result.content  # 指向 wait 结果里的替代信息
        # 不得再回显旧的状态快照字段
        assert "is_paused:" not in result.content
        assert agent.pause_controller.is_paused is False
        assert _persisted_status(agent) is None

    @pytest.mark.asyncio
    async def test_unknown_action_is_rejected(self):
        agent = _make_agent()
        result = await AgentPause().execute(
            json.dumps({"action": "snapshot", "reason": "checking"}), _ctx(agent)
        )
        assert result.status == ToolStatus.ERROR
        assert "Unknown action" in result.content
        assert agent.pause_controller.is_paused is False

    @pytest.mark.asyncio
    async def test_reason_only_call_waits(self):
        """没有 ``action`` 也照样等待（新 schema 的常规调用形态）。"""
        agent = _make_agent(min_timeout=1.0)
        tool = AgentPause()

        async def _wake_soon():
            await asyncio.sleep(0.1)
            await agent.pause_controller.wake(WakeSource.MANUAL)

        task = asyncio.create_task(_wake_soon())
        result = await tool.execute(json.dumps({"reason": "waiting for user"}), _ctx(agent))
        await task

        assert result.status == ToolStatus.SUCCESS
        assert result.content.startswith("Woke up: manual"), result.content
        assert agent.pause_controller.is_paused is False

    @pytest.mark.asyncio
    async def test_legacy_action_wait_still_works(self):
        """历史 prompt / session memory 里的 ``action="wait"`` 仍被容忍。"""
        agent = _make_agent(min_timeout=1.0)
        tool = AgentPause()

        async def _wake_soon():
            await asyncio.sleep(0.1)
            await agent.pause_controller.wake(WakeSource.MANUAL)

        task = asyncio.create_task(_wake_soon())
        result = await tool.execute(
            json.dumps({"action": "wait", "reason": "waiting for job legacy"}), _ctx(agent)
        )
        await task

        assert result.status == ToolStatus.SUCCESS
        assert result.content.startswith("Woke up: manual"), result.content


# ══════════════════════════════════════════════════════════════════════
# E. 死循环语义（刻意不豁免，只加锁不改 DeadLoopHook）
# ══════════════════════════════════════════════════════════════════════


class TestAgentPauseDeadLoop:
    @pytest.mark.asyncio
    async def test_repeated_identical_agent_pause_is_dead_loop(self):
        """★ 决策锁：同 turn 内 3 次**参数完全相同**的调用 ⇒ DEAD_LOOP。"""
        call = _tool_call(
            "agent_pause", args='{"action":"wait","reason":"waiting","timeout":5}'
        )
        engine = _engine(
            [_llm_ok([call]), _llm_ok([call]), _llm_ok([call]), _llm_ok()],
            TOOL_OK,
            hooks=[DeadLoopHook(window=3)],
        )

        result = await engine.execute(_user_message())

        assert result.status == ExecutionStatus.DEAD_LOOP

    @pytest.mark.asyncio
    async def test_varied_agent_pause_reasons_do_not_trip_dead_loop(self):
        """合法的连续等待（reason 各不相同）不得被死循环保护误伤。"""
        calls = [
            _tool_call(
                "agent_pause",
                args=json.dumps(
                    {"action": "wait", "reason": f"waiting for job {name}", "timeout": 5}
                ),
                tc_id=f"call-{name}",
            )
            for name in ("A", "B", "C")
        ]
        engine = _engine(
            [_llm_ok([calls[0]]), _llm_ok([calls[1]]), _llm_ok([calls[2]]), _llm_ok()],
            TOOL_OK,
            hooks=[DeadLoopHook(window=3)],
        )

        result = await engine.execute(_user_message())

        assert result.status == ExecutionStatus.COMPLETED


# ══════════════════════════════════════════════════════════════════════
# F. 集成缝：真实 Scheduler 的后台 job 结束唤醒真实 agent_pause(wait)
# ══════════════════════════════════════════════════════════════════════


class TestAgentPauseIntegration:
    @pytest.mark.asyncio
    async def test_background_job_completion_wakes_agent_pause(self, scheduler_ctx):
        """★ AC: 真实后台命令（0.2s 写 DONE）结束 ⇒ 工具 2s 内返回 background_job。"""
        scheduler, register = scheduler_ctx
        agent = register(_make_agent(agent_id="agent-pause-integration", min_timeout=5.0))
        tool = AgentPause()

        job_id = "job_wakes_pause"
        scheduler._job_notify_map[job_id] = True

        await scheduler._execute_command(
            job_id, _python("import time;time.sleep(0.2);print('DONE')"), agent.agent_id
        )

        loop = asyncio.get_running_loop()
        started = loop.time()
        result = await asyncio.wait_for(
            tool.execute(_wait_args("waiting for job job_wakes_pause", 5), _ctx(agent)),
            timeout=5.0,
        )
        waited = loop.time() - started

        assert result.status == ToolStatus.SUCCESS
        assert "Woke up: background_job" in result.content
        assert "DONE" in result.content
        assert waited < 2.0, f"wake-up took {waited:.2f}s (AC: < 2s)"
        assert agent.pause_controller.is_paused is False
        # 通知已被工具消费，turn 结束后不会再开一轮
        assert await agent._make_message_source().drain() == []

        await _await_job_finished(scheduler, job_id)
