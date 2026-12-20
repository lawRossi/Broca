"""「上拉加载更多」的滚动保位回归（简洁 / 明细两种模式）。

历史 bug（用户可见：**「详细模式不能上拉加载更多」**）：

* 明细模式的渲染器用「从头做前缀比较」的对账方式，翻页把更早的一页插到**头部**时
  ``common == 0``，于是把整列表拆掉重建；
* 重建过程中滚动被压回顶部（``scroll_y == 0``），而轮询判「用户主动上滑」用的判据是
  ``_prev_scroll_y > 2`` —— 现值归零后判据再也武装不起来，**第二页永远翻不出来**；
* 卡片全部重建还会丢掉已展开的结果/思考段，50 条一页时肉眼可见地卡顿。

修复后（``widgets/message/message_list_scroll.py``）：

1. 对账按 ``message_id``/时间线 key 就地更新，翻页只 mount 新增的卡片；
2. 翻页 prepend 后按「内容增量」把视口一起下推，用户正在读的那一行原地不动；
3. 限流窗口内滚到顶部时把「想翻页」记下来，窗口结束立刻补发（不吞意图）。

本文件用真实 ``ChatScreen`` + 假后端跑，断言都落在**滚动位置**和**请求次数**上。
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from textual.containers import ScrollableContainer, Vertical

from broca_tui.screens.chat import ChatScreen
from broca_tui.stores.chat.history import TURN_PAGE_SIZE
from broca_tui.stores.chat.messages import MESSAGE_PAGE_SIZE
from broca_tui.widgets.message.message_card import MessageCard
from broca_tui.widgets.message.message_list import MessageList
from broca_tui.widgets.message.message_list_modes import DETAIL_RENDER_LIMIT
from broca_tui.widgets.message.message_list_scroll import MessageListScrollMixin
from tests._themed_app import ThemedApp

CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------


def _message_row(index: int) -> dict:
    return {
        "message_id": f"m-{index:03d}",
        "message_type": "agent_response" if index % 2 else "user_message",
        "turn_id": f"turn-{index}",
        "agent_id": "agent-main",
        "sequence_number": index,
        "timestamp": "2026-01-01T10:00:00Z",
        "data": {
            "content": json.dumps(
                {"content": f"第 {index} 条消息内容"}, ensure_ascii=False
            )
        },
    }


def _turn_row(index: int) -> dict:
    return {
        "turn_id": f"t-{index:03d}",
        "sequence_number": index + 1,
        "agent_id": "agent-main",
        "agent_name": "Broca",
        "is_reverted": False,
        "status": "completed",
        "started_at": "2026-01-01T10:00:00Z",
        "ended_at": f"2026-01-01T10:00:{index % 60:02d}Z",
        "user_message": f"第 {index} 轮问题",
        "response_preview": f"第 {index} 轮回答",
    }


class _ChatScreenHostApp(ThemedApp):
    CSS_PATH = CSS_PATH

    def __init__(self, session_id: str = "sess-alpha", **kwargs) -> None:
        super().__init__(**kwargs)
        self._session_id = session_id

    def on_mount(self) -> None:
        self.push_screen(ChatScreen(session_id=self._session_id))


async def _settle(pilot, predicate=None, attempts: int = 40) -> bool:
    """泵事件循环，直到 predicate 为真（或耗尽尝试次数，每次 50ms）。"""
    for _ in range(attempts):
        if predicate is not None and predicate():
            await pilot.pause()
            return True
        await pilot.pause(0.05)
    return predicate() if predicate is not None else True


def _message_requests(backend) -> int:
    return len([path for _, path, _, _ in backend.calls if path.endswith("/messages")])


def _turn_requests(backend) -> int:
    return len([path for _, path, _, _ in backend.calls if path.endswith("/turns")])


# ---------------------------------------------------------------------------
# 1. 明细模式
# ---------------------------------------------------------------------------


def _detail_cards(area: Vertical) -> list[MessageCard]:
    return [c for c in area.children if isinstance(c, MessageCard)]


@pytest.mark.asyncio
async def test_detail_mode_load_more_keeps_viewport(offline_backend):
    """明细模式上滑翻页后：视口留在原处（不跳顶、不坠底），且还能翻下一页。

    贴底时明细模式只渲染尾部窗口（:data:`DETAIL_RENDER_LIMIT` 张），上滑到顶会**先**
    「本地揭示」已加载但被窗口挡掉的更早消息（不发请求），窗口顶到数据源头部后才去
    服务器翻页。所以一次「翻到第 2 页」是「揭示 → 翻页」两拍。
    """
    total_pages = 3
    offline_backend.messages = [
        _message_row(i) for i in range(MESSAGE_PAGE_SIZE * total_pages)
    ]

    app = _ChatScreenHostApp()
    async with app.run_test(size=(120, 20)) as pilot:
        screen = app.screen
        store = screen._chat_store
        ml = screen.query_one("#message-list", MessageList)
        scroll = ml.query_one("#turn-scroll", ScrollableContainer)
        area = ml.query_one("#turn-area", Vertical)

        screen.action_toggle_display_mode()
        await _settle(pilot, lambda: len(store.messages) == MESSAGE_PAGE_SIZE)
        await _settle(pilot)
        assert scroll.max_scroll_y > 0, "首屏内容应高于视口，否则本用例失去意义"
        first_page_cards = _detail_cards(area)
        assert len(first_page_cards) == min(MESSAGE_PAGE_SIZE, DETAIL_RENDER_LIMIT), (
            "贴底只渲染尾部窗口"
        )

        # -- 第 1 拍：上滑到顶 → 本地揭示被窗口挡掉的更早消息（不发请求） -------
        scroll.scroll_to(y=0, animate=False)
        await _settle(
            pilot, lambda: len(_detail_cards(area)) == MESSAGE_PAGE_SIZE, attempts=60
        )
        await _settle(pilot, attempts=20)  # 等保位校准收敛
        assert _message_requests(offline_backend) == 1, "本地揭示阶段不该发翻页请求"

        # -- 第 2 拍：再上滑到顶（窗口已顶到头部）→ 触发服务器翻第 2 页 --------
        scroll.scroll_to(y=0, animate=False)
        await _settle(
            pilot, lambda: len(store.messages) == MESSAGE_PAGE_SIZE * 2, attempts=60
        )
        await _settle(pilot, attempts=20)  # 等保位校准收敛
        assert _message_requests(offline_backend) >= 2

        assert scroll.scroll_y > 2, (
            "翻页后视口必须停在用户原来读的位置：既不能被压回顶部"
            "（否则 `_prev_scroll_y` 归零、再也翻不动），也不能被甩到底部"
        )
        assert scroll.scroll_y < scroll.max_scroll_y - 2, "翻页后不得坠到列表底部"
        assert ml._user_scrolled_up is True, "用户没动，上滑状态不能被翻页改掉"

        # 已有卡片必须就地保留（不能整列表拆掉重建）；揭示到头部后两页全部渲染
        kept = _detail_cards(area)
        assert all(card in kept for card in first_page_cards), "翻页不得重建已有卡片"
        assert len(kept) == MESSAGE_PAGE_SIZE * 2

        # -- 继续上滑翻到第 3 页（窗口已在头部，直接翻页） --------------------
        scroll.scroll_to(y=0, animate=False)
        await _settle(
            pilot, lambda: len(store.messages) == MESSAGE_PAGE_SIZE * 3, attempts=60
        )
        assert len(store.messages) == MESSAGE_PAGE_SIZE * total_pages
        assert store.has_more_messages is False
        await _settle(pilot, attempts=20)
        assert ml.has_more is False


@pytest.mark.asyncio
async def test_detail_mode_paging_does_not_reset_prev_scroll_baseline(offline_backend):
    """翻页后 ``_prev_scroll_y`` 必须回到「远离顶部」的值。

    判据失效的直接原因就在这里：``scroll_y`` 被压成 0 后 ``_prev_scroll_y`` 也是 0，
    ``is_at_top`` 恒为 False，后面的上滑都被当成「初始加载」而静默丢弃。
    """
    offline_backend.messages = [_message_row(i) for i in range(MESSAGE_PAGE_SIZE * 2)]

    app = _ChatScreenHostApp()
    async with app.run_test(size=(120, 20)) as pilot:
        screen = app.screen
        store = screen._chat_store
        ml = screen.query_one("#message-list", MessageList)
        scroll = ml.query_one("#turn-scroll", ScrollableContainer)
        area = ml.query_one("#turn-area", Vertical)

        screen.action_toggle_display_mode()
        await _settle(pilot, lambda: len(store.messages) == MESSAGE_PAGE_SIZE)
        await _settle(pilot)

        # 先本地揭示到头部（窗口顶到数据源头部）
        scroll.scroll_to(y=0, animate=False)
        await _settle(
            pilot, lambda: len(_detail_cards(area)) == MESSAGE_PAGE_SIZE, attempts=60
        )
        await _settle(pilot, attempts=20)

        # 再上滑 → 服务器翻第 2 页
        scroll.scroll_to(y=0, animate=False)
        await _settle(
            pilot, lambda: len(store.messages) == MESSAGE_PAGE_SIZE * 2, attempts=60
        )
        await _settle(pilot, attempts=20)

        assert ml._prev_scroll_y > 2, "保位后必须刷新 _prev_scroll_y，否则判据永久失效"
        assert ml._prev_scroll_y == scroll.scroll_y


# ---------------------------------------------------------------------------
# 2. 简洁模式
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_concise_mode_load_more_keeps_viewport_and_allows_next_page(
    offline_backend,
):
    """简洁模式同样不得在翻页后把视口压回顶部（否则只能翻一页）。"""
    # 与真实后端一致：`/turns` 按时间**倒序**分页（第 2 页是更早的轮次），
    # 因此这里把最新的轮次放在列表最前面，`skip` 一前进就翻到更早的轮次
    offline_backend.turns = [
        _turn_row(i) for i in range(TURN_PAGE_SIZE * 3 - 1, -1, -1)
    ]

    app = _ChatScreenHostApp()
    async with app.run_test(size=(120, 20)) as pilot:
        screen = app.screen
        store = screen._chat_store
        ml = screen.query_one("#message-list", MessageList)
        scroll = ml.query_one("#turn-scroll", ScrollableContainer)

        await _settle(pilot, lambda: len(store.turn_summaries) == TURN_PAGE_SIZE)
        await _settle(pilot)
        assert scroll.max_scroll_y > 0

        scroll.scroll_to(y=0, animate=False)
        await _settle(
            pilot, lambda: len(store.turn_summaries) == TURN_PAGE_SIZE * 2, attempts=60
        )
        await _settle(pilot, attempts=20)
        assert scroll.scroll_y > 2, "简洁模式翻页后不得把视口压回顶部"
        assert scroll.scroll_y < scroll.max_scroll_y - 2, "简洁模式翻页后不得坠底"

        # 再上滑一次 → 还能翻到第三页
        scroll.scroll_to(y=0, animate=False)
        await _settle(
            pilot, lambda: len(store.turn_summaries) == TURN_PAGE_SIZE * 3, attempts=60
        )
        assert len(store.turn_summaries) == TURN_PAGE_SIZE * 3
        assert store.has_more_turns is False


# ---------------------------------------------------------------------------
# 3. 翻页判定的纯逻辑
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("previous_keys", "desired_keys", "expected"),
    [
        # 翻页 prepend：原来第一项被挤到第 2 位 → 上方新增 2 项
        (["a", "b"], ["x", "y", "a", "b"], 2),
        # 追加：不在视口上方变长
        (["a", "b"], ["a", "b", "c"], 0),
        # 整页重载：原来第一项没了 → 不是 prepend
        (["a", "b"], ["b", "c"], 0),
        # 空列表 / 空期望
        ([], ["a"], 0),
        (["a"], [], 0),
    ],
)
def test_prepended_count(previous_keys, desired_keys, expected):
    assert MessageListScrollMixin._prepended_count(
        previous_keys, desired_keys
    ) == expected


class _FakeList(MessageListScrollMixin):
    """只实现轮询 / 限流所需的最小面（不挂真实 DOM）。"""

    def __init__(self, has_more: bool = True) -> None:
        self._SCROLL_COOLDOWN = 1.0
        self._on_load_more_turns = self._record  # type: ignore[method-assign]
        self.loads = 0
        self.has_more = has_more
        self.loading = False
        self.loading_more = False
        self._pending_load_more = True
        self._scroll_cooldown_active = True
        self._prev_scroll_y = 0
        self._prev_max_scroll_y = 0
        self._user_scrolled_up = True
        self._anchor_settling = 0
        self.auto_scroll = True
        self._initial_loaded = True
        self.timers: list[tuple] = []

    def _record(self) -> None:
        self.loads += 1

    def query_one(self, *_args, **_kwargs):  # 不支持 DOM 查询：轮询用例不跑这里
        raise RuntimeError("no dom")

    def set_timer(self, delay, callback, *args, **kwargs):
        self.timers.append((delay, callback))


def test_pending_load_more_intent_survives_cooldown():
    """限流窗口内没能发出的翻页请求，窗口结束必须补发（不能被吞掉）。"""
    fake = _FakeList()
    fake._reset_scroll_cooldown()
    assert fake.loads == 1, "冷却结束时必须补发一次「加载更多」"
    assert fake.timers and fake.timers[-1][0] == fake._SCROLL_COOLDOWN


def test_pending_load_more_intent_dropped_when_nothing_more():
    """已经没有更多历史时，冷却结束不得凭空发请求。"""
    fake = _FakeList(has_more=False)
    fake._reset_scroll_cooldown()
    assert fake.loads == 0
