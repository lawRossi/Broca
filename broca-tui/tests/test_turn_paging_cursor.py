"""TUI 简洁模式「加载更多」的分页游标与去重。

页大小与 Web 同源（``TURN_PAGE_SIZE = 5``），这里的 mock 也按 5 条一页构造。


回归（session_14b7783a31cb490b「有些 main-agent 的 turn 在前端看不到」的同源问题）：
后端默认把内部子 agent（session-memory / explorer / sub-agent）的 turn **附加**在
每页结果里但不占 `limit` 配额，于是：

- `len(turns) != limit` → 游标不能用行数推进（否则每页漏掉一批主 agent 的 turn）；
- 附加行会在每一页重复出现 → 不去重就会把同一张卡片重复堆叠。

只测 store 层：`_api` 用 AsyncMock 注入后端分页结果，不访问网络/真实 ~/.broca。
"""

from unittest.mock import AsyncMock

import pytest

from broca_tui.stores.chat_store import ChatStore


def _raw_turn(turn_id: str, seq: int, agent_id: str = "main-agent") -> dict:
    return {
        "turn_id": turn_id,
        "sequence_number": seq,
        "agent_id": agent_id,
        "agent_name": agent_id,
        "is_reverted": False,
        "ended_at": "2026-01-01T00:00:10Z",
        "status": "completed",
        "started_at": "2026-01-01T00:00:00Z",
    }


def _page(skip: int, total_main: int, limit: int, sub_turns: list[dict]) -> dict:
    """模拟后端：main turn 按 seq desc 分页，sub turn 每页整体附加（不占配额）。"""
    desc = list(range(total_main, 0, -1))[skip : skip + limit]
    main_rows = [_raw_turn(f"t-{seq}", seq) for seq in desc]
    return {
        "total": total_main,
        "skip": skip,
        "limit": limit,
        "next_skip": skip + len(main_rows),  # 只按消耗配额的行推进
        "turns": main_rows + sub_turns,
    }


def _store(pages: dict[int, dict]) -> ChatStore:
    api = AsyncMock()

    async def _get_session_turns(session_id, skip=0, limit=5, execution_id=None):
        return pages[skip]

    api.get_session_turns = _get_session_turns
    store = ChatStore(api=api)
    store._notify_change = lambda force=False: None  # type: ignore[method-assign]
    store.session_id = "s-paging"
    return store


@pytest.mark.asyncio
async def test_load_more_uses_next_skip_and_dedupes_subagent_turns():
    total_main = 7
    sub_turns = [_raw_turn("sub-1", 100, "session-memory-agent")]
    pages = {
        0: _page(0, total_main, 5, sub_turns),
        5: _page(5, total_main, 5, sub_turns),
    }
    store = _store(pages)

    await store.load_turn_history(is_load_more=False)
    # 时间线顺序：这些 turn 的 ended_at 相同 → 按轮次号升序兜底（core/turn_order.py）
    assert [t.turn_id for t in store.turn_summaries] == [
        "t-3",
        "t-4",
        "t-5",
        "t-6",
        "t-7",
        "sub-1",
    ]
    assert store.turn_history_skip == 5, "游标只能按 main turn 前进，不能加附加行的数量"
    assert store.has_more_turns is True

    await store.load_turn_history(is_load_more=True)

    # 7 个 main turn 全部出现，附加的 sub turn 不重复
    assert [t.turn_id for t in store.turn_summaries] == [
        "t-1",
        "t-2",
        "t-3",
        "t-4",
        "t-5",
        "t-6",
        "t-7",
        "sub-1",
    ]
    assert store.turn_history_skip == 7
    assert store.has_more_turns is False


@pytest.mark.asyncio
async def test_load_more_falls_back_to_limit_when_backend_lacks_next_skip():
    """旧后端没有 next_skip 时退回 skip + limit（offset 只作用在占配额的行上）。"""
    total_main = 7
    sub_turns = [_raw_turn("sub-1", 100, "session-memory-agent")]
    pages = {
        0: _page(0, total_main, 5, sub_turns),
        5: _page(5, total_main, 5, sub_turns),
    }
    for page in pages.values():
        page.pop("next_skip")
    store = _store(pages)

    await store.load_turn_history(is_load_more=False)
    await store.load_turn_history(is_load_more=True)

    assert store.turn_history_skip == 10  # skip + limit
    assert [t.turn_id for t in store.turn_summaries] == [
        "t-1",
        "t-2",
        "t-3",
        "t-4",
        "t-5",
        "t-6",
        "t-7",
        "sub-1",
    ]
