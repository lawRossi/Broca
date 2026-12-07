"""``agent_pause`` 工具 —— 让 agent 显式进入「我在等」状态并阻塞等待唤醒。
"""

from __future__ import annotations

import asyncio
from typing import Any, Optional

from broca.agent_pause import PauseReason, WakeSource
from broca.logging_config import get_logger
from broca.tools.tool import Tool, ToolCallContext, ToolResult, ToolStatus

logger = get_logger(__name__)

#: 工具内部兜底超时在 controller 预算之外额外给的宽限（秒）。
#: 正常情况下 ``PauseController.wait_for_wakeup()`` 会先到点返回 ``timeout``，
#: 这里的 ``wait_for`` 只是防止（例如事件循环被长期阻塞后）工具永远不返回。
_WAIT_BUDGET_GRACE = 5.0

_NOTIFICATIONS_DISABLED_NOTE = (
    "Note: background job notifications are disabled "
    "(execution.bash_background_auto_notify=false); this wait can only end by "
    "timeout or by user/agent messages."
)


class AgentPause(Tool):
    """进入暂停并阻塞等待唤醒（本工具只有「等待」一个动作）。
    """

    is_readonly = True

    @property
    def name(self) -> str:
        return "agent_pause"

    @property
    def description(self) -> str:
        return (
            "进入暂停并阻塞等待：用户消息 / agent 消息 / 后台命令结束"
            "都会唤醒；超时自动恢复。"
        )

    @property
    def parameters(self) -> dict:
        return {
            "type": "object",
            "properties": {
                "reason": {
                    "type": "string",
                    "description": (
                        "本次等待的原因，必须写明在等什么（例如 'waiting for job 3f2a'、"
                        "'waiting for build result'）。"
                    ),
                },
                "timeout": {
                    "type": "number",
                    "description": (
                        "期望的暂停时长（秒，可为小数）。"
                    ),
                },
            },
            "required": ["reason"],
        }

    # ── 入口 ──────────────────────────────────────────────────────────
    async def _execute(self, arguments: dict, context: ToolCallContext) -> ToolResult:
        agent = context.agent
        if agent is None:
            return ToolResult(
                status=ToolStatus.ERROR,
                content="agent_pause requires an agent context but none was provided.",
            )

        action = str(arguments.get("action") or "").strip().lower()
        # 本工具只剩「等待」一个动作，因此 `action` 已从 schema 移除。仍容忍显式
        # `action="wait"`（历史 prompt / session memory 里可能残留）；其它值一律拒绝
        # 并解释原因，避免模型把一次无效调用误当成一次等待。
        if action in ("", "wait"):
            return await self._wait_result(agent, arguments)

        if action == "status":
            return ToolResult(
                status=ToolStatus.ERROR,
                content=(
                    "The 'status' action was removed: agent_pause only waits. "
                    "While paused this agent is blocked (no message consumption, no "
                    "LLM step, no tool calls), so a status query could never observe a "
                    "pause in progress. To decide whether it is worth waiting, read the "
                    "[Notify from process_manager] completion notice already in your "
                    "context, or call this tool with 'reason' and inspect "
                    "'running_job_ids' in the wait result."
                ),
            )

        return ToolResult(
            status=ToolStatus.ERROR,
            content=(
                f"Unknown action: {action!r}. agent_pause has a single action: 'wait' "
                "(just pass 'reason', plus optional 'timeout')."
            ),
        )

    # ── action=wait ───────────────────────────────────────────────────
    async def _wait_result(self, agent: Any, arguments: dict) -> ToolResult:
        reason = str(arguments.get("reason") or "").strip()
        if not reason:
            return ToolResult(
                status=ToolStatus.ERROR,
                content=(
                    "Parameter validation error: 'reason' is required for action='wait' "
                    "(state what you are waiting for, e.g. 'waiting for job <id>')."
                ),
            )

        timeout: Optional[float] = None
        raw_timeout = arguments.get("timeout")
        if raw_timeout is not None:
            try:
                timeout = float(raw_timeout)
            except (TypeError, ValueError):
                return ToolResult(
                    status=ToolStatus.ERROR,
                    content=(
                        "Parameter validation error: 'timeout' must be a number of "
                        f"seconds, got {raw_timeout!r}."
                    ),
                )

        # 1) 进入暂停 —— pause() 返回 False 表示配置关闭，不要傻等
        paused = await agent.pause(
            PauseReason.WAITING_TASK, timeout=timeout, detail=reason
        )
        if paused is False:
            return ToolResult(
                status=ToolStatus.ERROR,
                content=(
                    "Agent pause is disabled by configuration "
                    "(execution.agent_pause_enabled=false)."
                ),
            )

        controller = agent.pause_controller
        loop = asyncio.get_running_loop()
        started = loop.time()
        source: Optional[str] = None
        #: 进入等待那一刻本进程仍在跑的后台 job（只用于结果说明，不做等待门控 ——
        #: 等人类/agent 消息的合法用法没有在跑 job）
        jobs_at_entry: list = []
        #: 暂停开始**之前**就已入队的后台完成通知（竞态收口 2）
        pre_arrived: list = []
        effective = float(controller.effective_timeout)
        try:
            # 2) 竞态收口 1：pause() 的 await 点可能已经被唤醒（通知/用户消息恰好落在
            #    这一刻，PauseController 已 set 事件并清掉 _paused）⇒ 直接返回。
            if not controller.is_paused:
                source = controller.last_wake_source or WakeSource.MANUAL
            else:
                # 3) 竞态收口 2：通知早于暂停到达时不会再触发新事件，
                #    wait_for_wakeup() 会白等满整个下限 ⇒ 先摘一把队列。
                pre_arrived = self._take_notices(agent)
                if pre_arrived:
                    await controller.wake(
                        WakeSource.BACKGROUND_JOB,
                        detail="completion notice arrived before the wait started",
                    )
                    source = WakeSource.BACKGROUND_JOB
                else:
                    jobs_at_entry = self._running_job_ids(agent)
                    # 4) 工具自管理超时：预算 = controller 算出的实际时长 + 宽限
                    budget = effective + _WAIT_BUDGET_GRACE
                    try:
                        source = await asyncio.wait_for(
                            controller.wait_for_wakeup(), timeout=budget
                        )
                    except asyncio.TimeoutError:
                        # 兜底：正常情况下 controller 会先到点并返回 TIMEOUT
                        await controller.wake(WakeSource.TIMEOUT)
                        source = WakeSource.TIMEOUT

            waited = round(loop.time() - started, 1)

            # 5) 摘走已到达的后台通知：内容已经返回给模型，不能留到 turn 之后
            notices = pre_arrived + self._take_notices(agent)
            queued = self._queue_size(agent)

            lines: list[str] = []
            if source in (WakeSource.TIMEOUT, WakeSource.STOPPED):
                lines.append(f"Wait ended: {source} after {waited}s.")
            elif pre_arrived:
                lines.append(
                    f"Woke up: {source} (the job had already finished before this "
                    f"wait started; waited {waited}s). reason: {reason}. "
                    f"queued_messages: {queued}."
                )
            else:
                lines.append(
                    f"Woke up: {source}. reason: {reason}. "
                    f"queued_messages: {queued}."
                )
            for notice in notices:
                content = (getattr(notice, "data", None) or {}).get("content", "")
                if content:
                    lines.append(content)

            # 6) 结果自述：把"这次等待注定等不到什么"的两类原因讲清楚，
            #    避免模型下次继续对一个已结束的 job 空等。
            if source in (WakeSource.TIMEOUT, WakeSource.STOPPED) and not jobs_at_entry:
                lines.append(
                    "Note: no background job was running when this wait started "
                    "(running_job_ids=[]). If you were waiting for a job, it had "
                    "already finished — read its completion notice already in your "
                    "context instead of waiting again."
                )
            if timeout is not None and effective > float(timeout) + 1e-6:
                lines.append(
                    f"Note: requested timeout={float(timeout)}s was raised to the "
                    f"global floor execution.agent_pause_min_timeout={effective}s."
                )

            if not self._notifications_enabled(agent):
                lines.append(_NOTIFICATIONS_DISABLED_NOTE)

            return ToolResult(status=ToolStatus.SUCCESS, content="\n".join(lines))
        finally:
            # 异常提前退出时不得伪装成 "manual"：那会污染 last_wake_source 的语义
            await agent.resume(source=source or WakeSource.ERROR)

    # ── 小工具 ────────────────────────────────────────────────────────
    @staticmethod
    def _take_notices(agent: Any) -> list:
        take = getattr(agent, "_take_background_notices", None)
        if take is None:
            return []
        try:
            return list(take())
        except Exception as exc:  # noqa: BLE001 - 摘通知失败不能毁掉整个等待结果
            logger.warning(f"agent_pause: _take_background_notices failed: {exc}")
            return []

    @staticmethod
    def _queue_size(agent: Any) -> int:
        queue = getattr(agent, "message_queue", None)
        if queue is None:
            return 0
        try:
            return int(queue.qsize())
        except Exception:  # noqa: BLE001
            return 0

    @staticmethod
    def _notifications_enabled(agent: Any) -> bool:
        exec_cfg = getattr(getattr(agent, "config", None), "execution_config", None)
        return bool(getattr(exec_cfg, "bash_background_auto_notify", True))

    @staticmethod
    def _running_job_ids(agent: Any) -> list:
        """本进程仍在跑的后台 job（同步、只读内存；失败则返回空列表）。"""
        agent_id = getattr(agent, "agent_id", None)
        if not agent_id:
            return []
        try:
            from broca.scheduler import Scheduler

            return list(Scheduler().running_job_ids(agent_id))
        except Exception as exc:  # noqa: BLE001 - 查询失败只是少一条信息
            logger.debug(f"agent_pause: running_job_ids unavailable: {exc}")
            return []
