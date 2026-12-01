"""
Clear History Command

Clears **all agents'** history in the same session by:
1. Marking ALL messages and turns (across all agents) as reverted=True in database
2. Clearing session memory (shared across agents in the session)
3. Rebuilding context for ALL agents in the session via build_history_from_session
4. Resetting ``Agent.last_context_length`` to 0 for every agent of the session
   (in-memory agents + DB rows) so the sidebar counters reflect the empty context
"""

from typing import List, Optional

from broca.commands.base import CommandContext, CommandResult, LocalCommand
from broca.commands.context_counter import set_session_agents_context_length
from broca.logging_config import get_logger

logger = get_logger(__name__)


class ClearHistoryCommand(LocalCommand):
    """Mark ALL agents' messages/turns in the session as reverted, clear session memory, and rebuild ALL agents' contexts"""

    async def execute(self, args: str, ctx: CommandContext) -> Optional[CommandResult]:
        if ctx.agent.status == ctx.agent.STATUS_RUNNING:
            return CommandResult(
                type="error",
                value="Agent is currently running, cannot clear history",
            )

        try:
            agent = ctx.agent
            context = ctx.context
            session_manager = agent.session_manager
            session_id = session_manager.session_id
            if not session_id:
                return CommandResult(
                    type="error",
                    value="No active session to clear history",
                )

            # ================================================================
            # 1. Mark ALL messages in the session (all agents) as reverted
            # ================================================================
            all_messages = await session_manager.message_service.get_messages_by_session(
                session_id, ignore_reverted=False
            )
            msg_ids = [m.message_id for m in all_messages if m.message_id]
            if msg_ids:
                await session_manager.batch_update_messages(msg_ids, reverted=True)

            # ================================================================
            # 2. Mark ALL turns in the session (all agents) as reverted
            # ================================================================
            all_turns = await session_manager.turn_service.get_batch(
                filters={"session_id": session_id}
            )
            turn_ids = [t.turn_id for t in all_turns if t.turn_id]
            if turn_ids:
                await session_manager.batch_update_turns(turn_ids, reverted=True)

            logger.info(
                f"Marked {len(msg_ids)} messages and {len(turn_ids)} turns "
                f"as reverted for session {session_id} (all agents)"
            )

            # ================================================================
            # 3. Clear session memory (shared across agents in the session)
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
            # 4. Rebuild context for ALL agents in the session
            # ================================================================
            # AgentFactory._session_agents[session_id] maps agent_name -> Agent,
            # covering all agents (main, sub, explorer, custom, etc.) in this session.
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
                            "Context rebuilt for agent %s after clear_history",
                            a.agent_id,
                        )
                    except Exception as e:
                        logger.error(
                            "Failed to rebuild context for agent %s: %s",
                            a.agent_id,
                            e,
                        )
            except Exception as e:
                # Fallback: rebuild only the current agent's context
                logger.warning(
                    "Could not get all agents from AgentFactory (%s), "
                    "rebuilding only current agent's context",
                    e,
                )
                await context.build_history_from_session(
                    agent.agent_id, rebuild_system_prompt=True
                )
                rebuilt_agents.append(agent.agent_id)
                live_agents = [agent]

            # ================================================================
            # 4b. Reset the context counter to 0 for every agent (memory + DB)
            # ================================================================
            reset_agents = await set_session_agents_context_length(
                session_manager,
                session_id,
                0,
                live_agents=live_agents,
            )
            logger.info(
                "Reset last_context_length to 0 for %d agent(s) in session %s "
                "after clear_history",
                len(reset_agents),
                session_id,
            )

            # ================================================================
            # 4c. Clear the entire session's media cache (all agents)
            # ================================================================
            try:
                from broca.media.cache import MediaCache

                await MediaCache(session_id, None).clear_session(session_id)
            except Exception as e:
                logger.warning(f"Failed to clear media cache for clear_history: {e}")

            # ================================================================
            # 5. Report result
            # ================================================================
            try:
                agents_in_session = (
                    await session_manager.agent_service.get_agents_by_session(
                        session_id
                    )
                )
                agent_names = [
                    a.name or a.agent_id[:8] for a in agents_in_session
                ]
                agents_info = f" ({', '.join(agent_names)})"
            except Exception:
                agents_info = ""

            parts = [
                f"Marked {len(msg_ids)} messages and {len(turn_ids)} turns as reverted"
                f"{agents_info}"
            ]
            if cleared_session_memory:
                parts.append("Session memory cleared")
            parts.append(
                f"Context rebuilt for {len(rebuilt_agents)} agent(s)"
            )
            parts.append(
                f"Context counter reset to 0 for {len(reset_agents)} agent(s)"
            )

            return CommandResult(
                type="text",
                value="; ".join(parts),
            )

        except Exception as e:
            logger.error(f"Error executing clear_history command: {e}")
            return CommandResult(
                type="error",
                value=f"Failed to clear history: {e}",
            )
