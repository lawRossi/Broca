"""明细模式逐消息撤销层级（计划 G2 / F3 / F4）回归。

与 Web 的分工对照（`MessageItem.vue:137-140` / `:213-215` / `chat.ts:312-323`）：

* 可撤销的消息类型：``user_message`` / ``tool_call`` / ``agent_response``；
* 层级：``user_message`` → 整轮（``level="turn"``），其余 → 撤销到该步（``level="step"``）；
* 可用性：``connected && sessionId && runnerAlive && !isOrchestration``，
  **不可用时入口不出现**（不是禁用态）；
* 撤销后列表回到该点，且 ``#chat-input`` 仍可发送。

重构前 TUI 只有 TurnCard 的轮次撤销（`screens/chat_actions.py` 里唯一一处
`send_undo`，恒 ``level="turn"``），明细模式根本不存在 —— 这些用例守的是新增能力。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from textual.containers import Vertical
from textual.widgets import Button

from broca_tui.screens.chat import ChatScreen
from broca_tui.stores.chat_store import ChatStore
from broca_tui.widgets.dialogs.undo_confirm_dialog import UndoConfirmDialog
from broca_tui.widgets.input.chat_input import ChatInput
from broca_tui.widgets.message.message_card import (
    CAN_UNDO_MESSAGE_TYPES,
    MessageCard,
    message_undo_confirm_text,
    message_undo_level,
)
from broca_tui.widgets.message.message_list import MessageList
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio
CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------


class _ChatScreenHostApp(ThemedApp):
    CSS_PATH = CSS_PATH

    def __init__(self, session_id: str = "sess-alpha", category: str = "normal", **kw):
        super().__init__(**kw)
        self._session_id = session_id
        self._category = category

    def on_mount(self) -> None:
        self.push_screen(
            ChatScreen(session_id=self._session_id, category=self._category)
        )


async def _settle(pilot, predicate=None, attempts: int = 60) -> bool:
    for _ in range(attempts):
        if predicate is not None and predicate():
            await pilot.pause()
            return True
        await pilot.pause(0.05)
    return predicate() if predicate is not None else True


def _undone_calls(store: ChatStore) -> list[tuple[str, str, str | None]]:
    """记录 send_undo 的调用（替换真实 socket 发送）。"""
    calls: list[tuple[str, str, str | None]] = []

    async def fake_send_undo(
        target_message_id: str,
        target_agent_id: str | None = None,
        level: str = "step",
    ) -> None:
        calls.append((target_message_id, level, target_agent_id))

    store.send_undo = fake_send_undo  # type: ignore[method-assign]
    return calls


async def _enter_detail_with_undo_available(pilot, screen) -> MessageList:
    """进入明细模式并让四个前置条件全部满足。"""
    store = screen._chat_store
    store.connected = True
    store.runner_alive = True
    screen._on_chat_change()  # 推一次可用性给 MessageList

    ml = screen.query_one("#message-list", MessageList)
    if ml.display_mode != "detail":
        screen.action_toggle_display_mode()
    await _settle(
        pilot,
        lambda: len(ml.query_one("#turn-area").children) == 4
        and all(
            isinstance(child, MessageCard)
            for child in ml.query_one("#turn-area").children
        ),
    )
    return ml


def _card_for(ml: MessageList, message_id: str) -> MessageCard:
    for child in ml.query_one("#turn-area").children:
        if isinstance(child, MessageCard) and child.message.get("message_id") == message_id:
            return child
    raise AssertionError(f"找不到 {message_id} 的卡片")


# ---------------------------------------------------------------------------
# 1. 层级判定（纯函数）
# ---------------------------------------------------------------------------


def test_undo_level_map_matches_web():
    """``user_message`` → 整轮；``tool_call``/``agent_response`` → 该步；其余 None。"""
    assert message_undo_level({"message_type": "user_message"}) == "turn"
    assert message_undo_level({"message_type": "tool_call"}) == "step"
    assert message_undo_level({"message_type": "agent_response"}) == "step"
    for other in ("turn_start", "step_start", "error", "agent_notify", "command_result"):
        assert message_undo_level({"message_type": other}) is None
    assert set(CAN_UNDO_MESSAGE_TYPES) == {"user_message", "tool_call", "agent_response"}


def test_confirm_text_differs_between_levels():
    """两层级的确认文案必须不同（Web：「撤销此操作（整轮）」/「撤销到这一步」）。"""
    turn_text = message_undo_confirm_text("turn")
    step_text = message_undo_confirm_text("step")
    assert turn_text != step_text
    assert "整轮" in turn_text
    assert "这一步" in step_text


def test_undo_confirm_dialog_keeps_turn_card_wording():
    """TurnCard 的轮次撤销保留「第 N 轮」既有措辞（不因新层级改掉旧文案）。"""
    turn_card = UndoConfirmDialog(turn_id="t1", sequence_number=3)
    assert "第3轮" in turn_card.confirm_text()

    message_level = UndoConfirmDialog(level="turn", message_id="msg-1")
    assert message_level.confirm_text() == message_undo_confirm_text("turn")

    step_level = UndoConfirmDialog(level="step", message_id="msg-3")
    assert step_level.confirm_text() == message_undo_confirm_text("step")


# ---------------------------------------------------------------------------
# 2. 简洁模式的轮次撤销仍然在（不能因为加了明细就把旧的删掉）
# ---------------------------------------------------------------------------


async def test_concise_mode_turn_undo_still_works(offline_backend):
    """简洁模式的 TurnCard 撤销按钮照旧 → ``level="turn"``。"""
    app = _ChatScreenHostApp()
    async with app.run_test(size=(140, 40)) as pilot:
        screen = app.screen
        ml = screen.query_one("#message-list", MessageList)
        await _settle(pilot, lambda: len(ml.query_one("#turn-area").children) == 2)

        calls = _undone_calls(screen._chat_store)

        # 直接驱动 screen 层回调（等价于弹窗点了「确定」）
        await screen._handle_turn_undo("turn-1")
        await _settle(pilot, lambda: bool(calls))
        assert calls, "轮次撤销必须仍然可用"
        message_id, level, _receiver = calls[0]
        assert level == "turn"
        assert message_id == "msg-1", "轮次撤销目标是该轮最后一条消息"


# ---------------------------------------------------------------------------
# 3. 明细模式：user_message → 整轮；tool_call / agent_response → 该步
# ---------------------------------------------------------------------------


async def test_detail_user_message_undoes_whole_turn(offline_backend):
    """明细模式点 ``user_message`` 的撤销 → ``level="turn"`` + 目标 message_id。"""
    app = _ChatScreenHostApp()
    async with app.run_test(size=(140, 40)) as pilot:
        screen = app.screen
        ml = await _enter_detail_with_undo_available(pilot, screen)

        calls = _undone_calls(screen._chat_store)
        card = _card_for(ml, "msg-1")
        assert card.query_one("#btn-message-undo", Button).display is True

        await screen._handle_message_undo("msg-1", message_undo_level(card.message))
        await _settle(pilot, lambda: bool(calls))

        assert calls == [("msg-1", "turn", "agent-main")]


async def test_detail_tool_call_and_agent_response_undo_single_step(offline_backend):
    """明细模式 ``tool_call`` / ``agent_response`` → ``level="step"``。"""
    app = _ChatScreenHostApp()
    async with app.run_test(size=(140, 40)) as pilot:
        screen = app.screen
        ml = await _enter_detail_with_undo_available(pilot, screen)

        calls = _undone_calls(screen._chat_store)
        for message_id in ("msg-3", "msg-2"):
            card = _card_for(ml, message_id)
            level = message_undo_level(card.message)
            assert level == "step"
            await screen._handle_message_undo(message_id, level)

        await _settle(pilot, lambda: len(calls) == 2)
        assert [(mid, lvl) for mid, lvl, _ in calls] == [
            ("msg-3", "step"),
            ("msg-2", "step"),
        ]


async def test_non_undoable_message_has_no_entry(offline_backend):
    """注入类消息等不可撤销类型的卡片上不出现撤销入口。"""
    app = _ChatScreenHostApp()
    async with app.run_test(size=(140, 40)) as pilot:
        screen = app.screen
        ml = await _enter_detail_with_undo_available(pilot, screen)

        injected = _card_for(ml, "msg-4")
        assert message_undo_level(injected.message) is None
        assert injected.query_one("#btn-message-undo", Button).display is False


# ---------------------------------------------------------------------------
# 4. 四个前置条件：任一不满足 → 入口不出现
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("connected", "runner_alive", "category"),
    [
        (False, True, "normal"),  # socket 未连
        (True, False, "normal"),  # runner 不在
        (True, True, "agent-orchestration"),  # 编排会话由 Crew 页负责
    ],
    ids=["disconnected", "runner-down", "orchestration"],
)
async def test_undo_entry_hidden_when_any_precondition_fails(
    offline_backend, connected, runner_alive, category
):
    """``connected && session_id && runner_alive && !orchestration`` 任一不满足就不出现。"""
    app = _ChatScreenHostApp(category=category)
    async with app.run_test(size=(140, 40)) as pilot:
        screen = app.screen
        store = screen._chat_store
        ml = screen.query_one("#message-list", MessageList)
        # 先等连接 + turn 历史就绪（否则 store.session_id 还是 None，明细不会取数）
        await _settle(pilot, lambda: len(store.turn_summaries) == 2)

        store.connected = connected
        store.runner_alive = runner_alive
        screen._on_chat_change()

        screen.action_toggle_display_mode()
        await _settle(
            pilot,
            lambda: len(ml.query_one("#turn-area").children) == 4,
        )

        for child in ml.query_one("#turn-area").children:
            assert isinstance(child, MessageCard)
            assert child.query_one("#btn-message-undo", Button).display is False, (
                f"{child.message['message_id']} 不该出现撤销入口"
            )


async def test_undo_entry_appears_only_when_all_preconditions_hold(offline_backend):
    """四个条件全满足时，三条可撤销消息都出现入口；随后断开连接入口立刻消失。"""
    app = _ChatScreenHostApp()
    async with app.run_test(size=(140, 40)) as pilot:
        screen = app.screen
        ml = await _enter_detail_with_undo_available(pilot, screen)

        visible = {
            child.message["message_id"]: child.query_one("#btn-message-undo", Button).display
            for child in ml.query_one("#turn-area").children
            if isinstance(child, MessageCard)
        }
        assert visible == {
            "msg-1": True,
            "msg-2": True,
            "msg-3": True,
            "msg-4": False,  # 注入消息不可撤销
        }

        # 连接断开 → 入口消失（不是灰掉）
        screen._chat_store.connected = False
        screen._on_chat_change()
        await _settle(pilot)
        assert all(
            child.query_one("#btn-message-undo", Button).display is False
            for child in ml.query_one("#turn-area").children
            if isinstance(child, MessageCard)
        )


# ---------------------------------------------------------------------------
# 5. 撤销后：列表回到该点、仍可继续对话
# ---------------------------------------------------------------------------


async def test_undo_truncates_list_to_that_point_and_input_still_works(offline_backend):
    """撤销成功后列表截断到该点（后端会重推历史），``#chat-input`` 仍可发送。"""
    app = _ChatScreenHostApp()
    async with app.run_test(size=(140, 40)) as pilot:
        screen = app.screen
        ml = await _enter_detail_with_undo_available(pilot, screen)
        store = screen._chat_store
        _undone_calls(store)

        # 撤销到 msg-3 这一步：后端把 msg-3 之后的消息标记 reverted
        await screen._handle_message_undo("msg-3", "step")
        await _settle(pilot)

        offline_backend.messages = [
            m for m in offline_backend.messages if m["message_id"] != "msg-4"
        ]
        await store.load_messages()
        await _settle(pilot, lambda: len(ml.query_one("#turn-area").children) == 3)

        area = ml.query_one("#turn-area", Vertical)
        assert [
            child.message["message_id"]
            for child in area.children
            if isinstance(child, MessageCard)
        ] == ["msg-1", "msg-2", "msg-3"], "列表必须截断到撤销点"

        # 仍可继续对话：输入框没被禁用、能发出消息
        chat_input = screen.query_one("#chat-input", ChatInput)
        assert chat_input.disabled is False

        sent: list[str] = []

        async def fake_send_user_message(**kwargs) -> None:
            sent.append(str(kwargs.get("content", "")))

        store.send_user_message = fake_send_user_message  # type: ignore[method-assign]
        await screen._send_message("撤销之后的新消息")
        await _settle(pilot, lambda: bool(sent))
        assert sent == ["撤销之后的新消息"]


async def test_detail_running_turn_message_hides_undo(offline_backend):
    """明细模式：运行中轮次的消息不显示撤销入口；轮次终态后恢复显示。

    回归：明细模式的逐条撤销此前只按连接上下文判断可用性，运行中轮次的消息也暴露
    撤销入口；而简洁模式（TurnCard）本就只在终态（completed/error）暴露撤销。
    """
    app = _ChatScreenHostApp()
    async with app.run_test(size=(140, 40)) as pilot:
        screen = app.screen
        ml = await _enter_detail_with_undo_available(pilot, screen)
        store = screen._chat_store

        def undo_display() -> dict[str, bool]:
            return {
                child.message["message_id"]: child.query_one(
                    "#btn-message-undo", Button
                ).display
                for child in ml.query_one("#turn-area").children
                if isinstance(child, MessageCard)
            }

        # 两轮都终态：turn-1 的 msg-1/msg-2 与 turn-2 的 msg-3 都显示（msg-4 注入不可撤销）
        assert undo_display() == {
            "msg-1": True,
            "msg-2": True,
            "msg-3": True,
            "msg-4": False,
        }

        # turn-2 变为运行中 → 它的消息（msg-3/msg-4）不得显示撤销，turn-1 保持不变
        running = next(t for t in store.turn_summaries if t.turn_id == "turn-2")
        running.is_active = True
        running.status = "active"
        screen._on_chat_change()
        await _settle(pilot, lambda: undo_display()["msg-3"] is False)
        assert undo_display() == {
            "msg-1": True,
            "msg-2": True,
            "msg-3": False,
            "msg-4": False,
        }

        # turn-2 终结 → msg-3 的撤销入口恢复
        running.is_active = False
        running.status = "completed"
        screen._on_chat_change()
        await _settle(pilot, lambda: undo_display()["msg-3"] is True)
        assert undo_display() == {
            "msg-1": True,
            "msg-2": True,
            "msg-3": True,
            "msg-4": False,
        }


async def test_click_undo_button_opens_confirm_and_sends_step_undo(offline_backend):
    """端到端：点卡片上的「撤销」→ 二次确认弹窗 → 确定 → 发出 ``level="step"``。

    走真实事件链（``UndoRequested`` → MessageList handler → 弹窗 → 回调），
    而不是直接调 screen 的方法 —— 否则事件命名空间写错也测不出来。
    """
    app = _ChatScreenHostApp()
    async with app.run_test(size=(140, 40)) as pilot:
        screen = app.screen
        ml = await _enter_detail_with_undo_available(pilot, screen)
        calls = _undone_calls(screen._chat_store)

        card = _card_for(ml, "msg-3")
        button = card.query_one("#btn-message-undo", Button)
        assert button.display is True and button.region.width > 0

        await pilot.click(card.query_one("#btn-message-undo", Button))
        await _settle(pilot, lambda: isinstance(app.screen, UndoConfirmDialog))
        dialog = app.screen
        assert isinstance(dialog, UndoConfirmDialog)
        assert "这一步" in _dialog_text(dialog), "单步撤销文案必须区分于整轮"

        await pilot.click("#btn-confirm-undo")
        await _settle(pilot, lambda: bool(calls))
        assert calls == [("msg-3", "step", "agent-main")]
        await _settle(pilot, lambda: not isinstance(app.screen, UndoConfirmDialog))


async def test_click_undo_on_user_message_confirms_whole_turn(offline_backend):
    """端到端：``user_message`` 的撤销弹窗文案是「整轮」，发出 ``level="turn"``。"""
    app = _ChatScreenHostApp()
    async with app.run_test(size=(140, 40)) as pilot:
        screen = app.screen
        ml = await _enter_detail_with_undo_available(pilot, screen)
        calls = _undone_calls(screen._chat_store)

        await pilot.click(_card_for(ml, "msg-1").query_one("#btn-message-undo", Button))
        await _settle(pilot, lambda: isinstance(app.screen, UndoConfirmDialog))
        assert "整轮" in _dialog_text(app.screen)

        await pilot.click("#btn-confirm-undo")
        await _settle(pilot, lambda: bool(calls))
        assert calls == [("msg-1", "turn", "agent-main")]


def _dialog_text(dialog: UndoConfirmDialog) -> str:
    """弹窗正文里的纯文本（Label.render() 返回 rich Content）。"""
    from textual.widgets import Label

    rendered = dialog.query_one(".dialog-label", Label).render()
    plain = getattr(rendered, "plain", None)
    return plain if isinstance(plain, str) else str(rendered)
