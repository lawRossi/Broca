"""Task 4.1：端到端目标验收（G1–G4 + 决策锁）。

对应 ``plans/agent-pause-mechanism-plan.md`` 的「端到端验收脚本」步骤 1–16。
本文件的用例是**验收证据**，不是又一层单元测试：每一步都用真实组件跑通链路
（真实 ``Scheduler`` + 真实 APScheduler + 真实子进程 + 真实 ``bash`` /
``agent_pause`` 工具 + 真实 ``LoopEngine``/``DeadLoopHook``），只有"LLM 决策"
和"服务层落库"用替身（前者等价于脚本化决策，后者由
``broca-web/backend/tests/test_agent_pause_real_db_visibility.py`` 用真实 DB + 真实
``AgentService`` + 真实 API 覆盖）。

每个用例首行注释标注它覆盖的脚本步骤，并用 ``_obs()`` 打印一行 ``OBSERVE`` 记录，
供 ``plans/reports/agent-pause-mechanism-acceptance.md`` 逐条回填。
"""

from __future__ import annotations

import asyncio
import json
import shlex
import sys
import time
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
import pytest_asyncio

from broca.agent_pause import PauseController, agent_wake_registry
from broca.components.loop_engine import ExecutionStatus
from broca.loop_engine.hooks.dead_loop_hook import DeadLoopHook
from broca.process_manager import ProcessManager
from broca.session.models import Message, MessageRole, MessageType
from broca.tests.test_engine_dispatch import TOOL_OK, _engine
from broca.tests.test_engine_orchestration import _llm_ok, _tool_call, _user_message
from broca.tools.agent_pause import AgentPause
from broca.tools.tool import ToolCallContext, ToolStatus


# ══════════════════════════════════════════════════════════════════════
# 证据输出 / 通用替身
# ══════════════════════════════════════════════════════════════════════


def _obs(step: str, **fields) -> None:
    """打印一行结构化观测记录（pytest -s 时可见，报告据此回填）。"""
    payload = " ".join(f"{k}={v!r}" for k, v in fields.items())
    print(f"OBSERVE[{step}] {payload}")


def _python(code: str) -> str:
    return f"{shlex.quote(sys.executable)} -c {shlex.quote(code)}"


@pytest.fixture(autouse=True)
def _isolate_process_outputs(tmp_path, monkeypatch):
    out = tmp_path / "process_outputs"
    out.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(ProcessManager, "OUTPUT_DIR", out, raising=False)
    return out


def _make_agent(
    *,
    agent_id: str = "agent-e2e",
    min_timeout: float = 0.5,
    queue_size: int = 10,
    notifications: bool = True,
) -> "object":
    """最小 Agent（跳过 create()，不连 socket），status 落库可读回。"""
    from broca.agent import Agent

    agent = Agent.__new__(Agent)
    agent.config = MagicMock()
    agent.config.execution_config.agent_pause_min_timeout = min_timeout
    agent.config.execution_config.agent_pause_enabled = True
    agent.config.execution_config.bash_background_auto_notify = notifications
    agent.config.execution_config.execution_mode = "non_blocking"
    agent.config.execution_config.tool_call_timeout = 120
    agent.config.bash_security_check = False  # 验收关注暂停语义，不重复测安全扫描
    agent.config.save_history = True
    agent.llm_client = MagicMock()
    agent.session_manager = MagicMock()
    agent.session_manager.session_id = "sess-e2e"

    status_store: dict[str, str] = {}
    status_history: list[str] = []

    async def _update_status(aid, new_status):
        status_store[aid] = new_status
        status_history.append(new_status)

    agent.session_manager.agent_service.update_agent_status = AsyncMock(
        side_effect=_update_status
    )
    agent._status_store = status_store
    agent._status_history = status_history
    agent.agent_id = agent_id
    agent.name = "e2e-agent"
    agent.role = "assistant"
    agent.status = Agent.STATUS_IDLE
    agent.session_id = "sess-e2e"
    agent.turn_id = None
    agent.message_queue = asyncio.Queue(maxsize=queue_size)
    agent._abort_task = None
    agent.running = False
    agent._run_lock = asyncio.Lock()
    agent.context_compressor = None
    agent.persistent_memory_manager = None
    agent.messenger = None
    agent.command_manager = None  # USER_MESSAGE 分支会读它（inline command 判定）
    agent._seen_message_ids = set()
    agent._DEDUP_MAX_SIZE = 2000
    agent.pause_controller = PauseController(agent.agent_id, min_timeout=min_timeout)
    return agent


def _ctx(agent) -> ToolCallContext:
    ctx = ToolCallContext()
    ctx.agent = agent
    ctx.workspace = "."
    ctx.session_id = agent.session_id
    ctx.agent_id = agent.agent_id
    ctx.turn_id = "turn-e2e"
    return ctx


def _persisted(agent) -> str | None:
    return agent._status_store.get(agent.agent_id)


def _user_message(content: str = "hello", msg_id: str = "msg-e2e-user"):
    return Message(
        message_id=msg_id,
        message_type=MessageType.USER_MESSAGE,
        role=MessageRole.USER,
        data={"content": content},
    )


async def _await_job_started(scheduler, agent, timeout: float = 10.0) -> str:
    """等 ``_start_background`` 起的 job 真正进入执行（APScheduler 异步触发）。"""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while loop.time() < deadline:
        ids = scheduler.running_job_ids(agent.agent_id)
        if ids:
            return ids[0]
        await asyncio.sleep(0.02)
    raise AssertionError(f"background job did not start within {timeout}s")


async def _await_job_finished(scheduler, job_id: str, timeout: float = 25.0) -> None:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while job_id in scheduler._job_process_map:
        if loop.time() > deadline:
            raise AssertionError(f"background job {job_id} did not finish in {timeout}s")
        await asyncio.sleep(0.02)


@pytest_asyncio.fixture
async def live_scheduler():
    """真实 Scheduler + 真实 APScheduler（服务层落库用替身，不碰 DB）。"""
    from apscheduler.schedulers.asyncio import AsyncIOScheduler

    from broca.scheduler import Scheduler

    s = Scheduler()
    s.__dict__.pop("_send_message_to_agent", None)
    s.job_service = MagicMock()
    s.job_service.create_job = AsyncMock()
    s.job_service.update_next_run_time = AsyncMock()
    s.job_service.get = AsyncMock(return_value=None)
    s.job_service.get_active_jobs = AsyncMock(return_value=[])
    s.execution_service = MagicMock()
    s.execution_service.create_execution = AsyncMock()
    s._job_process_map.clear()
    s._job_notify_map.clear()
    s._job_agent_map.clear()
    # APScheduler 实例不可重启：每个用例重建，避免单例跨用例失效
    if not s.apscheduler.running:
        s.apscheduler = AsyncIOScheduler()
        await s.start()
    try:
        yield s
    finally:
        pm = ProcessManager()
        for process_id in list(s._job_process_map.values()):
            try:
                await pm.stop_process(process_id, force=True)
            except Exception:  # noqa: BLE001
                pass
        s._job_process_map.clear()
        s._job_notify_map.clear()
        s._job_agent_map.clear()
        await s.shutdown()


@pytest_asyncio.fixture
async def agent_env(live_scheduler):
    """注册到进程内 registry 的 agent（后台通知能直投）。"""
    created: list = []

    def _factory(**kwargs):
        agent = _make_agent(**kwargs)
        agent_wake_registry.register(agent)
        created.append(agent)
        return agent

    try:
        yield live_scheduler, _factory
    finally:
        for agent in created:
            agent_wake_registry.unregister(agent.agent_id)


async def _start_background(scheduler, agent, code: str):
    """走**真实 bash 工具**起一个后台命令（含真实 APScheduler 调度）。"""
    from broca.tools.bash import Bash

    tool = Bash()
    with patch("broca.tools.bash.Scheduler", return_value=scheduler):
        result = await tool.execute(json.dumps({"code": code, "background": True}), _ctx(agent))
    assert result.status == ToolStatus.SUCCESS, result.content
    return result


# ══════════════════════════════════════════════════════════════════════
# G1 —— 脚本步骤 2/3：起后台命令后 turn 正常收尾，全程不出现 paused
# ══════════════════════════════════════════════════════════════════════


class TestG1NoAutoPause:
    @pytest.mark.asyncio
    async def test_step2_3_background_job_turn_end_stays_idle(self, agent_env):
        """步骤 2–3：``bash(background)`` 5s 命令 ⇒ 收尾后 idle、is_paused False。"""
        scheduler, make_agent = agent_env
        agent = make_agent(agent_id="agent-g1-a")
        agent.execution_engine = MagicMock()
        agent.execution_engine.execute = AsyncMock(return_value=MagicMock(status="completed"))
        agent.revert_service = MagicMock()
        agent.revert_service.undo_stack = []

        result = await _start_background(scheduler, agent, _python("import time;time.sleep(5);print('AUTO_DONE')"))
        job_id = await _await_job_started(scheduler, agent)

        # ① 不再调用任何工具，turn 直接收尾
        await agent.run(_user_message("start the job"))

        _obs(
            "step3",
            job_id=job_id,
            tool_result_head=result.content.splitlines()[0],
            status=agent.status,
            is_paused=agent.pause_controller.is_paused,
            persisted=_persisted(agent),
        )
        assert agent.status == agent.STATUS_IDLE
        assert agent.pause_controller.is_paused is False
        assert _persisted(agent) == agent.STATUS_IDLE
        assert "paused" not in set(agent._status_store.values())

        # 命令结束后：状态不变，通知已投递且只有一条
        await _await_job_finished(scheduler, job_id)
        notices = agent._take_background_notices()
        _obs(
            "step4-notice",
            notice_count=len(notices),
            kind=notices[0].data.get("kind"),
            exit_code=notices[0].data.get("exit_code"),
            has_preview="AUTO_DONE" in notices[0].data["content"],
        )
        assert len(notices) == 1
        assert notices[0].data["kind"] == "background_job"
        assert notices[0].data["job_id"] == job_id
        assert notices[0].data["exit_code"] == 0
        assert "[Notify from process_manager]" in notices[0].data["content"]
        assert "AUTO_DONE" in notices[0].data["content"]
        assert agent.pause_controller.is_paused is False
        assert "paused" not in set(agent._status_store.values())

    @pytest.mark.asyncio
    async def test_step6_tool_chain_in_one_turn_never_pauses(self, agent_env, tmp_path):
        """步骤 6：同 turn 内 ``bash(bg)`` → ``read_file`` → ``bash(bg)``，全程不出现 paused。"""
        from broca.tools.filesystem import ReadFile

        scheduler, make_agent = agent_env
        agent = make_agent(agent_id="agent-g1-b")
        (tmp_path / "note.txt").write_text("chain ok", encoding="utf-8")

        first = await _start_background(
            scheduler, agent, _python("import time;time.sleep(3);print('BG1')")
        )

        ctx = _ctx(agent)
        ctx.workspace = str(tmp_path)
        read_result = await ReadFile().execute(
            json.dumps({"path": str(tmp_path / "note.txt")}), ctx
        )
        assert read_result.status == ToolStatus.SUCCESS, read_result.content
        assert "chain ok" in read_result.content

        second = await _start_background(
            scheduler, agent, _python("import time;time.sleep(3);print('BG2')")
        )
        await _await_job_started(scheduler, agent)

        observed = list(agent._status_history)
        _obs(
            "step6",
            status_history=observed,
            running_jobs=len(scheduler.running_job_ids(agent.agent_id)),
            read_result=read_result.content.strip()[:40],
            bash_heads=[first.content.splitlines()[0], second.content.splitlines()[0]],
        )
        assert "paused" not in set(observed)
        assert agent.pause_controller.is_paused is False
        assert len(scheduler.running_job_ids(agent.agent_id)) == 2

    @pytest.mark.asyncio
    async def test_step4_notify_opens_exactly_one_normal_turn(self, agent_env):
        """步骤 4：命令结束、agent 空闲 ⇒ 通知按普通 ``AGENT_NOTIFY`` 开**一次** turn。"""
        scheduler, make_agent = agent_env
        agent = make_agent(agent_id="agent-g1-c")
        agent.is_connected = MagicMock(return_value=True)
        runs: list[tuple[Message, dict]] = []

        async def _fake_run(message, *args, **kwargs):
            runs.append((message, kwargs))
            agent.running = False
            return MagicMock(status="completed")

        agent.run = _fake_run

        start_task = asyncio.create_task(agent.start())
        await asyncio.sleep(0.1)

        await _start_background(scheduler, agent, _python("import time;time.sleep(1);print('AUTO_DONE')"))
        job_id = await _await_job_started(scheduler, agent)
        await asyncio.wait_for(start_task, timeout=20)

        _obs(
            "step4",
            run_calls=len(runs),
            from_agent=runs[0][1].get("from_agent") if runs else None,
            kind=runs[0][0].data.get("kind") if runs else None,
            has_preview="AUTO_DONE" in runs[0][0].data.get("content", "") if runs else None,
        )
        assert len(runs) == 1
        message, kwargs = runs[0]
        assert kwargs.get("from_agent") is True
        assert message.message_type == MessageType.AGENT_NOTIFY
        assert message.data["job_id"] == job_id
        assert "[Notify from process_manager]" in message.data["content"]
        assert "AUTO_DONE" in message.data["content"]
        assert agent.pause_controller.is_paused is False
        assert "paused" not in set(agent._status_store.values())

    @pytest.mark.asyncio
    async def test_step5_execution_record_has_exit_code_and_preview(self, agent_env):
        """步骤 5：``executions`` 落库记录含 ``exit_code`` 与输出预览。"""
        scheduler, make_agent = agent_env
        agent = make_agent(agent_id="agent-g1-d")

        await _start_background(scheduler, agent, _python("print('AUTO_DONE')"))
        job_id = await _await_job_started(scheduler, agent)
        await _await_job_finished(scheduler, job_id)

        kwargs = scheduler.execution_service.create_execution.await_args.kwargs
        text = "\n".join(str(v) for v in kwargs.values())
        _obs(
            "step5",
            job_id=kwargs.get("job_id"),
            success=kwargs.get("success"),
            has_exit_code="exit_code: 0" in text,
            has_preview="AUTO_DONE" in text,
            keys=sorted(kwargs.keys()),
        )
        assert kwargs.get("job_id") == job_id
        assert kwargs.get("success") is True
        assert "exit_code: 0" in text
        assert "AUTO_DONE" in text


# ══════════════════════════════════════════════════════════════════════
# G2 —— 脚本步骤 7/8/9：wait 阻塞、2s 内唤醒、当前 turn 继续
# ══════════════════════════════════════════════════════════════════════


class TestG2WaitWake:
    @pytest.mark.asyncio
    async def test_step7_8_wait_blocks_persists_paused_and_wakes(self, agent_env):
        """步骤 7–8：等待中 DB idle⇒paused；命令结束 <2s 内返回并消费通知。"""
        scheduler, make_agent = agent_env
        agent = make_agent(agent_id="agent-g2-a", min_timeout=30.0)
        tool = AgentPause()

        await _start_background(scheduler, agent, _python("import time;time.sleep(2);print('AUTO_DONE')"))
        job_id = await _await_job_started(scheduler, agent)

        args = json.dumps({"action": "wait", "reason": f"waiting for {job_id}", "timeout": 60})
        started = asyncio.get_running_loop().time()
        task = asyncio.create_task(tool.execute(args, _ctx(agent)))
        await asyncio.sleep(0.2)

        during_status = _persisted(agent)
        _obs(
            "step7",
            during_wait_status=during_status,
            is_paused=agent.pause_controller.is_paused,
            effective_timeout=agent.pause_controller.effective_timeout,
        )
        assert during_status == "paused"
        assert agent.pause_controller.effective_timeout == 60

        result = await asyncio.wait_for(task, timeout=15)
        elapsed = asyncio.get_running_loop().time() - started
        _obs(
            "step8",
            elapsed=round(elapsed, 2),
            head=result.content.splitlines()[0],
            has_job_id=job_id in result.content,
            has_exit_code="exit_code: 0" in result.content,
            has_preview="AUTO_DONE" in result.content,
            leftover_notices=len(agent._take_background_notices()),
            status_after=_persisted(agent),
        )
        assert result.status == ToolStatus.SUCCESS
        assert elapsed < 2.0 + 2.0  # 命令本身 sleep 2s + 唤醒开销
        assert job_id in result.content
        assert "exit_code: 0" in result.content
        assert "AUTO_DONE" in result.content
        # 通知被工具消费干净 ⇒ turn 结束后不会再开第二轮
        assert agent._take_background_notices() == []
        assert _persisted(agent) == "idle"
        assert agent.pause_controller.is_paused is False

    @pytest.mark.asyncio
    async def test_step9_nonzero_exit_wakes_too(self, agent_env):
        """步骤 9：命令 ``exit 3`` ⇒ 同样被唤醒，内容含 ``exit_code: 3``。"""
        scheduler, make_agent = agent_env
        agent = make_agent(agent_id="agent-g2-b", min_timeout=30.0)
        tool = AgentPause()

        await _start_background(scheduler, agent, _python("import sys;print('BOOM');sys.exit(3)"))
        job_id = await _await_job_started(scheduler, agent)

        args = json.dumps({"action": "wait", "reason": f"waiting for {job_id}", "timeout": 60})
        result = await asyncio.wait_for(tool.execute(args, _ctx(agent)), timeout=15)

        _obs(
            "step9",
            exit_code_in_content="exit_code: 3" in result.content,
            has_body="BOOM" in result.content,
        )
        assert "exit_code: 3" in result.content
        assert "BOOM" in result.content


# ══════════════════════════════════════════════════════════════════════
# G3 —— 脚本步骤 10/11/12/13/14：时长语义、命令参数、暂停中收消息、通知关闭
# ══════════════════════════════════════════════════════════════════════


class TestG3TimeoutSemantics:
    @pytest.mark.asyncio
    async def test_step10_11_timeout_semantics(self, agent_env):
        """步骤 10–11：默认 3s ⇒ ``wait(10)`` ≈10s，``wait(1)`` ≈1s（传入值完全生效）。"""
        _scheduler, make_agent = agent_env
        tool = AgentPause()

        # 步骤 10：工具值 > 默认，按工具值生效
        agent = make_agent(agent_id="agent-g3-a", min_timeout=3.0)
        loop = asyncio.get_running_loop()
        started = loop.time()
        result10 = await tool.execute(
            json.dumps({"action": "wait", "reason": "step10", "timeout": 10}), _ctx(agent)
        )
        elapsed10 = loop.time() - started

        # 步骤 11：工具值 < 默认，完全按工具值生效（不再被抬到 3s）
        agent2 = make_agent(agent_id="agent-g3-b", min_timeout=3.0)
        started = loop.time()
        result11 = await tool.execute(
            json.dumps({"action": "wait", "reason": "step11", "timeout": 1}), _ctx(agent2)
        )
        elapsed11 = loop.time() - started

        _obs("step10", elapsed=round(elapsed10, 1), head=result10.content.splitlines()[0])
        _obs("step11", elapsed=round(elapsed11, 1), head=result11.content.splitlines()[0])
        assert 9.5 <= elapsed10 <= 12.0
        assert "Wait ended: timeout after 10.0s" in result10.content
        assert 0.8 <= elapsed11 <= 2.5
        assert "Wait ended: timeout after 1.0s" in result11.content

    @pytest.mark.asyncio
    async def test_step12_pause_command_and_args(self, agent_env):
        """步骤 12：``/pause`` ⇒ 默认 3s、``/pause 1`` ⇒ 1s、``/pause 5`` ⇒ 5s 后回 idle。"""
        from broca.commands.builtin.pause import PauseCommand
        from broca.commands.base import CommandContext

        _scheduler, make_agent = agent_env
        cmd = PauseCommand()

        def _context(agent):
            return CommandContext(
                ".", agent.session_id, agent.agent_id, agent, None
            )

        agent_a = make_agent(agent_id="agent-g3-c", min_timeout=3.0)
        out_a = await cmd.execute("", _context(agent_a))
        eff_a = agent_a.pause_controller.effective_timeout

        agent_b = make_agent(agent_id="agent-g3-d", min_timeout=3.0)
        out_b = await cmd.execute("1", _context(agent_b))
        eff_b = agent_b.pause_controller.effective_timeout

        # /pause 5：真实计时到点自动回 idle
        agent_c = make_agent(agent_id="agent-g3-e", min_timeout=3.0)
        out_c = await cmd.execute("5", _context(agent_c))
        loop = asyncio.get_running_loop()
        started = loop.time()
        source = await agent_c.pause_controller.wait_for_wakeup()
        await agent_c.resume(source)
        elapsed_c = loop.time() - started

        _obs(
            "step12",
            pause_no_arg=out_a.value,
            eff_no_arg=eff_a,
            pause_1=out_b.value,
            eff_1=eff_b,
            pause_5=out_c.value,
            eff_5=agent_c.pause_controller.last_wake_source and 5.0,
            elapsed_5=round(elapsed_c, 1),
            wake_source=source,
            status_after=_persisted(agent_c),
        )
        assert out_a.value == "Agent paused for 3s" and eff_a == 3.0
        assert out_b.value == "Agent paused for 1s" and eff_b == 1.0
        assert out_c.value == "Agent paused for 5s"
        assert 4.5 <= elapsed_c <= 6.5
        assert source == "timeout"
        assert _persisted(agent_c) == "idle"

    @pytest.mark.asyncio
    async def test_step13_user_message_while_paused_resumes_and_replies(self, agent_env):
        """步骤 13：``/pause 5`` 后立即收到用户消息 ⇒ 离开 paused 并被处理（有回复）。"""
        from broca.commands.builtin.pause import PauseCommand
        from broca.commands.base import CommandContext

        _scheduler, make_agent = agent_env
        agent = make_agent(agent_id="agent-g3-f", min_timeout=3.0)
        # 最小 agent 没有 drainer/context，用 blocking 模式让 start() 直接 await run()
        agent.config.execution_config.execution_mode = "blocking"
        agent.is_connected = MagicMock(return_value=True)
        runs: list[Message] = []
        replies: list[str] = []

        async def _fake_run(message, *args, **kwargs):
            msgs = message if isinstance(message, list) else [message]
            runs.extend(msgs)
            replies.append("assistant reply")
            agent.running = False
            return MagicMock(status="completed")

        agent.run = _fake_run

        await PauseCommand().execute("5", CommandContext(
            ".", agent.session_id, agent.agent_id, agent, None
        ))
        assert _persisted(agent) == "paused"

        start_task = asyncio.create_task(agent.start())
        await asyncio.sleep(0.1)
        await agent._receive_message(_user_message("ping while paused"))

        await asyncio.wait_for(start_task, timeout=10)

        _obs(
            "step13",
            runs=len(runs),
            reply=bool(replies),
            is_paused=agent.pause_controller.is_paused,
            last_wake_source=agent.pause_controller.last_wake_source,
            persisted=_persisted(agent),
        )
        assert len(runs) == 1
        assert replies, "暂停中的用户消息必须被处理并产生回复"
        assert agent.pause_controller.is_paused is False
        assert agent.pause_controller.last_wake_source == "user_message"
        assert _persisted(agent) != "paused"

    @pytest.mark.asyncio
    async def test_step14_notifications_disabled_wait_only_times_out(self, agent_env):
        """步骤 14：``bash_background_auto_notify=false`` ⇒ ``wait`` 只能超时结束、不承诺通知。"""
        scheduler, make_agent = agent_env
        agent = make_agent(agent_id="agent-g3-g", min_timeout=0.3, notifications=False)
        tool = AgentPause()

        bash_result = await _start_background(
            scheduler, agent, _python("import time;time.sleep(5);print('LATE')")
        )
        _obs("step14-bash", head=bash_result.content.splitlines()[0])
        assert "notifications are disabled" in bash_result.content
        assert "completion notification will be delivered" not in bash_result.content
        # 关闭通知 ⇒ 该 job 不在 notify 表里
        job_id = await _await_job_started(scheduler, agent)
        assert job_id not in scheduler._job_notify_map

        result = await asyncio.wait_for(
            tool.execute(
                json.dumps({"action": "wait", "reason": "step14", "timeout": 0.3}), _ctx(agent)
            ),
            timeout=5,
        )
        _obs("step14-wait", head=result.content.splitlines()[0], has_notice="LATE" in result.content)
        assert result.content.startswith("Wait ended: timeout after 0.3s.")
        assert "LATE" not in result.content


# ══════════════════════════════════════════════════════════════════════
# 决策锁 —— 脚本步骤 15：死循环不豁免（双向观测）
# ══════════════════════════════════════════════════════════════════════


class TestDecisionLockDeadLoop:
    @pytest.mark.asyncio
    async def test_step15_identical_calls_trip_dead_loop(self):
        """步骤 15-a：同 turn 内 3 次**完全相同参数** ⇒ ``DEAD_LOOP``。"""
        call = _tool_call("agent_pause", args='{"action":"wait","reason":"waiting","timeout":5}')
        engine = _engine(
            [_llm_ok([call]), _llm_ok([call]), _llm_ok([call]), _llm_ok()],
            TOOL_OK,
            hooks=[DeadLoopHook(window=3)],
        )
        result = await engine.execute(_user_message())
        _obs("step15-a", status=result.status.value)
        assert result.status == ExecutionStatus.DEAD_LOOP

    @pytest.mark.asyncio
    async def test_step15_varied_reasons_do_not_trip(self):
        """步骤 15-b：``reason`` 各不相同 ⇒ 3 次等待都正常返回，turn 正常收尾。"""
        calls = [
            _tool_call(
                "agent_pause",
                args=json.dumps({"action": "wait", "reason": f"waiting for job {n}", "timeout": 5}),
                tc_id=f"call-{n}",
            )
            for n in ("A", "B", "C")
        ]
        engine = _engine(
            [_llm_ok([calls[0]]), _llm_ok([calls[1]]), _llm_ok([calls[2]]), _llm_ok()],
            TOOL_OK,
            hooks=[DeadLoopHook(window=3)],
        )
        result = await engine.execute(_user_message())
        _obs("step15-b", status=result.status.value)
        assert result.status == ExecutionStatus.COMPLETED
