"""``/pause`` —— 用户显式暂停当前 agent。

暂停时长语义与 ``agent_pause`` 工具**完全一致**：``PauseController`` 统一做
``effective = max(execution.agent_pause_min_timeout, timeout)``，命令值只能往上抬。
命令只会"置位 + 落库"；真正的等待与到点恢复发生在 ``Agent.start()`` 的暂停分支。
"""

from typing import Optional

from broca.agent_pause import PauseReason
from broca.commands.base import CommandContext, CommandResult, LocalCommand
from broca.logging_config import get_logger

logger = get_logger(__name__)

_INVALID_ARG = object()


class PauseCommand(LocalCommand):
    """Pause the agent (optionally for a number of seconds)."""

    async def execute(self, args: str, ctx: CommandContext) -> Optional[CommandResult]:
        timeout = self._parse_timeout(args)
        if timeout is _INVALID_ARG:
            return CommandResult(
                type="error",
                value=(
                    f"Invalid argument: {args.strip()!r}. "
                    "Usage: /pause [seconds]"
                ),
            )

        agent = ctx.agent
        paused = await agent.pause(
            PauseReason.MANUAL, timeout=timeout, detail="user command"
        )
        if paused is False:
            return CommandResult(
                type="error",
                value="Agent pause is disabled by configuration.",
            )

        # 回显**实际生效**的时长：用户输 1s 但下限 3s 时应看到 3s
        effective = agent.pause_controller.effective_timeout
        return CommandResult(value=f"Agent paused for {effective:g}s")

    @staticmethod
    def _parse_timeout(args: str) -> Optional[float]:
        text = (args or "").strip()
        if not text:
            return None
        try:
            return float(text)
        except ValueError:
            return _INVALID_ARG
