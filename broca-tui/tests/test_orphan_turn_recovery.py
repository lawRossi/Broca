"""TUI 断线重连后的孤儿 Turn 对账。

只测 store 层：fake socket 捕获注册好的 ``connect`` handler，``_api`` 用
``AsyncMock`` 注入后端 turn 列表，不访问网络/真实 ~/.broca 数据。
"""

import time
from collections.abc import Callable
from typing import Any
from unittest.mock import AsyncMock

import pytest

from broca_tui.stores.chat_store import ChatStore, TurnSummary


class _FakeSocket:
    """最小 SocketIOClient 替身：记录事件 handler 与订阅。"""

    def __init__(self) -> None:
        self.handlers: dict[str, list[Callable]] = {}
        self.subscriptions: list[str] = []

    def on(self, event_name: str) -> Callable:
        def decorator(func: Callable) -> Callable:
            self.handlers.setdefault(event_name, []).append(func)
            return func

        return decorator

    def on_message(self, func: Callable) -> Callable:
        self.handlers.setdefault("message", []).append(func)
        return func

    async def subscribe(self, session_id: str) -> None:
        self.subscriptions.append(session_id)


def _turn(turn_id: str, seq: int, *, active: bool = True, status: str = "active") -> TurnSummary:
    return TurnSummary(
        turn_id=turn_id,
        sequence_number=seq,
        agent_id="agent-1",
        agent_name="Agent 1",
        status=status,
        is_active=active,
        started_at=(time.time() - 5) * 1000,
    )


@pytest.fixture
def store() -> ChatStore:
    s = ChatStore(api=AsyncMock())
    # Python 3.14 baseline: _notify_change() 走 get_event_loop().call_later，
    # 在无事件循环的测试里会抛错。这里只 stub UI 通知，不改生产实现。
    s._notify_change = lambda force=False: None  # type: ignore[method-assign]
    s._test_errors: list[tuple[str, str]] = []
    s.on_error(lambda msg, severity="error": s._test_errors.append((msg, severity)))
    return s


def _install_fake_socket(store: ChatStore) -> _FakeSocket:
    fake = _FakeSocket()
    store._socket = fake  # type: ignore[assignment]
    store._register_socket_handlers()
    return fake


@pytest.mark.asyncio
async def test_connect_reconciles_orphan_turn(store):
    """connect 后：本地 active + 后端终态 → 卡片变「中断」，列表/分页不变。"""
    store.session_id = "s-orphan-tui"
    store.execution_id = "exec-orphan"
    orphan = _turn("turn-orphan", 1)
    store.turn_summaries = [orphan]
    store.active_turn_index = 0
    store.turn_history_skip = 6
    store.has_more_turns = True
    store.runner_info = {"status": "dead"}

    compensation_id = "msg_orphan_end_turn-orphan"
    store._api.get_session_turns = AsyncMock(
        return_value={
            "turns": [
                {
                    "turn_id": "turn-orphan",
                    "is_active": False,
                    "status": "error",
                    "ended_at": "2026-11-27T00:00:00+00:00",
                    "last_message_id": compensation_id,
                }
            ],
            "total": 1,
        }
    )
    fake = _install_fake_socket(store)

    await fake.handlers["connect"][0]()

    assert fake.subscriptions == ["s-orphan-tui"]
    store._api.get_session_turns.assert_awaited_once_with(
        "s-orphan-tui", skip=0, limit=5, execution_id="exec-orphan"
    )
    assert orphan.is_active is False
    assert orphan.status == "error"
    assert orphan.last_message_id == compensation_id
    # 对账只改本地卡片状态，不替换列表或动分页游标
    assert [t.turn_id for t in store.turn_summaries] == ["turn-orphan"]
    assert store.turn_history_skip == 6
    assert store.has_more_turns is True
    assert store._test_errors == []


@pytest.mark.asyncio
async def test_reconcile_keeps_live_and_history(store):
    """后端仍 active / 状态未知时不误杀；force_terminal 只补后端缺失的 turn。"""
    store.session_id = "s-live-tui"
    store.execution_id = "exec-live"
    history = _turn("turn-old", 1, active=False, status="completed")
    live = _turn("turn-live", 2)
    missing = _turn("turn-missing", 3)
    store.turn_summaries = [history, live, missing]
    store.active_turn_index = 1
    store.turn_history_skip = 9
    store.has_more_turns = True
    # 未知 runner 状态：connect 不能启用 force_terminal
    store.runner_info = {"status": "unknown"}

    live_row: dict[str, Any] = {
        "turn_id": "turn-live",
        "is_active": True,
        "status": "active",
        "ended_at": None,
    }
    store._api.get_session_turns = AsyncMock(
        return_value={"turns": [live_row], "total": 1}
    )
    fake = _install_fake_socket(store)

    await fake.handlers["connect"][0]()

    assert fake.subscriptions == ["s-live-tui"]
    store._api.get_session_turns.assert_awaited_once_with(
        "s-live-tui", skip=0, limit=5, execution_id="exec-live"
    )
    assert live.is_active is True and live.status == "active"
    assert missing.is_active is True and missing.status == "active"
    assert history.is_active is False and history.status == "completed"
    assert [t.turn_id for t in store.turn_summaries] == [
        "turn-old",
        "turn-live",
        "turn-missing",
    ]
    assert store.turn_history_skip == 9
    assert store.has_more_turns is True
    assert store._test_errors == []

    # 明确 dead/none 才会传 force_terminal=True：仅终结后端缺失的 turn
    await store.reconcile_active_turns(force_terminal=True)
    assert missing.is_active is False and missing.status == "error"
    assert live.is_active is True and live.status == "active"
    assert history.status == "completed"
    # 终态收敛后按时间线语义重排（进行中恒在最后，终态按结束时间）
    assert [t.turn_id for t in store.turn_summaries] == [
        "turn-old",
        "turn-missing",
        "turn-live",
    ]
    assert store.turn_history_skip == 9
    assert store.has_more_turns is True
    assert store._test_errors == []
