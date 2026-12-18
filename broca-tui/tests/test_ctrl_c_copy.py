"""Ctrl+C 行为回归：有选中文本时复制，无选区时才退出。

背景（历史 bug）：App 级 ``Binding("ctrl+c", "quit_app", priority=True)`` 的
priority 绑定会遮蔽 Textual ``Screen`` 自带的 ``ctrl+c → screen.copy_text``，
导致 TurnCard 里选中文字后按 Ctrl+C 只会触发退出，**永远复制不了**。
修复后 ``action_quit_app`` 先看有没有选区：有就复制（不退出），没有才走退出。
"""

from __future__ import annotations

import pytest

from broca_tui.app import BrocaTUIApp
from broca_tui.screens.chat import ChatScreen

pytestmark = pytest.mark.asyncio


async def _wait_screen(pilot, screen_type, attempts: int = 60):
    for _ in range(attempts):
        screen = pilot.app.screen
        if isinstance(screen, screen_type) and len(screen.children) > 0:
            return screen
        await pilot.pause(0.05)
    raise AssertionError(f"等待超时：当前 screen 是 {type(pilot.app.screen).__name__}")


class TestCtrlCCopyOrQuit:
    async def test_ctrl_c_copies_selection_without_quitting(
        self, offline_backend, monkeypatch
    ):
        """有选区时：Ctrl+C 复制选中文本、清选区，且不触发退出。"""
        # 不碰开发机真实剪贴板（否则会跑 pbcopy/clip 覆盖掉用户的剪贴板内容）
        monkeypatch.setattr("broca_tui.core.clipboard._native_copy", lambda text: False)

        app = BrocaTUIApp()
        quit_calls: list[bool] = []

        async def _fake_quit():
            quit_calls.append(True)

        async with app.run_test(size=(140, 45)) as pilot:
            screen = await _wait_screen(pilot, ChatScreen)
            monkeypatch.setattr(app, "_quit", _fake_quit)

            # 造一个选区（选中当前屏所有可选文本）
            screen.text_select_all()
            await pilot.pause()
            selection = screen.get_selected_text()
            assert selection, "前置条件失败：text_select_all 没有产生选区"

            app.action_quit_app()
            await pilot.pause()

            # 复制成功 → 剪贴板拿到选中文本；选区被清掉；没有退出
            assert app.clipboard == selection
            assert screen.get_selected_text() is None
            assert not quit_calls, "有选区时按 Ctrl+C 不应触发退出"

    async def test_ctrl_c_without_selection_quits(self, offline_backend, monkeypatch):
        """无选区时：Ctrl+C 走退出流程。"""
        app = BrocaTUIApp()
        quit_calls: list[bool] = []

        async def _fake_quit():
            quit_calls.append(True)

        async with app.run_test(size=(140, 45)) as pilot:
            screen = await _wait_screen(pilot, ChatScreen)
            monkeypatch.setattr(app, "_quit", _fake_quit)

            screen.clear_selection()
            await pilot.pause()
            assert screen.get_selected_text() is None

            app.action_quit_app()
            # _quit 是 asyncio.create_task 调度，pump 一下让它跑起来
            await pilot.pause(0.05)

            assert quit_calls == [True], "无选区时按 Ctrl+C 必须退出"
