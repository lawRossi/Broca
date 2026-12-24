"""Agent 暂停机制：状态机 / 唤醒注册表 / 配置 / Agent 生命周期。

对应 plans/agent-pause-mechanism-plan.md Phase 1：

* ``PauseController`` 的时长语义（传入 timeout 完全生效，未传时用默认时长）与亚秒切片精度；
* ``AgentWakeRegistry`` 的查表 + 委托（查不到时返回 ``False`` 让调用方回退 socket）；
* ``ExecutionConfig`` 的暂停字段（且**不存在**任何自动暂停字段）；
* ``Agent`` 的暂停生命周期（无条件落库 ``paused``、暂停不消费队列、断连不覆盖、
  turn 收尾永不自动暂停、后台通知按普通 notify 处理）。
"""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from broca.agent_pause import (
    AgentWakeRegistry,
    PauseController,
    PauseReason,
    WakeSource,
    agent_wake_registry,
)


def _loop() -> asyncio.AbstractEventLoop:
    return asyncio.get_running_loop()


# ══════════════════════════════════════════════════════════════════════
# A. PauseController —— 状态机
# ══════════════════════════════════════════════════════════════════════


class TestPauseControllerState:
    @pytest.mark.asyncio
    async def test_pause_then_wake_toggles_state(self):
        ctrl = PauseController("agent-x", min_timeout=5.0)
        assert ctrl.is_paused is False
        assert ctrl.last_wake_source is None

        await ctrl.pause(PauseReason.WAITING_TASK, timeout=5.0, detail="waiting for job")
        assert ctrl.is_paused is True
        assert ctrl.reasons == frozenset({PauseReason.WAITING_TASK})
        assert ctrl.paused_since is not None
        assert ctrl.detail == "waiting for job"

        assert await ctrl.wake(WakeSource.USER_MESSAGE) is True
        assert ctrl.is_paused is False
        assert ctrl.reasons == frozenset()
        assert ctrl.paused_since is None
        assert ctrl.last_wake_source == WakeSource.USER_MESSAGE

    @pytest.mark.asyncio
    async def test_pause_after_wake_blocks_again(self):
        """`pause → wake → pause` 后必须真的重新阻塞。

        防"上一轮 wake 留下的 event 没复位 ⇒ 下一次 wait_for_wakeup 立刻返回"
        （那等于暂停失效）。因此这里不只看 ``is_paused``，而是真的等一次。
        """
        ctrl = PauseController("agent-x", min_timeout=0.5)
        await ctrl.pause(PauseReason.MANUAL, timeout=0.5)
        await ctrl.wake(WakeSource.MANUAL)

        await ctrl.pause(PauseReason.WAITING_TASK, timeout=0.5)
        waiter = asyncio.create_task(ctrl.wait_for_wakeup())

        await asyncio.sleep(0.2)
        assert ctrl.is_paused is True
        assert waiter.done() is False, "wake event was not reset ⇒ pause ended instantly"

        source = await asyncio.wait_for(waiter, timeout=1.0)
        assert source == WakeSource.TIMEOUT
        assert ctrl.is_paused is False

    @pytest.mark.asyncio
    async def test_pause_is_idempotent_and_accumulates_reasons(self):
        ctrl = PauseController("agent-x", min_timeout=5.0)
        await ctrl.pause(PauseReason.MANUAL, timeout=10.0)
        effective_first = ctrl.effective_timeout
        remaining_first = ctrl.remaining_seconds

        await asyncio.sleep(0.05)
        # 第二次 pause：只追加 reason，不重算 deadline / effective
        await ctrl.pause(PauseReason.WAITING_TASK, timeout=100.0)

        assert ctrl.reasons == frozenset(
            {PauseReason.MANUAL, PauseReason.WAITING_TASK}
        )
        assert ctrl.effective_timeout == effective_first == pytest.approx(10.0)
        # deadline 未被延长：剩余时间比首次记录更小，且远小于第二次的 100s
        assert ctrl.remaining_seconds < remaining_first
        assert ctrl.remaining_seconds < 11.0

    @pytest.mark.asyncio
    async def test_wait_for_wakeup_returns_external_source(self):
        ctrl = PauseController("agent-x", min_timeout=5.0)
        await ctrl.pause(PauseReason.WAITING_TASK, timeout=5.0)

        async def _wake_later():
            await asyncio.sleep(0.1)
            await ctrl.wake(WakeSource.AGENT_MESSAGE)

        task = asyncio.create_task(_wake_later())
        try:
            source = await ctrl.wait_for_wakeup()
        finally:
            await task
        assert source == WakeSource.AGENT_MESSAGE
        assert ctrl.is_paused is False

    @pytest.mark.asyncio
    async def test_wake_is_idempotent_when_not_paused(self):
        ctrl = PauseController("agent-x", min_timeout=5.0)
        assert await ctrl.wake(WakeSource.USER_MESSAGE) is False
        assert ctrl.last_wake_source is None
        assert ctrl.wake_nowait(WakeSource.STOPPED) is False
        assert ctrl.last_wake_source is None


# ══════════════════════════════════════════════════════════════════════
# B. PauseController —— 超时（时长语义 + 切片精度）
# ══════════════════════════════════════════════════════════════════════


class TestPauseControllerTimeout:
    @pytest.mark.asyncio
    async def test_wait_for_wakeup_subsecond_precision(self):
        """min_timeout=0.15 ⇒ wait_for_wakeup 在 0.25s 内返回 timeout。

        实现若把切片写成固定 ``timeout=1.0``，这里必红。
        """
        ctrl = PauseController("agent-x", min_timeout=0.15)
        await ctrl.pause(PauseReason.WAITING_TASK)

        started = _loop().time()
        source = await ctrl.wait_for_wakeup()
        elapsed = _loop().time() - started

        assert source == WakeSource.TIMEOUT
        assert elapsed < 0.25, f"sub-second deadline dragged to {elapsed:.3f}s"
        assert ctrl.is_paused is False

    @pytest.mark.asyncio
    async def test_pause_auto_resumes_on_min_timeout(self):
        ctrl = PauseController("agent-x", min_timeout=0.3)
        await ctrl.pause(PauseReason.WAITING_TASK)  # 不传 timeout ⇒ 用默认时长
        assert ctrl.effective_timeout == pytest.approx(0.3)

        waiter = asyncio.create_task(ctrl.wait_for_wakeup())
        await asyncio.sleep(0.2)
        assert ctrl.is_paused is True

        source = await asyncio.wait_for(waiter, timeout=1.0)
        assert source == WakeSource.TIMEOUT
        assert ctrl.is_paused is False
        assert ctrl.last_wake_source == WakeSource.TIMEOUT
        assert ctrl.remaining_seconds == 0

    @pytest.mark.asyncio
    async def test_tool_timeout_below_default_is_honored_exactly(self):
        """传入 timeout 完全按值生效：timeout=0.1（< 默认 0.5）也应 0.1s 到点。"""
        ctrl = PauseController("agent-x", min_timeout=0.5)
        await ctrl.pause(PauseReason.WAITING_TASK, timeout=0.1)

        assert ctrl.effective_timeout == pytest.approx(0.1)
        waiter = asyncio.create_task(ctrl.wait_for_wakeup())

        await asyncio.sleep(0.3)
        assert ctrl.is_paused is False, "timeout=0.1 must be honored, not raised to 0.5"
        assert waiter.done() is True

        source = await asyncio.wait_for(waiter, timeout=1.5)
        assert source == WakeSource.TIMEOUT
        assert ctrl.is_paused is False

    @pytest.mark.asyncio
    async def test_tool_timeout_above_min_is_used(self):
        ctrl = PauseController("agent-x", min_timeout=0.1)
        await ctrl.pause(PauseReason.WAITING_TASK, timeout=0.4)
        assert ctrl.effective_timeout == pytest.approx(0.4)

        waiter = asyncio.create_task(ctrl.wait_for_wakeup())
        await asyncio.sleep(0.25)
        assert ctrl.is_paused is True, "timeout=0.4 must not expire at 0.25s"
        assert waiter.done() is False

        source = await asyncio.wait_for(waiter, timeout=1.5)
        assert source == WakeSource.TIMEOUT
        assert ctrl.is_paused is False

    @pytest.mark.asyncio
    @pytest.mark.parametrize("bad_timeout", [0, -5])
    async def test_zero_or_negative_timeout_falls_back_to_min(self, bad_timeout):
        ctrl = PauseController("agent-x", min_timeout=0.4)
        await ctrl.pause(PauseReason.WAITING_TASK, timeout=bad_timeout)
        assert ctrl.effective_timeout == pytest.approx(0.4)
        assert ctrl.is_paused is True

    @pytest.mark.asyncio
    async def test_remaining_seconds_decreases_and_is_zero_when_idle(self):
        ctrl = PauseController("agent-x", min_timeout=2.0)
        assert ctrl.remaining_seconds == 0.0

        await ctrl.pause(PauseReason.WAITING_TASK, timeout=2.0)
        first = ctrl.remaining_seconds
        assert 1.0 < first <= 2.0

        await asyncio.sleep(0.1)
        assert ctrl.remaining_seconds < first

        await ctrl.wake(WakeSource.MANUAL)
        assert ctrl.remaining_seconds == 0.0


# ══════════════════════════════════════════════════════════════════════
# C. AgentWakeRegistry
# ══════════════════════════════════════════════════════════════════════


class TestAgentWakeRegistry:
    @pytest.mark.asyncio
    async def test_registry_notify_returns_false_for_unknown_agent(self):
        registry = AgentWakeRegistry()
        assert (
            await registry.notify(
                "not-registered", job_id="job-1", content="hi", payload={}
            )
            is False
        )
        # 也不应阻塞 / 抛异常
        registry.unregister("not-registered")

    @pytest.mark.asyncio
    async def test_registry_notify_delegates_to_deliver_background_notice(self):
        registry = AgentWakeRegistry()

        class _FakeAgent:
            agent_id = "agent-fake"

            def __init__(self):
                self.calls = []

            async def deliver_background_notice(self, *, job_id, content, payload):
                self.calls.append((job_id, content, payload))

        fake = _FakeAgent()
        registry.register(fake)
        try:
            ok = await registry.notify(
                "agent-fake",
                job_id="job-42",
                content="[Background job finished] job_id: job-42",
                payload={"exit_code": 0},
            )
        finally:
            registry.unregister("agent-fake")

        assert ok is True
        assert fake.calls == [
            (
                "job-42",
                "[Background job finished] job_id: job-42",
                {"exit_code": 0},
            )
        ]
        assert "agent-fake" not in registry

    @pytest.mark.asyncio
    async def test_registry_notify_returns_false_when_delegate_raises(self):
        registry = AgentWakeRegistry()

        class _BrokenAgent:
            agent_id = "agent-broken"

            async def deliver_background_notice(self, **_kwargs):
                raise RuntimeError("boom")

        fake = _BrokenAgent()
        registry.register(fake)
        try:
            ok = await registry.notify(
                "agent-broken", job_id="j", content="c", payload={}
            )
        finally:
            registry.unregister("agent-broken")
        assert ok is False

    def test_module_level_registry_exists(self):
        assert isinstance(agent_wake_registry, AgentWakeRegistry)


# ══════════════════════════════════════════════════════════════════════
# D. ExecutionConfig 字段
# ══════════════════════════════════════════════════════════════════════


class TestExecutionConfigPauseFields:
    def test_execution_config_accepts_pause_fields(self):
        from broca.configs import ExecutionConfig

        raw = {
            "agent_pause_min_timeout": 5,
            "agent_pause_enabled": False,
            "bash_background_auto_notify": False,
            "bogus_key": 1,
        }
        cfg = ExecutionConfig.from_config(raw)

        assert cfg.agent_pause_min_timeout == 5
        assert cfg.agent_pause_enabled is False
        assert cfg.bash_background_auto_notify is False
        # from_config 就地过滤未知键
        assert "bogus_key" not in raw

    def test_execution_config_defaults_ship_pause_enabled(self):
        from broca.configs import ExecutionConfig

        cfg = ExecutionConfig()
        assert cfg.agent_pause_enabled is True
        assert cfg.agent_pause_min_timeout == 60
        assert cfg.bash_background_auto_notify is True

    def test_execution_config_has_no_auto_pause_field(self):
        """自动暂停已明确否决：相应的字段不能被重新加回来。"""
        from dataclasses import fields

        from broca.configs import ExecutionConfig

        names = {f.name for f in fields(ExecutionConfig)}
        assert "agent_pause_on_background_job" not in names
        assert "agent_pause_timeout" not in names

        raw = {"agent_pause_on_background_job": True, "agent_pause_timeout": 10}
        cfg = ExecutionConfig.from_config(raw)
        assert not hasattr(cfg, "agent_pause_on_background_job")
        assert not hasattr(cfg, "agent_pause_timeout")
        assert raw == {}


# ══════════════════════════════════════════════════════════════════════
# E. Agent 生命周期（Task 1.2）
# ══════════════════════════════════════════════════════════════════════

PAUSED = "paused"


def _make_agent(*, min_timeout: float = 0.3, queue_size: int = 3, enabled: bool = True):
    """最小 Agent（跳过 create()，不连 socket）。"""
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
    agent.session_manager.session_id = "sess-test"
    # 小的"落库"替身：update_agent_status 写入后可从 _persisted_status 读回，
    # 用来断言 paused 真的被持久化了（而不是只改了内存状态）。
    status_store: dict[str, str] = {}

    async def _update_status(agent_id, new_status):
        status_store[agent_id] = new_status

    agent.session_manager.agent_service.update_agent_status = AsyncMock(
        side_effect=_update_status
    )
    agent._status_store = status_store
    agent.agent_id = "agent-test"
    agent.name = "test-agent"
    agent.role = "assistant"
    agent.status = Agent.STATUS_IDLE
    agent.session_id = "sess-test"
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


def _user_message(content: str = "hello", msg_id: str = None):
    from broca.session.models import Message, MessageRole, MessageType

    return Message(
        message_id=msg_id or f"msg-{content}",
        message_type=MessageType.USER_MESSAGE,
        role=MessageRole.USER,
        data={"content": content},
    )


def _notify_message(kind: str = None, msg_id: str = "notify-1"):
    from broca.session.models import Message, MessageRole, MessageType

    data = {"source_agent": "peer", "content": "peer says hi"}
    if kind:
        data["kind"] = kind
    return Message(
        message_id=msg_id,
        message_type=MessageType.AGENT_NOTIFY,
        role=MessageRole.USER,
        data=data,
    )


def _delegate_message(msg_id: str = "delegate-1"):
    from broca.session.models import Message, MessageRole, MessageType

    return Message(
        message_id=msg_id,
        message_type=MessageType.AGENT_DELEGATE,
        role=MessageRole.USER,
        data={"source_agent": "peer", "content": "do this", "task_id": "t-1"},
    )


def _persisted_status(agent) -> str | None:
    """读回"落库"的 agent_status。"""
    return agent._status_store.get(agent.agent_id)


class TestAgentPausePersistence:
    """A 组：状态机与落库。"""

    @pytest.mark.asyncio
    async def test_pause_writes_persisted_paused_status_while_running(self):
        """Critical：即使 status == running，pause() 也必须把 DB 写成 paused。"""
        agent = _make_agent()
        agent.status = agent.STATUS_RUNNING

        ok = await agent.pause(PauseReason.WAITING_TASK, timeout=5)

        assert ok is True
        assert agent.status == PAUSED
        assert agent.pause_controller.is_paused is True
        agent.session_manager.agent_service.update_agent_status.assert_awaited_once_with(
            agent.agent_id, PAUSED
        )
        # 从"落库"读回也是 paused（不是只改内存）
        assert _persisted_status(agent) == PAUSED

    @pytest.mark.asyncio
    async def test_pause_refused_when_disabled_by_config(self):
        agent = _make_agent(enabled=False)
        ok = await agent.pause(PauseReason.MANUAL, timeout=5)

        assert ok is False
        assert agent.pause_controller.is_paused is False
        assert agent.status != PAUSED
        agent.session_manager.agent_service.update_agent_status.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_resume_sets_idle_when_no_turn_in_flight(self):
        agent = _make_agent()
        await agent.pause(PauseReason.MANUAL, timeout=5)
        await agent.resume(WakeSource.MANUAL)

        assert agent.pause_controller.is_paused is False
        assert agent.status == agent.STATUS_IDLE

    @pytest.mark.asyncio
    async def test_resume_returns_to_running_when_turn_in_flight(self):
        agent = _make_agent()
        agent._abort_task = MagicMock()  # 代表 turn 仍在执行
        await agent.pause(PauseReason.WAITING_TASK, timeout=5)
        await agent.resume(WakeSource.BACKGROUND_JOB)

        assert agent.status == agent.STATUS_RUNNING
        agent._abort_task = None

    @pytest.mark.asyncio
    async def test_turn_end_sets_idle_not_paused(self):
        """G1 反向守卫：turn 正常收尾永不自动暂停（即使还有后台 job 在跑）。"""
        agent = _make_agent()
        agent.execution_engine = MagicMock()
        result = MagicMock()
        result.status = "completed"
        agent.execution_engine.execute = AsyncMock(return_value=result)
        agent.revert_service = MagicMock()
        agent.revert_service.undo_stack = []

        # Scheduler 里仍为该 agent 留着后台 job —— 不得因此进入暂停
        fake_scheduler = MagicMock()
        fake_scheduler.running_job_ids = MagicMock(return_value=["job-leftover"])
        with patch("broca.scheduler.Scheduler", return_value=fake_scheduler):
            await agent.run(_user_message())

        assert agent.pause_controller.is_paused is False
        assert agent.status == agent.STATUS_IDLE
        assert _persisted_status(agent) == agent.STATUS_IDLE
        assert fake_scheduler.running_job_ids.call_count == 0, (
            "run() must not consult Scheduler for auto-pause decisions"
        )
        assert not hasattr(agent, "_maybe_auto_pause")
        assert not hasattr(agent, "agent_pause_on_background_job")

    @pytest.mark.asyncio
    async def test_turn_end_keeps_paused_status_when_still_paused(self):
        agent = _make_agent()

        async def _execute(*_args, **_kwargs):
            # turn 内进入暂停且未 resume（例如 abort 打断）
            await agent.pause(PauseReason.WAITING_TASK, timeout=30)
            return MagicMock(status="completed")

        agent.execution_engine = MagicMock()
        agent.execution_engine.execute = AsyncMock(side_effect=_execute)
        agent.revert_service = MagicMock()
        agent.revert_service.undo_stack = []

        await agent.run(_user_message())

        assert agent.pause_controller.is_paused is True
        assert agent.status == PAUSED

    @pytest.mark.asyncio
    async def test_paused_status_not_overwritten_by_disconnect(self):
        agent = _make_agent()
        await agent.pause(PauseReason.WAITING_TASK, timeout=30)
        agent.session_manager.agent_service.update_agent_status.reset_mock()

        await agent._on_disconnected()

        assert agent.status == PAUSED
        for call in agent.session_manager.agent_service.update_agent_status.await_args_list:
            assert call.args[1] != agent.STATUS_DISCONNECTED


class TestAgentPauseMessageLoop:
    """B 组：消息循环与唤醒。"""

    @pytest.mark.asyncio
    async def test_user_message_wakes_paused_agent(self):
        agent = _make_agent()
        await agent.pause(PauseReason.WAITING_TASK, timeout=30)
        assert agent.status == PAUSED

        await agent._receive_message(_user_message("wake up"))

        assert agent.pause_controller.is_paused is False
        assert agent.status != PAUSED
        assert agent.pause_controller.last_wake_source == WakeSource.USER_MESSAGE
        # 消息不被消费，留在队列给 start() 处理
        assert agent.message_queue.qsize() == 1

    @pytest.mark.asyncio
    async def test_agent_notify_wakes_paused_agent(self):
        agent = _make_agent()
        await agent.pause(PauseReason.WAITING_TASK, timeout=30)

        await agent._receive_message(_notify_message())

        assert agent.pause_controller.is_paused is False
        assert agent.pause_controller.last_wake_source == WakeSource.AGENT_MESSAGE
        assert agent.message_queue.qsize() == 1
        # AGENT_NOTIFY 可被 message_source.drain 取走（不丢）
        drained = await agent._make_message_source().drain()
        assert len(drained) == 1

    @pytest.mark.asyncio
    async def test_agent_delegate_wakes_but_is_not_drained_mid_turn(self):
        """AGENT_DELEGATE 唤醒 agent，但 drain 只收 USER_MESSAGE/AGENT_NOTIFY。

        唤醒（离开 paused）与"消息归属"是两件事：delegate 必须留给 turn 结束后的
        start() 处理，否则 mid-turn 注入会破坏 request/delegate 的语义。
        """
        agent = _make_agent()
        await agent.pause(PauseReason.WAITING_TASK, timeout=30)

        await agent._receive_message(_delegate_message())

        assert agent.pause_controller.is_paused is False
        assert agent.pause_controller.last_wake_source == WakeSource.AGENT_MESSAGE
        drained = await agent._make_message_source().drain()
        assert drained == []
        assert agent.message_queue.qsize() == 1

    @pytest.mark.asyncio
    async def test_background_job_notice_wakes_with_background_source(self):
        agent = _make_agent()
        await agent.pause(PauseReason.WAITING_TASK, timeout=30)

        await agent._receive_message(_notify_message(kind="background_job"))

        assert agent.pause_controller.is_paused is False
        assert (
            agent.pause_controller.last_wake_source == WakeSource.BACKGROUND_JOB
        )

    @pytest.mark.asyncio
    async def test_paused_agent_keeps_running_flag_and_messages(self):
        agent = _make_agent()
        agent.running = True
        await agent.pause(PauseReason.WAITING_TASK, timeout=30)

        assert agent.running is True
        assert agent.message_queue.qsize() == 0

    @pytest.mark.asyncio
    async def test_start_loop_does_not_consume_queue_while_paused(self):
        """暂停分支在 `message_queue.get()` 之前：不消费队列，只等唤醒事件。"""
        agent = _make_agent(min_timeout=30)
        consumed = []

        async def _fake_get():
            consumed.append(1)
            return _user_message("should not be consumed")

        agent.message_queue = MagicMock()
        agent.message_queue.get = _fake_get
        agent.message_queue.qsize = MagicMock(return_value=0)
        agent.is_connected = MagicMock(return_value=True)
        agent.pause_controller = PauseController(agent.agent_id, min_timeout=0.2)
        await agent.pause(PauseReason.WAITING_TASK, timeout=0.2)

        start_task = asyncio.create_task(agent.start())
        try:
            await asyncio.sleep(0.05)
            assert consumed == [], "start() consumed the queue while paused"
        finally:
            agent.running = False
            await asyncio.sleep(0.3)  # 让暂停到点，跳出分支
            start_task.cancel()
            try:
                await start_task
            except (asyncio.CancelledError, Exception):
                pass

        assert agent.pause_controller.is_paused is False

    @pytest.mark.asyncio
    async def test_minimal_agent_pause_times_out_back_to_idle_in_start_loop(self):
        """Phase 1 阶段验收：真实 start() 循环里暂停到点自动回 idle。

        默认 0.2s、`pause("manual", timeout=0.3)`（显式 timeout 完全生效）：
        * 立刻落库 `paused`；
        * 0.2s 时仍是 `paused`；
        * 0.5s 后已回 `idle` 且 `last_wake_source == "timeout"`。
        """
        agent = _make_agent(min_timeout=0.2)
        agent.is_connected = MagicMock(return_value=True)
        agent.message_queue = MagicMock()
        agent.message_queue.qsize = MagicMock(return_value=0)

        async def _empty_get(*_args, **_kwargs):
            await asyncio.sleep(0.05)
            raise asyncio.TimeoutError

        agent.message_queue.get = _empty_get

        await agent.pause(PauseReason.MANUAL, timeout=0.3)
        assert _persisted_status(agent) == PAUSED

        start_task = asyncio.create_task(agent.start())
        try:
            await asyncio.sleep(0.2)
            assert agent.pause_controller.is_paused is True
            assert _persisted_status(agent) == PAUSED

            await asyncio.sleep(0.3)
            assert agent.pause_controller.is_paused is False
            assert agent.pause_controller.last_wake_source == WakeSource.TIMEOUT
            assert _persisted_status(agent) == agent.STATUS_IDLE
        finally:
            agent.running = False
            start_task.cancel()
            try:
                await start_task
            except BaseException:  # noqa: BLE001 - 取消即可
                pass

    @pytest.mark.asyncio
    async def test_direct_run_is_not_blocked_by_paused_state(self):
        agent = _make_agent()
        await agent.pause(PauseReason.WAITING_TASK, timeout=30)
        agent.execution_engine = MagicMock()
        result = MagicMock(status="completed")
        agent.execution_engine.execute = AsyncMock(return_value=result)
        agent.revert_service = MagicMock()
        agent.revert_service.undo_stack = []

        got = await asyncio.wait_for(agent.run(_user_message()), timeout=1.0)

        assert got is result
        agent.execution_engine.execute.assert_awaited_once()

    @pytest.mark.asyncio
    async def test_abort_and_stop_clear_paused_state(self):
        agent = _make_agent()
        agent.execution_engine = MagicMock()
        agent.execution_engine.abort = MagicMock()

        await agent.pause(PauseReason.WAITING_TASK, timeout=30)
        await agent.abort()
        assert agent.pause_controller.is_paused is False
        assert agent.status == agent.STATUS_IDLE

        await agent.pause(PauseReason.WAITING_TASK, timeout=30)
        agent.stop()
        assert agent.pause_controller.is_paused is False
        assert agent.status == agent.STATUS_IDLE

    @pytest.mark.asyncio
    async def test_abort_while_waiting_clears_paused(self):
        """abort() 发生在一个 agent_pause(wait) 内部：先 resume 再 cancel。"""
        agent = _make_agent()
        order = []
        agent.execution_engine = MagicMock()
        agent.execution_engine.abort = MagicMock(side_effect=lambda: order.append("engine_abort"))

        class _Task:
            def done(self):
                return False

            def cancel(self):
                order.append("cancel")

        agent._abort_task = _Task()
        original_resume = agent.resume

        async def _tracked_resume(source, detail=None):
            order.append("resume")
            return await original_resume(source, detail)

        agent.resume = _tracked_resume

        await agent.pause(PauseReason.WAITING_TASK, timeout=30)
        await agent.abort()

        assert agent.pause_controller.is_paused is False
        assert "resume" in order and "cancel" in order
        assert order.index("resume") < order.index("cancel"), order


class TestAgentBackgroundNotices:
    """C 组：通知分流（不加任何特殊路径）。"""

    @pytest.mark.asyncio
    async def test_bg_notify_opens_normal_turn_when_idle(self):
        """空闲时收到 background_job notify ⇒ 按普通 agent_notify 开一次 turn。"""
        agent = _make_agent()
        agent.is_connected = MagicMock(return_value=True)
        runs = []

        async def _fake_run(message, *args, **kwargs):
            runs.append((message, kwargs))
            agent.running = False
            return MagicMock(status="completed")

        agent.run = _fake_run

        async def _fake_get(**kwargs):
            return _notify_message(kind="background_job")

        agent.message_queue = MagicMock()
        agent.message_queue.get = _fake_get

        start_task = asyncio.create_task(agent.start())
        await asyncio.sleep(0.3)
        agent.running = False
        start_task.cancel()
        try:
            await start_task
        except (asyncio.CancelledError, Exception):
            pass

        assert len(runs) == 1, f"run() must be called exactly once, got {len(runs)}"
        _message, kwargs = runs[0]
        assert kwargs.get("from_agent") is True
        assert kwargs.get("from_agent") is not None
        assert not hasattr(agent, "_deferred_notices")
        assert not hasattr(agent, "_defer_notice")

    @pytest.mark.asyncio
    async def test_take_background_notices_removes_only_job_notices(self):
        agent = _make_agent(queue_size=10)
        job_notice = _notify_message(kind="background_job", msg_id="job-1")
        plain_notify = _notify_message(msg_id="plain-1")
        user_msg = _user_message("keep me", msg_id="user-1")

        for msg in (job_notice, plain_notify, user_msg):
            await agent.message_queue.put(msg)

        taken = agent._take_background_notices()

        assert [m.message_id for m in taken] == ["job-1"]
        remaining = [agent.message_queue.get_nowait() for _ in range(agent.message_queue.qsize())]
        assert [m.message_id for m in remaining] == ["plain-1", "user-1"]

    @pytest.mark.asyncio
    async def test_deliver_background_notice_never_blocks_when_queue_full(self):
        agent = _make_agent(queue_size=3)
        for i in range(3):
            await agent.message_queue.put(_user_message(f"u{i}", msg_id=f"user-{i}"))

        await asyncio.wait_for(
            agent.deliver_background_notice(
                job_id="job-full",
                content="[Background job finished] job_id: job-full",
                payload={"exit_code": 0},
            ),
            timeout=0.2,
        )

        assert agent.message_queue.qsize() == 3
        types = []
        while not agent.message_queue.empty():
            types.append(agent.message_queue.get_nowait().message_type.value)
        assert types.count("user_message") == 3, "existing USER_MESSAGE must not be dropped"

    @pytest.mark.asyncio
    async def test_deliver_background_notice_is_agent_notify_with_job_metadata(self):
        from broca.session.models import MessageType

        agent = _make_agent()
        await agent.deliver_background_notice(
            job_id="job-9",
            content="[Background job finished] job_id: job-9",
            payload={"exit_code": 3},
        )

        msg = agent.message_queue.get_nowait()
        assert msg.message_type == MessageType.AGENT_NOTIFY
        assert msg.sender_id == "process_manager"
        assert msg.data["kind"] == "background_job"
        assert msg.data["job_id"] == "job-9"
        assert msg.data["exit_code"] == 3
        assert msg.data["source_agent"] == "process_manager"
        assert "[Background job finished]" in msg.data["content"]
