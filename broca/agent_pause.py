"""Agent 暂停 / 唤醒原语。

本模块只提供两个可脱离 ``Agent`` 单独测试的构件：

* :class:`PauseController` —— 带**默认暂停时长**的状态机。暂停时长语义是
  ``effective = timeout``：工具 / 命令传入的 ``timeout`` **完全按传入值生效**
  （不再有下限抬高）；仅当未传 / 传入非正 ``timeout`` 时回落到默认时长
  ``agent_pause_min_timeout``。
* :class:`AgentWakeRegistry` —— 进程内 agent 查表（``WeakValueDictionary``），
  让 ``Scheduler`` 能把"后台命令结束"直接投给同进程的 agent；查不到时由调用方
  回退到 socket 投递。registry **只做查表 + 委托**，消息构造点唯一在
  :meth:`Agent.deliver_background_notice`。

设计约束（见 plans/agent-pause-mechanism-plan.md）：

* 暂停**只能**被显式触发（``agent_pause`` 工具 / ``/pause`` 命令），本模块不含
  任何"按条件自动进入暂停"的逻辑。
* 唤醒来源必须是真实的唤醒事件，异常路径不得伪装成 ``manual``，否则
  ``last_wake_source`` 会污染调用方对"我等到了什么"的判断。
* ``wait_for_wakeup()`` 必须支持亚秒精度（短暂停用例用 0.15–0.7s 的窗口），
  因此切片上限虽是 1s，但绝不能把 0.3s 的剩余时长拖到 1s。
"""

from __future__ import annotations

import asyncio
import time
import weakref
from typing import Any, Dict, FrozenSet, Optional

from broca.logging_config import get_logger

logger = get_logger(__name__)

# 唤醒事件的切片上限（秒）：足够小以便响应外部 wake / 停机，
# 真正驱动精度的是 ``min(1.0, remaining)`` —— 剩余时间比它小就用剩余时间。
_WAKE_SLICE_MAX = 1.0
_WAKE_SLICE_MIN = 0.01

_DEFAULT_MIN_TIMEOUT = 60.0


class PauseReason:
    """暂停原因（字符串常量）。

    刻意**不设** ``WAITING_BACKGROUND_JOB`` —— 自动暂停不在本机制范围内，
    留一个"按后台命令自动暂停"的原因常量只会给回归开温床。
    """

    WAITING_TASK = "waiting_task"  # agent 主动等待任务 / 后台命令
    MANUAL = "manual"  # 用户 /pause 显式暂停


class WakeSource:
    """唤醒来源（字符串常量）。"""

    USER_MESSAGE = "user_message"
    AGENT_MESSAGE = "agent_message"
    BACKGROUND_JOB = "background_job"
    TIMEOUT = "timeout"
    MANUAL = "manual"
    STOPPED = "stopped"
    ERROR = "error"  # 工具 finally 兜底：异常路径下来源尚未确定


class PauseController:
    """带默认暂停时长的暂停状态机。

    传入 ``timeout`` 时完全按其生效（无下限抬高）；仅在未传 / 非正时回落到默认时长。

    Args:
        agent_id: 归属 agent 的 id（仅用于日志）。
        min_timeout: 默认暂停时长（秒，历史命名保留为 ``min_timeout``）。仅当调用方
            未传 ``timeout`` 时使用。``Agent`` 会用
            ``ExecutionConfig.agent_pause_min_timeout`` 注入。
    """

    def __init__(self, agent_id: str, min_timeout: float = _DEFAULT_MIN_TIMEOUT):
        self.agent_id = agent_id
        self._min_timeout = _coerce_min_timeout(min_timeout)
        self._paused: bool = False
        self._reasons: set[str] = set()
        self._paused_since: Optional[float] = None  # wall clock（epoch 秒）
        self._deadline: Optional[float] = None  # loop.time() 基准
        self._effective_timeout: float = 0.0
        self._last_wake_source: Optional[str] = None
        self._detail: Optional[str] = None
        self._wake_event: asyncio.Event = asyncio.Event()

    # ── 只读状态 ──────────────────────────────────────────────────────
    @property
    def is_paused(self) -> bool:
        return self._paused

    @property
    def reasons(self) -> FrozenSet[str]:
        return frozenset(self._reasons)

    @property
    def paused_since(self) -> Optional[float]:
        """暂停开始的 wall-clock 时间戳（epoch 秒）；未暂停为 ``None``。"""
        return self._paused_since

    @property
    def paused_for_seconds(self) -> float:
        if self._paused_since is None:
            return 0.0
        return max(0.0, time.time() - self._paused_since)

    @property
    def last_wake_source(self) -> Optional[str]:
        return self._last_wake_source

    @property
    def effective_timeout(self) -> float:
        """本次暂停**首次**进入时算出的时长（幂等 ``pause()`` 不会重算）。"""
        return self._effective_timeout

    @property
    def remaining_seconds(self) -> float:
        """当前 deadline 的剩余秒数；未暂停为 0。"""
        if not self._paused or self._deadline is None:
            return 0.0
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:  # 无事件循环时退化为 wall clock 近似
            return max(0.0, self._deadline - time.monotonic())
        return max(0.0, self._deadline - loop.time())

    @property
    def min_timeout(self) -> float:
        return self._min_timeout

    @property
    def detail(self) -> Optional[str]:
        return self._detail

    # ── 状态迁移 ──────────────────────────────────────────────────────
    async def pause(
        self,
        reason: str,
        *,
        timeout: Optional[float] = None,
        detail: Optional[str] = None,
    ) -> float:
        """进入暂停，返回本次实际生效的时长（秒）。

        **时长算式**：``timeout`` 为空 / 非正 ⇒ 用默认时长；否则**完全按传入值**
        生效（不再有下限抬高）。

        幂等：已暂停时只追加 ``reason``，**不重算 deadline**（否则"再看一眼"
        式重复调用会把截止时间无限延长）。
        """
        effective = self._compute_effective_timeout(timeout)
        was_paused = self._paused
        if not was_paused:
            # 上一轮 wake()/expire() 可能留下已 set 的 event；不复位的话，
            # 下一次 pause() 会立刻从 wait_for_wakeup() 返回 = 暂停失效。
            self._wake_event.clear()
        self._reasons.add(reason or PauseReason.MANUAL)
        if detail:
            self._detail = detail
        if not was_paused:
            loop = asyncio.get_running_loop()
            self._paused = True
            self._paused_since = time.time()
            self._effective_timeout = effective
            self._deadline = loop.time() + effective
        logger.info(
            f"Agent {self.agent_id} paused: reasons={sorted(self._reasons)} "
            f"effective={self._effective_timeout}s detail={self._detail!r}"
        )
        return self._effective_timeout

    async def wake(
        self, source: str, *, detail: Optional[str] = None
    ) -> bool:
        """解除暂停并记录唤醒来源。

        幂等：未暂停时调用不抛异常，也**不**改 ``last_wake_source``。
        """
        if not self._paused:
            return False
        self._clear(source, detail=detail)
        return True

    def wake_nowait(self, source: str) -> bool:
        """同步版 :meth:`wake`（供 ``Agent.stop()`` 立刻踢出暂停分支）。"""
        if not self._paused:
            return False
        self._clear(source)
        return True

    async def wait_for_wakeup(self) -> str:
        """阻塞直到唤醒 / 到点，返回 :class:`WakeSource` 常量。

        按**剩余时间切片**轮询 deadline：切片是
        ``max(0.01, min(1.0, remaining))``，因此 0.15s 的短暂停也能在 0.25s 内
        返回，而长暂停仍保持每秒一次的可响应粒度。
        """
        loop = asyncio.get_running_loop()
        while True:
            if not self._paused:
                return self._last_wake_source or WakeSource.TIMEOUT
            deadline = self._deadline if self._deadline is not None else loop.time()
            remaining = deadline - loop.time()
            if remaining <= 0:
                self._expire()
                return WakeSource.TIMEOUT
            slice_timeout = max(_WAKE_SLICE_MIN, min(_WAKE_SLICE_MAX, remaining))
            try:
                await asyncio.wait_for(
                    self._wake_event.wait(), timeout=slice_timeout
                )
            except asyncio.TimeoutError:
                continue
            return self._last_wake_source or WakeSource.MANUAL

    def reset(self) -> None:
        """清空全部状态（测试用；生产代码里 ``resume()`` 才是唯一回落点）。"""
        self._paused = False
        self._reasons.clear()
        self._paused_since = None
        self._deadline = None
        self._effective_timeout = 0.0
        self._last_wake_source = None
        self._detail = None
        self._wake_event.clear()

    # ── 内部 ──────────────────────────────────────────────────────────
    def _compute_effective_timeout(self, timeout: Optional[float]) -> float:
        if timeout is None:
            return self._min_timeout
        try:
            value = float(timeout)
        except (TypeError, ValueError):
            return self._min_timeout
        if value <= 0:
            return self._min_timeout
        return value

    def _clear(self, source: str, *, detail: Optional[str] = None) -> None:
        self._paused = False
        self._reasons.clear()
        self._paused_since = None
        self._deadline = None
        self._last_wake_source = source
        if detail:
            self._detail = detail
        self._wake_event.set()
        logger.info(
            f"Agent {self.agent_id} resumed by {source} (waited "
            f"{self._effective_timeout}s budget)"
        )

    def _expire(self) -> None:
        self._paused = False
        self._reasons.clear()
        self._paused_since = None
        self._deadline = None
        self._last_wake_source = WakeSource.TIMEOUT
        logger.info(
            f"Agent {self.agent_id} pause expired after {self._effective_timeout}s"
        )


def _coerce_min_timeout(value: Any) -> float:
    """把配置值收敛成合法的正数默认时长（非法值回落到默认 60s）。"""
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return _DEFAULT_MIN_TIMEOUT
    return parsed if parsed > 0 else _DEFAULT_MIN_TIMEOUT


class AgentWakeRegistry:
    """进程内 agent 查表，用于把后台命令完成通知直投给同进程的 agent。

    ``WeakValueDictionary`` 不阻止 agent 被回收，因此 ``Agent.__init__``
    即可注册（turn 尚未结束就结束的后台命令也能找到它）。
    """

    def __init__(self) -> None:
        self._agents: "weakref.WeakValueDictionary[str, Any]" = (
            weakref.WeakValueDictionary()
        )

    def register(self, agent: Any) -> None:
        agent_id = getattr(agent, "agent_id", None)
        if not agent_id:
            return
        self._agents[agent_id] = agent

    def unregister(self, agent_id: str) -> None:
        try:
            del self._agents[agent_id]
        except KeyError:
            pass

    def get(self, agent_id: str) -> Optional[Any]:
        return self._agents.get(agent_id)

    def __contains__(self, agent_id: object) -> bool:
        return agent_id in self._agents

    def registered_ids(self) -> list[str]:
        return list(self._agents.keys())

    async def notify(
        self,
        agent_id: str,
        *,
        job_id: str,
        content: str,
        payload: Optional[Dict[str, Any]] = None,
    ) -> bool:
        """把通知委托给 ``agent.deliver_background_notice``。

        Returns:
            ``True`` = 已交给同进程 agent；``False`` = 未注册 / 无该方法 /
            抛异常，调用方应回退 socket 投递。永不抛异常。
        """
        agent = self._agents.get(agent_id)
        if agent is None:
            return False
        deliver = getattr(agent, "deliver_background_notice", None)
        if deliver is None:
            return False
        try:
            await deliver(job_id=job_id, content=content, payload=payload or {})
        except Exception as exc:  # noqa: BLE001 - 降级到 socket，绝不炸掉 Scheduler
            logger.warning(
                f"agent_wake_registry: deliver_background_notice failed for "
                f"agent={agent_id} job={job_id}: {exc}"
            )
            return False
        return True


# 模块级单例：Scheduler 与 Agent 同处 runner 子进程，共用这一份表。
agent_wake_registry = AgentWakeRegistry()
