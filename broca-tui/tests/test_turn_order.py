"""轮次时间线排序（`core/turn_order.py`）回归。

规则真源是 **Web** `packages/features/src/stores/turnsSlice.ts:130-185`
（`isTurnInProgress` / `turnEndTime` / `compareTurnOrder`），对外语义写在
`docs/clients.md:28-35`。TUI 重构前 ``grep -rn "compareTurnOrder"`` = 0 命中，
即「TUI 侧根本没有这套排序」——所以这些用例是**新增能力**的守门，不是既有行为的快照。
"""

from __future__ import annotations

import pytest

from broca_tui.core.models import TurnSummary
from broca_tui.core.turn_order import (
    compare_turn_order,
    is_turn_in_progress,
    parse_iso_timestamp,
    sort_turns,
    turn_end_time,
)


def _turn(
    turn_id: str,
    seq: int,
    *,
    started_at: float = 0.0,
    duration: float = 0.0,
    ended_at: float = 0.0,
    status: str = "completed",
    is_active: bool = False,
    created_at: str = "",
) -> TurnSummary:
    return TurnSummary(
        turn_id=turn_id,
        sequence_number=seq,
        agent_id="agent-main",
        agent_name="Broca",
        status=status,
        is_active=is_active,
        started_at=started_at,
        ended_at=ended_at,
        total_duration=duration,
        created_at=created_at,
    )


# ---------------------------------------------------------------------------
# 1. 终态按「结束时间」而不是创建顺序
# ---------------------------------------------------------------------------


def test_terminal_turns_are_ordered_by_end_time_not_sequence():
    """先创建但后结束的那一轮排在后面（序号只做 tie-break）。

    这正是重构前 TUI 会画错的地方：当时直接用到达/序号顺序。
    """
    # turn-1 起身早（10:00:00）、耗时 200s → 10:03:20 结束
    # turn-2 起身晚（10:01:00）、耗时 10s  → 10:01:10 结束
    slow = _turn("turn-1", 1, started_at=1_000_000, duration=200)
    fast = _turn("turn-2", 2, started_at=1_060_000, duration=10)

    assert compare_turn_order(slow, fast) > 0
    assert [t.turn_id for t in sort_turns([slow, fast])] == ["turn-2", "turn-1"]
    # 入参不被就地修改
    original = [slow, fast]
    sort_turns(original)
    assert original == [slow, fast]


def test_ended_at_wins_over_start_plus_duration():
    """``ended_at`` 最权威（与 Web 取值优先级一致：endedAt > started+duration > createdAt）。"""
    turn = _turn("t", 1, started_at=1_000_000, duration=999, ended_at=1_000_500)
    assert turn_end_time(turn) == 1_000_500


def test_falls_back_to_created_at_when_no_timing_fields():
    """既没有 started_at/duration 也没有 ended_at 时，用 createdAt 保证排序确定。"""
    turn = _turn("t", 1, created_at="2026-01-01T00:00:10Z")
    expected = parse_iso_timestamp("2026-01-01T00:00:10Z")
    assert expected is not None
    assert turn_end_time(turn) == expected


def test_parse_iso_timestamp_handles_naive_and_z_suffix():
    """``Z`` 结尾与无时区两种写法都必须解析（历史 bug：``...ZZ`` → Invalid Date）。"""
    with_z = parse_iso_timestamp("2026-01-01T00:00:00Z")
    naive = parse_iso_timestamp("2026-01-01T00:00:00")
    assert with_z is not None and naive is not None
    assert with_z == naive
    assert parse_iso_timestamp("not-a-date") is None
    assert parse_iso_timestamp(None) is None


# ---------------------------------------------------------------------------
# 2. 进行中的卡片恒在最后
# ---------------------------------------------------------------------------


def test_in_progress_turn_always_sits_last():
    """进行中的卡片是「当前工作锚点」，即使它创建最早也排在最后。"""
    active = _turn("t-active", 1, started_at=1, status="thinking", is_active=True)
    done = _turn("t-done", 2, started_at=2_000_000, duration=1)

    assert [t.turn_id for t in sort_turns([active, done])] == ["t-done", "t-active"]
    assert [t.turn_id for t in sort_turns([done, active])] == ["t-done", "t-active"]


def test_multiple_in_progress_ordered_by_start_then_sequence():
    """多个进行中（多 Agent 并发）：先开始在上，序号兜底。"""
    same_start_late_seq = _turn("b", 5, started_at=100, status="active", is_active=True)
    same_start_early_seq = _turn("a", 3, started_at=100, status="active", is_active=True)
    earliest = _turn("c", 9, started_at=50, status="active", is_active=True)

    assert [t.turn_id for t in sort_turns([same_start_late_seq, same_start_early_seq, earliest])] == [
        "c",
        "a",
        "b",
    ]


def test_is_turn_in_progress_matches_web_semantics():
    """Web：``isActive || (status !== 'completed' && status !== 'error')``。"""
    assert is_turn_in_progress(_turn("t", 1, status="active", is_active=True))
    assert is_turn_in_progress(_turn("t", 1, status="calling_tool", is_active=False))
    assert is_turn_in_progress(_turn("t", 1, status="aborted", is_active=False))
    assert not is_turn_in_progress(_turn("t", 1, status="completed", is_active=False))
    assert not is_turn_in_progress(_turn("t", 1, status="error", is_active=False))


def test_sequence_number_breaks_ties():
    """结束时间完全相同 → 序号兜底，排序必须确定（不随输入顺序抖动）。"""
    first = _turn("t1", 1, started_at=1_000, duration=1)
    second = _turn("t2", 2, started_at=1_000, duration=1)

    assert [t.turn_id for t in sort_turns([second, first])] == ["t1", "t2"]
    assert [t.turn_id for t in sort_turns([first, second])] == ["t1", "t2"]


# ---------------------------------------------------------------------------
# 3. 状态迁移：完成后从「进行中位」回到「终态位」
# ---------------------------------------------------------------------------


def test_completed_turn_moves_from_active_slot_to_terminal_slot():
    """进行中→完成后按结束时间重新落位（不是永远钉在末尾）。"""
    running = _turn("t-run", 1, started_at=100, status="active", is_active=True)
    finished = _turn("t-done", 2, started_at=4_000, duration=1, ended_at=5_000)

    # 进行中恒在最后
    assert [t.turn_id for t in sort_turns([running, finished])] == ["t-done", "t-run"]

    # 完成后它结束得比 t-done 早 → 排到前面
    running.status = "completed"
    running.is_active = False
    running.ended_at = 1_000
    assert [t.turn_id for t in sort_turns([running, finished])] == ["t-run", "t-done"]


@pytest.mark.parametrize(
    ("turns", "expected"),
    [
        # 双进行中：先开始的在前，序号兜底
        (
            [
                _turn("b", 2, started_at=200, status="active", is_active=True),
                _turn("a", 1, started_at=100, status="active", is_active=True),
            ],
            ["a", "b"],
        ),
        # 终态按结束时间（创建顺序相反）
        (
            [
                _turn("slow", 1, started_at=1_000, duration=300),
                _turn("fast", 2, started_at=2_000, duration=10),
            ],
            ["fast", "slow"],
        ),
        # 结束时间相同 → 轮次号兜底
        (
            [
                _turn("t2", 2, started_at=500, duration=1),
                _turn("t1", 1, started_at=500, duration=1),
            ],
            ["t1", "t2"],
        ),
        # 进行中压到最末（即使它创建最早）
        (
            [
                _turn("run", 1, started_at=1, status="thinking", is_active=True),
                _turn("done", 2, started_at=9_000, duration=1),
            ],
            ["done", "run"],
        ),
    ],
)
def test_sort_turns_matrix(turns, expected):
    """参数化矩阵：四种典型组合的顺序都必须稳定且符合对外语义。"""
    assert [t.turn_id for t in sort_turns(list(turns))] == expected
