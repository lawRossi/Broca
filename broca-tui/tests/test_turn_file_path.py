"""简洁模式 TurnCard 当前调用路径归属回归（TUI store 层）。

不访问网络/真实 ~/.broca 数据：_api 用 AsyncMock，UI 通知 stub 掉。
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


def test_new_call_preview_does_not_inherit_previous_file_path(store: ChatStore) -> None:
    store.turn_summaries = [_turn()]

    store.update_turn_on_tool_call("t-1", _call("tc-a", "write_file", "/repo/a.py"))
    turn = store.turn_summaries[0]
    assert turn.current_tool == "write_file"
    assert turn.current_file_path == "/repo/a.py"

    # 新调用的 preview 没有 arguments：路径必须跟着清空，不能挂到新调用上。
    store.update_turn_on_tool_call("t-1", _call("tc-b", "write_file"))
    assert turn.current_tool_call_id == "tc-b"
    assert turn.current_file_path is None

    # 同一 id 的正式消息才补上本次路径。
    store.update_turn_on_tool_call("t-1", _call("tc-b", "write_file", "/repo/b.py"))
    assert turn.current_file_path == "/repo/b.py"

    # 其他文件工具（不同 id）成为当前调用时，只显示它自己的路径。
    store.update_turn_on_tool_call("t-1", _call("tc-c", "read_file", "/repo/c.py"))
    assert turn.current_tool == "read_file"
    assert turn.current_file_path == "/repo/c.py"
