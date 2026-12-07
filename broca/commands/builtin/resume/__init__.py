"""``/resume`` —— 用户显式解除暂停。

与 ``/pause`` 成对：唯一的状态回落点是 ``Agent.resume()``（有 turn 在执行时回
``running``，否则回 ``idle``），唤醒来源记为 ``manual``。
"""

from typing import Optional

from broca.agent_pause import WakeSource
from broca.commands.base import CommandContext, CommandResult, LocalCommand
from broca.logging_config import get_logger

logger = get_logger(__name__)


class ResumeCommand(LocalCommand):
    """Resume the agent (clears a paused state)."""

    async def execute(self, args: str, ctx: CommandContext) -> Optional[CommandResult]:
        await ctx.agent.resume(source=WakeSource.MANUAL)
        return CommandResult(value="Agent resumed")
