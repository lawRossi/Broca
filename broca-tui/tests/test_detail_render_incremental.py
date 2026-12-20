"""明细模式「实时消息渲染跟不上」的回归（增量重绘 + 贴底不被误判）。

用户报的现象：**详细模式下消息来得快时，页面底部一片空白、最新内容看不到**。
根因不在滚动，在**重绘量**：

1. ``MessageList._render_message_cards`` 每次都把所有卡片 ``update_message`` 一遍；
2. ``MessageCard.update_message`` 又无条件「移除旧变体 class + 加回新变体 class」，
   而 Textual 的 ``set_class`` → ``update_node_styles`` 会重算**本节点整棵子树**的
   样式表匹配。于是 N 张卡的一帧 = 2N 次样式重算 → O(N²)：实测 120 张卡一次重绘
   **1433ms**（其中 98% 是样式表匹配）。store 的节流窗口只有 150ms，一帧都画不完，
   剩下的时间就是「底部空白」。

这里钉住三件事（都能直接红在 O(N²) 上，不靠松散的墙钟阈值）：

* 未变化的卡片**一次**都不重绘（``_update_body`` 调用次数 == 真正变化的卡数）；
* 未变化的卡片**不碰** class（``set_class`` 调用次数 == 0）；
* 变体真的变了时必须跟着换 class（缓存 ``_variant`` 不能把功能搞丢）。

另外钉住「贴底不被误判」：内容变高不是用户上滑，``_user_scrolled_up`` 不得被置 True
—— 否则流式期间列表永久卡在中间，看起来同样像「底部没有内容」。
"""

from __future__ import annotations

import json
import time
from pathlib import Path

import pytest
from textual.containers import ScrollableContainer, Vertical

from broca_tui.screens.chat import ChatScreen
from broca_tui.widgets.message.message_card import MessageCard
from broca_tui.widgets.message.message_list import MessageList
from broca_tui.widgets.message.message_list_modes import DETAIL_RENDER_LIMIT
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio
CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")


class _ChatHost(ThemedApp):
    CSS_PATH = CSS_PATH

    def on_mount(self) -> None:
        self.push_screen(ChatScreen(session_id="sess-alpha"))


async def _settle(pilot, predicate=None, attempts: int = 80) -> bool:
    for _ in range(attempts):
        if predicate is not None and predicate():
            await pilot.pause()
            return True
        await pilot.pause(0.05)
    return predicate() if predicate is not None else True


def _history_rows(count: int) -> list[dict]:
    """``count`` 条已落库的历史消息（用户 / 工具 / 回答三种家族轮流）。"""
    rows: list[dict] = []
    for index in range(count):
        base = {
            "message_id": f"hist-{index}",
            "turn_id": f"turn-{index}",
            "sender_id": "agent-main",
            "receiver_id": "agent-main",
            "timestamp": "2026-01-01T18:00:00",
            "live": False,
        }
        if index % 3 == 0:
            rows.append(
                {
                    **base,
                    "message_type": "user_message",
                    "role": "user",
                    "data": {"content": f"问题 {index}"},
                }
            )
        elif index % 3 == 1:
            rows.append(
                {
                    **base,
                    "message_type": "tool_call",
                    "role": "tool",
                    "data": {
                        "tool_name": "read_file",
                        "arguments": {"path": f"/repo/file{index}.py"},
                        "result": "内容 " * 40,
                    },
                }
            )
        else:
            body = "\n\n".join(
                f"**第 {line} 段**：这是回答正文，用来模拟较长的 Markdown 内容。"
                for line in range(6)
            )
            rows.append(
                {
                    **base,
                    "message_type": "agent_response",
                    "role": "assistant",
                    "data": {
                        "content": json.dumps(
                            {"content": body, "reasoning_content": "思考" * 40}
                        )
                    },
                }
            )
    return rows


async def _detail_mode_screen(pilot, app, count: int):
    """进入明细模式并灌入 ``count`` 条历史消息，返回 (ml, area, scroll)。

    贴底时明细模式只渲染尾部 :data:`DETAIL_RENDER_LIMIT` 张卡（见
    ``message_list_modes``），所以期望挂载的卡片数是 ``min(count, LIMIT)``。
    """
    screen = app.screen
    ml = screen.query_one("#message-list", MessageList)
    area = ml.query_one("#turn-area", Vertical)
    scroll = ml.query_one("#turn-scroll", ScrollableContainer)
    await _settle(pilot, lambda: len(area.children) >= 1)
    screen.action_toggle_display_mode()
    await _settle(pilot, lambda: ml.display_mode == "detail")

    store = screen._chat_store
    store.messages = _history_rows(count)
    store._notify_change(force=True)
    expected = min(count, DETAIL_RENDER_LIMIT)
    await _settle(pilot, lambda: len(area.children) == expected, attempts=120)
    store._stop_change_timer()
    return screen, ml, area, scroll, store


# ---------------------------------------------------------------------------
# 1. 增量重绘：未变的卡片一律跳过
# ---------------------------------------------------------------------------


async def test_unchanged_cards_are_not_redrawn(offline_backend):
    """只改一条消息 → 只有那一张卡重绘（其余 N-1 张一个字都不该重算）。"""
    app = _ChatHost()
    async with app.run_test(size=(120, 40)) as pilot:
        screen, ml, area, _scroll, store = await _detail_mode_screen(pilot, app, 60)

        redraws: list[str] = []
        original = MessageCard._update_body

        def _counting_update_body(self, kind):
            redraws.append(self._message.get("message_id", ""))
            return original(self, kind)

        MessageCard._update_body = _counting_update_body
        try:
            # 整体重推一遍、但内容一个字没变：不该有任何卡片重绘
            store._notify_change(force=True)
            await pilot.pause()
            assert redraws == [], f"内容未变却重绘了 {len(redraws)} 张卡"

            # 只换掉其中一条（流式增量的形状：同一个 message_id 的新字典）。
            # 明细模式贴底只渲染尾部窗口（DETAIL_RENDER_LIMIT 张），所以取**末尾**的
            # 一条 agent_response（必在窗口内），而不是从头找第一条（可能已被窗口挡掉）。
            index = next(
                i
                for i in range(len(store.messages) - 1, -1, -1)
                if store.messages[i]["message_type"] == "agent_response"
            )
            updated = {
                **store.messages[index],
                "data": {"content": json.dumps({"content": "新的正文"})},
            }
            store.messages[index] = updated
            store._notify_change(force=True)
            await pilot.pause()
            assert redraws == [updated["message_id"]], (
                f"应只重绘变化的那一张卡，实际重绘 {len(redraws)} 张"
            )
        finally:
            MessageCard._update_body = original


async def test_unchanged_cards_do_not_touch_variant_class(offline_backend):
    """未变的卡片不得调用 ``set_class``。

    这一条是性能红线的**直接**判据：``set_class`` → ``update_node_styles`` 会重算
    本节点整棵子树的样式表，N 张卡 × 每次重绘 2 次 = O(N²)（实测 120 张卡 1433ms）。
    """
    app = _ChatHost()
    async with app.run_test(size=(120, 40)) as pilot:
        screen, ml, area, _scroll, store = await _detail_mode_screen(pilot, app, 40)

        calls: list[tuple[bool, tuple[str, ...]]] = []
        original = MessageCard.set_class

        def _counting_set_class(self, add, *class_names, **kwargs):
            calls.append((add, class_names))
            return original(self, add, *class_names, **kwargs)

        MessageCard.set_class = _counting_set_class
        try:
            store._notify_change(force=True)
            await pilot.pause()
            assert calls == [], f"内容未变却改了 {len(calls)} 次 class"
        finally:
            MessageCard.set_class = original


async def test_variant_class_follows_message_kind(offline_backend):
    """变体缓存不能吃掉功能：同一条消息换了家族必须跟着换 class。"""
    app = _ChatHost()
    async with app.run_test(size=(120, 40)) as pilot:
        _screen, ml, area, _scroll, _store = await _detail_mode_screen(pilot, app, 3)
        card = next(c for c in area.children if isinstance(c, MessageCard))

        card.update_message(
            {"message_id": "swap", "message_type": "tool_call", "data": {"tool_name": "bash"}}
        )
        await pilot.pause()
        assert card.has_class("message-tool")

        card.update_message(
            {"message_id": "swap", "message_type": "user_message", "data": {"content": "hi"}}
        )
        await pilot.pause()
        assert card.has_class("message-user")
        assert not card.has_class("message-tool"), "旧变体 class 必须被摘掉"


# ---------------------------------------------------------------------------
# 2. 吞吐：高频流式渲染必须远快于一帧的预算
# ---------------------------------------------------------------------------


async def test_streaming_rerenders_keep_up_with_a_long_session(offline_backend):
    """120 张卡 + 20 次流式增量：总耗时远小于「一帧 = 1433ms」的旧行为。

    旧实现下 120 张卡单次重绘就要 1.4s，20 次增量 = 28s 以上；这里给 5s 的宽松上限，
    留 5 倍以上余量（只在 O(N²) 回归时会红）。
    """
    app = _ChatHost()
    async with app.run_test(size=(120, 40)) as pilot:
        screen, ml, area, scroll, store = await _detail_mode_screen(pilot, app, 120)

        content = ""
        started = time.perf_counter()
        for _ in range(20):
            content += "这是一段流式增量文本，用来模拟 token 追加。" * 3
            store._accumulate_live_message(
                {
                    "message_id": "live-perf",
                    "message_type": "agent_response",
                    "role": "assistant",
                    "turn_id": "turn-0",
                    "sender_id": "agent-main",
                    "data": {"content": json.dumps({"content": content})},
                }
            )
            store._stop_change_timer()  # 去掉节流，直接量渲染本身
            screen._on_chat_change()
        elapsed = time.perf_counter() - started

        assert elapsed < 5.0, f"120 张卡的 20 次流式重绘耗时 {elapsed:.1f}s（应为毫秒级）"
        assert scroll.max_scroll_y > 0, "内容应高于视口，否则贴底断言无意义"


# ---------------------------------------------------------------------------
# 3. 贴底不被「内容变高」误判成「用户上滑」
# ---------------------------------------------------------------------------


async def test_growing_content_never_marks_user_scrolled_up(offline_backend):
    """内容一次涨很多（长正文 / 代码块 / 粘贴）时，轮询不得把贴底判成「用户上滑」。

    旧逻辑是「不在底部 → 记成用户上滑」：一帧渲染慢一点，高度增长就跑到滚动前面，
    一旦误判，贴底永久失效（实测 3000 行流式输出停在 scroll_y=143 不动）。
    """
    app = _ChatHost()
    async with app.run_test(size=(120, 24)) as pilot:
        screen, ml, area, scroll, store = await _detail_mode_screen(pilot, app, 12)

        content = ""
        for step in range(12):
            # 每次追加一大段：刻意让「高度增长」跑在一次轮询（0.3s）之前
            content += "\n\n".join(f"第 {step}-{line} 段正文" for line in range(20))
            store._accumulate_live_message(
                {
                    "message_id": "live-grow",
                    "message_type": "agent_response",
                    "role": "assistant",
                    "turn_id": "turn-0",
                    "sender_id": "agent-main",
                    "data": {"content": json.dumps({"content": content})},
                }
            )
            store._stop_change_timer()
            screen._on_chat_change()
            await pilot.pause(0.05)

        await _settle(pilot, attempts=20)  # 跑过至少两轮轮询（0.3s / 次）
        assert ml._user_scrolled_up is False, "内容变高不是用户上滑"
        assert scroll.max_scroll_y > 0
        assert scroll.scroll_y == scroll.max_scroll_y, "必须仍然贴着底部（最新内容可见）"
