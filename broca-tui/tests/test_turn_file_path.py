"""简洁模式 TurnCard「当前调用」归属回归（TUI store 层）。

不访问网络/真实 ~/.broca 数据：_api 用 AsyncMock，UI 通知 stub 掉。

口径与 Web ``turnsSlice.updateTurnSummaryOnMessage`` 逐条一致：

* 一轮的「当前调用」以**该 step 内首个** tool_call 为代表（工具名 + 代表调用 id）；
* 同 id 的 preview→actual→result 只算一次统计，正式消息可以补上 ``arguments.path``；
* 其他并行/连续调用**不得**覆盖代表调用，也不得写自己的路径；
* 只有 ``step_end`` 清空「当前调用」——下一 step 的首个调用重新成为代表。
"""

from typing import Any
from unittest.mock import AsyncMock

import pytest

from broca_tui.stores.chat_store import ChatStore, TurnSummary


@pytest.fixture
def store() -> ChatStore:
    s = ChatStore(api=AsyncMock())
    s._notify_change = lambda force=False: None  # type: ignore[method-assign]
    return s


def _turn() -> TurnSummary:
    return TurnSummary(
        turn_id="t-1",
        sequence_number=1,
        agent_id="a-1",
        agent_name="Agent",
    )


def _call(tool_call_id: str, tool_name: str, path: str | None = None) -> dict[str, Any]:
    data: dict[str, Any] = {"tool_call_id": tool_call_id, "tool_name": tool_name}
    if path is not None:
        data["arguments"] = f'{{"path": "{path}"}}'
    return data


def test_representative_call_owns_the_path_within_a_step(store: ChatStore) -> None:
    store.turn_summaries = [_turn()]

    # preview 消息（无 arguments）先到：工具名 + 代表调用 id 定下来，路径还是空的
    store.update_turn_on_tool_call("t-1", _call("tc-a", "write_file"))
    turn = store.turn_summaries[0]
    assert turn.current_tool == "write_file"
    assert turn.current_tool_call_id == "tc-a"
    assert turn.current_file_path is None

    # 同一 id 的正式消息补上本次路径
    store.update_turn_on_tool_call("t-1", _call("tc-a", "write_file", "/repo/a.py"))
    assert turn.current_file_path == "/repo/a.py"

    # 同一 step 的下一个调用不得夺走「当前调用」，也不得把自己的路径挂上去
    store.update_turn_on_tool_call("t-1", _call("tc-b", "write_file", "/repo/b.py"))
    assert turn.current_tool == "write_file"
    assert turn.current_tool_call_id == "tc-a"
    assert turn.current_file_path == "/repo/a.py", "路径只属于代表调用"


def test_step_end_clears_current_call_so_next_step_does_not_inherit_path(
    store: ChatStore,
) -> None:
    store.turn_summaries = [_turn()]
    store.update_turn_on_tool_call("t-1", _call("tc-a", "write_file", "/repo/a.py"))
    assert store.turn_summaries[0].current_file_path == "/repo/a.py"

    # 上一步结束：「当前调用」（工具名 / 代表调用 id / 路径）必须一起清掉
    store.update_turn_on_step_event("step_end", "t-1", {"step_id": "step-1"})
    turn = store.turn_summaries[0]
    assert turn.current_tool is None
    assert turn.current_tool_call_id is None
    assert turn.current_file_path is None

    # 下一 step 的首个调用重新成为代表，路径只显示它自己的
    store.update_turn_on_tool_call("t-1", _call("tc-c", "read_file", "/repo/c.py"))
    assert turn.current_tool == "read_file"
    assert turn.current_tool_call_id == "tc-c"
    assert turn.current_file_path == "/repo/c.py"
