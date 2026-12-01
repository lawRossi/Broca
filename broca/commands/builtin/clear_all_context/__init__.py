"""
Clear All Context Command

Clears **all agents'** context in the same session by:
1. Marking ALL messages (across all agents) as compressed (is_expired=True, is_truncated=True)
2. Clearing session memory (shared across agents in the session)
3. Rebuilding context for ALL agents via build_history_from_session
4. Resetting ``Agent.last_context_length`` to 0 for every agent of the session
   (in-memory agents + DB rows) so the sidebar counters reflect the empty context

Use /clear_context to clear context for a single agent.
"""

from typing import List, Optional

from broca.commands.base import CommandContext, CommandResult, LocalCommand
from broca.commands.context_counter import set_session_agents_context_length
from broca.logging_config import get_logger

logger = get_logger(__name__)


class ClearAllContextCommand(LocalCommand):
    """Clear ALL agents' context messages, clear session memory, and rebuild ALL agents' contexts"""

    async def execute(self, args: str, ctx: CommandContext) -> Optional[CommandResult]:
        if ctx.agent.status == ctx.agent.STATUS_RUNNING:
            return CommandResult(
                type="error",
                value="Agent is currently running, cannot clear all context",
            )

        try:
            agent = ctx.agent
            session_manager = agent.session_manager
            session_id = session_manager.session_id
            if not session_id:
                return CommandResult(
                    type="error",
                    value="No active session to clear all context",
                )

            # ================================================================
            # 1. Mark ALL messages in the session (all agents) as compressed
            # ================================================================
            all_messages = (
                await session_manager.message_service.get_messages_by_session(
                    session_id, ignore_reverted=False
                )
            )
            all_ids = [m.message_id for m in all_messages if m.message_id]
            if all_ids:
                await session_manager.batch_update_messages(
                    all_ids, is_expired=True, is_truncated=True
                )

            logger.info(
                f"Marked {len(all_ids)} messages as compressed for session "
                f"{session_id} (all agents)"
            )

            # ================================================================
            # 2. Clear session memory (gated by enable_context_compression)
            # ================================================================
            cleared_session_memory = False
            if getattr(agent.config, "enable_context_compression", False):
                try:
                    compressor = getattr(agent, "context_compressor", None)
                    if compressor is not None:
                        compressor.clear_compression_state()
                        cleared_session_memory = True
                        logger.info("Session memory cleared")
                except Exception as e:
                    logger.error(f"Failed to clear session memory: {e}")

            # ================================================================
            # 3. Rebuild context for ALL agents in the session
            # ================================================================
            rebuilt_agents: List[str] = []
            live_agents: List = []
            try:
                from broca.components import ComponentRegistry
                from broca.components.agent_factory import (
                    AgentFactory as AgentFactoryABC,
                )

                factory = ComponentRegistry.get_instance().get(AgentFactoryABC)
                session_agents_map = factory._session_agents.get(session_id, {})
                all_agents = list(session_agents_map.values())
                live_agents = all_agents

                for a in all_agents:
                    try:
                        await a.context.build_history_from_session(
                            a.agent_id, rebuild_system_prompt=True
                        )
                        rebuilt_agents.append(a.agent_id)
                        logger.info(
                            f"Context rebuilt for agent {a.agent_id} after clear_all_context"
                        )
                    except Exception as e:
                        logger.error(
                            "Failed to rebuild context for agent %s: %s",
                            a.agent_id,
                            e,
                        )
            except Exception as e:
                # Fallback: rebuild only the current agent's context
                live_agents = [agent]
                logger.error(
                    "Could not get all agents from AgentFactory (%s), "
                    "rebuilding only current agent's context",
                    e,
                )

            # ================================================================
            # 3b. Reset the context counter to 0 for every agent (memory + DB)
            # ================================================================
            reset_agents = await set_session_agents_context_length(
                session_manager,
                session_id,
                0,
                live_agents=live_agents,
            )
            logger.info(
                "Reset last_context_length to 0 for %d agent(s) in session %s "
                "after clear_all_context",
                len(reset_agents),
                session_id,
            )

            # ================================================================
            # 3c. Clear the entire session's media cache (all agents)
            # ================================================================
            try:
                from broca.media.cache import MediaCache

                await MediaCache(session_id, None).clear_session(session_id)
            except Exception as e:
                logger.warning(f"Failed to clear media cache for clear_all_context: {e}")

            # ================================================================
            # 4. Send frontend notification with clear agent identification
            # ================================================================
            try:
                await agent.communicator.send_agent_system_message(
                    content="🧹 Context cleared for all agents",
                    subscription=agent.session_id,
                )
            except Exception as e:
                logger.warning(
                    "Failed to send frontend notification for clear_all_context: %s",
                    e,
                )

            # ================================================================
            # 5. Build result
            # ================================================================
            parts = [
                "Context cleared for all agents",
                f"Marked {len(all_ids)} messages as compressed",
            ]
            if cleared_session_memory:
                parts.append("Session memory cleared")
            parts.append(f"Context rebuilt for {len(rebuilt_agents)} agent(s)")
            parts.append(
                f"Context counter reset to 0 for {len(reset_agents)} agent(s)"
            )

            return CommandResult(
                type="text",
                value="; ".join(parts),
            )

        except Exception as e:
            logger.error(f"Error executing clear_all_context command: {e}")
            return CommandResult(
                type="error",
                value=f"Failed to clear all context: {e}",
            )
