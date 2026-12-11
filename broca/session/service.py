"""
Service类实现模块

为Session、Turn、Message、Agent、AgentConfig等数据模型提供Service类
实现CRUD操作和业务逻辑。
"""

import json
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Dict, Generic, List, Optional, Sequence, Tuple, Type, TypeVar

from sqlalchemy import String, case, cast, desc, func, or_, select, text
from sqlalchemy import update as sql_update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import SQLModel, and_

from broca.logging_config import get_logger
from broca.session.database import db_manager
from broca.snapshot.patch import PatchCalculator
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from broca.session.models import (
    Agent,
    AgentConfig,
    JobExecution,
    JobStatus,
    JobType,
    Message,
    MessageRole,
    MessageType,
    MessageSeqCounter,
    ScheduledJob,
    Session,
    Task,
    TaskComment,
    TaskPriority,
    TaskStatus,
    Turn,
)

logger = get_logger(__name__)

# 泛型类型变量
T = TypeVar("T", bound=SQLModel)


class BaseService(Generic[T]):
    """Service基类，提供通用的CRUD操作"""

    def __init__(self, model_class: Type[T]):
        self.model_class = model_class
        # 根据模型类名确定ID字段名
        self.id_field = self._get_id_field_name()

    def _get_id_field_name(self) -> str:
        """根据模型类名获取ID字段名"""
        class_name = self.model_class.__name__.lower()
        if class_name == "session":
            return "session_id"
        elif class_name == "turn":
            return "turn_id"
        elif class_name == "message":
            return "message_id"
        elif class_name == "agent":
            return "agent_id"
        elif class_name == "agentconfig":
            return "config_id"
        elif class_name == "scheduledjob":
            return "job_id"
        elif class_name == "jobexecution":
            return "execution_id"
        else:
            # 默认规则：类名 + "_id"
            return f"{class_name}_id"

    async def create(self, **kwargs) -> T:
        """创建新记录"""
        async with db_manager.get_session() as session:
            instance = self.model_class(**kwargs)
            session.add(instance)
            await session.commit()
            await session.refresh(instance)
            return instance

    async def get(self, id: str) -> Optional[T]:
        """根据ID获取记录"""
        async with db_manager.get_session() as session:
            statement = select(self.model_class).where(
                getattr(self.model_class, self.id_field) == id
            )
            result = await session.exec(statement)
            return result.scalars().first()

    async def get_batch(
        self,
        filters: Optional[Dict[str, Any]] = None,
        order_by: Optional[str] = None,
        skip=None,
        limit=None,
    ) -> List[T]:
        """获取批量记录"""

        async with db_manager.get_session() as session:
            statement = select(self.model_class)

            if filters:
                conditions = []
                for key, value in filters.items():
                    if hasattr(self.model_class, key):
                        if isinstance(value, list):
                            # list 值使用 IN 查询
                            conditions.append(getattr(self.model_class, key).in_(value))
                        else:
                            conditions.append(getattr(self.model_class, key) == value)
                if conditions:
                    statement = statement.where(and_(*conditions))
            if order_by:
                parts = order_by.strip().split()
                if len(parts) >= 1:
                    column_name = parts[0]
                    if hasattr(self.model_class, column_name):
                        column = getattr(self.model_class, column_name)
                        if len(parts) >= 2 and parts[1].lower() == "desc":
                            statement = statement.order_by(desc(column))
                        else:
                            statement = statement.order_by(column)

            if skip is not None and limit is not None:
                statement = statement.offset(skip).limit(limit)

            result = await session.exec(statement)
            # 使用scalars()获取模型实例列表
            return result.scalars().all()

    async def update(self, id: str, **kwargs) -> Optional[T]:
        """更新记录"""
        async with db_manager.get_session() as session:
            # 直接查询而不是调用self.get，避免额外的会话
            statement = select(self.model_class).where(
                getattr(self.model_class, self.id_field) == id
            )
            result = await session.exec(statement)
            instance = result.scalars().first()

            if not instance:
                return None

            for key, value in kwargs.items():
                if hasattr(instance, key):
                    setattr(instance, key, value)

            session.add(instance)
            await session.commit()
            await session.refresh(instance)
            return instance

    async def update_batch(self, ids: List[str], **kwargs) -> int:
        """批量更新记录，返回更新数量"""
        if not ids:
            return 0

        async with db_manager.get_session() as session:
            statement = (
                sql_update(self.model_class)
                .where(getattr(self.model_class, self.id_field).in_(ids))
                .values(**kwargs)
            )

            result = await session.exec(statement)
            count = result.rowcount
            await session.commit()
            return count

    async def delete(self, id: str) -> bool:
        """删除记录"""
        async with db_manager.get_session() as session:
            statement = select(self.model_class).where(
                getattr(self.model_class, self.id_field) == id
            )
            result = await session.exec(statement)
            instance = result.scalars().first()

            if not instance:
                return False

            await session.delete(instance)
            await session.commit()
            return True

    async def delete_batch(self, ids: List[str]) -> int:
        """批量删除记录，返回删除数量"""
        if not ids:
            return 0

        async with db_manager.get_session() as session:
            statement = select(self.model_class).where(
                getattr(self.model_class, self.id_field).in_(ids)
            )
            result = await session.exec(statement)
            instances = result.scalars().all()

            count = 0
            for instance in instances:
                await session.delete(instance)
                count += 1

            await session.commit()
            return count

    async def count(self, filters: Optional[Dict[str, Any]] = None) -> int:
        """统计记录数量"""
        async with db_manager.get_session() as session:
            statement = select(func.count(self.id_field))

            if filters:
                conditions = []
                for key, value in filters.items():
                    if hasattr(self.model_class, key):
                        if isinstance(value, list):
                            # list 值使用 IN 查询
                            conditions.append(getattr(self.model_class, key).in_(value))
                        else:
                            conditions.append(getattr(self.model_class, key) == value)
                if conditions:
                    statement = statement.where(and_(*conditions))

            result = await session.exec(statement)
            return result.scalar()


class SessionService(BaseService[Session]):
    """Session Service类"""

    def __init__(self):
        super().__init__(Session)

    async def create_session(
        self,
        session_id: str,
        description: Optional[str] = None,
        workspace: Optional[str] = None,
    ) -> Session:
        """创建新会话"""
        return await self.create(
            session_id=session_id,
            description=description,
            workspace=workspace,
            created_at=datetime.now(timezone.utc),
        )

    async def close_session(self, session_id: str) -> Optional[Session]:
        """关闭会话"""
        return await self.update(
            session_id,
            finished_at=datetime.now(timezone.utc),
        )


def _empty_turn_stats() -> Dict[str, Any]:
    """Turn 摘要 stats 的默认结构。

    字段集合与历史 get_turn_stats 保持一致；`_last_agent_msg_id` 属于解析过程
    的中间键，由 `_apply_content_messages` 动态添加，不会出现在默认值里。
    """
    return {
        "is_reverted": True,
        "user_message": None,
        "user_messages": [],
        "user_messages_from_agent": [],
        "total_steps": 0,
        "tool_call_stats": [],
        "current_file_path": None,
        "current_todo_list": [],
        "final_response": "",
        "last_message_id": None,
        "changed_files": {},
        "user_files": [],
    }


def _apply_content_messages(stats: Dict[str, Any], messages: List[Message]) -> None:
    """把需要解析 JSON data 的消息合并进 stats（原地修改）。

    本函数逐行照搬历史 get_turn_stats 中的 Python 解析逻辑，供单 turn 与整页
    批量摘要共用，确保两者逐字段等价。
    """
    # 「当前调用」以本轮第一条 TOOL_CALL 为代表：路径只能来自这一条，
    # 否则同轮并行/连续的文件工具会让历史快照挂上别的调用的路径。
    seen_tool_call = False
    for m in messages:
        if m.message_type == MessageType.USER_MESSAGE:
            # Skip tool-injected internal messages (e.g., read_image)
            if m.data and m.data.get("tool_injected"):
                continue
            data = m.data or {}
            from_agent = bool(data.get("from_agent"))
            # Texts this message contributes; at most one, but kept as a list so the
            # author flags stay index-aligned with `user_messages`.
            texts: list[str] = []

            raw_input = data.get("raw_input")
            if raw_input is not None:
                texts.append(str(raw_input))
            else:
                raw = data.get("content")
                if raw:
                    try:
                        parsed = json.loads(raw) if isinstance(raw, str) else raw
                        if isinstance(parsed, dict):
                            content = parsed.get("content")
                            if isinstance(content, list):
                                # multimodal: extract text parts
                                content = "".join(
                                    p.get("text", "")
                                    for p in content
                                    if isinstance(p, dict) and p.get("type") == "text"
                                )
                            texts.append(str(content) if content else str(parsed))
                        else:
                            texts.append(str(parsed))
                    except (json.JSONDecodeError, TypeError):
                        texts.append(str(raw))

            stats["user_messages"].extend(texts)
            stats["user_messages_from_agent"].extend([from_agent] * len(texts))

            # 提取用户附件（图片/文件）— extend across all messages
            files = m.data.get("files") if m.data else None
            if files and isinstance(files, list) and len(files) > 0:
                stats["user_files"].extend(files)

        elif m.message_type == MessageType.TOOL_CALL:
            tool_name = m.data.get("tool_name") if m.data else None
            is_current_call = not seen_tool_call
            seen_tool_call = True
            if is_current_call and tool_name in ("read_file", "edit_file", "write_file"):
                args = m.data.get("arguments")
                if args:
                    try:
                        parsed = json.loads(args) if isinstance(args, str) else args
                        if isinstance(parsed, dict) and parsed.get("path"):
                            stats["current_file_path"] = parsed["path"]
                    except (json.JSONDecodeError, TypeError):
                        pass
            if tool_name == "todo_management":
                if not (m.data and m.data.get("status") == "error"):
                    args = m.data.get("arguments") if m.data else None
                    if args:
                        try:
                            parsed = json.loads(args) if isinstance(args, str) else args
                            if isinstance(parsed, dict) and parsed.get("todos"):
                                stats["current_todo_list"] = parsed["todos"]
                        except (json.JSONDecodeError, TypeError):
                            pass

        elif m.message_type == MessageType.TURN_END:
            if m.data and "changed_files" in m.data:
                stats["changed_files"] = m.data["changed_files"]

        elif m.message_type == MessageType.AGENT_RESPONSE:
            content = m.data.get("content") if m.data else None
            if content:
                try:
                    parsed = json.loads(content)
                    if isinstance(parsed, dict) and parsed.get("content"):
                        is_new_message = stats.get("_last_agent_msg_id") and stats["_last_agent_msg_id"] != m.message_id
                        if is_new_message:
                            stats["final_response"] = parsed["content"]
                        else:
                            stats["final_response"] += parsed["content"]
                        stats["_last_agent_msg_id"] = m.message_id
                except (json.JSONDecodeError, TypeError):
                    is_new_message = stats.get("_last_agent_msg_id") and stats["_last_agent_msg_id"] != m.message_id
                    if is_new_message:
                        stats["final_response"] = str(content)
                    else:
                        stats["final_response"] += str(content)
                    stats["_last_agent_msg_id"] = m.message_id

    # Backward compatibility: user_message = first user message
    stats["user_message"] = stats["user_messages"][0] if stats["user_messages"] else None


@dataclass
class TurnSummaryBundle:
    """单个 turn 的摘要：起止时间 + stats 字典。"""

    start_time: Optional[datetime] = None
    end_time: Optional[datetime] = None
    stats: Dict[str, Any] = field(default_factory=_empty_turn_stats)


@dataclass
class TurnPage:
    """一页 turn 结果 + 分页游标信息。

    默认模式（`include_internal_agents=False`）下，框架内部 agent（session-memory、
    persistent-memory、skill-evolution）的 turn 会**附加**在每页结果里但**不消耗
    `limit` 配额**，因此：

    - `turns` 的长度 ≠ 本页消耗的分页配额（`consumed`）；
    - 客户端下一页必须使用 `next_skip`（= `skip + consumed`），而不是
      `skip + len(turns)`。后者会让每个附加的内部 turn 都多推进一格游标，
      于是每翻一页就漏掉一批主 agent 的 turn —— 前端表现为「有些 turn 看不到」。

    用户可见的协作子 agent（`role="sub-agent"`，如 explorer）不在附加之列：它们与
    主 agent 一样占配额、计入 `total`，`total` 因此等于时间线里真正会显示的 turn 数。
    """

    turns: List[Turn]
    total: int
    """本会话**可翻页**的 turn 总数（默认模式只计主 agent），与 `next_skip` 同一口径。"""
    consumed: int
    """本页实际消耗的分页配额行数（默认模式只计主 agent 的 turn）。"""
    next_skip: int
    """下一页应传的 `skip`。"""


class TurnService(BaseService[Turn]):
    """Turn Service类"""

    def __init__(self):
        super().__init__(Turn)

    async def create_turn(
        self,
        turn_id: str,
        session_id: str,
        agent_id: str,
        sequence_number: int,
        turn_description: Optional[str] = None,
        execution_id: Optional[str] = None,
    ) -> Turn:
        """创建新轮次"""
        return await self.create(
            turn_id=turn_id,
            session_id=session_id,
            agent_id=agent_id,
            sequence_number=sequence_number,
            turn_description=turn_description,
            execution_id=execution_id,
            created_at=datetime.now(timezone.utc),
        )

    async def get_latest_turn(self, session_id: str) -> Optional[Turn]:
        """获取会话的最新轮次"""
        async with db_manager.get_session() as session:
            statement = (
                select(Turn)
                .where(Turn.session_id == session_id)
                .order_by(Turn.sequence_number.desc())
                .limit(1)
            )
            result = await session.exec(statement)
            return result.scalars().first()

    async def get_next_sequence_number(self, session_id: str) -> int:
        """[DEPRECATED] 获取下一个轮次序列号

        .. deprecated::
            使用 :meth:`next_turn_sequence_for_session` 代替。
        """
        import warnings
        warnings.warn(
            "TurnService.get_next_sequence_number is deprecated. "
            "Use next_turn_sequence_for_session instead.",
            DeprecationWarning,
            stacklevel=2,
        )
        return await self.next_turn_sequence_for_session(session_id)

    async def next_turn_sequence_for_session(self, session_id: str) -> int:
        """原子递增并返回该 session 的下一个 turn 序列号"""
        async with db_manager.get_session() as session:
            stmt = (
                sqlite_insert(MessageSeqCounter)
                .values(counter_key=f"turn_{session_id}", last_seq=1)
                .on_conflict_do_update(
                    index_elements=["counter_key"],
                    set_={"last_seq": MessageSeqCounter.last_seq + 1},
                )
                .returning(MessageSeqCounter.last_seq)
            )
            result = await session.execute(stmt)
            value = result.scalar_one()
            await session.commit()
            return value

    async def next_turn_seq_in_session(
        self, db_session: "AsyncSession", session_id: str
    ) -> int:
        """在外部事务中递增 turn 序列号。不 commit。

        ⚠️ 调用者必须确保 db_session 处于活跃事务中（通过 get_multi_session 获取）。
        """
        assert db_session.in_transaction(), (
            "next_turn_seq_in_session requires an active transaction (use get_multi_session)"
        )
        stmt = (
            sqlite_insert(MessageSeqCounter)
            .values(counter_key=f"turn_{session_id}", last_seq=1)
            .on_conflict_do_update(
                index_elements=["counter_key"],
                set_={"last_seq": MessageSeqCounter.last_seq + 1},
            )
            .returning(MessageSeqCounter.last_seq)
        )
        result = await db_session.execute(stmt)
        return result.scalar_one()

    async def create_turn_in_session(
        self, db_session: "AsyncSession", **kwargs
    ) -> Turn:
        """在外部事务中创建 turn。

        ⚠️ 此方法不做 commit/rollback——事务生命周期由外层 get_multi_session() 管理。
        """
        assert db_session.in_transaction(), (
            "create_turn_in_session requires an active transaction (use get_multi_session)"
        )
        instance = Turn(**kwargs)
        db_session.add(instance)
        await db_session.flush()
        return instance

    async def get_turns_by_session(
        self,
        session_id: str,
        order_by: str = "sequence_number desc",
        skip: int = 0,
        limit: int = 20,
        execution_id: Optional[str] = None,
        include_internal_agents: bool = False,
    ) -> List[Turn]:
        """获取会话的 turn 列表，支持按 execution_id 过滤。

        Args:
            include_internal_agents: 是否包含框架内部 agent（session-memory、
                persistent-memory、skill-evolution）的 turn。
                默认 False 时，这些 turn **加载但不占配额**：limit 只约束用户可见的
                turn（主 agent + explorer 等协作子 agent），内部 turn 额外附加在结果中。

        ⚠️ 需要翻页的场景请用 :meth:`get_turn_page`：本方法只返回行，不返回游标。
        默认模式下返回的行数会大于 ``limit``（附加的内部 agent turn），直接把
        ``len(返回值)`` 加到 ``skip`` 上会漏页。
        """
        page = await self.get_turn_page(
            session_id,
            order_by=order_by,
            skip=skip,
            limit=limit,
            execution_id=execution_id,
            include_internal_agents=include_internal_agents,
        )
        return page.turns

    async def get_turn_page(
        self,
        session_id: str,
        order_by: str = "sequence_number desc",
        skip: int = 0,
        limit: int = 20,
        execution_id: Optional[str] = None,
        include_internal_agents: bool = False,
    ) -> TurnPage:
        """取一页 turn，并给出翻页游标（见 :class:`TurnPage`）。

        `skip` 只对**占用配额**的 turn 生效；默认模式下框架内部 agent（记忆提取 /
        技能进化）的 turn 每次都会整体附加返回（前端按 turn_id 去重合并），所以它们
        既不消耗配额，也不影响 `skip` 的语义。用户可见的协作子 agent（explorer 等）
        与主 agent 一样正常参与分页。
        """
        if include_internal_agents:
            filters = {"session_id": session_id, "reverted": False}
            if execution_id:
                filters["execution_id"] = execution_id
            turns = await self.get_batch(
                filters=filters,
                order_by=order_by,
                skip=skip,
                limit=limit,
            )
            total = await self.count_turns_by_session(
                session_id, execution_id=execution_id, include_internal_agents=True
            )
            return TurnPage(
                turns=turns, total=total, consumed=len(turns), next_skip=skip + len(turns)
            )

        # 默认模式：用户可见的 turn（主 agent + explorer 等协作子 agent）占 limit 配额，
        # 框架内部 agent（记忆提取 / 技能进化）的 turn 附加返回但不计数。
        exclude_ids = await self._get_internal_agent_ids(session_id)

        if not exclude_ids:
            # 没有内部 agent，直接查
            filters = {"session_id": session_id, "reverted": False}
            if execution_id:
                filters["execution_id"] = execution_id
            turns = await self.get_batch(
                filters=filters,
                order_by=order_by,
                skip=skip,
                limit=limit,
            )
            # 没有内部子 agent 时，「排除后计数」等价于普通计数
            total = await self.count(filters)
            return TurnPage(
                turns=turns, total=total, consumed=len(turns), next_skip=skip + len(turns)
            )

        # 1) 占配额的 turns（主 agent + 协作子 agent）
        main_turns = await self._get_turns_excluding_agents(
            session_id, exclude_ids, order_by, skip, limit, execution_id
        )
        # 2) 内部 agent turns（附加返回但不占配额）
        internal_turns = await self._get_internal_agent_turns(
            session_id, exclude_ids, order_by, execution_id
        )
        # 3) 合并并按 order_by 排序
        all_turns = main_turns + internal_turns
        self._sort_turns(all_turns, order_by)

        # total 与 next_skip 必须同口径（都只数占配额的行），否则前端的
        # 「还有更多」判断会在附加行上失真。
        total = await self._count_turns_excluding_agents(session_id, exclude_ids, execution_id)
        return TurnPage(
            turns=all_turns,
            total=total,
            consumed=len(main_turns),
            next_skip=skip + len(main_turns),
        )

    async def _get_internal_agent_ids(self, session_id: str) -> List[str]:
        """获取会话中所有**框架内部** agent 的 ID（turn 分页时不占配额）。

        排除范围 = :data:`SUBAGENT_ROLES`（session_memory_manager / skill_evolution /
        persistent_memory_manager）—— 这些 agent 由框架自己拉起，前端默认不勾选
        （见 `packages/features/src/stores/agentSlice.ts` 的 `INTERNAL_ROLES`），
        所以它们的 turn 附加返回但不计入 `total` / `next_skip`。

        ⚠️ **不变量：这里的集合必须与前端默认不勾选的集合一致。**
        `role="sub-agent"` 的协作 agent（explorer / assistant 等）**不在**排除范围内：
        它们是用户可见内容，必须像主 agent 一样正常参与分页（占配额、计入 total）。
        曾经把 `"sub-agent"` 也排除掉，理由是「避免其 turn 占据分页配额导致前端无主
        agent turn 可显示」—— 那个前提来自前端按名字硬编码隐藏 explorer
        （`HIDDEN_NAMES`）。前端去掉硬编码后，继续排除会让 `total` 少算、
        `_get_internal_agent_turns` 每页无上限地附加全部子 agent turn。
        """
        from broca.loop_engine.hooks.factory import SUBAGENT_ROLES

        exclude_roles = set(SUBAGENT_ROLES)

        async with db_manager.get_session() as session:
            rows = (
                await session.execute(
                    select(Agent.agent_id)
                    .where(Agent.session_id == session_id)
                    .where(Agent.role.in_(exclude_roles))
                )
            ).scalars().all()
            return list(rows)

    async def _get_turns_excluding_agents(
        self,
        session_id: str,
        exclude_agent_ids: List[str],
        order_by: str,
        skip: int,
        limit: int,
        execution_id: Optional[str],
    ) -> List[Turn]:
        """带 NOT IN 过滤的 turn 查询"""
        from sqlalchemy import and_ as sa_and

        async with db_manager.get_session() as session:
            conditions = [
                Turn.session_id == session_id,
                Turn.reverted == False,  # noqa: E712
                Turn.agent_id.notin_(exclude_agent_ids),
            ]
            if execution_id:
                conditions.append(Turn.execution_id == execution_id)

            statement = select(Turn).where(sa_and(*conditions))

            parts = order_by.strip().split()
            if parts:
                column_name = parts[0]
                if hasattr(Turn, column_name):
                    column = getattr(Turn, column_name)
                    if len(parts) >= 2 and parts[1].lower() == "desc":
                        statement = statement.order_by(desc(column))
                    else:
                        statement = statement.order_by(column)

            statement = statement.offset(skip).limit(limit)
            result = await session.execute(statement)
            return list(result.scalars().all())

    async def _get_internal_agent_turns(
        self,
        session_id: str,
        subagent_ids: List[str],
        order_by: str,
        execution_id: Optional[str],
    ) -> List[Turn]:
        """获取框架内部 agent 的 turn（附加返回但不占 limit 配额）。

        使用 IN 过滤只取内部 agent 的 turn，不做分页限制 —— 这些 agent 数量固定
        （每个会话最多一个记忆提取 / 技能进化 agent），turn 数很小。
        用户可见的协作子 agent 不走这里。
        """
        from sqlalchemy import and_ as sa_and

        async with db_manager.get_session() as session:
            conditions = [
                Turn.session_id == session_id,
                Turn.reverted == False,  # noqa: E712
                Turn.agent_id.in_(subagent_ids),
            ]
            if execution_id:
                conditions.append(Turn.execution_id == execution_id)

            statement = select(Turn).where(sa_and(*conditions))

            parts = order_by.strip().split()
            if parts:
                column_name = parts[0]
                if hasattr(Turn, column_name):
                    column = getattr(Turn, column_name)
                    if len(parts) >= 2 and parts[1].lower() == "desc":
                        statement = statement.order_by(desc(column))
                    else:
                        statement = statement.order_by(column)

            result = await session.execute(statement)
            return list(result.scalars().all())

    @staticmethod
    def _sort_turns(turns: List[Turn], order_by: str) -> None:
        """在内存中按 order_by 字符串排序（原地修改 list）"""
        parts = order_by.strip().split()
        if not parts:
            return
        column_name = parts[0]
        if not hasattr(Turn, column_name):
            return
        reverse = len(parts) >= 2 and parts[1].lower() == "desc"
        turns.sort(key=lambda t: getattr(t, column_name), reverse=reverse)

    async def get_turn_time_range(
        self, turn_id: str
    ) -> Tuple[Optional[datetime], Optional[datetime]]:
        """获取指定 turn 的 TURN_START 和 TURN_END 时间戳"""
        from broca.session.service import get_message_service

        msg_service = get_message_service()
        messages = await msg_service.get_batch(
            filters={
                "turn_id": turn_id,
                "message_type": [MessageType.TURN_START, MessageType.TURN_END],
            },
            order_by="timestamp asc",
        )
        start_time = None
        end_time = None
        for m in messages:
            if m.message_type == MessageType.TURN_START:
                start_time = m.timestamp
            elif m.message_type == MessageType.TURN_END:
                end_time = m.timestamp
        return start_time, end_time

    async def get_turn_page_summaries(
        self, turn_ids: Sequence[str]
    ) -> Dict[str, TurnSummaryBundle]:
        """整页批量获取 turn 摘要（起止时间 + stats），SQL 次数与 turn 数无关。

        所有查询复用同一个 DB session；对每个传入的 turn_id 都返回一个 bundle，
        即使该 turn 没有任何消息（此时返回全默认 stats）。
        """
        from broca.session.models import Message as MsgModel

        ids = list(dict.fromkeys(turn_ids))  # 去重且保序
        if not ids:
            return {}

        bundles: Dict[str, TurnSummaryBundle] = {
            turn_id: TurnSummaryBundle() for turn_id in ids
        }

        content_types = [
            MessageType.USER_MESSAGE,
            MessageType.AGENT_RESPONSE,
            MessageType.TURN_END,
            MessageType.TOOL_CALL,
        ]

        async with db_manager.get_session() as session:
            # 1. TURN_START / TURN_END 时间（不过滤 reverted，保持 get_turn_time_range 语义）。
            # 旧实现按 timestamp asc 遍历、同类消息后者覆盖前者；这里按同样顺序遍历赋值。
            time_rows = (
                await session.execute(
                    select(
                        MsgModel.turn_id,
                        MsgModel.message_type,
                        MsgModel.timestamp,
                    )
                    .where(MsgModel.turn_id.in_(ids))
                    .where(
                        MsgModel.message_type.in_(
                            [MessageType.TURN_START, MessageType.TURN_END]
                        )
                    )
                    .order_by(MsgModel.timestamp.asc())
                )
            ).all()
            for turn_id, message_type, timestamp in time_rows:
                bundle = bundles.get(turn_id)
                if bundle is None:
                    continue
                if message_type == MessageType.TURN_START:
                    bundle.start_time = timestamp
                elif message_type == MessageType.TURN_END:
                    bundle.end_time = timestamp

            # 2. 非撤销消息数（is_reverted）+ STEP_START 数（total_steps），单条聚合 SQL
            count_rows = (
                await session.execute(
                    select(
                        MsgModel.turn_id,
                        func.count(MsgModel.message_id),
                        func.sum(
                            case(
                                (MsgModel.message_type == MessageType.STEP_START, 1),
                                else_=0,
                            )
                        ),
                    )
                    .where(MsgModel.turn_id.in_(ids))
                    .where(MsgModel.reverted == False)  # noqa: E712
                    .group_by(MsgModel.turn_id)
                )
            ).all()
            for turn_id, active_count, step_count in count_rows:
                bundle = bundles.get(turn_id)
                if bundle is None:
                    continue
                bundle.stats["is_reverted"] = (active_count or 0) == 0
                bundle.stats["total_steps"] = int(step_count or 0)

            # 3. tool_call_stats：按 (turn_id, tool_name) 分组，逐 turn 按 count 降序
            tool_rows = (
                await session.execute(
                    select(
                        MsgModel.turn_id,
                        func.json_extract(MsgModel.data, "$.tool_name"),
                        func.count(MsgModel.message_id),
                    )
                    .where(MsgModel.turn_id.in_(ids))
                    .where(MsgModel.message_type == MessageType.TOOL_CALL)
                    .where(MsgModel.reverted == False)  # noqa: E712
                    .group_by(
                        MsgModel.turn_id,
                        func.json_extract(MsgModel.data, "$.tool_name"),
                    )
                )
            ).all()
            tools_by_turn: Dict[str, List[Tuple[Any, int]]] = {}
            for turn_id, tool_name, count in tool_rows:
                tools_by_turn.setdefault(turn_id, []).append((tool_name, count))
            for turn_id, rows in tools_by_turn.items():
                bundle = bundles.get(turn_id)
                if bundle is None:
                    continue
                bundle.stats["tool_call_stats"] = [
                    {"tool_name": name, "count": count}
                    for name, count in sorted(rows, key=lambda x: -x[1])
                    if name
                ]

            # 4. last_message_id：每个 turn 最后一条未撤销消息的 message_id
            ranked = (
                select(
                    MsgModel.turn_id.label("turn_id"),
                    MsgModel.message_id.label("message_id"),
                    func.row_number()
                    .over(
                        partition_by=MsgModel.turn_id,
                        order_by=MsgModel.sequence_number.desc(),
                    )
                    .label("rn"),
                )
                .where(MsgModel.turn_id.in_(ids))
                .where(MsgModel.reverted == False)  # noqa: E712
                .subquery()
            )
            last_rows = (
                await session.execute(
                    select(ranked.c.turn_id, ranked.c.message_id).where(
                        ranked.c.rn == 1
                    )
                )
            ).all()
            for turn_id, message_id in last_rows:
                bundle = bundles.get(turn_id)
                if bundle is not None:
                    bundle.stats["last_message_id"] = message_id

            # 5. content_messages：一条 SQL 取整页待解析消息，按 turn_id 分组后共用一个解析函数
            content_rows = (
                await session.execute(
                    select(MsgModel)
                    .where(MsgModel.turn_id.in_(ids))
                    .where(MsgModel.reverted == False)  # noqa: E712
                    .where(MsgModel.message_type.in_(content_types))
                    .order_by(MsgModel.turn_id, MsgModel.sequence_number)
                )
            ).scalars().all()
            content_by_turn: Dict[str, List[Message]] = {}
            for msg in content_rows:
                content_by_turn.setdefault(msg.turn_id, []).append(msg)
            for turn_id, messages in content_by_turn.items():
                bundle = bundles.get(turn_id)
                if bundle is not None:
                    _apply_content_messages(bundle.stats, messages)

        # `_last_agent_msg_id` 是解析中间键，不得泄漏到 API 响应
        for bundle in bundles.values():
            bundle.stats.pop("_last_agent_msg_id", None)

        return bundles

    async def get_turn_stats(self, turn_id: str) -> Dict[str, Any]:
        """获取指定 turn 的统计信息（兼容入口，委托给整页批量摘要）。

        返回字段集合与历史实现一致；`_last_agent_msg_id` 解析中间键不再返回。
        """
        bundles = await self.get_turn_page_summaries([turn_id])
        bundle = bundles.get(turn_id)
        return bundle.stats if bundle is not None else _empty_turn_stats()

    async def get_file_diff(self, session_id: str, turn_id: str, file_path: str) -> Optional[str]:
        """获取 turn 中指定文件的 unified diff

        从 turn_end 消息中提取最早/最晚快照哈希，通过 PatchCalculator 实时计算 diff。

        Args:
            session_id: 会话 ID（用于获取 workspace 路径）
            turn_id: Turn ID
            file_path: 文件路径

        Returns:
            unified diff 文本，或 None（快照不可用或没有变更）
        """
        # 查 Session 拿 workspace 路径
        session_service = SessionService()
        sess = await session_service.get(session_id)
        if not sess or not sess.workspace:
            return None

        # 创建 PatchCalculator
        calculator = PatchCalculator(sess.workspace)

        # 从 turn 的 turn_end 消息中拿快照哈希
        stats = await self.get_turn_stats(turn_id)
        cf = stats.get("changed_files", {})
        first_hash = cf.get("first_snapshot_hash")
        last_hash = cf.get("last_snapshot_hash")
        if not first_hash or not last_hash:
            return None

        # 计算指定文件的 diff
        try:
            return await calculator.calculate_diff(
                first_hash, last_hash, file_paths=[file_path]
            )
        except Exception as e:
            logger.warning(f"Error calculating file diff for {file_path}: {e}")
            return None

    async def _count_turns_excluding_agents(
        self,
        session_id: str,
        exclude_agent_ids: List[str],
        execution_id: Optional[str] = None,
    ) -> int:
        """统计排除指定 agent 后的 turn 数量（与 `_get_turns_excluding_agents` 同口径）"""
        if not exclude_agent_ids:
            filters = {"session_id": session_id, "reverted": False}
            if execution_id:
                filters["execution_id"] = execution_id
            return await self.count(filters)

        from sqlalchemy import and_ as sa_and

        async with db_manager.get_session() as session:
            conditions = [
                Turn.session_id == session_id,
                Turn.reverted == False,  # noqa: E712
                Turn.agent_id.notin_(exclude_agent_ids),
            ]
            if execution_id:
                conditions.append(Turn.execution_id == execution_id)
            result = await session.execute(
                select(func.count(Turn.turn_id)).where(sa_and(*conditions))
            )
            return result.scalar() or 0

    async def count_turns_by_session(
        self, session_id: str, execution_id: Optional[str] = None,
        include_internal_agents: bool = False,
    ) -> int:
        """统计会话的 turn 总数，支持按 execution_id 过滤。

        默认排除框架内部 agent 的 turn（与 get_turns_by_session / get_turn_page 一致）；
        用户可见的协作子 agent（explorer 等）照常计数。
        """
        filters = {"session_id": session_id, "reverted": False}
        if execution_id:
            filters["execution_id"] = execution_id

        if not include_internal_agents:
            exclude_ids = await self._get_internal_agent_ids(session_id)
            if exclude_ids:
                return await self._count_turns_excluding_agents(
                    session_id, exclude_ids, execution_id
                )

        return await self.count(filters)


class MessageService(BaseService[Message]):
    """Message Service类"""

    def __init__(self):
        super().__init__(Message)

    async def create_message(
        self,
        message_id: str,
        session_id: str,
        turn_id: Optional[str],
        agent_id: Optional[str],
        role: MessageRole,
        content: Optional[str] = None,
        message_type: MessageType = MessageType.USER_MESSAGE,
        sequence_number: int = 1,
        data: Optional[Dict[str, Any]] = None,
        execution_id: Optional[str] = None,
    ) -> Optional[Message]:
        """创建新消息（幂等：重复 message_id 返回已有记录而非抛异常）"""
        # 构建data字段
        message_data = data or {}
        if content:
            message_data["content"] = content

        kwargs = dict(
            message_id=message_id,
            session_id=session_id,
            turn_id=turn_id,
            agent_id=agent_id,
            role=role,
            message_type=message_type,
            sequence_number=sequence_number,
            timestamp=datetime.now(timezone.utc),
            data=message_data,
        )
        # 仅编排消息设置 execution_id（普通会话为 None，不影响）
        if execution_id:
            kwargs["execution_id"] = execution_id

        try:
            return await self.create(**kwargs)
        except IntegrityError as e:
            if "message_id" in str(e) and "UNIQUE constraint" in str(e):
                logger.debug(f"Duplicate message_id ignored: {message_id}")
                # 返回已有的消息记录
                async with db_manager.get_session() as session:
                    result = await session.execute(
                        select(Message).where(Message.message_id == message_id)
                    )
                    return result.scalar_one_or_none()
            raise

    async def get_messages_by_session(
        self,
        session_id: str,
        order_by="sequence_number",
        skip=None,
        limit=None,
        ignore_reverted=True,
        execution_id: Optional[str] = None,
    ) -> List[Message]:
        """根据会话ID获取消息"""
        if execution_id:
            from sqlalchemy import text

            async with db_manager.get_session() as session:
                stmt = (
                    select(Message)
                    .where(Message.session_id == session_id)
                    .where(Message.execution_id == execution_id)
                )
                if ignore_reverted:
                    stmt = stmt.where(Message.reverted == False)  # noqa: E712
                stmt = stmt.order_by(text(order_by))
                if skip:
                    stmt = stmt.offset(skip)
                if limit:
                    stmt = stmt.limit(limit)
                result = await session.execute(stmt)
                return list(result.scalars().all())

        filters = {"session_id": session_id}
        if ignore_reverted:
            filters["reverted"] = False
        return await self.get_batch(
            filters=filters,
            order_by=order_by,
            skip=skip,
            limit=limit,
        )

    async def count_messages_by_execution(
        self, session_id: str, execution_id: str, ignore_reverted=True
    ) -> int:
        """统计编排执行相关的消息总数"""
        from sqlalchemy import func

        async with db_manager.get_session() as session:
            stmt = (
                select(func.count(Message.message_id))
                .where(Message.session_id == session_id)
                .where(Message.execution_id == execution_id)
            )
            if ignore_reverted:
                stmt = stmt.where(Message.reverted == False)  # noqa: E712
            result = await session.execute(stmt)
            return result.scalar() or 0

    async def get_messages_by_agent(
        self, agent_id: str, ignore_reverted=True
    ) -> List[Message]:
        """根据Agent ID获取消息"""
        filters = {"agent_id": agent_id}
        if ignore_reverted:
            filters["reverted"] = False
        return await self.get_batch(filters=filters, order_by="sequence_number")

    async def get_next_sequence_number(self, session_id: str) -> int:
        """[DEPRECATED] 获取下一个消息序列号

        .. deprecated::
            使用 :meth:`next_sequence_for_session` 代替。
        """
        import warnings
        warnings.warn(
            "MessageService.get_next_sequence_number is deprecated. "
            "Use next_sequence_for_session instead.",
            DeprecationWarning,
            stacklevel=2,
        )
        return await self.next_sequence_for_session(session_id)

    async def next_sequence_for_session(self, session_id: str) -> int:
        """原子递增并返回该 session 的下一个 message 序列号"""
        async with db_manager.get_session() as session:
            stmt = (
                sqlite_insert(MessageSeqCounter)
                .values(counter_key=session_id, last_seq=1)
                .on_conflict_do_update(
                    index_elements=["counter_key"],
                    set_={"last_seq": MessageSeqCounter.last_seq + 1},
                )
                .returning(MessageSeqCounter.last_seq)
            )
            result = await session.execute(stmt)
            value = result.scalar_one()
            await session.commit()
            return value

    async def next_sequence_in_session(
        self, db_session: "AsyncSession", session_id: str
    ) -> int:
        """在外部事务中递增序列号。不 commit。

        ⚠️ 调用者必须确保 db_session 处于活跃事务中（通过 get_multi_session 获取）。
        """
        assert db_session.in_transaction(), (
            "next_sequence_in_session requires an active transaction (use get_multi_session)"
        )
        stmt = (
            sqlite_insert(MessageSeqCounter)
            .values(counter_key=session_id, last_seq=1)
            .on_conflict_do_update(
                index_elements=["counter_key"],
                set_={"last_seq": MessageSeqCounter.last_seq + 1},
            )
            .returning(MessageSeqCounter.last_seq)
        )
        result = await db_session.execute(stmt)
        return result.scalar_one()

    async def create_message_in_session(
        self, db_session: "AsyncSession", **kwargs
    ) -> Message:
        """在外部事务中创建消息。

        ⚠️ 此方法不做 commit/rollback——事务生命周期由外层 get_multi_session() 管理。
        调用者必须确保 db_session 处于活跃事务中。
        """
        assert db_session.in_transaction(), (
            "create_message_in_session requires an active transaction (use get_multi_session)"
        )
        instance = Message(**kwargs)
        db_session.add(instance)
        await db_session.flush()
        return instance

    async def get_message_ids_from_pivot(
        self, agent_id: str, pivot_message_id: str
    ) -> set:
        """获取从 pivot 开始（含）的所有 message_id（仅查 ID，不加载完整 data）"""
        async with db_manager.get_session() as session:
            pivot_seq = (
                await session.execute(
                    select(Message.sequence_number).where(
                        Message.message_id == pivot_message_id
                    )
                )
            ).scalar_one_or_none()
            if pivot_seq is None:
                return set()
            ids = (
                await session.execute(
                    select(Message.message_id, Message.turn_id)
                    .where(Message.agent_id == agent_id)
                    .where(Message.sequence_number >= pivot_seq)
                )
            ).all()
            # Return (message_ids, turn_ids) as a dict for convenience
            message_ids = {row[0] for row in ids}
            turn_ids = {row[1] for row in ids if row[1]}
            return {"message_ids": message_ids, "turn_ids": turn_ids}

    async def get_messages_from_pivot(
        self, agent_id: str, pivot_message_id: str
    ) -> List[Message]:
        """获取从 pivot 开始（含）到 agent 最后一条消息的完整消息（用于收集 patches）"""
        async with db_manager.get_session() as session:
            pivot_seq = (
                await session.execute(
                    select(Message.sequence_number).where(
                        Message.message_id == pivot_message_id
                    )
                )
            ).scalar_one_or_none()
            if pivot_seq is None:
                return []
            return list(
                (
                    await session.execute(
                        select(Message)
                        .where(Message.agent_id == agent_id)
                        .where(Message.sequence_number >= pivot_seq)
                        .order_by(Message.sequence_number)
                    )
                )
                .scalars()
                .all()
            )

    async def find_pivot_message_id(
        self, agent_id: str, target_message_id: str, level: str
    ) -> Optional[str]:
        """通过 SQL 查找 pivot message_id"""
        async with db_manager.get_session() as session:
            # 获取目标消息的 turn_id 和 data
            target_row = (
                await session.execute(
                    select(Message.turn_id, Message.data).where(
                        Message.message_id == target_message_id
                    )
                )
            ).first()
            if not target_row:
                return None
            target_turn_id, target_data = target_row

            if level == "turn":
                # 找该 turn 的 TURN_START 消息
                pivot = (
                    await session.execute(
                        select(Message.message_id)
                        .where(Message.turn_id == target_turn_id)
                        .where(Message.agent_id == agent_id)
                        .where(Message.message_type == MessageType.TURN_START)
                        .limit(1)
                    )
                ).scalar_one_or_none()
                if not pivot:
                    pivot = target_message_id  # fallback
            else:  # level == "step"
                step_id = (target_data or {}).get("step_id")
                if step_id:
                    pivot = (
                        await session.execute(
                            select(Message.message_id)
                            .where(Message.turn_id == target_turn_id)
                            .where(Message.agent_id == agent_id)
                            .where(Message.message_type == MessageType.STEP_START)
                            .where(func.json_extract(Message.data, "$.step_id") == step_id)
                            .limit(1)
                        )
                    ).scalar_one_or_none()
                else:
                    pivot = target_message_id  # fallback
                if not pivot:
                    pivot = target_message_id  # fallback
            return pivot

    async def get_last_agent_response_id(self, agent_id: str) -> Optional[str]:
        """获取 agent 最后一条 AGENT_RESPONSE 的 message_id"""
        async with db_manager.get_session() as session:
            result = (
                await session.execute(
                    select(Message.message_id)
                    .where(Message.agent_id == agent_id)
                    .where(Message.message_type == MessageType.AGENT_RESPONSE)
                    .where(Message.reverted == False)
                    .order_by(Message.sequence_number.desc())
                    .limit(1)
                )
            ).scalar_one_or_none()
            if result:
                return result
            # Fallback: last message of any type
            return (
                await session.execute(
                    select(Message.message_id)
                    .where(Message.agent_id == agent_id)
                    .where(Message.reverted == False)
                    .order_by(Message.sequence_number.desc())
                    .limit(1)
                )
            ).scalar_one_or_none()

    async def get_message_stats_by_session(self, session_id: str) -> Dict[str, Any]:
        """获取会话的消息统计信息

        Returns:
            包含以下字段的字典:
            - total_messages: 消息总数
            - messages_by_type: 按消息类型分组的数量统计
            - tool_call_errors: 工具调用错误数量
        """
        async with db_manager.get_session() as session:
            total_messages = await self.count(filters={"session_id": session_id})

            type_stats_statement = (
                select(Message.message_type, func.count(Message.message_id))
                .where(Message.session_id == session_id)
                .group_by(Message.message_type)
            )
            type_stats_result = await session.exec(type_stats_statement)
            type_stats_rows = type_stats_result.all()

            messages_by_type = {}
            for msg_type, count in type_stats_rows:
                messages_by_type[str(msg_type)] = count

            tool_error_statement = select(Message).where(
                and_(
                    Message.session_id == session_id,
                    Message.message_type == MessageType.TOOL_CALL,
                )
            )
            tool_calls_result = await session.exec(tool_error_statement)
            tool_call_messages = tool_calls_result.scalars().all()

            tool_call_errors = 0
            for msg in tool_call_messages:
                # 检查data字段中是否包含错误信息
                data = msg.data or {}
                is_error = data.get("status") == "error"
                if is_error:
                    tool_call_errors += 1

            return {
                "total_messages": total_messages,
                "messages_by_type": messages_by_type,
                "tool_call_errors": tool_call_errors,
            }

    async def update_message(
        self, message_id: str, updates: Dict[str, Any]
    ) -> Optional[Message]:
        """更新消息

        Args:
            message_id: 消息ID
            updates: 更新字段字典

        Returns:
            更新后的消息，如果消息不存在则返回None
        """
        return await self.update(message_id, **updates)

    async def search_messages(
        self,
        session_id: str,
        keyword: Optional[str] = None,
        message_type: Optional[str] = None,
        sender_id: Optional[str] = None,
        tool_name: Optional[str] = None,
        order: str = "desc",
        skip: int = 0,
        limit: int = 50,
        ignore_reverted: bool = True,
    ) -> Tuple[List[Message], int]:
        """搜索会话中的消息，支持关键词和多个字段筛选

        Args:
            session_id: 会话ID（必填）
            keyword: 搜索关键词，匹配 data 字段中的内容
            message_type: 按消息类型过滤
            sender_id: 按发送者ID过滤
            tool_name: 按工具名称过滤（匹配 data->>'tool_name'）
            skip: 分页偏移
            limit: 每页数量
            ignore_reverted: 是否忽略已回滚的消息

        Returns:
            (消息列表, 总数)
        """
        async with db_manager.get_session() as session:
            stmt = select(Message).where(Message.session_id == session_id)

            if ignore_reverted:
                stmt = stmt.where(Message.reverted == False)  # noqa: E712

            if message_type:
                stmt = stmt.where(Message.message_type == message_type)

            if sender_id:
                stmt = stmt.where(
                    or_(Message.sender_id == sender_id, Message.agent_id == sender_id)
                )

            # 关键词搜索：将 data 字段转为文本后 LIKE 匹配
            if keyword:
                keyword_like = f"%{keyword}%"
                stmt = stmt.where(
                    or_(
                        cast(Message.data, String).ilike(keyword_like),
                        Message.message_type.ilike(keyword_like),
                        Message.sender_id.ilike(keyword_like),
                        Message.agent_id.ilike(keyword_like),
                    )
                )

            # 工具名称搜索：SQLite JSON1 扩展
            if tool_name:
                tool_like = f"%{tool_name}%"
                stmt = stmt.where(
                    func.json_extract(Message.data, "$.tool_name").ilike(tool_like)
                )

            # 总数
            count_stmt = select(func.count()).select_from(stmt.subquery())
            total_result = await session.execute(count_stmt)
            total = total_result.scalar() or 0

            # 排序 & 分页
            sort_expr = (
                "sequence_number asc" if order == "asc" else "sequence_number desc"
            )
            stmt = stmt.order_by(text(sort_expr))
            stmt = stmt.offset(skip).limit(limit)

            result = await session.execute(stmt)
            messages = list(result.scalars().all())

            return messages, total

    async def get_distinct_tool_names(self, session_id: str) -> List[str]:
        """获取会话中所有不同的工具名称"""
        async with db_manager.get_session() as session:
            stmt = (
                select(func.distinct(func.json_extract(Message.data, "$.tool_name")))
                .where(Message.session_id == session_id)
                .where(Message.message_type == MessageType.TOOL_CALL)
                .where(Message.reverted == False)  # noqa: E712
                .where(func.json_extract(Message.data, "$.tool_name").isnot(None))
            )
            result = await session.execute(stmt)
            names = [row[0] for row in result.all() if row[0]]
            return sorted(names)


class AgentConfigService(BaseService[AgentConfig]):
    """AgentConfig Service类"""

    def __init__(self):
        super().__init__(AgentConfig)

    async def create_config(
        self, session_id: str, name: str, config_content: str
    ) -> AgentConfig:
        """创建新配置"""
        config_id = uuid.uuid4().hex
        return await self.create(
            config_id=config_id,
            session_id=session_id,
            name=name,
            config_content=config_content,
            created_at=datetime.now(timezone.utc),
        )

    async def get_configs_by_session(self, session_id: str) -> List[AgentConfig]:
        """根据会话ID获取配置"""
        return await self.get_batch(filters={"session_id": session_id})


class AgentService(BaseService[Agent]):
    """Agent Service类"""

    def __init__(self):
        super().__init__(Agent)

    async def create_agent(
        self,
        agent_id: str,
        config_id: str,
        session_id: str,
        name: str,
        role: str,
    ) -> Agent:
        """创建新Agent"""
        return await self.create(
            agent_id=agent_id,
            config_id=config_id,
            session_id=session_id,
            name=name,
            role=role,
            created_at=datetime.now(timezone.utc),
        )

    async def get_agents_by_session(self, session_id: str) -> List[Agent]:
        """根据会话ID获取Agent"""
        return await self.get_batch(filters={"session_id": session_id})

    async def update_agent_status(self, agent_id: str, status: str) -> bool:
        """更新 Agent 运行状态到数据库

        Args:
            agent_id: Agent ID
            status: 运行状态 (idle/running/disconnected)

        Returns:
            是否更新成功
        """
        agent = await self.update(agent_id, agent_status=status)
        return agent is not None


# 全局Service实例
session_service = SessionService()
turn_service = TurnService()
message_service = MessageService()
agent_config_service = AgentConfigService()
agent_service = AgentService()


def get_session_service() -> SessionService:
    """获取SessionService实例"""
    return session_service


def get_turn_service() -> TurnService:
    """获取TurnService实例"""
    return turn_service


def get_message_service() -> MessageService:
    """获取MessageService实例"""
    return message_service


def get_agent_config_service() -> AgentConfigService:
    """获取AgentConfigService实例"""
    return agent_config_service


def get_agent_service() -> AgentService:
    """获取AgentService实例"""
    return agent_service


class JobService(BaseService[ScheduledJob]):
    """调度任务Service类"""

    def __init__(self):
        super().__init__(ScheduledJob)

    async def create_job(
        self,
        job_id: str,
        name: str,
        job_type: JobType,
        trigger_type: str,
        trigger_config: Dict[str, Any],
        content: str,
        session_id: Optional[str] = None,
        agent_id: Optional[str] = None,
    ) -> ScheduledJob:
        """创建新任务"""
        now = datetime.now(timezone.utc)
        return await self.create(
            job_id=job_id,
            name=name,
            job_type=job_type,
            status=JobStatus.ACTIVE,
            trigger_type=trigger_type,
            trigger_config=trigger_config,
            content=content,
            session_id=session_id,
            agent_id=agent_id,
            created_at=now,
            updated_at=now,
        )

    async def get_active_jobs(
        self, session_id: Optional[str] = None
    ) -> List[ScheduledJob]:
        """获取活跃任务"""
        filters = {"status": JobStatus.ACTIVE}
        if session_id:
            filters["session_id"] = session_id
        return await self.get_batch(filters=filters, order_by="created_at")

    async def get_jobs_by_session(self, session_id: str) -> List[ScheduledJob]:
        """根据会话ID获取任务"""
        return await self.get_batch(
            filters={"session_id": session_id}, order_by="created_at"
        )

    async def update_job_status(self, job_id: str, status: JobStatus) -> bool:
        """更新任务状态"""
        job = await self.update(job_id, status=status, updated_at=datetime.now(timezone.utc))
        return job is not None

    async def update_next_run_time(
        self, job_id: str, next_run_time: Optional[datetime]
    ) -> bool:
        """更新下次执行时间"""
        job = await self.update(
            job_id, next_run_time=next_run_time, updated_at=datetime.now(timezone.utc)
        )
        return job is not None

    async def pause_job(self, job_id: str) -> bool:
        """暂停任务"""
        return await self.update_job_status(job_id, JobStatus.PAUSED)

    async def resume_job(self, job_id: str) -> bool:
        """恢复任务"""
        return await self.update_job_status(job_id, JobStatus.ACTIVE)

    async def cancel_job(self, job_id: str) -> bool:
        """取消任务"""
        return await self.update_job_status(job_id, JobStatus.CANCELLED)

    async def complete_job(self, job_id: str) -> bool:
        """标记任务完成（一次性任务）"""
        return await self.update_job_status(job_id, JobStatus.COMPLETED)


class JobExecutionService(BaseService[JobExecution]):
    """任务执行记录Service类"""

    def __init__(self):
        super().__init__(JobExecution)

    async def create_execution(
        self, job_id: str, success: bool, result: Optional[str] = None
    ) -> JobExecution:
        """创建执行记录"""
        execution_id = f"exec_{uuid.uuid4().hex}"
        return await self.create(
            execution_id=execution_id,
            job_id=job_id,
            success=success,
            result=result,
            executed_at=datetime.now(timezone.utc),
        )

    async def get_executions_by_job(
        self, job_id: str, limit: int = 10
    ) -> List[JobExecution]:
        """根据任务ID获取执行记录"""
        async with db_manager.get_session() as session:
            statement = (
                select(JobExecution)
                .where(JobExecution.job_id == job_id)
                .order_by(JobExecution.executed_at.desc())
                .limit(limit)
            )
            result = await session.exec(statement)
            return result.scalars().all()

    async def get_recent_executions(self, limit: int = 50) -> List[JobExecution]:
        """获取最近的执行记录"""
        async with db_manager.get_session() as session:
            statement = (
                select(JobExecution)
                .order_by(JobExecution.executed_at.desc())
                .limit(limit)
            )
            result = await session.exec(statement)
            return result.scalars().all()


# 全局Service实例
job_service = JobService()
job_execution_service = JobExecutionService()


def get_job_service() -> JobService:
    """获取JobService实例"""
    return job_service


def get_job_execution_service() -> JobExecutionService:
    """获取JobExecutionService实例"""
    return job_execution_service


class TaskCommentService(BaseService[TaskComment]):
    """任务评论Service类"""

    def __init__(self):
        super().__init__(TaskComment)

    async def get_comments_by_task(self, task_id: str) -> List[TaskComment]:
        """根据任务ID获取评论"""
        return await self.get_batch(filters={"task_id": task_id}, order_by="created_at")

    async def get_comments_by_author(self, author: str) -> List[TaskComment]:
        """根据作者获取评论"""
        return await self.get_batch(filters={"author": author}, order_by="created_at")


class TaskService(BaseService[Task]):
    """任务Service类"""

    def __init__(self):
        super().__init__(Task)

    def _get_id_field_name(self) -> str:
        """重写ID字段名获取方法"""
        return "task_id"

    async def create_task(
        self,
        name: str,
        description: str,
        priority: TaskPriority = TaskPriority.MEDIUM,
        parent_id: Optional[str] = None,
        assignee: Optional[str] = None,
        dependencies: Optional[List[str]] = None,
        details: Optional[str] = None,
        context_files: Optional[List[str]] = None,
        context_links: Optional[List[str]] = None,
        context_notes: Optional[str] = None,
        acceptance_criteria: Optional[List[str]] = None,
        report: Optional[str] = None,
        session_id: Optional[str] = None,
    ) -> Task:
        """创建新任务"""
        now = datetime.now(timezone.utc)
        return await self.create(
            name=name,
            description=description,
            session_id=session_id,
            parent_id=parent_id,
            status=TaskStatus.PENDING,
            priority=priority,
            assignee=assignee,
            dependencies=dependencies,
            details=details,
            acceptance_criteria=acceptance_criteria,
            context_files=context_files,
            context_links=context_links,
            context_notes=context_notes,
            report=report,
            created_at=now,
            updated_at=now,
        )

    async def get_tasks_by_session(
        self, session_id: str, status: Optional[TaskStatus] = None
    ) -> List[Task]:
        """根据会话ID获取任务"""
        filters = {"session_id": session_id}
        if status:
            filters["status"] = status
        return await self.get_batch(filters=filters, order_by="created_at desc")

    async def get_tasks_by_status(
        self, session_id: str, status: TaskStatus
    ) -> List[Task]:
        """根据状态获取任务"""
        return await self.get_batch(
            filters={"session_id": session_id, "status": status},
            order_by="created_at desc",
        )

    async def get_tasks_by_assignee(self, session_id: str, assignee: str) -> List[Task]:
        """根据分配对象获取任务"""
        return await self.get_batch(
            filters={"session_id": session_id, "assignee": assignee},
            order_by="created_at desc",
        )

    async def get_child_tasks(self, parent_id: str) -> List[Task]:
        """获取子任务"""
        return await self.get_batch(
            filters={"parent_id": parent_id}, order_by="created_at desc"
        )

    async def get_root_tasks(self, session_id: Optional[str] = None) -> List[Task]:
        """获取根任务（没有父任务的任务）"""
        async with db_manager.get_session() as session:
            statement = select(Task).where(Task.parent_id.is_(None))

            if session_id:
                statement = statement.where(Task.session_id == session_id)

            statement = statement.order_by(Task.created_at)
            result = await session.exec(statement)
            return result.scalars().all()

    async def update_task(
        self,
        task_id: str,
        name: Optional[str] = None,
        description: Optional[str] = None,
        status: Optional[TaskStatus] = None,
        priority: Optional[TaskPriority] = None,
        assignee: Optional[str] = None,
        dependencies: Optional[List[str]] = None,
        details: Optional[str] = None,
        context_files: Optional[List[str]] = None,
        context_links: Optional[List[str]] = None,
        context_notes: Optional[str] = None,
        acceptance_criteria: Optional[List[str]] = None,
        report: Optional[str] = None,
    ) -> Optional[Task]:
        """更新任务"""
        update_data = {}
        if name is not None:
            update_data["name"] = name
        if description is not None:
            update_data["description"] = description
        if status is not None:
            update_data["status"] = status
        if priority is not None:
            update_data["priority"] = priority
        if assignee is not None:
            update_data["assignee"] = assignee
        if dependencies is not None:
            update_data["dependencies"] = dependencies
        if details is not None:
            update_data["details"] = details
        if acceptance_criteria is not None:
            update_data["acceptance_criteria"] = acceptance_criteria
        if context_files is not None:
            update_data["context_files"] = context_files
        if context_links is not None:
            update_data["context_links"] = context_links
        if context_notes is not None:
            update_data["context_notes"] = context_notes
        if report is not None:
            update_data["report"] = report

        if update_data:
            update_data["updated_at"] = datetime.now(timezone.utc)

        return await self.update(task_id, **update_data)

    async def search_tasks(
        self, query: str, session_id: Optional[str] = None
    ) -> List[Task]:
        """搜索任务（按名称和描述），使用 SQL LIKE 进行模糊匹配"""
        async with db_manager.get_session() as session:
            like_pattern = f"%{query}%"
            statement = (
                select(Task)
                .where(
                    or_(
                        Task.name.ilike(like_pattern),
                        Task.description.ilike(like_pattern),
                        Task.details.ilike(like_pattern),
                    )
                )
            )
            if session_id:
                statement = statement.where(Task.session_id == session_id)
            statement = statement.order_by(Task.created_at)

            result = await session.exec(statement)
            return list(result.scalars().all())

    async def add_comment(
        self, task_id: str, author: str, content: str
    ) -> Optional[TaskComment]:
        """为任务添加评论"""
        # 验证任务存在
        task = await self.get(task_id)
        if not task:
            return None

        comment_service = TaskCommentService()
        comment = await comment_service.create(
            task_id=task_id,
            author=author,
            content=content,
            created_at=datetime.now(timezone.utc),
        )

        # 更新任务的updated_at
        await self.update(task_id, updated_at=datetime.now(timezone.utc))

        return comment

    async def get_task_with_comments(self, task_id: str) -> Optional[Dict[str, Any]]:
        """获取任务及其所有评论"""
        task = await self.get(task_id)
        if not task:
            return None

        comment_service = TaskCommentService()
        comments = await comment_service.get_comments_by_task(task_id)
        return {"task": task, "comments": comments}


# 全局Service实例
task_service = TaskService()
task_comment_service = TaskCommentService()


def get_task_service() -> TaskService:
    """获取TaskService实例"""
    return task_service


def get_task_comment_service() -> TaskCommentService:
    """获取TaskCommentService实例"""
    return task_comment_service
