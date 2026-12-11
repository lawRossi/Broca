"""
TurnService 单元测试

测试新增的 3 个方法：
- get_turns_by_session
- get_turn_time_range
- count_turns_by_session

以及 BaseService.get_batch 增强的 IN 查询支持。
"""

import json
from datetime import datetime, timedelta

import pytest
import pytest_asyncio

from broca.session.models import MessageType
from broca.session.service import (
    get_message_service,
    get_session_service,
    get_turn_service,
)


@pytest_asyncio.fixture(scope="module")
async def services():
    """初始化所有服务实例"""
    return {
        "turn": get_turn_service(),
        "message": get_message_service(),
        "session": get_session_service(),
    }


@pytest_asyncio.fixture(scope="module")
async def test_session(services):
    """创建测试用的 Session"""
    svc = services["session"]
    session = await svc.create(
        session_id="test_concise_mode_session",
        title="Concise Mode Test Session",
    )
    yield session
    # 清理
    await svc.delete(session.session_id)


@pytest_asyncio.fixture(scope="module")
async def test_turns_and_messages(services, test_session):
    """创建测试用的 Turn 和 Message 数据"""
    turn_svc = services["turn"]
    msg_svc = services["message"]
    session_id = test_session.session_id

    now = datetime.utcnow()

    # 创建 3 个 turn
    turns = []
    for i in range(3):
        turn = await turn_svc.create(
            turn_id=f"test_turn_{i}",
            session_id=session_id,
            agent_id=f"agent_{i % 2}",
            turn_description=f"Test turn {i}",
            sequence_number=i + 1,
            created_at=now - timedelta(minutes=10 * (2 - i)),
        )
        turns.append(turn)

    # 为每个 turn 创建 TURN_START 和 TURN_END 消息
    # turn 0: 有 start + end（已完成）
    await msg_svc.create(
        message_id="msg_start_0",
        message_type=MessageType.TURN_START,
        turn_id="test_turn_0",
        session_id=session_id,
        timestamp=now - timedelta(minutes=20),
        role="system",
        data={"turn_id": "test_turn_0"},
    )
    await msg_svc.create(
        message_id="msg_end_0",
        message_type=MessageType.TURN_END,
        turn_id="test_turn_0",
        session_id=session_id,
        timestamp=now - timedelta(minutes=15),
        role="system",
        data={"turn_id": "test_turn_0"},
    )

    # turn 1: 只有 start（活跃中）
    await msg_svc.create(
        message_id="msg_start_1",
        message_type=MessageType.TURN_START,
        turn_id="test_turn_1",
        session_id=session_id,
        timestamp=now - timedelta(minutes=5),
        role="system",
        data={"turn_id": "test_turn_1"},
    )

    # turn 2: 有 start + end（已完成）
    await msg_svc.create(
        message_id="msg_start_2",
        message_type=MessageType.TURN_START,
        turn_id="test_turn_2",
        session_id=session_id,
        timestamp=now - timedelta(minutes=3),
        role="system",
        data={"turn_id": "test_turn_2"},
    )
    await msg_svc.create(
        message_id="msg_end_2",
        message_type=MessageType.TURN_END,
        turn_id="test_turn_2",
        session_id=session_id,
        timestamp=now - timedelta(minutes=1),
        role="system",
        data={"turn_id": "test_turn_2"},
    )

    yield turns

    # 清理消息
    for i in range(3):
        await msg_svc.delete(f"msg_start_{i}")
        await msg_svc.delete(f"msg_end_{i}")
    # 清理 turn
    for t in turns:
        await turn_svc.delete(t.turn_id)


class TestTurnService:
    """TurnService 新增方法测试"""

    @pytest.mark.asyncio
    async def test_count_turns_by_session(
        self, services, test_session, test_turns_and_messages
    ):
        """测试 count_turns_by_session 返回正确的 turn 总数"""
        turn_svc = services["turn"]
        session_id = test_session.session_id

        count = await turn_svc.count_turns_by_session(session_id)
        assert count == 3, f"Expected 3 turns, got {count}"

    @pytest.mark.asyncio
    async def test_count_turns_by_session_empty(self, services):
        """测试不存在的 session 返回 0"""
        turn_svc = services["turn"]
        count = await turn_svc.count_turns_by_session("nonexistent_session")
        assert count == 0, f"Expected 0, got {count}"

    @pytest.mark.asyncio
    async def test_get_turns_by_session_returns_all(
        self, services, test_session, test_turns_and_messages
    ):
        """测试 get_turns_by_session 返回该 session 的所有 turn"""
        turn_svc = services["turn"]
        session_id = test_session.session_id

        turns = await turn_svc.get_turns_by_session(session_id)
        assert len(turns) == 3, f"Expected 3 turns, got {len(turns)}"

    @pytest.mark.asyncio
    async def test_get_turns_by_session_ordering(
        self, services, test_session, test_turns_and_messages
    ):
        """测试 get_turns_by_session 默认按 sequence_number desc 排序"""
        turn_svc = services["turn"]
        session_id = test_session.session_id

        turns = await turn_svc.get_turns_by_session(
            session_id, order_by="sequence_number desc"
        )
        assert len(turns) == 3
        # 最新的在前：3, 2, 1
        assert turns[0].sequence_number == 3
        assert turns[1].sequence_number == 2
        assert turns[2].sequence_number == 1

    @pytest.mark.asyncio
    async def test_get_turns_by_session_pagination(
        self, services, test_session, test_turns_and_messages
    ):
        """测试 get_turns_by_session 支持 skip/limit 分页"""
        turn_svc = services["turn"]
        session_id = test_session.session_id

        # skip=0, limit=2 → 返回 2 条
        turns_page1 = await turn_svc.get_turns_by_session(session_id, skip=0, limit=2)
        assert len(turns_page1) == 2

        # skip=2, limit=2 → 返回 1 条
        turns_page2 = await turn_svc.get_turns_by_session(session_id, skip=2, limit=2)
        assert len(turns_page2) == 1

        # 两页不重复
        ids_page1 = {t.turn_id for t in turns_page1}
        ids_page2 = {t.turn_id for t in turns_page2}
        assert ids_page1.isdisjoint(ids_page2)

    @pytest.mark.asyncio
    async def test_get_turn_time_range_completed(
        self, services, test_turns_and_messages
    ):
        """测试已完成 turn 的起止时间正确返回"""
        turn_svc = services["turn"]

        start, end = await turn_svc.get_turn_time_range("test_turn_0")
        assert start is not None, "start_time should not be None for completed turn"
        assert end is not None, "end_time should not be None for completed turn"
        assert end > start, "end_time should be after start_time"
        # 持续时间应约为 5 分钟（300 秒）
        duration = (end - start).total_seconds()
        assert duration > 0, f"Duration should be positive, got {duration}"

    @pytest.mark.asyncio
    async def test_get_turn_time_range_active(self, services, test_turns_and_messages):
        """测试活跃 turn（无 TURN_END）返回 end=None"""
        turn_svc = services["turn"]

        start, end = await turn_svc.get_turn_time_range("test_turn_1")
        assert start is not None, "start_time should not be None for active turn"
        assert end is None, "end_time should be None for active turn (no TURN_END)"

    @pytest.mark.asyncio
    async def test_get_turn_time_range_nonexistent(self, services):
        """测试不存在的 turn 返回 (None, None)"""
        turn_svc = services["turn"]

        start, end = await turn_svc.get_turn_time_range("nonexistent_turn")
        assert start is None
        assert end is None


class TestGetBatchInQuery:
    """BaseService.get_batch IN 查询增强测试"""

    @pytest.mark.asyncio
    async def test_get_batch_in_query(
        self, services, test_session, test_turns_and_messages
    ):
        """测试 get_batch 支持 list 值进行 IN 查询"""
        msg_svc = services["message"]
        session_id = test_session.session_id

        # 查询 TURN_START 和 TURN_END 两种类型
        messages = await msg_svc.get_batch(
            filters={
                "session_id": session_id,
                "message_type": [MessageType.TURN_START, MessageType.TURN_END],
            },
            order_by="timestamp asc",
        )
        # 应该有 5 条：turn0(start+end), turn1(start), turn2(start+end)
        assert len(messages) == 5, f"Expected 5 messages, got {len(messages)}"

        # 验证返回的都是正确类型
        for m in messages:
            assert m.message_type in (
                MessageType.TURN_START,
                MessageType.TURN_END,
            ), f"Unexpected type: {m.message_type}"

    @pytest.mark.asyncio
    async def test_get_batch_in_query_empty_result(self, services):
        """测试 IN 查询无匹配时返回空列表"""
        msg_svc = services["message"]

        messages = await msg_svc.get_batch(
            filters={
                "session_id": "nonexistent_session",
                "message_type": [MessageType.TURN_START, MessageType.TURN_END],
            },
        )
        assert len(messages) == 0

    @pytest.mark.asyncio
    async def test_get_batch_equality_still_works(
        self, services, test_session, test_turns_and_messages
    ):
        """测试 get_batch 等值查询不受 IN 增强影响"""
        msg_svc = services["message"]

        # 只用 等值查询（不是 list）
        messages = await msg_svc.get_batch(
            filters={
                "turn_id": "test_turn_0",
                "message_type": MessageType.TURN_START,
            },
        )
        assert len(messages) == 1
        assert messages[0].message_id == "msg_start_0"


class TestSubAgentTurnPagination:
    """`role="sub-agent"`（explorer 等协作子 agent）的 turn 与主 agent 一样正常参与分页。

    背景：后端曾经把 `role="sub-agent"` 也排除在分页配额外（附加返回、不计数），
    理由是「前端默认隐藏 explorer，否则前端过滤后看到空列表」。前端去掉
    `HIDDEN_NAMES` 硬编码后这个前提不成立了：继续排除会让 `total` 少算（时间线里
    真正显示的 turn 比 `total` 多），并且每页都无上限地附加全部子 agent turn。

    现在的不变量：**只有框架内部角色（`SUBAGENT_ROLES`：记忆提取 / 技能进化）走
    「附加返回但不占配额」**，它们在前端也默认不勾选；用户可见的协作子 agent 与
    主 agent 同口径分页。
    """

    @pytest_asyncio.fixture
    async def mixed_session(self, services):
        """main(7 turns, seq1-7) + explorer(5 turns, seq8-12) + 内部记忆 agent(2 turns, seq13-14)。

        12 条「占配额」的 turn 确保 limit=5 时会截断；explorer 的 seq 最新，
        于是 desc 分页的第一页会整页都是 explorer —— 正是前端必须能继续翻页的场景。
        """
        from broca.session.service import get_agent_service, get_agent_config_service

        session_svc = services["session"]
        turn_svc = services["turn"]
        agent_svc = get_agent_service()
        config_svc = get_agent_config_service()

        session = await session_svc.create(
            session_id="test_subagent_pagination_session",
            title="Sub-agent pagination test",
        )
        session_id = session.session_id

        config = await config_svc.create(
            config_id="test_subagent_pagination_config",
            session_id=session_id,
            name="test_config",
            config_content='{"role": "agent"}',
        )

        main_agent = await agent_svc.create_agent(
            agent_id="test_subagent_pagination_main",
            config_id=config.config_id,
            session_id=session_id,
            name="main",
            role="agent",
        )
        explorer_agent = await agent_svc.create_agent(
            agent_id="test_subagent_pagination_explorer",
            config_id=config.config_id,
            session_id=session_id,
            name="explorer",
            role="sub-agent",
        )
        memory_agent = await agent_svc.create_agent(
            agent_id="test_subagent_pagination_memory",
            config_id=config.config_id,
            session_id=session_id,
            name="session-memory-agent",
            role="session_memory_manager",
        )

        now = datetime.utcnow()
        turn_ids: list[str] = []

        async def add_turns(prefix: str, agent_id: str, count: int, first_seq: int):
            for i in range(count):
                tid = f"test_subagent_pagination_{prefix}_{i}"
                turn_ids.append(tid)
                await turn_svc.create(
                    turn_id=tid,
                    session_id=session_id,
                    agent_id=agent_id,
                    turn_description=f"{prefix} turn {i}",
                    sequence_number=first_seq + i,
                    created_at=now - timedelta(minutes=30 - first_seq - i),
                )

        await add_turns("main", main_agent.agent_id, 7, 1)
        await add_turns("explorer", explorer_agent.agent_id, 5, 8)
        await add_turns("memory", memory_agent.agent_id, 2, 13)

        yield {
            "session_id": session_id,
            "main_agent_id": main_agent.agent_id,
            "explorer_agent_id": explorer_agent.agent_id,
            "memory_agent_id": memory_agent.agent_id,
            "main_turn_ids": [t for t in turn_ids if "_main_" in t],
            "explorer_turn_ids": [t for t in turn_ids if "_explorer_" in t],
            "memory_turn_ids": [t for t in turn_ids if "_memory_" in t],
            "config_id": config.config_id,
        }

        for tid in turn_ids:
            await turn_svc.delete(tid)
        for agent_id in (
            "test_subagent_pagination_main",
            "test_subagent_pagination_explorer",
            "test_subagent_pagination_memory",
        ):
            await agent_svc.delete(agent_id)
        await config_svc.delete("test_subagent_pagination_config")
        await session_svc.delete(session_id)

    @pytest.mark.asyncio
    async def test_subagent_turns_consume_quota(self, services, mixed_session):
        """limit 约束「主 agent + 协作子 agent」；内部 agent 的 turn 附加但不计数"""
        turn_svc = services["turn"]
        session_id = mixed_session["session_id"]

        page = await turn_svc.get_turn_page(
            session_id, order_by="sequence_number desc", limit=5
        )

        # 占配额的 turn 共 12 条（7 main + 5 explorer），total 必须等于这个数
        assert page.total == 12, f"Expected total=12 (main+explorer), got {page.total}"
        assert page.consumed == 5, f"Expected consumed=5, got {page.consumed}"
        # 游标 = skip + 消耗配额行数，而不是 skip + len(turns)
        assert page.next_skip == 5, f"Expected next_skip=5, got {page.next_skip}"
        # 5 条占配额的行 + 2 条附加的内部 agent turn
        assert len(page.turns) == 7, f"Expected 7 rows (5 quota + 2 attached), got {len(page.turns)}"
        attached = [t for t in page.turns if t.agent_id == mixed_session["memory_agent_id"]]
        assert len(attached) == 2, f"Expected 2 attached internal turns, got {len(attached)}"

    @pytest.mark.asyncio
    async def test_first_page_can_be_all_subagent_turns(self, services, mixed_session):
        """explorer 的 turn 最新 ⇒ 第一页整页都是它，但必须照常返回（前端要能渲染）"""
        turn_svc = services["turn"]
        session_id = mixed_session["session_id"]
        explorer_agent_id = mixed_session["explorer_agent_id"]

        page = await turn_svc.get_turn_page(
            session_id, order_by="sequence_number desc", limit=5
        )

        quota_rows = [t for t in page.turns if t.agent_id != mixed_session["memory_agent_id"]]
        assert len(quota_rows) == 5
        assert all(t.agent_id == explorer_agent_id for t in quota_rows), (
            "desc 分页的第一页应当是最新的 5 条 explorer turn"
        )

    @pytest.mark.asyncio
    async def test_paging_with_next_skip_covers_every_visible_turn(
        self, services, mixed_session
    ):
        """按 next_skip 连续翻页必须覆盖全部占配额 turn（main + explorer），不漏不重"""
        turn_svc = services["turn"]
        session_id = mixed_session["session_id"]
        memory_agent_id = mixed_session["memory_agent_id"]

        loaded: list[str] = []
        skip = 0
        for _ in range(30):  # 防御死循环
            page = await turn_svc.get_turn_page(
                session_id, order_by="sequence_number desc", skip=skip, limit=3
            )
            assert page.next_skip > skip, "游标必须前进，否则前端「加载更多」会卡死"
            loaded.extend(
                t.turn_id for t in page.turns if t.agent_id != memory_agent_id
            )
            skip = page.next_skip
            if skip >= page.total:
                break

        expected = sorted(mixed_session["main_turn_ids"] + mixed_session["explorer_turn_ids"])
        assert sorted(loaded) == expected, (
            f"按 next_skip 翻页漏了 turn：loaded={sorted(loaded)}, expected={expected}"
        )
        assert len(loaded) == len(set(loaded)), "翻页不应重复返回同一条 turn"

    @pytest.mark.asyncio
    async def test_internal_agents_attached_on_every_page(self, services, mixed_session):
        """内部 agent 的 turn 每页都附加返回（前端按 turn_id 去重），但不计入 total"""
        turn_svc = services["turn"]
        session_id = mixed_session["session_id"]
        memory_agent_id = mixed_session["memory_agent_id"]
        expected_memory = sorted(mixed_session["memory_turn_ids"])

        for skip in (0, 5, 10):
            page = await turn_svc.get_turn_page(
                session_id, order_by="sequence_number desc", skip=skip, limit=3
            )
            memory_in_page = sorted(
                t.turn_id for t in page.turns if t.agent_id == memory_agent_id
            )
            assert memory_in_page == expected_memory, (
                f"skip={skip} 时内部 agent turn 应整体附加：{memory_in_page}"
            )

    @pytest.mark.asyncio
    async def test_count_excludes_internal_agents(self, services, mixed_session):
        """count_turns_by_session 默认只数占配额的 turn（12），内部 agent 不计数"""
        turn_svc = services["turn"]
        session_id = mixed_session["session_id"]

        assert await turn_svc.count_turns_by_session(session_id) == 12
        assert (
            await turn_svc.count_turns_by_session(session_id, include_internal_agents=True)
            == 14
        )

    @pytest.mark.asyncio
    async def test_include_all_returns_everything(self, services, mixed_session):
        """include_internal_agents=True 时所有 turn 统一分页，无附加行"""
        turn_svc = services["turn"]
        session_id = mixed_session["session_id"]

        page = await turn_svc.get_turn_page(
            session_id, order_by="sequence_number desc", limit=14, include_internal_agents=True
        )
        assert len(page.turns) == 14, f"Expected 14 turns, got {len(page.turns)}"
        assert page.total == 14
        assert page.next_skip == 14

    @pytest.mark.asyncio
    async def test_get_turns_by_session_rows_match_page(self, services, mixed_session):
        """get_turns_by_session 与 get_turn_page 返回同一行集合（它只是不带游标的包装）"""
        turn_svc = services["turn"]
        session_id = mixed_session["session_id"]

        rows = await turn_svc.get_turns_by_session(session_id, limit=5)
        page = await turn_svc.get_turn_page(session_id, limit=5)

        assert [t.turn_id for t in rows] == [t.turn_id for t in page.turns]
        assert len(rows) == 7



class TestTurnStatsUserMessageAttribution:
    """`get_turn_stats` 必须区分真人用户消息与 Agent 触发的消息。

    前端 Turn card 依赖 `user_messages_from_agent` 逐项对齐的标记，把
    「真人输入」和「其他 Agent 的 request/delegate/编排 prompt」分开展示。
    """

    @pytest.mark.asyncio
    async def test_user_messages_keep_author_flags_aligned(self, services):
        session_svc = services["session"]
        turn_svc = services["turn"]
        msg_svc = services["message"]

        session = await session_svc.create(
            session_id="test_turn_stats_attr_session", title="Attribution"
        )
        turn = await turn_svc.create(
            turn_id="test_turn_attr",
            session_id=session.session_id,
            agent_id="agent_x",
            turn_description="Attribution turn",
            sequence_number=1,
        )
        try:
            await msg_svc.create(
                message_id="attr_user_1",
                message_type=MessageType.USER_MESSAGE,
                turn_id=turn.turn_id,
                session_id=session.session_id,
                role="user",
                data={"raw_input": "human hi", "from_agent": False},
            )
            await msg_svc.create(
                message_id="attr_user_2",
                message_type=MessageType.USER_MESSAGE,
                turn_id=turn.turn_id,
                session_id=session.session_id,
                role="user",
                data={
                    "raw_input": "[Request from scout]: ping",
                    "from_agent": True,
                },
            )
            # tool-injected 内部消息必须被跳过，且不能破坏两数组的对齐
            await msg_svc.create(
                message_id="attr_user_injected",
                message_type=MessageType.USER_MESSAGE,
                turn_id=turn.turn_id,
                session_id=session.session_id,
                role="user",
                data={"raw_input": "injected", "tool_injected": True},
            )

            stats = await turn_svc.get_turn_stats(turn.turn_id)

            assert stats["user_messages"] == ["human hi", "[Request from scout]: ping"]
            assert stats["user_messages_from_agent"] == [False, True]
        finally:
            for message_id in ("attr_user_1", "attr_user_2", "attr_user_injected"):
                await msg_svc.delete(message_id)
            await turn_svc.delete(turn.turn_id)
            await session_svc.delete(session.session_id)


class TestTurnPageSummaries:
    """整页批量摘要（get_turn_page_summaries）的解析等价性与常数查询次数回归测试。

    覆盖的解析边界（改动前 get_turn_stats 的既有语义）：
    - 多段 AGENT_RESPONSE 的替换/拼接规则
    - tool_injected 的 USER_MESSAGE 跳过（且不破坏 from_agent 对齐）
    - 带大 result 的 TOOL_CALL（只取 tool_name/arguments，不读大字段做解析）
    - TURN_END 的 changed_files 覆盖
    - raw_input 优先、todo_management 错误态跳过、用户附件累积
    """

    @pytest_asyncio.fixture
    async def rich_summary_data(self, services):
        """创建含上述边界的 turn/message 数据；yield 后完整清理。"""
        session_svc = services["session"]
        turn_svc = services["turn"]
        msg_svc = services["message"]

        session = await session_svc.create(
            session_id="test_turn_page_summaries_session",
            title="Batch summary edges",
        )
        now = datetime.utcnow()
        turn_ids = ["tps_rich", "tps_multi_agent", "tps_empty"]
        messages: list[tuple[str, dict]] = []

        # tps_rich: 覆盖 tool_injected / raw_input / from_agent / 大 TOOL_CALL /
        #          todo_management 成功+错误 / 多段 AGENT_RESPONSE / changed_files
        rich_specs = [
            (1, MessageType.USER_MESSAGE, {"content": json.dumps({"content": "Q1"}),
                                           "files": [{"name": "a.png"}]}),
            (2, MessageType.USER_MESSAGE, {"tool_injected": True, "content": "injected"}),
            (3, MessageType.USER_MESSAGE, {"raw_input": "RAW", "from_agent": True}),
            (4, MessageType.STEP_START, {}),
            (5, MessageType.STEP_START, {}),
            (6, MessageType.TOOL_CALL, {"tool_name": "read_file",
                                        "arguments": json.dumps({"path": "/a.py"}),
                                        "result": "X" * 5000}),
            (7, MessageType.TOOL_CALL, {"tool_name": "bash", "result": "Y" * 5000}),
            (8, MessageType.TOOL_CALL, {"tool_name": "bash"}),
            (9, MessageType.TOOL_CALL, {"tool_name": "todo_management",
                                        "arguments": json.dumps({"todos": [{"name": "T", "status": "done"}]})}),
            (10, MessageType.TOOL_CALL, {"tool_name": "todo_management", "status": "error",
                                         "arguments": json.dumps({"todos": [{"name": "BAD"}]})}),
            (11, MessageType.AGENT_RESPONSE, {"content": json.dumps({"content": "A1"})}),
            (12, MessageType.AGENT_RESPONSE, {"content": "A2-plain"}),
            (13, MessageType.TURN_END, {"changed_files": {"first_snapshot_hash": "h1",
                                                           "last_snapshot_hash": "h2"}}),
        ]
        for seq, mt, data in rich_specs:
            messages.append((f"tps_rich_{seq}", {
                "message_id": f"tps_rich_{seq}", "message_type": mt,
                "turn_id": "tps_rich", "session_id": session.session_id,
                "sequence_number": seq, "role": "user", "data": data,
            }))

        # tps_multi_agent: 三段 AGENT_RESPONSE 连续，验证替换规则（同 message_id 拼接，
        # 不同 message_id 重置）——这里三条 message_id 不同，最终应为最后一段
        multi_specs = [
            (1, MessageType.AGENT_RESPONSE, {"content": json.dumps({"content": "B1"})}),
            (2, MessageType.AGENT_RESPONSE, {"content": json.dumps({"content": "B2"})}),
            (3, MessageType.AGENT_RESPONSE, {"content": json.dumps({"content": "B3"})}),
        ]
        for seq, mt, data in multi_specs:
            messages.append((f"tps_multi_{seq}", {
                "message_id": f"tps_multi_{seq}", "message_type": mt,
                "turn_id": "tps_multi_agent", "session_id": session.session_id,
                "sequence_number": seq, "role": "assistant", "data": data,
            }))

        for i, tid in enumerate(turn_ids):
            await turn_svc.create(
                turn_id=tid, session_id=session.session_id, agent_id="tps_agent",
                turn_description=f"batch {i}", sequence_number=i + 1, created_at=now,
            )
        for mid, kwargs in messages:
            await msg_svc.create(**kwargs)

        yield {
            "session": session,
            "turn_ids": turn_ids,
        }

        for mid, _ in messages:
            await msg_svc.delete(mid)
        for tid in turn_ids:
            await turn_svc.delete(tid)
        await session_svc.delete(session.session_id)

    @pytest.mark.asyncio
    async def test_batch_stats_equal_single_turn_stats_and_edge_values(
        self, services, rich_summary_data
    ):
        """批量摘要每个 stats 字段与单 turn 入口一致，且边界值正确。"""
        turn_svc = services["turn"]
        ids = rich_summary_data["turn_ids"]

        bundles = await turn_svc.get_turn_page_summaries(ids + ["tps_missing"])
        assert set(bundles) == set(ids + ["tps_missing"])

        # 每个 turn：批量结果与逐个调用 get_turn_stats 完全一致
        for tid in ids + ["tps_missing"]:
            single = await turn_svc.get_turn_stats(tid)
            assert bundles[tid].stats == single, f"stats mismatch for {tid}"

        # 空 turn / 不存在 turn：全默认 stats，且无内部键泄漏
        for tid in ("tps_empty", "tps_missing"):
            assert bundles[tid].stats["is_reverted"] is True
            assert bundles[tid].stats["total_steps"] == 0
            assert bundles[tid].stats["tool_call_stats"] == []
            assert bundles[tid].end_time is None
            assert "_last_agent_msg_id" not in bundles[tid].stats

        rich = bundles["tps_rich"].stats
        # tool_injected 跳过；raw_input 优先；from_agent 与文本按条数对齐
        assert rich["user_messages"] == ["Q1", "RAW"]
        assert rich["user_messages_from_agent"] == [False, True]
        assert rich["user_files"] == [{"name": "a.png"}]
        # 聚合：STEP_START 计数、tool_call_stats 按 count 降序、错误态 todo 跳过
        assert rich["total_steps"] == 2
        assert rich["tool_call_stats"] == [
            {"tool_name": "bash", "count": 2},
            {"tool_name": "todo_management", "count": 2},
            {"tool_name": "read_file", "count": 1},
        ]
        assert rich["current_file_path"] == "/a.py"
        assert rich["current_todo_list"] == [{"name": "T", "status": "done"}]
        # 多段 AGENT_RESPONSE：不同 message_id → 重置为最后一段
        assert rich["final_response"] == "A2-plain"
        # TURN_END changed_files 覆盖
        assert rich["changed_files"] == {"first_snapshot_hash": "h1", "last_snapshot_hash": "h2"}
        assert rich["last_message_id"] == "tps_rich_13"
        assert "_last_agent_msg_id" not in rich

        multi = bundles["tps_multi_agent"].stats
        assert multi["final_response"] == "B3"

    @pytest.mark.asyncio
    async def test_sql_count_constant_for_5_and_20_turns(self, services, rich_summary_data):
        """整页 SQL 次数与 turn 数无关（≤6），且空列表不发 SQL。"""
        turn_svc = services["turn"]
        from broca.session.database import db_manager
        from sqlalchemy import event

        engine = db_manager.get_engine()

        # 额外造 20 个空 turn（复用 rich fixture 的 session）
        session_id = rich_summary_data["session"].session_id
        twenty_ids = [f"tps_20_{i}" for i in range(20)]
        for i, tid in enumerate(twenty_ids):
            await turn_svc.create(
                turn_id=tid, session_id=session_id, agent_id="tps_agent",
                turn_description=f"count {i}", sequence_number=100 + i,
                created_at=datetime.utcnow(),
            )
        try:
            statements: list[str] = []

            def before_cursor_execute(conn, cursor, statement, params, context, executemany):
                statements.append(statement)

            event.listen(engine.sync_engine, "before_cursor_execute", before_cursor_execute)
            try:
                await turn_svc.get_turn_page_summaries(twenty_ids[:5])
                count_5 = len(statements)
                statements.clear()

                await turn_svc.get_turn_page_summaries(twenty_ids)
                count_20 = len(statements)
                statements.clear()

                empty = await turn_svc.get_turn_page_summaries([])
                count_empty = len(statements)
            finally:
                event.remove(engine.sync_engine, "before_cursor_execute", before_cursor_execute)

            assert count_5 == count_20, (
                f"SQL count grew with turn count: 5 turns={count_5}, 20 turns={count_20}"
            )
            assert count_20 <= 6, f"Expected ≤6 SQL for a whole page, got {count_20}"
            assert empty == {}
            assert count_empty == 0, f"Empty input should issue no SQL, got {count_empty}"
        finally:
            for tid in twenty_ids:
                await turn_svc.delete(tid)


def test_current_file_path_comes_from_first_tool_call_only():
    """历史摘要的 current_file_path 必须属于「当前调用」（本轮第一条 TOOL_CALL）。

    回归：一轮内 write_file 之后又有 read_file/write_file 时，旧逻辑取最后一条带
    path 的文件调用，导致简洁模式 TurnCard 显示的 write_file 路径属于别的调用。
    """
    from types import SimpleNamespace

    from broca.session.service import _apply_content_messages, _empty_turn_stats

    def tool_call(message_id: str, tool_name: str, path: str):
        return SimpleNamespace(
            message_id=message_id,
            message_type=MessageType.TOOL_CALL,
            data={
                "tool_name": tool_name,
                "arguments": json.dumps({"path": path}),
            },
        )

    stats = _empty_turn_stats()
    _apply_content_messages(
        stats,
        [
            tool_call("m1", "write_file", "/repo/a.py"),
            tool_call("m2", "read_file", "/repo/b.py"),
            tool_call("m3", "write_file", "/repo/c.py"),
        ],
    )
    assert stats["current_file_path"] == "/repo/a.py"

    stats = _empty_turn_stats()
    _apply_content_messages(
        stats,
        [
            tool_call("m1", "bash", "/repo/not-a-file-tool"),
            tool_call("m2", "write_file", "/repo/a.py"),
        ],
    )
    assert stats["current_file_path"] is None
