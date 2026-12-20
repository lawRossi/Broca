"""简明模式渲染：turn 卡片与独立错误/系统消息合成一条时间线。

对齐 Web ``packages/features/src/components/message/MessageList.vue`` 的简洁模式：

* 卡片顺序由 :mod:`broca_tui.core.turn_order` 决定（进行中恒在最后、终态按结束时间）；
* 独立的错误 / 系统消息（``error`` / ``agent_error`` / ``agent_system_message``）
  **永远排在自己那张卡片的下方**（归属判据见 :mod:`broca_tui.core.turn_timeline`）；
* 复用同一个 DOM 节点做 in-place 更新：流式增量不重建、不闪；只有 key
  （``turn:<id>`` / ``msg:<id>``）变化的节点才新建。

本模块只负责「数据 → 子节点」的对齐；滚动贴底与空状态文案在 ``message_list.py``。
"""

from __future__ import annotations

import copy
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from textual.containers import Vertical

from broca_tui.core.turn_timeline import (
    TimelineItem,
    message_key,
    timeline_items,
    turn_key,
)
from broca_tui.widgets.message.message_card import MessageCard
from broca_tui.widgets.message.turn_card import TurnCard

__all__ = ["CONCISE_RENDER_LIMIT", "MessageListConciseMixin", "item_key"]

#: 简洁模式贴底时一次最多渲染多少个时间线节点（turn 卡 + 独立系统/错误卡）。
#:
#: 与明细模式同一个尾部窗口思路（见 ``message_list_modes.DETAIL_RENDER_LIMIT``）：
#: 明细 → 简洁切换会重建整列 TurnCard，长会话里 turn 一多就慢；改成尾部窗口后只
#: mount 最近这么多张，更早的由「上滑」逐窗揭示。运行中的 turn 排在时间线末尾
#: （:mod:`broca_tui.core.turn_order`），因此一定在窗口内。
CONCISE_RENDER_LIMIT = 20

#: 空状态文案（与 Web ``emptyStateMessage`` 同一套分支）。
EMPTY_CONNECTING = "正在自动连接..."
EMPTY_CONCISE = "暂无轮次数据，请先发送消息"
EMPTY_DETAIL = "已连接，等待消息..."
EMPTY_NO_SESSION = "还没有会话，请先创建或选择一个会话。"


def item_key(widget: Any) -> str | None:
    """DOM 节点的稳定 key（与 :mod:`broca_tui.core.turn_timeline` **同源**）。

    必须复用 ``turn_key`` / ``message_key``：两边各写一套格式（曾经是 ``turn-`` 与
    ``turn:``）时，``_reconcile_children`` 的 key 永远对不上，等于每次渲染都把整列
    卡片拆掉重建 —— 卡顿、丢展开状态，连「翻页后保住视口」的判据都没了。
    """
    if isinstance(widget, TurnCard):
        return turn_key(widget._turn.turn_id)
    if isinstance(widget, MessageCard):
        return message_key(widget.message)
    return None


@dataclass
class _Spec:
    """一条期望的子节点：如何创建、如何就地更新。"""

    key: str
    create: Callable[[], Any]
    update: Callable[[Any], None]


class MessageListConciseMixin:
    """简洁模式的时间线渲染（由 :class:`MessageList` 装配）。"""

    def _standalone_messages(self) -> list[dict[str, Any]]:
        """明细数据源里属于时间线的独立错误 / 系统消息。"""
        return list(getattr(self, "_messages", None) or [])

    def _concise_timeline(self) -> list[TimelineItem]:
        return timeline_items(
            list(getattr(self, "_turn_summaries", None) or []),
            self._standalone_messages(),
        )

    def _render_turn_cards(self, auto_scroll: bool = True) -> None:
        """渲染简洁模式时间线（turn 卡片 + 独立错误/系统消息）。"""
        try:
            area = self.query_one("#turn-area", Vertical)
        except Exception:
            return

        items = self._concise_timeline()
        if not items:
            self._concise_window_start = 0
            self._has_hidden_turns = False
            area.remove_children()
            area.mount(self._empty_label())
            self._note_content_rebuilt()
            return

        # 尾部窗口：贴底时只渲染时间线最后 CONCISE_RENDER_LIMIT 项；用户上滑读历史时
        # 冻结起点、只增不减（同明细模式）。窗口外仍有更早项时置 ``_has_hidden_turns``，
        # 供滚动逻辑「上滑揭示」（先揭示本地已加载的，再去服务器翻页）。
        total = len(items)
        if self._user_scrolled_up:
            start = min(self._concise_window_start, total)
            if total and start >= total:
                start = max(0, total - CONCISE_RENDER_LIMIT)
        else:
            start = max(0, total - CONCISE_RENDER_LIMIT)
        self._concise_window_start = start
        self._has_hidden_turns = start > 0

        # 空状态占位符先清掉
        for child in [c for c in area.children if item_key(c) is None]:
            child.remove()

        # 先按**完整**时间线算 specs（闭包很便宜），再切窗口：这样窗口首张卡的
        # ``consecutive_agent`` 仍按它真正的上一张算，不会因切片丢掉间距判据。
        specs = self._concise_specs(items)
        visible_specs = specs[start:]

        before = self._capture_anchor()
        prepended = self._prepended_count(
            [item_key(child) for child in area.children if item_key(child)],
            [spec.key for spec in visible_specs],
        )
        # 用户正在读历史时，「加载更多」把更早的卡片插到顶部后要保住视口（见
        # `message_list_scroll.py`：不保位会让上滑翻页的判据再也武装不起来）
        keep_anchor = bool(prepended) and self._user_scrolled_up

        self._reconcile_children(area, visible_specs)
        if keep_anchor:
            self._hold_anchor(before)
            return
        self._auto_scroll_bottom(auto_scroll)

    def _concise_specs(self, items: list[TimelineItem]) -> list[_Spec]:
        agent_name_map = getattr(self, "_agent_name_map", None)
        undo_enabled = bool(getattr(self, "_undo_enabled", False))
        current_agent_id = getattr(self, "_current_agent_id", "")
        specs: list[_Spec] = []
        previous_agent_id: str | None = None
        for item in items:
            if item.kind == "turn" and item.turn is not None:
                turn = item.turn
                consecutive = turn.agent_id == previous_agent_id
                previous_agent_id = turn.agent_id
                specs.append(
                    _Spec(
                        key=item.key,
                        create=(
                            lambda turn=turn, consecutive=consecutive: TurnCard(
                                turn=copy.deepcopy(turn),
                                agent_name_map=agent_name_map,
                                consecutive_agent=consecutive,
                                undo_enabled=undo_enabled,
                            )
                        ),
                        update=(
                            lambda card, turn=turn, consecutive=consecutive: (
                                setattr(card, "_consecutive_agent", consecutive),
                                card.set_undo_enabled(undo_enabled),
                                card.update_turn(turn, agent_name_map),
                            )
                        ),
                    )
                )
                continue
            if item.message is not None:
                message = item.message
                specs.append(
                    _Spec(
                        key=item.key,
                        create=(
                            # 同上：传源字典本身，卡片靠它的身份判断内容有没有变
                            # `timeline-card`：本卡与 TurnCard 同列混排，要靠这个 class
                            # 拿到与 turn 卡片一致的外边距 / 内边距（见 message_card_css）
                            lambda message=message: MessageCard(
                                message=message,
                                agent_name_map=agent_name_map,
                                undo_enabled=undo_enabled,
                                current_agent_id=current_agent_id,
                                classes="timeline-card",
                            )
                        ),
                        update=(
                            lambda card, message=message: card.update_message(
                                message, agent_name_map
                            )
                        ),
                    )
                )
        return specs

    def _reconcile_children(self, area: Vertical, specs: list[_Spec]) -> None:
        """按 key 对齐子节点：命中则就地更新，否则新建并插到正确位置。

        注意 ``Widget.remove()`` 只是投递 Prune 消息，``area.children`` 在本次事件循环
        内**仍留着**即将消失的卡片。所以「谁留下、插在哪张卡前面」只能记在本地列表里，
        反复读 ``area.children`` 当前值会把同一张卡插出两份。
        """
        desired_keys = [spec.key for spec in specs]
        wanted = set(desired_keys)
        by_key: dict[str, Any] = {}
        survivors: list[Any] = []
        for child in area.children:
            key = item_key(child)
            if key is None or getattr(child, "_pruning", False):
                continue
            if key in wanted and key not in by_key:
                by_key[key] = child
                survivors.append(child)
            else:
                child.remove()

        # 顺序兜底：key 对齐只保证「在不在」；顺序若被打乱就整体重建
        survivor_order = [item_key(child) for child in survivors]
        if survivor_order != [key for key in desired_keys if key in by_key]:
            for child in survivors:
                child.remove()
            survivors = []
            by_key = {}
            self._note_content_rebuilt()

        cursor = 0  # 下一个「留下来的节点」在 survivors 里的下标
        for spec in specs:
            current = by_key.get(spec.key)
            if current is not None:
                spec.update(current)
                cursor += 1
                continue
            anchor = survivors[cursor] if cursor < len(survivors) else None
            area.mount(spec.create(), before=anchor)

    def _empty_label(self) -> Any:
        """空状态占位（文案按连接状态与显示模式分支，对齐 Web）。"""
        from textual.widgets import Label

        return Label(self._empty_text(), classes="empty-message")

    def _empty_text(self) -> str:
        if getattr(self, "_session_id", ""):
            if not getattr(self, "_connected", False):
                return EMPTY_CONNECTING
            return EMPTY_DETAIL if self.display_mode == "detail" else EMPTY_CONCISE
        return EMPTY_NO_SESSION
