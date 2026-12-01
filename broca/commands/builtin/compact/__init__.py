"""
Compact Command

Manually triggers context compression for the current agent:
- Attempt session memory truncation (if session memory is available and aligned)
- Rewrites ``Agent.last_context_length`` with the post-compaction **estimate**
  (there is no LLM round-trip here, so no real token count is available) so the
  sidebar 「上下文」 counter drops immediately instead of showing the stale value

Unlike the automatic compression (which waits for token thresholds), /compact forces
compression regardless of current token count. This is useful when:
- The user feels the context is becoming too large
- Before switching to a different task to keep context focused
"""

from typing import Optional

from broca.commands.base import CommandContext, CommandResult, LocalCommand
from broca.commands.context_counter import set_agent_context_length
from broca.logging_config import get_logger

logger = get_logger(__name__)


def _estimate_context_tokens(compressor, context) -> Optional[int]:
    """用压缩器的估算器算出压缩后 context 的 token 数。

    估算器属于 ``ContextCompressor`` 契约的一部分，但缺失/实现异常时不应
    让 ``/compact`` 整体失败，因此这里做防御式调用。
    """
    estimator = getattr(compressor, "estimate_context_tokens", None)
    if not callable(estimator):
        logger.warning(
            "Compressor %s has no estimate_context_tokens; "
            "context counter left unchanged",
            type(compressor).__name__,
        )
        return None
    try:
        value = estimator(context)
    except Exception as e:
        logger.warning(f"Failed to estimate context tokens for compact: {e}")
        return None
    if isinstance(value, bool) or not isinstance(value, int):
        logger.warning(
            "estimate_context_tokens returned non-int %r; "
            "context counter left unchanged",
            value,
        )
        return None
    return max(0, value)


class CompactCommand(LocalCommand):
    """Manually trigger context compression for the current agent"""

    async def execute(self, args: str, ctx: CommandContext) -> Optional[CommandResult]:
        # Check agent status
        if ctx.agent.status == ctx.agent.STATUS_RUNNING:
            return CommandResult(
                type="error",
                value="Agent is currently running, cannot compact context",
            )

        try:
            agent = ctx.agent
            context = ctx.context
            agent_name = agent.config.name or agent.agent_id

            # Get the execution engine from the agent
            execution_engine = getattr(agent, "execution_engine", None)
            if execution_engine is None:
                return CommandResult(
                    type="error",
                    value="Could not find execution engine for agent. "
                    "Compression requires access to the database session manager.",
                )

            # ================================================================
            # Perform forced context compression via shared compressor
            # ================================================================
            compressor = getattr(agent, "context_compressor", None)
            if compressor is None:
                # Fallback: get from registry (non-interactive scenario)
                from broca.components import ContextCompressor
                from broca.components.registry import ComponentRegistry

                registry = ComponentRegistry.get_instance()
                compressor = registry.get(ContextCompressor, scope_key=agent.agent_id)
                await compressor.initialize(
                    agent_ref=agent,
                    session_manager=execution_engine.session_manager,
                    config=agent.config,
                    communicator=agent.communicator,
                )

            stats = await compressor.check_and_compress(
                context=context,
                force=True,
            )

            # ================================================================
            # Refresh the context counter with the post-compaction estimate
            # ================================================================
            # 压缩发生在 LLM 调用之外，没有真实 token 数可用，所以用估算值覆盖
            # ``Agent.last_context_length``，让侧栏「上下文」立刻反映压缩结果。
            estimated_tokens = _estimate_context_tokens(compressor, context)
            counter_updated = False
            if estimated_tokens is not None:
                counter_updated = await set_agent_context_length(
                    agent, estimated_tokens
                )

            # ================================================================
            # Build result message
            # ================================================================
            parts = [f"Context compression completed for agent: **{agent_name}**"]

            if stats.truncated_count > 0:
                parts.append(
                    f"✅ Session memory truncation completed, "
                    f"**{stats.truncated_count}** message(s) truncated"
                )
            else:
                parts.append(
                    "ℹ️ Session memory truncation not applicable "
                    "(session memory unavailable, empty, or index misaligned)"
                )

            if estimated_tokens is not None:
                parts.append(
                    f"📄 Context counter updated to **{estimated_tokens}** tokens "
                    f"(estimated)"
                )

            result_text = "\n".join(parts)

            # ================================================================
            # Send frontend notification
            # ================================================================
            try:
                await agent.communicator.send_agent_system_message(
                    content=result_text,
                    subscription=agent.session_id,
                )
            except Exception as e:
                logger.warning(
                    "Failed to send frontend notification for compact: %s", e
                )

            logger.info(
                f"Compact command: truncated={stats.truncated_count}, "
                f"context_length={estimated_tokens} (persisted={counter_updated}) "
                f"for agent {agent.agent_id}"
            )

            return CommandResult(
                type="text",
                value=result_text,
            )

        except Exception as e:
            logger.error(f"Error executing compact command: {e}")
            return CommandResult(
                type="error",
                value=f"Failed to compact context: {e}",
            )
