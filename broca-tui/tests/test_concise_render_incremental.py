"""简洁模式「实时消息渲染跟不上」的回归（未变的 TurnCard 一律不重画）。

用户报的现象：**简洁模式下消息来得快时界面像卡死**。根因与明细模式同源但更重：

1. ``_reconcile_children`` 每次 store 变更都会对**所有** TurnCard 调 ``update_turn``；
2. ``update_turn`` 里全是 ``Label.update`` / ``Static.update``（Textual 里都带
   ``refresh(layout=True)``）→ 每次都把整个屏幕的布局标脏、重新 arrange 全部卡片，
   于是 N 张卡的一次推送 = O(N) 的重绘 + 一次全屏 reflow，**和内容有没有变无关**。

  ``TurnSummary`` 是 store **就地 mutate** 的 dataclass（``turn.final_response += ...``），
  对象身份永远不变，所以 ``MessageCard`` 的「身份比对」在这里不管用，改用
  **渲染指纹**（:mod:`broca_tui.widgets.message.turn_card_signature`）。

实测（headless，120 卡，内容一个字没变的一次推送：同步渲染 + 一帧真实布局）：
**125ms → 0.7ms**（≈180×）；121 卡流式增量 p50 **约 1ms**。

这里钉住：

* 未变化的卡片**一次**都不重画（``_update_all_sections`` 调用次数 == 真正变化的卡数）；
* 未变化的卡片**一个字都不写**（``Label.update`` / ``Static.update`` 调用次数 == 0）；
* 指纹不能吃掉功能：正文 / 状态 / agent 名 / 计时走字变了都必须跟着变；
* 因节流被跳过的分区，下一次推送必须补画（``_pending_flush``）；
* 列表头部文案没变时也不写（``Label.update`` 带全屏 reflow）。
"""

from __future__ import annotations

import time
from pathlib import Path

import pytest
from textual.app import ComposeResult
from textual.containers import ScrollableContainer, Vertical
from textual.widgets import Label, Static

from broca_tui.core.models import TurnSummary
from broca_tui.screens.chat import ChatScreen
from broca_tui.widgets.message.message_list import MessageList
from broca_tui.widgets.message.message_list_concise import CONCISE_RENDER_LIMIT
from broca_tui.widgets.message.turn_card import TurnCard
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio
CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")


def make_turn(**kwargs) -> TurnSummary:
    defaults = {
        "turn_id": "turn-1",
        "sequence_number": 1,
        "agent_id": "agent-main",
        "agent_name": "Broca",
        "user_message": "帮我看下渲染",
        "status": "completed",
        "is_active": False,
        "total_steps": 3,
        "started_at": 1_700_000_000_000.0,
        "total_duration": 12.0,
        "tool_call_stats": [{"tool_name": "read_file", "count": 2}],
        "current_todo_list": [{"name": "读代码", "status": "completed"}],
        "changed_files": {
            "total_added": 1,
            "total_deleted": 0,
            "total_modified": 0,
            "files_added": ["new_module.py"],
            "files_deleted": [],
            "files_modified": [],
        },
        "final_response": "done",
        "last_message_id": "msg-1",
    }
    defaults.update(kwargs)
    return TurnSummary(**defaults)


class _CardHost(ThemedApp):
    CSS_PATH = CSS_PATH

    def __init__(self, turn: TurnSummary, **kwargs) -> None:
        super().__init__(**kwargs)
        self._turn = turn

    def compose(self) -> ComposeResult:
        yield Vertical(TurnCard(self._turn), id="wrap")


# ---------------------------------------------------------------------------
# 2. 未变的卡片一次都不重画、一个字都不写
# ---------------------------------------------------------------------------


async def test_unchanged_turn_card_is_not_repainted():
    """同一份数据再推一遍 → 卡片不重画、不写任何 Label。"""
    app = _CardHost(make_turn())
    async with app.run_test() as pilot:
        await pilot.pause()
        card = app.query_one(TurnCard)

        sections: list[str] = []
        writes: list[str] = []
        original_sections = TurnCard._update_all_sections
        original_label = Label.update
        original_static = Static.update

        def counting_sections(self):
            sections.append(self._turn.turn_id)
            return original_sections(self)

        def counting_label(self, content="", **kwargs):
            writes.append(str(content))
            return original_label(self, content, **kwargs)

        def counting_static(self, content="", **kwargs):
            writes.append(str(content))
            return original_static(self, content, **kwargs)

        TurnCard._update_all_sections = counting_sections
        Label.update = counting_label
        Static.update = counting_static
        try:
            card.update_turn(make_turn())
            await pilot.pause()
        finally:
            TurnCard._update_all_sections = original_sections
            Label.update = original_label
            Static.update = original_static

        assert sections == [], "内容未变却重画了卡片"
        assert writes == [], f"内容未变却写了 {len(writes)} 次 Label/Static：{writes[:5]}"


async def test_only_the_changed_turn_is_repainted():
    """只改一张卡的数据 → 只有那一张重画（O(N²) 的直接判据）。"""
    turns = [make_turn(turn_id=f"turn-{i}", sequence_number=i + 1) for i in range(4)]
    app = _CardHost(turns[0])
    async with app.run_test() as pilot:
        await pilot.pause()
        area = app.query_one("#wrap", Vertical)
        for turn in turns[1:]:
            area.mount(TurnCard(turn))
        await pilot.pause()

        cards = {c._turn.turn_id: c for c in app.query(TurnCard)}
        repainted: list[str] = []
        original = TurnCard._update_all_sections

        def counting(self):
            repainted.append(self._turn.turn_id)
            return original(self)

        TurnCard._update_all_sections = counting
        try:
            for turn in turns:
                cards[turn.turn_id].update_turn(turn)
            await pilot.pause()
            assert repainted == [], "整体重推未变数据不该重画任何卡片"

            turns[2].final_response = "新的正文"
            for turn in turns:
                cards[turn.turn_id].update_turn(turn)
            await pilot.pause()
            assert repainted == ["turn-2"], f"只该重画 turn-2，实际 {repainted}"
        finally:
            TurnCard._update_all_sections = original


async def test_status_and_agent_name_changes_reach_the_card():
    """指纹不能吃掉功能：状态色点 / agent 名必须跟着数据变。"""
    app = _CardHost(make_turn(status="active", is_active=True))
    async with app.run_test() as pilot:
        await pilot.pause()
        card = app.query_one(TurnCard)
        assert "进行中" in str(card.query_one("#turn-status-text", Label).render())

        card.update_turn(make_turn(status="completed"))
        await pilot.pause()
        assert "已完成" in str(card.query_one("#turn-status-text", Label).render())

        card.update_turn(make_turn(status="completed"), {"agent-main": "改名的 Broca"})
        await pilot.pause()
        assert str(card.query_one(".turn-agent-name", Label).render()) == "改名的 Broca"


async def test_active_turn_duration_keeps_ticking():
    """进行中的耗时不能因为「指纹没变」而停住。"""
    started = time.time() * 1000
    app = _CardHost(make_turn(status="active", is_active=True, started_at=started))
    async with app.run_test() as pilot:
        await pilot.pause()
        card = app.query_one(TurnCard)
        first = str(card.query_one(".turn-duration", Label).render())

        # 等价于「又过了 1.2 秒」：起点往前挪 → 指纹的秒桶必须跨过去
        card.update_turn(
            make_turn(status="active", is_active=True, started_at=started - 1200)
        )
        await pilot.pause()
        second = str(card.query_one(".turn-duration", Label).render())
        assert second != first, f"耗时没有走字（一直是 {first}）"


# ---------------------------------------------------------------------------
# 3. 节流跳过的分区，下一次推送必须补画
# ---------------------------------------------------------------------------


async def test_throttled_response_is_flushed_on_next_push():
    """正文被节流跳过时，同样的数据再推一次也必须补上（``_pending_flush``）。"""
    app = _CardHost(make_turn(final_response="第一版"))
    async with app.run_test() as pilot:
        await pilot.pause()
        card = app.query_one(TurnCard)
        def body() -> str:
            # ``Static.render()`` 给的是 RichVisual；要断言的正文在 ``content.markup`` 里
            return str(card.query_one("#response-text", Static).content.markup)

        card._last_response_update = time.time()  # 立刻再来一次 → 落在 20ms 节流窗内
        card.update_turn(make_turn(final_response="第二版"))
        await pilot.pause()
        assert "第一版" in body(), "节流窗内不该已经画出来（用于确认节流生效）"

        # 时间过了节流窗，数据没再变 → 仍必须补画
        card._last_response_update = time.time() - 1.0
        card.update_turn(make_turn(final_response="第二版"))
        await pilot.pause()
        assert "第二版" in body(), "被节流跳过的正文没有补画"


# ---------------------------------------------------------------------------
# 4. 端到端：列表头部不白写、长会话流式不卡
# ---------------------------------------------------------------------------


class _ChatHost(ThemedApp):
    CSS_PATH = CSS_PATH

    def on_mount(self) -> None:
        self.push_screen(ChatScreen(session_id="sess-alpha"))


async def _concise_screen(pilot, app, count: int):
    """进入简洁模式并灌入 ``count`` 个 turn，返回 (screen, ml, area, scroll, store)。

    贴底时简洁模式只渲染尾部 :data:`CONCISE_RENDER_LIMIT` 张卡（见
    ``message_list_concise``），所以期望挂载的卡片数是 ``min(count, LIMIT)``。
    """
    screen = app.screen
    ml = screen.query_one("#message-list", MessageList)
    area = ml.query_one("#turn-area", Vertical)
    scroll = ml.query_one("#turn-scroll", ScrollableContainer)
    for _ in range(120):
        if area.children:
            break
        await pilot.pause(0.05)
    store = screen._chat_store
    store._stop_change_timer()
    store.turn_summaries = [
        make_turn(turn_id=f"turn-{i}", sequence_number=i + 1) for i in range(count)
    ]
    store._notify_change(force=True)
    expected = min(count, CONCISE_RENDER_LIMIT)
    for _ in range(200):
        if len(area.children) == expected:
            break
        await pilot.pause(0.05)
    store._stop_change_timer()
    return screen, ml, area, scroll, store


async def test_list_header_is_not_rewritten_when_text_is_unchanged(offline_backend):
    """``#list-header`` 文案没变时不得 ``update``（它带全屏 reflow）。"""
    app = _ChatHost()
    async with app.run_test(size=(120, 40)) as pilot:
        screen, ml, _area, _scroll, store = await _concise_screen(pilot, app, 6)
        store._stop_change_timer()

        writes: list[str] = []
        original = Label.update

        def counting(self, content="", **kwargs):
            if getattr(self, "id", "") == "list-header":
                writes.append(str(content))
            return original(self, content, **kwargs)

        Label.update = counting
        try:
            screen._on_chat_change()
            await pilot.pause()
        finally:
            Label.update = original
        assert writes == [], f"头部文案没变却写了 {writes}"


async def test_streaming_on_a_long_session_stays_cheap(offline_backend):
    """120 张卡 + 20 次流式增量：同步渲染必须远低于旧行为的 118ms/次。

    旧实现下 120 卡一次「未变重推」就要 118ms（每张卡 ~250 个 Label 全部重写），
    20 次增量 ≈ 2.4s 纯渲染，早就超过 store 150ms 的节流窗口。这里给 400ms 的宽松
    上限（实测 ≈14ms），只在退回逐卡重画时才会红。
    """
    app = _ChatHost()
    async with app.run_test(size=(120, 40)) as pilot:
        screen, ml, _area, scroll, store = await _concise_screen(pilot, app, 120)
        store._stop_change_timer()

        active = make_turn(
            turn_id="turn-live",
            sequence_number=999,
            status="thinking",
            is_active=True,
            started_at=time.time() * 1000,
            total_duration=0.0,
            final_response="",
        )
        store.turn_summaries = [*store.turn_summaries, active]
        store._notify_change(force=True)
        await pilot.pause()

        content = ""
        started = time.perf_counter()
        for _ in range(20):
            content += "这是一段流式增量文本，用来模拟 token 追加。" * 3
            active.final_response = content
            screen._on_chat_change()
        elapsed = time.perf_counter() - started

        assert elapsed < 0.4, f"120 卡 20 次流式重绘耗时 {elapsed:.2f}s（应为毫秒级）"
        assert scroll.max_scroll_y > 0, "内容应高于视口，否则贴底断言无意义"
        assert ml._user_scrolled_up is False, "内容变高不是用户上滑"

        # 增量必须真的落到那张卡上（早退判据写错 = 卡片僵死，性能再好也是错的）。
        # 末尾那一帧可能正落在 20ms 节流窗里，所以要像真实下一帧那样再推一次：
        # 数据没变、但上一帧被节流跳过 → 必须补画（``_pending_flush``）。
        live = next(c for c in ml.query(TurnCard) if c._turn.turn_id == "turn-live")
        live._last_response_update = 0.0
        screen._on_chat_change()
        await pilot.pause()
        body = str(live.query_one("#response-text", Static).content.markup)
        assert body == content.strip(), "流式正文没有落到卡片上（卡片被早退冻住了）"
        assert scroll.scroll_y == scroll.max_scroll_y, "必须仍然贴着底部（最新内容可见）"
