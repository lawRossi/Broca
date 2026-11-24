"""Session memory 存储与提取（``session_memory`` 压缩策略的实现细节）。

本模块承载该策略特有的全部内容：记忆文件模板、子 Agent 提取 prompt、
文件路径与状态、以及完整的提取流水线。通用执行器
（``broca.context_compressor.DefaultContextCompressor``）持有一个
``SessionMemoryStore`` 实例并委托 ``extract`` / ``freeze`` / ``clear``，
自身不再包含任何策略特有的文件 I/O 或子 Agent 编排逻辑。
"""

from __future__ import annotations

import asyncio
import copy
import shutil
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from broca.logging_config import get_logger

logger = get_logger(__name__)


# ---------------------------------------------------------------------------
# Prompt template & builder
# ---------------------------------------------------------------------------

DEFAULT_MEMORY_TEMPLATE = """# Session Title
_A short and distinctive 5-10 word descriptive title for the session._
{session title}

# Current State
_What is actively being worked on right now? Pending tasks not yet completed._

{current state}

# Task Specification
_What did the user ask to do? What is the design decisions and context._
{task specification}

# Files and Functions
_Important files and their purposes._
{important files}

# Important History
_Important history information for later steps._
{important history}

# Errors & Corrections
_Errors encountered and how they were fixed, what did the user correct/feedback?._
{errors/corrections}

# Learnings
_What has worked well? What has not?_
{learnings}

# Key Results
_Specific outputs requested by the user._
{key results}

# Worklog
_Step by step actions taken. Very terse summary for each step_
{worklog}

# Information to Restore
_Unfinished TODO list id, running background jobs, skills applied that should be reloaded after context compression._
{information}
"""


def build_extraction_user_prompt(memory_path) -> str:
    """构建子代理的 user prompt"""
    return f"""The context is about to reach the limit. Based on the conversation above, summarize the session notes to {memory_path}.
The content of the file must follow the following template:

{DEFAULT_MEMORY_TEMPLATE}

Critical Rules:

1. Preserve the exact template structure - *MUST NOT* modify or delete section headers or italic description lines
2. Do NOT add new sections or remove existing ones
3. Skip sections with no substantial new insights
4. Write DETAILED, INFO-DENSE content with specific file paths, function names, error messages, etc.
5. Keep each section under ~2000 tokens - condense older info if needed
6. Always update "Current State" to reflect the most recent work
7. You ONLY have access to write_file tool, and can ONLY write to {memory_path}

REMEMBER: writing session notes is your ONLY task. You must use `write_file` once and then stop with "session notes extraceted".
"""


# ---------------------------------------------------------------------------
# State
# ---------------------------------------------------------------------------


@dataclass
class SessionMemoryState:
    """Session Memory 提取状态"""

    extraction_in_progress: bool = False

    def reset(self):
        self.extraction_in_progress = False


# ---------------------------------------------------------------------------
# Store
# ---------------------------------------------------------------------------


class SessionMemoryStore:
    """Session-memory 策略的文件存储 + 子 Agent 提取流水线。

    所有运行时依赖在构造时注入；``provider`` / ``model`` 从注入的 config
    实时读取，保证主 Agent 在 sidebar 改过 LLM 后子 Agent 跟随。
    """

    FROZEN_MEMORY_FILENAME = "session-memory.md"
    SNAPSHOT_MEMORY_FILENAME = "session-memory_latest.md"
    AGENT_ID_POSTFIX = "#session-memory-agent"

    def __init__(
        self,
        *,
        agent_id: str,
        session_id: str,
        workspace: str,
        config,
        session_manager,
        communicator,
    ) -> None:
        self._agent_id = agent_id
        self._session_id = session_id
        self._workspace = workspace
        self._config = config
        self._session_manager = session_manager
        self._communicator = communicator
        self.state = SessionMemoryState()
        self._lock = asyncio.Lock()

    # --- live config views -------------------------------------------------

    @property
    def provider(self) -> str:
        return self._config.provider

    @property
    def model(self) -> str:
        return self._config.model

    # --- paths & template --------------------------------------------------

    @property
    def _agent_memory_dir(self) -> Path:
        return (
            Path(self._workspace)
            / ".broca"
            / (self._session_id or "")
            / (self._agent_id or "")
        )

    @property
    def snapshot_memory_path(self) -> str:
        return str(self._agent_memory_dir / self.SNAPSHOT_MEMORY_FILENAME)

    @property
    def memory_path(self) -> str:
        return str(self._agent_memory_dir / self.FROZEN_MEMORY_FILENAME)

    def ensure_template_exists(self) -> None:
        """确保模板文件存在（启动时创建）"""
        memory_file = Path(self.snapshot_memory_path)
        if not memory_file.exists():
            memory_file.parent.mkdir(parents=True, exist_ok=True)
            memory_file.write_text(
                DEFAULT_MEMORY_TEMPLATE.strip(), encoding="utf-8"
            )
            logger.info(f"Created session memory template at {memory_file}")

    def clear(self) -> None:
        """清除当前 agent 持久化的记忆文件，并重建空模板。"""
        self.state.reset()
        for path in (self.snapshot_memory_path, self.memory_path):
            try:
                p = Path(path)
                if p.exists():
                    p.unlink()
                    logger.info(f"Deleted session memory file: {path}")
            except OSError as e:
                logger.error(f"Failed to delete {path}: {e}")
        self.ensure_template_exists()

    # --- extraction --------------------------------------------------------

    async def extract(self, old_history) -> bool:
        """通过子 Agent 把将被丢弃的消息提炼进会话记忆。"""
        async with self._lock:
            if self.state.extraction_in_progress:
                return False

            self.state.extraction_in_progress = True
            original_content = None
            try:
                original_content = self._read_content()
                await self._communicator.send_agent_system_message(
                    content="Extracting session memory",
                    subscription=self._session_id,
                )
                success = await self._do_extract(old_history)
                if not success and original_content is not None:
                    self._write_snapshot(original_content)
                return success
            except Exception as e:
                logger.error(f"Session memory extraction failed: {e}")
                if original_content is not None:
                    self._write_snapshot(original_content)
                return False
            finally:
                self.state.extraction_in_progress = False

    def freeze(self) -> None:
        """把 snapshot 记忆冻结为正式会话记忆。"""
        try:
            shutil.copyfile(self.snapshot_memory_path, self.memory_path)
        except FileNotFoundError:
            logger.error(
                f"Cannot freeze session memory: snapshot not found "
                f"{self.snapshot_memory_path}"
            )
            raise
        except OSError as e:
            logger.error(
                f"Failed to freeze session memory "
                f"({self.snapshot_memory_path} → {self.memory_path}): {e}"
            )
            raise

    def _write_snapshot(self, content: str) -> None:
        with open(self.snapshot_memory_path, "w", encoding="utf-8") as f:
            f.write(content)

    def _read_content(self) -> str:
        # Defensive: re-create if deleted (e.g. by clear())
        if not Path(self.snapshot_memory_path).exists():
            self.ensure_template_exists()
        return Path(self.snapshot_memory_path).read_text(encoding="utf-8").strip()

    async def _do_extract(self, old_history) -> bool:
        """实际提取逻辑——创建子代理执行"""
        current_content = self._read_content()
        user_prompt = build_extraction_user_prompt(
            memory_path=self.snapshot_memory_path
        )

        return await self._run_extraction_subagent(
            user_prompt=user_prompt,
            old_history=old_history,
            current_content=current_content,
        )

    async def _run_extraction_subagent(
        self,
        user_prompt: str,
        old_history,
        current_content: str,
    ) -> bool:
        """创建并运行提取子代理。"""
        from broca.components import ComponentRegistry
        from broca.components.agent_factory import AgentFactory as AgentFactoryABC
        from broca.loop_engine import ExecutionStatus
        from broca.session import MessageProtocol

        start = time.time()
        agent_factory = ComponentRegistry.get_instance().get(AgentFactoryABC)
        session_manager = self._session_manager
        agent_id = session_manager.session_id + self.AGENT_ID_POSTFIX
        existing = await session_manager.get_agent_config(agent_id)
        if existing is None:
            agent_config = self._config.to_dict()
            agent_config["name"] = "session-memory-agent"
            agent_config["role"] = "session_memory_manager"
            agent_config["enable_context_compression"] = False
            agent_config["save_history"] = False
            agent_config["interactive"] = False  # 子 agent 不向前端广播事件

            sub_agent = await agent_factory.create_agent(
                agent_config=agent_config,
                session_manager=session_manager,
                agent_id=agent_id,
            )
        else:
            sub_agent = agent_factory.get_agent(  # type: ignore[assignment]
                session_manager.session_id, existing["name"]
            )
            if sub_agent is None:
                sub_agent = await agent_factory.restore_agent(
                    agent_id, session_manager
                )
            sub_agent.config.interactive = False  # 兼容已存在的旧 agent 实例

        # 子 agent 始终跟随主 agent 当前的 LLM 选择（可能在 agent sidebar 改过）。
        # 实例被 AgentFactory 缓存跨轮复用，所以每次执行都要重新对齐。
        sub_agent.config.provider = self.provider
        sub_agent.config.model = self.model

        if not sub_agent.running:
            task = asyncio.create_task(sub_agent.start())
            task.add_done_callback(
                lambda t, a=sub_agent: a.stop()
            )  # type: ignore[misc]

        sub_agent.context.history = copy.copy(old_history)
        trigger_message = MessageProtocol.create_user_message(
            content=user_prompt,
        )
        result = await sub_agent.run(
            trigger_message, from_agent=True, allowed_tools=["write_file"],
            max_steps=2,
        )

        if result.status != ExecutionStatus.COMPLETED:
            logger.warning(
                f"Session memory sub-agent execution failed: {result.status}"
            )
            await self._communicator.send_agent_system_message(
                content="Fail to extract session memory",
                subscription=self._session_id,
            )
            return False

        # Verify file was actually modified
        try:
            new_content = Path(self.snapshot_memory_path).read_text(
                encoding="utf-8"
            ).strip()
        except (FileNotFoundError, OSError) as e:
            logger.error(
                f"Failed to verify session memory file after extraction: {e}"
            )
            return False

        if new_content == current_content.strip():
            logger.warning(
                "Session memory sub-agent completed but file unchanged, "
                "treating as failure to prevent data loss"
            )
            await self._communicator.send_agent_system_message(
                content="Session memory extraction produced no changes",
                subscription=self._session_id,
            )
            return False

        end = time.time()
        logger.info("Session memory updated successfully via sub-agent")
        time_used = int(end - start)
        await self._communicator.send_agent_system_message(
            content=f"Session memory updated successfully in {time_used} seconds",
            subscription=self._session_id,
        )
        return True
