"""Phase 2: 后台命令完成通知（Scheduler 直投 + bash 自动开通知）。

对应 plans/agent-pause-mechanism-plan.md Phase 2 / Task 2.1：

* 后台命令结束（含**失败**）⇒ 一条普通 ``AGENT_NOTIFY``
  （``data.kind == "background_job"``），同进程直投、跨进程回退 socket，
  两条路径载荷形状一致；
* 通知开关：job 级 ``_job_notify_map``（总闸）与全局
  ``execution.bash_background_auto_notify``（默认开）；
* 文案不骗人：开关关闭时不得承诺"会收到通知"；
* ``Scheduler.running_job_ids(agent_id)`` 只认本进程真正在跑的 job；
* **铁律**：后台命令在跑 ⇒ turn 收尾仍是 ``idle``，永不自动暂停；
  通知按既有 ``AGENT_NOTIFY`` 语义开一次普通 turn。
"""

from __future__ import annotations

import asyncio
import shlex
import sys
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
import pytest_asyncio

from broca.agent_pause import PauseController, agent_wake_registry
from broca.process_manager import ProcessManager, ProcessStatus
from broca.session.models import Message, MessageRole, MessageType


# ══════════════════════════════════════════════════════════════════════
# Helpers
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


@pytest_asyncio.fixture
async def scheduler():
    """Scheduler 单例：真实进程 + 真实通知链路，服务层用替身（不碰 DB）。

    注意 ``Scheduler`` 是进程级单例：任何用例若在实例上挂了替身（如
    ``s._send_message_to_agent = AsyncMock()``），会泄漏到后续用例。这里先清掉。
    """
    from broca.scheduler import Scheduler

    s = Scheduler()
    s.__dict__.pop("_send_message_to_agent", None)
    s.job_service = MagicMock()
    s.job_service.create_job = AsyncMock()
    s.job_service.update_next_run_time = AsyncMock()
    s.job_service.get = AsyncMock(return_value=None)  # _cleanup_one_time_job 无事可做
    s.execution_service = MagicMock()
    s.execution_service.create_execution = AsyncMock()
    s._job_process_map.clear()
    s._job_notify_map.clear()
    s._job_agent_map.clear()
    try:
        yield s
    finally:
        pm = ProcessManager()
        for process_id in list(s._job_process_map.values()):
            try:
                await pm.stop_process(process_id, force=True)
            except Exception:
                pass
        s._job_process_map.clear()
        s._job_notify_map.clear()
        s._job_agent_map.clear()
        await s.shutdown()


def _make_agent(*, agent_id: str = "agent-bg-test", queue_size: int = 10):
    """最小 Agent（跳过 create()，不连 socket），status 落库可读回。"""
    from broca.agent import Agent

    agent = Agent.__new__(Agent)
    agent.config = MagicMock()
    agent.config.execution_config.agent_pause_min_timeout = 0.3
    agent.config.execution_config.agent_pause_enabled = True
    agent.config.execution_config.bash_background_auto_notify = True
    agent.config.execution_config.execution_mode = "non_blocking"
    agent.config.save_history = True
    agent.llm_client = MagicMock()
    agent.session_manager = MagicMock()
    agent.session_manager.session_id = "sess-bg-test"

    status_store: dict[str, str] = {}

    async def _update_status(aid, new_status):
        status_store[aid] = new_status

    agent.session_manager.agent_service.update_agent_status = AsyncMock(
        side_effect=_update_status
    )
    agent._status_store = status_store
    agent.agent_id = agent_id
    agent.name = "bg-test-agent"
    agent.role = "assistant"
    agent.status = Agent.STATUS_IDLE
    agent.session_id = "sess-bg-test"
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
    agent.pause_controller = PauseController(agent.agent_id, min_timeout=0.3)
    return agent


@pytest.fixture
def registered_agent():
    """创建并注册到进程内 registry 的 agent；用后自动注销。"""
    created = []

    def _factory(**kwargs):
        agent = _make_agent(**kwargs)
        agent_wake_registry.register(agent)
        created.append(agent)
        return agent

    yield _factory

    for agent in created:
        agent_wake_registry.unregister(agent.agent_id)


def _user_message(content: str = "hello"):
    return Message(
        message_type=MessageType.USER_MESSAGE,
        role=MessageRole.USER,
        data={"content": content},
    )


def _drain(queue) -> list[Message]:
    out = []
    while not queue.empty():
        out.append(queue.get_nowait())
    return out


def _persisted_status(agent) -> str | None:
    return agent._status_store.get(agent.agent_id)


async def _await_job_finished(scheduler, job_id: str, timeout: float = 20.0) -> None:
    """等 ``_wait_and_record`` 走完（它在 finally 里清理 _job_process_map）。"""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while job_id in scheduler._job_process_map:
        if loop.time() > deadline:
            raise AssertionError(f"background job {job_id} did not finish in {timeout}s")
        await asyncio.sleep(0.02)


class _FakeProcessInfo:
    """ProcessInfo 替身：可控结束码 + 真实输出文件（供 _tail_file 读取）。"""

    def __init__(self, exit_code: int, stdout_path, stderr_path):
        self._process = MagicMock()
        self._process.wait = AsyncMock(return_value=exit_code)
        self.status = ProcessStatus.RUNNING
        self.exit_code = None
        self.process_id = "fake-process"
        self.stdout_path = stdout_path
        self.stderr_path = stderr_path


def _fake_process(tmp_path, *, exit_code: int = 0, stdout: str = "", stderr: str = ""):
    proc_dir = tmp_path / "fake_proc"
    proc_dir.mkdir(parents=True, exist_ok=True)
    out = proc_dir / "stdout.log"
    err = proc_dir / "stderr.log"
    out.write_text(stdout)
    err.write_text(stderr)
    return _FakeProcessInfo(exit_code, out, err)


# ══════════════════════════════════════════════════════════════════════
# A. Scheduler 侧的完成通知链路
# ══════════════════════════════════════════════════════════════════════


class TestSchedulerCompletionNotify:
    @pytest.mark.asyncio
    async def test_notify_delivers_in_process(self, scheduler, registered_agent):
        """AC: 同进程 agent 收到 AGENT_NOTIFY(kind=background_job)，含 job_id/exit_code/DONE。"""
        agent = registered_agent()
        job_id = "job_notify_delivers"
        scheduler._job_notify_map[job_id] = True

        await scheduler._execute_command(
            job_id,
            _python("import time;time.sleep(0.2);print('DONE')"),
            agent.agent_id,
        )
        await _await_job_finished(scheduler, job_id)

        messages = _drain(agent.message_queue)
        assert len(messages) == 1, f"expected exactly one notify, got {messages}"
        msg = messages[0]

        assert msg.message_type == MessageType.AGENT_NOTIFY
        assert msg.data["kind"] == "background_job"
        assert msg.data["job_id"] == job_id
        assert msg.data["exit_code"] == 0
        assert "job_id" in msg.data["content"]
        assert "exit_code: 0" in msg.data["content"]
        assert "DONE" in msg.data["content"]
        # 同进程直投成功 ⇒ 只落一条执行记录，不额外走 socket
        assert scheduler.execution_service.create_execution.await_count == 1

    @pytest.mark.asyncio
    async def test_notify_falls_back_to_socket_when_agent_not_in_process(
        self, scheduler, tmp_path, monkeypatch
    ):
        """AC: 未注册 agent ⇒ notify 返回 False 并回退 _send_message_to_agent 一次，不抛异常。"""
        info = _fake_process(tmp_path, exit_code=0, stdout="DONE")
        job_id = "job_fallback"
        scheduler._job_notify_map[job_id] = True
        monkeypatch.setattr(scheduler, "_send_message_to_agent", AsyncMock())

        await scheduler._wait_and_record(job_id, info, "agent-not-in-this-process")

        scheduler._send_message_to_agent.assert_awaited_once()
        call = scheduler._send_message_to_agent.await_args
        assert call.kwargs["job_id"] == job_id
        assert call.kwargs["exit_code"] == 0
        assert "DONE" in call.args[1]
        assert job_id not in scheduler._job_process_map

    @pytest.mark.asyncio
    async def test_failed_job_notifies_with_nonzero_exit_code(
        self, scheduler, registered_agent
    ):
        """AC: 非零退出（sys.exit(3)）也通知，含 exit_code: 3 且 status: failed。"""
        agent = registered_agent(agent_id="agent-bg-fail")
        job_id = "job_exit3"
        scheduler._job_notify_map[job_id] = True

        await scheduler._execute_command(
            job_id, _python("import sys;sys.exit(3)"), agent.agent_id
        )
        await _await_job_finished(scheduler, job_id)

        messages = _drain(agent.message_queue)
        assert len(messages) == 1
        content = messages[0].data["content"]
        assert messages[0].data["exit_code"] == 3
        assert "exit_code: 3" in content
        assert "status: failed" in content

    @pytest.mark.asyncio
    async def test_notify_disabled_writes_execution_only(
        self, scheduler, registered_agent
    ):
        """AC: notify=False ⇒ 不投递，但 create_execution 仍被调用。"""
        agent = registered_agent(agent_id="agent-bg-silent")
        job_id = "job_silent"
        # 刻意不设置 _job_notify_map[job_id]

        await scheduler._execute_command(
            job_id, _python("print('QUIET')"), agent.agent_id
        )
        await _await_job_finished(scheduler, job_id)

        assert _drain(agent.message_queue) == []
        assert scheduler.execution_service.create_execution.await_count == 1

    @pytest.mark.asyncio
    async def test_completion_record_has_exit_code_and_preview(self, scheduler, tmp_path):
        """AC: execution.result 含 exit_code 与输出预览（用户的唯一自查出口）。"""
        info = _fake_process(tmp_path, exit_code=0, stdout="PREVIEW-MARKER\n")

        await scheduler._wait_and_record("job_record", info, None)

        assert scheduler.execution_service.create_execution.await_count == 1
        call = scheduler.execution_service.create_execution.await_args
        assert call.kwargs["success"] is True
        result = call.kwargs["result"]
        assert "exit_code: 0" in result
        assert "PREVIEW-MARKER" in result

    @pytest.mark.asyncio
    async def test_running_job_ids_tracks_agent_and_clears(self, scheduler):
        """AC: 起后台命令后含该 job，结束后返回空；且只归属于自己的 agent。"""
        job_id = "job_sleep"
        await scheduler._execute_command(
            job_id, _python("import time;time.sleep(1.0)"), "agent-runner"
        )

        assert scheduler.running_job_ids("agent-runner") == [job_id]
        assert scheduler.running_job_ids("other-agent") == []
        assert scheduler.running_job_ids("") == []

        await _await_job_finished(scheduler, job_id)
        assert scheduler.running_job_ids("agent-runner") == []


# ══════════════════════════════════════════════════════════════════════
# B. bash 侧：后台模式自动开通知 + 文案不骗人
# ══════════════════════════════════════════════════════════════════════


class TestBashBackgroundAutoNotify:
    @staticmethod
    def _context(*, auto_notify: bool = True, agent_id: str = "agent-bash"):
        from broca.tools.tool import ToolCallContext

        ctx = ToolCallContext()
        ctx.session_id = "sess-bash"
        ctx.workspace = "."
        ctx.agent = MagicMock()
        ctx.agent.agent_id = agent_id
        ctx.agent.config.execution_config.bash_background_auto_notify = auto_notify
        return ctx

    @staticmethod
    async def _run_background(context):
        from broca.tools.bash import Bash

        tool = Bash()
        fake_scheduler = MagicMock()
        fake_scheduler.running = True
        fake_scheduler.add_job = AsyncMock(return_value="job_bg_1")
        with patch("broca.tools.bash.Scheduler", return_value=fake_scheduler):
            result = await tool._run_background("echo hi", context)
        return result, fake_scheduler

    @pytest.mark.asyncio
    async def test_bash_background_sets_notify_true(self):
        """AC: 默认配置下 add_job(notify=True)。"""
        result, fake_scheduler = await self._run_background(self._context())

        assert result.status.value == "success"
        assert fake_scheduler.add_job.await_args.kwargs["notify"] is True

    @pytest.mark.asyncio
    async def test_bash_background_notify_disabled_by_config(self):
        """AC: bash_background_auto_notify=False ⇒ add_job(notify=False)。"""
        _, fake_scheduler = await self._run_background(
            self._context(auto_notify=False)
        )

        assert fake_scheduler.add_job.await_args.kwargs["notify"] is False

    @pytest.mark.asyncio
    async def test_bash_background_result_mentions_notification(self):
        """AC: 开启时文案含 completion notification / job_id / agent_pause。"""
        result, _ = await self._run_background(self._context())

        content = result.content
        assert "completion notification" in content
        assert "job_id" in content
        assert "agent_pause" in content
        # 引导文案必须与工具当前 schema 一致：agent_pause 已没有 action 参数，
        # 必填的是 reason（曾经写成 agent_pause(action='wait')）。
        assert "agent_pause(reason=" in content
        assert "action=" not in content

    @pytest.mark.asyncio
    async def test_bash_background_disabled_result_does_not_promise_notification(self):
        """AC(v6): 关闭时不得承诺通知 —— 不能出现 "completion notification will be delivered"。"""
        result, _ = await self._run_background(self._context(auto_notify=False))

        content = result.content
        assert "completion notification will be delivered" not in content
        assert "notifications are disabled" in content


# ══════════════════════════════════════════════════════════════════════
# C. ★ G1 守卫：永不自动暂停 + 通知按普通 notify 开一次 turn
# ══════════════════════════════════════════════════════════════════════


class TestNoAutoPauseAndNotifySemantics:
    @pytest.mark.asyncio
    async def test_turn_end_never_auto_pauses(self, scheduler, registered_agent):
        """★ AC: 起后台命令后 turn 正常收尾 ⇒ DB idle、is_paused False；job 结束状态不变。"""
        agent = registered_agent(agent_id="agent-turn-end")
        agent.execution_engine = MagicMock()
        agent.execution_engine.execute = AsyncMock(
            return_value=MagicMock(status="completed")
        )
        agent.revert_service = MagicMock()
        agent.revert_service.undo_stack = []

        job_id = "job_turn_end"
        scheduler._job_notify_map[job_id] = True
        await scheduler._execute_command(
            job_id,
            _python("import time;time.sleep(0.5);print('DONE')"),
            agent.agent_id,
        )
        assert scheduler.running_job_ids(agent.agent_id) == [job_id]

        # turn 正常跑完（后台 job 仍在跑）
        await agent.run(_user_message())

        assert agent.pause_controller.is_paused is False
        assert agent.status == agent.STATUS_IDLE
        assert _persisted_status(agent) == agent.STATUS_IDLE

        # job 结束、通知已投递 ⇒ 状态依旧不变，全程没有 paused
        await _await_job_finished(scheduler, job_id)
        assert len(_drain(agent.message_queue)) == 1

        assert agent.pause_controller.is_paused is False
        assert agent.status == agent.STATUS_IDLE
        assert "paused" not in set(agent._status_store.values())
        assert not hasattr(agent, "_maybe_auto_pause")
        assert not hasattr(agent, "_deferred_notices")

    @pytest.mark.asyncio
    async def test_bg_notify_opens_normal_turn_when_idle(
        self, scheduler, registered_agent
    ):
        """★ AC: 空闲时收到该通知 ⇒ 按既有 AGENT_NOTIFY 语义开一次 turn。"""
        agent = registered_agent(agent_id="agent-idle-turn")
        agent.is_connected = MagicMock(return_value=True)
        runs: list[tuple[Message, dict]] = []

        async def _fake_run(message, *args, **kwargs):
            runs.append((message, kwargs))
            agent.running = False  # 让 start() 的循环在本次 turn 后退出
            return MagicMock(status="completed")

        agent.run = _fake_run

        start_task = asyncio.create_task(agent.start())
        await asyncio.sleep(0.1)  # 让 start() 进入 message_queue.get()

        job_id = "job_idle_notify"
        scheduler._job_notify_map[job_id] = True
        await scheduler._execute_command(
            job_id,
            _python("import time;time.sleep(0.1);print('DONE')"),
            agent.agent_id,
        )

        await asyncio.wait_for(start_task, timeout=15)

        assert len(runs) == 1, f"run() must be called exactly once, got {len(runs)}"
        message, kwargs = runs[0]
        assert kwargs.get("from_agent") is True
        assert message.message_type == MessageType.AGENT_NOTIFY
        assert message.data["kind"] == "background_job"
        assert message.data["job_id"] == job_id
        assert "DONE" in message.data["content"]
        assert "paused" not in set(agent._status_store.values())
        assert agent.pause_controller.is_paused is False


# ══════════════════════════════════════════════════════════════════════
# D. 统一的跨进程 notify 语义（提醒 / 启动失败也走 AGENT_NOTIFY）
# ══════════════════════════════════════════════════════════════════════


class TestUnifiedNotifySemantics:
    """Scheduler 发出的所有 agent 消息都是同形状的 ``AGENT_NOTIFY``。"""

    @staticmethod
    def _capture_client():
        """替身 SocketIOClient，捕获 `send_message` 的 Message。"""
        client = MagicMock()
        client.connect = AsyncMock(return_value=True)
        client.send_message = AsyncMock()
        client.disconnect = AsyncMock()
        return client

    @pytest.mark.asyncio
    async def test_reminder_delivered_as_agent_notify(self, scheduler):
        """提醒也是 notify 语义（kind=reminder），不再是 USER_MESSAGE。"""
        client = self._capture_client()
        with patch(
            "broca.communication.socketio_client.SocketIOClient",
            return_value=client,
        ):
            await scheduler._send_message_to_agent(
                "agent-reminder", "Reminder:stand up", kind="reminder", job_id="job_r1"
            )

        client.send_message.assert_awaited_once()
        msg = client.send_message.await_args.args[0]
        assert msg.message_type == MessageType.AGENT_NOTIFY
        assert msg.receiver_id == "agent-reminder"
        assert msg.sender_id == "scheduler"
        assert msg.data["kind"] == "reminder"
        assert msg.data["job_id"] == "job_r1"
        assert msg.data["content"] == "Reminder:stand up"

    @pytest.mark.asyncio
    async def test_execute_reminder_uses_notify_kind(self, scheduler, monkeypatch):
        """AC: _execute_reminder 走 kind=reminder 的 notify，并记录执行结果。"""
        monkeypatch.setattr(scheduler, "_send_message_to_agent", AsyncMock())

        await scheduler._execute_reminder("job_rem", "drink water", "agent-rem")

        scheduler._send_message_to_agent.assert_awaited_once()
        call = scheduler._send_message_to_agent.await_args
        assert call.args[0] == "agent-rem"
        assert call.args[1] == "Reminder:drink water"
        assert call.kwargs["kind"] == "reminder"
        assert call.kwargs["job_id"] == "job_rem"
        assert scheduler.execution_service.create_execution.await_count == 1

    @pytest.mark.asyncio
    async def test_reminder_without_agent_id_is_not_sent(self, scheduler, monkeypatch):
        """回归：没有 agent_id 时不再往 receiver_id=None 投消息（也不再谎报 sent）。"""
        monkeypatch.setattr(scheduler, "_send_message_to_agent", AsyncMock())

        await scheduler._execute_reminder("job_rem_none", "drink water", None)

        scheduler._send_message_to_agent.assert_not_awaited()
        call = scheduler.execution_service.create_execution.await_args
        assert "not delivered" in call.kwargs["result"]

    @pytest.mark.asyncio
    async def test_command_start_failure_notifies_as_background_job(self, scheduler):
        """回归：进程起不来时通知仍是 background_job 形状（job_id 可自查）。"""
        client = self._capture_client()
        boom = AsyncMock(side_effect=RuntimeError("spawn failed"))
        with patch.object(ProcessManager, "start_process", boom), patch(
            "broca.communication.socketio_client.SocketIOClient",
            return_value=client,
        ):
            await scheduler._execute_command("job_boot_fail", "echo hi", "agent-boot")

        client.send_message.assert_awaited_once()
        msg = client.send_message.await_args.args[0]
        assert msg.message_type == MessageType.AGENT_NOTIFY
        assert msg.data["kind"] == "background_job"
        assert msg.data["job_id"] == "job_boot_fail"
        assert msg.data["exit_code"] is None
        assert "job_id: job_boot_fail" in msg.data["content"]
        assert "failed" in msg.data["content"]
        # 失败也要落库，且不留归属映射
        assert scheduler.execution_service.create_execution.await_count == 1
        assert scheduler.running_job_ids("agent-boot") == []


# ══════════════════════════════════════════════════════════════════════
# E. cron 定时命令与 bash 后台命令对齐：每次跑完都通知
# ══════════════════════════════════════════════════════════════════════


class TestCronCommandNotify:
    @staticmethod
    def _tool():
        from broca.tools.cron import CronTool

        tool = CronTool()
        tool.scheduler = MagicMock()
        tool.scheduler.running = True
        tool.scheduler.add_job = AsyncMock(return_value="job_cron_1")
        return tool

    @staticmethod
    def _context(agent_id: str = "agent-cron"):
        from broca.tools.tool import ToolCallContext

        ctx = ToolCallContext()
        ctx.session_id = "sess-cron"
        ctx.workspace = "."
        ctx.agent = MagicMock()
        ctx.agent.agent_id = agent_id
        return ctx

    @pytest.mark.asyncio
    async def test_cron_add_command_enables_notify(self):
        """AC: cron add_command 传给 add_job 的 notify is True（与 bash 后台对齐）。"""
        tool = self._tool()
        arguments = {
            "action": "add_command",
            "name": "nightly",
            "command": "echo hi",
            "trigger_type": "interval",
            "trigger": {"minutes": 5},
        }

        # 走真实 dispatch 路径（_execute 负责把 context.agent.agent_id 注入 arguments）
        result = await tool._execute(arguments, self._context())

        assert result.status.value == "success"
        call = tool.scheduler.add_job.await_args
        assert call.kwargs["notify"] is True
        assert call.kwargs["agent_id"] == "agent-cron"
        assert call.kwargs["job_type"].value == "command"

    @pytest.mark.asyncio
    async def test_cron_add_command_result_mentions_notification(self):
        """文案不骗人：结果确实承诺了通知，并且声明不会自动暂停。"""
        tool = self._tool()
        arguments = {
            "action": "add_command",
            "name": "nightly",
            "command": "echo hi",
            "trigger_type": "interval",
            "trigger": {"minutes": 5},
        }

        result = await tool._add_command(arguments, self._context())

        assert "completion notification" in result.content
        assert "never pauses the agent" in result.content
