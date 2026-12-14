"""回归：补全列表弹出后必须自动高亮（选中）第一项。

历史 bug（用户视角：*「补全列表弹出后有时不会自动高亮第一个」*）：

``_show_autocomplete`` 用 ``ListView.clear()`` + 重新 ``append`` 重建列表，而
``clear()`` 回收旧项是**异步**的（``app._prune`` → ``call_next``）。回收完成前旧项
仍留在 ``ListView._nodes`` 里、并排在刚 append 的新项**之前**，于是：``index = 0`` 被
``watch_index`` 解析成「一个马上要销毁的旧项」，高亮打在旧项上；旧项一被回收，新列表
就一个高亮都没有了。第一次弹出（旧项为空）反而是正常的 —— 所以现象是「有时不亮」。

更彻底的坑：``index`` 从 0 改成 0 时 reactive watcher 压根不触发，光靠
``list_view.index = 0`` 无法给新项补高亮，必须在新建的首项上显式打高亮。

本文件按「连续多次弹出」来复现：第一次之后的每一次都可能踩到上面的时序。
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from textual.app import ComposeResult
from textual.widgets import ListView

from broca_tui.widgets.input.chat_input import ChatInput
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio
CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")


class ChatInputApp(ThemedApp):
    """只挂一个 ChatInput 的宿主 App。"""

    CSS_PATH = CSS_PATH

    def compose(self) -> ComposeResult:
        yield ChatInput(id="test-chat-input")


async def _type(pilot, text_area, text: str) -> None:
    """改输入框内容并等异步补全（# 路径走 worker）落定。"""
    text_area.text = text
    await pilot.pause()
    await asyncio.sleep(0.05)
    await pilot.pause()


def _list_view(ci: ChatInput) -> ListView:
    return ci.query_one("#autocomplete-list", ListView)


def _assert_first_item_highlighted(ci: ChatInput, context: str) -> None:
    """列表已弹出、index 为 0、且**只有**第一项带高亮。"""
    lv = _list_view(ci)
    items = list(lv.children)
    assert lv.display is True, f"{context}: 补全列表应该显示"
    assert items, f"{context}: 补全列表为空"
    assert lv.index == 0, f"{context}: 应选中第一项，实际 index={lv.index}"
    highlighted = [item for item in items if item.highlighted]
    assert highlighted == [items[0]], (
        f"{context}: 应只有第一项高亮，实际 "
        f"{[item.highlighted for item in items]}"
    )


async def test_mention_list_keeps_first_item_highlighted_on_reopen(offline_backend):
    """@mention 列表连续重开：每次都要自动高亮第一项。"""
    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        ci = app.query_one("#test-chat-input", ChatInput)
        ci.set_agents(
            [
                {"name": "agent1", "agent_id": "ag-1"},
                {"name": "agent2", "agent_id": "ag-2"},
            ]
        )
        text_area = ci.query_one("#chat-input-field")

        for index, text in enumerate(["@a", "@ag", "@a", "@agent"]):
            await _type(pilot, text_area, text)
            assert ci._autocomplete_type == "mention"
            _assert_first_item_highlighted(ci, f"第 {index + 1} 次输入 {text!r}")


async def test_command_list_keeps_first_item_highlighted_on_reopen(offline_backend):
    """/ 命令列表连续重开：每次都要自动高亮第一项。"""
    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        ci = app.query_one("#test-chat-input", ChatInput)
        # 等 on_mount 里的 load_commands worker 落定，避免中途换掉命令表
        await ci.load_commands()
        await pilot.pause()
        text_area = ci.query_one("#chat-input-field")

        for index, text in enumerate(["/", "/h", "/", "/c"]):
            await _type(pilot, text_area, text)
            assert ci._autocomplete_type == "command"
            _assert_first_item_highlighted(ci, f"第 {index + 1} 次输入 {text!r}")


async def test_path_list_keeps_first_item_highlighted_on_reopen():
    """# 路径列表（异步 worker 弹出）连续重开：每次都要自动高亮第一项。"""
    completions = [
        {"name": "src", "path": "src", "is_dir": True},
        {"name": "docs", "path": "docs", "is_dir": True},
        {"name": "README.md", "path": "README.md", "is_dir": False},
    ]
    with patch(
        "broca_tui.api.session.SessionAPI.complete_files",
        new=AsyncMock(return_value=completions),
    ):
        app = ChatInputApp()
        async with app.run_test(size=(120, 40)) as pilot:
            ci = app.query_one("#test-chat-input", ChatInput)
            ci.set_workspace("/tmp/ws")
            text_area = ci.query_one("#chat-input-field")

            for index, text in enumerate(["#", "#s", "#", "#d"]):
                await _type(pilot, text_area, text)
                assert ci._autocomplete_type == "path"
                _assert_first_item_highlighted(ci, f"第 {index + 1} 次输入 {text!r}")


async def test_enter_completes_highlighted_first_item(offline_backend):
    """高亮的第一项与「回车补全」选中的项必须一致（index 未偏离）。"""
    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        ci = app.query_one("#test-chat-input", ChatInput)
        ci.set_agents(
            [
                {"name": "agent1", "agent_id": "ag-1"},
                {"name": "agent2", "agent_id": "ag-2"},
            ]
        )
        text_area = ci.query_one("#chat-input-field")

        # 先重开一次，把「旧项异步回收」的时序带进来
        await _type(pilot, text_area, "@a")
        await _type(pilot, text_area, "@ag")
        _assert_first_item_highlighted(ci, "第二次输入 @ag")

        first_name = ci._filtered_items[0]["name"]
        await pilot.press("enter")
        await asyncio.sleep(0.05)
        await pilot.pause()

        assert text_area.text == f"@{first_name} "
        assert _list_view(ci).display is False
