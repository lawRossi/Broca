"""双模式渲染（计划 G2 / F2 / F5 / F7）回归。

覆盖四件事：

1. **两套数据源**：简洁模式走 ``/turns``，明细模式走 ``/messages``；切到明细必须
   真的补拉一次消息列表，且**不是空列表**（重构前 ``get_session_messages`` 零调用点，
   明细模式根本没数据）。
2. **``preserveLive``**：流式期间来回切换，已流出来的字不能丢、也不能变成两份
   （Web 对应 ``turnsSlice.ts`` 的 preserveLive 语义）。
3. **注入类消息只在明细里出现**：``data.tool_injected`` 的 user_message 不得成为
   简洁模式轮次的「用户消息」（``docs/clients.md:25``），明细模式照常显示。
4. **偏好落盘**：切换后 ``~/.broca/configs/tui.json`` 的 ``display_mode`` 必须更新，
   下次启动读到的是上次的模式。
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from broca.session.models import Message
from textual.containers import ScrollableContainer, Vertical
from textual.pilot import OutOfBounds
from textual.widgets import Button

from broca_tui.config import get_preferences, get_preferences_path
from broca_tui.screens.chat import ChatScreen
from broca_tui.stores.chat_store import ChatStore, TurnSummary
from broca_tui.widgets.message.message_card import (
    MessageCard,
    message_card_body,
    message_card_reasoning,
    message_card_title,
)
from broca_tui.widgets.message.message_list import MessageList
from broca_tui.widgets.message.turn_card import TurnCard
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio
CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------


def _message(
    msg_type: str,
    *,
    message_id: str,
    data: dict,
    turn_id: str = "turn-1",
    sender_id: str = "agent-main",
) -> Message:
    return Message(
        message_type=msg_type,
        message_id=message_id,
        turn_id=turn_id,
        sender_id=sender_id,
        data=data,
    )


def _store_with_session(session_id: str = "sess-alpha") -> ChatStore:
    store = ChatStore()
    store.session_id = session_id
    return store


def _button_text(button) -> str:
    """Button 的可见文本（``render()`` 返回 rich Content，不能直接比字符串）。"""
    rendered = button.render()
    label = getattr(rendered, "plain", None)
    return label if isinstance(label, str) else str(rendered)


def _static_text(widget) -> str:
    """取 Static/Markdown 的纯文本（``render()`` 可能返回 rich Content 或 Markdown）。"""
    rendered = widget.render()
    plain = getattr(rendered, "plain", None)
    if isinstance(plain, str):
        return plain
    return str(rendered)


def _static_text_all(area: Vertical) -> str:
    """把 ``#turn-area`` 下所有叶子文本拼起来（用于「某段文字是否可见」断言）。"""
    chunks: list[str] = []
    for node in area.query("*"):
        for method in ("render",):
            if hasattr(node, method) and node.is_mounted:
                try:
                    chunks.append(_static_text(node))
                except Exception:
                    continue
    return "\n".join(chunks)


def _visible_text_all(widget: Vertical) -> str:
    """把 ``widget`` 下**当前可见**（``display`` 不为 False）的叶子文本拼起来。

    ``_static_text_all`` 会把折叠起来的分区也算进去（节点仍然 mounted），
    断言「折叠/展开」这类行为必须用这一份。
    """
    chunks: list[str] = []

    def walk(node) -> None:
        if not getattr(node, "display", True):
            return
        for child in getattr(node, "children", []):
            walk(child)
        if node is widget or not node.is_mounted:
            return
        if not node.children:
            try:
                chunks.append(_static_text(node))
            except Exception:
                pass

    walk(widget)
    return "\n".join(chunks)


def _card_for(area: Vertical, message_id: str) -> MessageCard:
    """按 ``message_id`` 找明细卡片（顺序不稳定时也能定位）。"""
    for child in area.children:
        if isinstance(child, MessageCard) and child.message.get("message_id") == message_id:
            return child
    raise AssertionError(f"找不到消息卡片 {message_id}")


def _area_texts(area: Vertical) -> list[str]:
    """按 DOM 顺序取每个子节点的可读文本（用于「切换前后逐条一致」断言）。"""
    texts: list[str] = []
    for child in area.children:
        if isinstance(child, MessageCard):
            texts.append(
                f"{message_card_title(child.message, {})}|{message_card_body(child.message)}"
            )
        elif isinstance(child, TurnCard):
            texts.append(f"turn:{child._turn.turn_id}")
    return texts


class _ChatScreenHostApp(ThemedApp):
    CSS_PATH = CSS_PATH

    def __init__(self, session_id: str = "sess-alpha", **kwargs) -> None:
        super().__init__(**kwargs)
        self._session_id = session_id

    def on_mount(self) -> None:
        self.push_screen(ChatScreen(session_id=self._session_id))


async def _click(pilot, button: Button) -> None:
    """点按钮；按钮不在视口内时改用 ``press()``（等价于用户点中它）。

    明细模式 4 张卡远高于 20 行视口：列表贴底后，上方卡片的按钮会滚出可见区域，
    ``pilot.click`` 直接抛 ``OutOfBounds``。而「什么时候贴底」受帧速影响
    （同一用例单独跑绿、跟在其他测试文件后面跑红，就是这么来的）。
    这里要断言的是「点开分区」的行为，不是「按钮恰好可见」，所以退回 ``press()``。
    """
    try:
        await pilot.click(button)
    except OutOfBounds:
        button.press()


async def _settle(pilot, predicate=None, attempts: int = 60) -> bool:
    """泵事件循环，直到 predicate 为真（或耗尽尝试次数）。"""
    for _ in range(attempts):
        if predicate is not None and predicate():
            await pilot.pause()
            return True
        await pilot.pause(0.05)
    return predicate() if predicate is not None else True


# ---------------------------------------------------------------------------
# 1. 两套数据源
# ---------------------------------------------------------------------------


async def test_detail_mode_fetches_message_list(offline_backend):
    """切到明细必须请求 ``/messages`` 并拿到**非空**的历史（不是空列表）。"""
    store = _store_with_session()

    assert store.messages == [], "初始不该凭空有消息"
    assert store.messages_loaded is False

    await store.load_messages()

    assert offline_backend.called("/session/sess-alpha/messages")
    assert store.messages_loaded is True
    assert [m["message_id"] for m in store.messages] == [
        "msg-1",
        "msg-2",
        "msg-3",
        "msg-4",
    ], "历史消息必须完整出现在明细数据源里"
    # 历史行不能带 live 标记（否则会被当成「还没落库」无限保留）
    assert all(m["live"] is False for m in store.messages)


async def test_concise_turns_and_detail_messages_come_from_different_sources(
    offline_backend,
):
    """简洁模式的 turns 与明细模式的 messages 各自独立取数。"""
    store = _store_with_session()

    await store.load_turn_history()
    await store.load_messages()

    assert offline_backend.called("/session/sess-alpha/turns")
    assert offline_backend.called("/session/sess-alpha/messages")
    assert len(store.turn_summaries) == 2
    assert len(store.messages) == 4


# ---------------------------------------------------------------------------
# 2. preserveLive：流式切换保真
# ---------------------------------------------------------------------------


async def test_switching_during_streaming_preserves_live_content(offline_backend):
    """流式期间来回切两次：内容逐字保留、不丢不重（``preserveLive``）。

    分两段取证：store 层（合并语义 / 幂等）+ UI 层（真实点两次切换后 DOM 文本一致）。
    """
    store = _store_with_session()

    # 两段增量（同一 message_id，对齐 Web/TUI 的 delta 拼接语义）
    store._process_incoming_message(
        _message(
            "agent_response",
            message_id="live-1",
            turn_id="turn-live",
            data={"content": json.dumps({"content": "正在读取"})},
        )
    )
    store._process_incoming_message(
        _message(
            "agent_response",
            message_id="live-1",
            turn_id="turn-live",
            data={"content": json.dumps({"content": " README……"})},
        )
    )

    live = [m for m in store.messages if m["message_id"] == "live-1"]
    assert len(live) == 1, "同一 message_id 的增量必须合成一条"
    assert message_card_body(live[0]) == "正在读取 README……"

    # 第 1 次切到明细：历史 4 条 + 本地实时 1 条
    await store.load_messages()
    first_pass = [(m["message_id"], message_card_body(m)) for m in store.messages]
    assert len(first_pass) == 5
    assert ("live-1", "正在读取 README……") in first_pass

    # 第 2 次切（再合并一次）：幂等，不产生第二份
    await store.load_messages()
    second_pass = [(m["message_id"], message_card_body(m)) for m in store.messages]
    assert second_pass == first_pass, "重复切换不得丢字或复制"


async def test_persisted_message_is_not_duplicated_by_live_copy(offline_backend):
    """同一条消息既在历史里、也在本地实时里 → 只留一条。"""
    store = _store_with_session()

    # msg-2 是后端样本里的 agent_response，先当作实时消息收到
    store._process_incoming_message(
        _message(
            "agent_response",
            message_id="msg-2",
            data={"content": '{"content": "**你好**，我是 Broca。"}'},
        )
    )
    await store.load_messages()

    matching = [m for m in store.messages if m["message_id"] == "msg-2"]
    assert len(matching) == 1
    assert message_card_body(matching[0]) == "**你好**，我是 Broca。"


# ---------------------------------------------------------------------------
# 3. 注入类消息：简洁模式过滤，明细模式显示
# ---------------------------------------------------------------------------


async def test_tool_injected_message_never_becomes_turn_user_message(
    offline_backend,
):
    """``data.tool_injected`` 的 user_message 不是用户输入（F7）。

    对照：普通 user_message 会写进 ``turn.user_message``；注入类不会。
    """
    store = _store_with_session()
    turn = TurnSummary(
        turn_id="turn-1",
        sequence_number=1,
        agent_id="agent-main",
        agent_name="Broca",
        status="active",
    )
    store.turn_summaries = [turn]

    store._process_incoming_message(
        _message(
            "user_message",
            message_id="injected-1",
            data={"tool_injected": True, "content": "[image] mock.png"},
        )
    )
    assert turn.user_message is None, "注入消息不得被当成轮次的用户消息"

    # 对照：真正的用户消息照常写入
    store._process_incoming_message(
        _message(
            "user_message",
            message_id="user-1",
            data={"content": "帮我看看这张图"},
        )
    )
    assert turn.user_message == "帮我看看这张图"

    # 明细模式仍然要显示注入消息（只是简洁模式过滤）
    await store.load_messages()
    injected = [m for m in store.messages if m["message_id"] == "injected-1"]
    assert len(injected) == 1
    assert "工具注入" in message_card_title(injected[0])


async def test_concise_mode_skips_tool_injected(offline_backend):
    """简洁模式下注入类消息**不单独成卡**、也不污染轮次；明细模式才显示。"""
    app = _ChatScreenHostApp()
    async with app.run_test(size=(140, 30)) as pilot:
        screen = app.screen
        store = screen._chat_store
        ml = screen.query_one("#message-list", MessageList)
        area = ml.query_one("#turn-area", Vertical)
        await _settle(pilot, lambda: len(area.children) == 2)

        before = len(area.children)

        # 注入一条 tool_injected 的 user_message（read_image 之类的多模态消息）
        store._process_incoming_message(
            _message(
                "user_message",
                message_id="injected-live",
                data={"tool_injected": True, "content": "[image] mock.png"},
            )
        )
        await _settle(pilot)

        assert len(area.children) == before, "简洁模式不得为注入消息新开卡片"
        assert all(isinstance(child, TurnCard) for child in area.children)
        assert "mock.png" not in _static_text_all(area), "注入内容不得出现在简洁模式"
        assert all(t.user_message != "[image] mock.png" for t in store.turn_summaries)


# ---------------------------------------------------------------------------
# 4. 界面：模式切换 + 偏好落盘 + 两套卡片互不残留
# ---------------------------------------------------------------------------


async def test_header_button_switches_mode_and_persists_preference(offline_backend):
    """点 header 中格按钮 → 渲染切换 + 写盘 + 按钮文案跟着变。"""
    app = _ChatScreenHostApp()
    async with app.run_test(size=(140, 40)) as pilot:
        screen = app.screen
        ml = screen.query_one("#message-list", MessageList)
        await _settle(pilot, lambda: len(ml.query_one("#turn-area").children) == 2)

        assert ml.display_mode == "concise"
        assert get_preferences().display_mode == "concise"
        assert "简洁" in _button_text(screen.query_one("#btn-display-mode")), (
            "按钮应显示当前模式"
        )

        await pilot.click("#btn-display-mode")
        await _settle(pilot, lambda: ml.display_mode == "detail")

        assert screen._chat_store.display_mode == "detail"
        assert get_preferences().display_mode == "detail", "切换必须落盘"
        assert "明细" in _button_text(screen.query_one("#btn-display-mode"))
        assert offline_backend.called("/session/sess-alpha/messages")


async def test_detail_mode_renders_messages_with_tool_and_reasoning(offline_backend):
    """简洁 = TurnCard；明细 = 逐条 MessageCard，且摊开工具参数/结果与思考内容。

    屏幕刻意用 20 行（内容高于视口），这样「切换后贴底」才是有效断言
    —— 用高屏跑时 ``max_scroll_y == 0``，贴底断言会恒真。
    """
    app = _ChatScreenHostApp()
    async with app.run_test(size=(120, 20)) as pilot:
        screen = app.screen
        ml = screen.query_one("#message-list", MessageList)
        area = ml.query_one("#turn-area", Vertical)
        scroll = ml.query_one("#turn-scroll", ScrollableContainer)
        await _settle(pilot, lambda: len(area.children) == 2)

        # -- 简洁：只有 TurnCard，看不到工具参数 ---------------------------
        assert all(isinstance(child, TurnCard) for child in area.children)
        concise_text = _static_text_all(area)
        assert "README.md" not in concise_text, "简洁模式不展开工具参数"

        # -- 明细：一条消息一张卡 -----------------------------------------
        screen.action_toggle_display_mode()
        await _settle(
            pilot,
            lambda: len(area.children) == 4
            and all(isinstance(child, MessageCard) for child in area.children),
        )
        assert [child.message["message_id"] for child in area.children] == [
            "msg-1",
            "msg-2",
            "msg-3",
            "msg-4",
        ], "明细模式必须一条消息一张卡"
        assert not any(isinstance(child, TurnCard) for child in area.children)

        detail_text = _visible_text_all(area)
        # 工具头部（工具名 + 路径）与 Markdown 正文直接可见
        assert "read_file" in detail_text, "明细模式缺少工具名"
        assert "README.md" in detail_text, "明细模式缺少工具路径"
        assert "你好" in detail_text, "明细模式缺少助手正文"
        # 注入类消息在明细模式照常显示（简洁模式才过滤），并标注为「工具注入」
        assert "工具注入" in detail_text
        # 结果与思考默认折叠（对齐 Web：`▶ 结果` / `▶ 思考`，点开才展开）
        assert "README 已读取。" not in detail_text, "结果段默认应收起"
        assert "用户在打招呼" not in detail_text, "思考段默认应收起"
        assert "▶ 结果" in detail_text and "▶ 思考" in detail_text

        # 点开结果段 → 结果文本出现（同一张卡片就地展开，不重建 DOM）
        tool_card = _card_for(area, "msg-3")
        await _click(pilot, tool_card.query_one("#btn-message-result", Button))
        await _settle(pilot, lambda: "README 已读取。" in _visible_text_all(area))
        assert "▼ 结果" in _visible_text_all(area), "展开后按钮文案要跟着变"

        # 点开思考段 → 思考文本出现
        reasoning_card = _card_for(area, "msg-2")
        await _click(pilot, reasoning_card.query_one("#btn-message-reasoning", Button))
        await _settle(pilot, lambda: "用户在打招呼" in _visible_text_all(area))

        await _settle(pilot)
        assert scroll.max_scroll_y > 0, "内容应高于视口，否则贴底断言无意义"
        assert scroll.scroll_y == scroll.max_scroll_y, "进入明细后应贴底"

        # -- 切回简洁：回到 TurnCard 且再次贴底 ---------------------------
        screen.action_toggle_display_mode()
        await _settle(
            pilot,
            lambda: len(area.children) == 2
            and all(isinstance(child, TurnCard) for child in area.children),
        )
        assert not any(isinstance(child, MessageCard) for child in area.children)
        await _settle(pilot)
        assert scroll.scroll_y == scroll.max_scroll_y, "切回简洁后应贴底"


async def test_no_duplicate_cards_after_two_toggles(offline_backend):
    """来回切两次：卡片数量与顺序完全一致（既不叠加也不丢）。"""
    app = _ChatScreenHostApp()
    async with app.run_test(size=(140, 40)) as pilot:
        screen = app.screen
        ml = screen.query_one("#message-list", MessageList)
        area = ml.query_one("#turn-area", Vertical)
        await _settle(pilot, lambda: len(area.children) == 2)

        screen.action_toggle_display_mode()
        await _settle(pilot, lambda: len(area.children) == 4)
        first = _area_texts(area)

        screen.action_toggle_display_mode()
        await _settle(pilot, lambda: all(isinstance(c, TurnCard) for c in area.children))

        screen.action_toggle_display_mode()
        await _settle(pilot, lambda: len(area.children) == 4)
        assert _area_texts(area) == first, "第二次进入明细必须与第一次逐条一致"


# ---------------------------------------------------------------------------
# 5. 明细卡片内容：简洁模式折叠掉的东西必须摊开
# ---------------------------------------------------------------------------


def test_message_card_shows_tool_arguments_and_result():
    """明细卡片把工具拆成「头部 / 参数 / 结果」三块（简洁模式只给统计数字）。

    对齐 Web ``MessageItem.vue``：工具名与路径在头部，参数与结果各自成段且可折叠；
    ``read_file`` 按 ``DEFAULT_TOOL_DISPLAY`` 隐藏参数段、结果段默认收起。
    """
    from broca_tui.widgets.message.message_card_sections import tool_section

    tool_call = {
        "message_type": "tool_call",
        "sender_id": "agent-main",
        "data": {
            "tool_name": "read_file",
            "arguments": {"path": "README.md"},
            "result": "README 已读取。",
        },
    }
    section = tool_section(tool_call)
    assert section["head"] == "read_file   README.md"
    assert section["params"]["visible"] is False, "read_file 不展示参数段"
    assert section["result"]["visible"] is True
    assert section["result"]["text"] == "README 已读取。"
    # 头部标题是发送者标签（Web `@name - Tool`），工具名在头部行里
    assert message_card_title(tool_call, {"agent-main": "Broca"}) == "@Broca - Tool"


def test_message_card_shows_reasoning_content():
    """思考过程只在明细模式出现（``reasoning_content``）。"""
    response = {
        "message_type": "agent_response",
        "data": {
            "content": '{"content": "答案", "reasoning_content": "先读文件再回答"}'
        },
    }
    assert message_card_reasoning(response) == "先读文件再回答"
    assert message_card_body(response) == "答案"


def test_message_card_variants_map_to_message_types():
    """每种消息类型映射到明确的样式变体（颜色语义靠变体类，不靠内联色）。"""
    from broca_tui.widgets.message.message_card import message_card_variant

    assert message_card_variant({"message_type": "user_message"}) == "user"
    assert message_card_variant({"message_type": "agent_response"}) == "agent"
    assert message_card_variant({"message_type": "tool_call"}) == "tool"
    assert message_card_variant({"message_type": "error"}) == "error"
    assert message_card_variant({"message_type": "agent_error"}) == "error"
    # `agent_notify` 不是系统通告也不是错误 → 归 agent 家族（Web `messageKind`）
    assert message_card_variant({"message_type": "agent_notify"}) == "agent"
    # system 家族：command_result / agent_system_message / role=system
    assert message_card_variant({"message_type": "command_result"}) == "system"
    assert message_card_variant({"message_type": "agent_system_message"}) == "system"
    assert message_card_variant({"message_type": "x", "role": "system"}) == "system"


async def test_display_mode_persists_across_restart(offline_backend):
    """写盘后重建 App（= 重启 TUI）：仍是上次选的模式，按钮文案一致。"""
    # 第一次运行：切到明细（会写盘）
    app = _ChatScreenHostApp()
    async with app.run_test(size=(140, 40)) as pilot:
        screen = app.screen
        ml = screen.query_one("#message-list", MessageList)
        await _settle(pilot, lambda: len(ml.query_one("#turn-area").children) == 2)
        screen.action_toggle_display_mode()
        await _settle(pilot, lambda: get_preferences().display_mode == "detail")

    assert get_preferences().display_mode == "detail"
    # 偏好文件真的落在 fake HOME 里（不是内存态）
    assert get_preferences_path().exists()
    assert "detail" in get_preferences_path().read_text(encoding="utf-8")

    # 第二次运行：新 App / 新 Screen，首屏就该是明细模式
    restarted = _ChatScreenHostApp()
    async with restarted.run_test(size=(140, 40)) as pilot:
        screen = restarted.screen
        ml = screen.query_one("#message-list", MessageList)
        assert ml.display_mode == "detail", "重启后必须沿用上次模式"
        assert screen._chat_store.display_mode == "detail"
        assert "明细" in _button_text(screen.query_one("#btn-display-mode"))
        await _settle(
            pilot,
            lambda: all(
                isinstance(child, MessageCard)
                for child in ml.query_one("#turn-area").children
            )
            and len(ml.query_one("#turn-area").children) == 4,
        )


async def test_user_scrolled_up_is_not_yanked_back_by_layout_growth(offline_backend):
    """用户主动上滑后，内容高度增长不得把他拽回底部（防「自动贴底」过度）。

    ``MessageList._check_scroll_position`` 新增了「高度增长 → 补滚到底」的分支，
    用来修「切完显示模式停在旧位置」。它必须严格受 ``_user_scrolled_up`` 约束，
    否则看历史消息时会被流式输出反复拽回底部。
    """
    app = _ChatScreenHostApp()
    async with app.run_test(size=(120, 20)) as pilot:
        screen = app.screen
        ml = screen.query_one("#message-list", MessageList)
        scroll = ml.query_one("#turn-scroll", ScrollableContainer)

        screen.action_toggle_display_mode()
        await _settle(
            pilot,
            lambda: len(ml.query_one("#turn-area").children) == 4,
        )
        await _settle(pilot)
        assert scroll.max_scroll_y > 0

        # 用户上滑到顶部
        scroll.scroll_to(y=0, animate=False)
        ml._user_scrolled_up = True
        await pilot.pause(0.05)
        assert scroll.scroll_y == 0

        # 再来几条消息（内容变高）+ 跑过至少两轮轮询
        store = screen._chat_store
        for index in range(3):
            store._accumulate_live_message(
                {
                    "message_id": f"live-extra-{index}",
                    "message_type": "agent_response",
                    "turn_id": "turn-1",
                    "data": {"content": f"追加内容 {index}"},
                }
            )
        await _settle(pilot, attempts=20)  # ≈1s，覆盖 0.3s 轮询多轮

        assert scroll.scroll_y == 0, "用户上滑时不得被自动拽回底部"
        assert ml._user_scrolled_up is True
