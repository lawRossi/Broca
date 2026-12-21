"""MessageList 的显示模式切片（**简洁 / 明细两套渲染**）。

从 `message_list.py` 拆出，只为守住「每个源文件 ≤500 行」的门禁。
两个渲染器（:class:`TurnCard` 一轮一卡 / :class:`MessageCard` 一条一卡）都靠
``#turn-area`` 这一个容器挂载，切换时清掉另一套残留卡片，避免两套混排。

调用方只需 ``set_display_mode()`` / ``set_messages()``，不用关心内部重建策略：
按 ``message_id`` 前缀对齐的部分一律**原地更新**，流式增量不会重建 DOM、不闪。
"""

from __future__ import annotations

from textual.containers import ScrollableContainer, Vertical
from textual.widgets import Label

from broca_tui.widgets.message.message_card import MessageCard
from broca_tui.widgets.message.message_card_model import message_turn_id

__all__ = ["DETAIL_RENDER_LIMIT", "MessageListModesMixin"]

#: 明细模式贴底时一次最多渲染多少张消息卡片（尾部窗口）。
#:
#: 切换显示模式（简洁 ↔ 明细）会换掉整列卡片：旧实现把 ``self._messages`` 全量
#: mount 一遍，卡片数一多（长会话 + 运行中 turn 累积的实时消息）切换就要几秒，
#: 期间流式输出被阻塞。改成尾部窗口后，切换只 mount 最近这么多张；更早的消息由
#: 「上滑」逐窗揭示（见 ``message_list_scroll._reveal_more_local``）。运行中的 turn
#: 永远在列表尾部，因此一定落在窗口内。
DETAIL_RENDER_LIMIT = 30


class MessageListModesMixin:
    """显示模式状态 + 明细模式渲染（由 :class:`MessageList` 装配）。"""

    @property
    def display_mode(self) -> str:
        """当前显示模式（``concise`` / ``detail``）。"""
        return self._display_mode

    def set_display_mode(self, mode: str) -> None:
        """切换显示模式并重绘（两侧数据都保留，不清空）。"""
        normalized = "detail" if mode == "detail" else "concise"
        if normalized == self._display_mode:
            return
        self._display_mode = normalized
        # 换渲染器 = 整列卡片换掉：位置会被 Textual 压回顶部，告诉轮询重取基准
        self._note_content_rebuilt()
        # 切模式是**显式用户动作**：一律回到最新内容（对齐 Web 切换后贴底）。
        # 注意只有这里重置上滑标记 —— `set_messages` 每次流式增量都会调用，
        # 在那里重置会把正在上翻历史查看的用户反复拽回底部。
        self._user_scrolled_up = False
        self.set_class(normalized == "detail", "display-detail")
        self.set_class(normalized == "concise", "display-concise")
        self._render_current_mode(auto_scroll=True)
        # 换渲染器要卸载旧卡片、mount 新卡片、重新算换行 —— 内容高度分几趟才定下来，
        # 渲染里的即时 ``scroll_end`` 会停在**旧**的 max_scroll_y 上（表现为「切完没贴底」）。
        # 这里补一次「下一帧刷新后」+「稍后再兜一次」，与 `_render_turn_cards` 的补滚同思路。
        self.call_after_refresh(self.scroll_to_bottom)
        self.set_timer(0.05, self.scroll_to_bottom)

    def set_messages(
        self,
        messages: list[dict],
        agent_name_map: dict[str, str] | None = None,
        render: bool = True,
    ) -> None:
        """替换明细模式的消息列表。

        Args:
            messages: 消息字典列表（已按 agent 勾选过滤，判据见 `core/message_filter.py`）
            agent_name_map: agent_id → 显示名
            render: 是否立即重绘。简洁模式下调用方通常紧跟一次
                ``set_turn_summaries``（那才是触发渲染的那一次），此时传 False 避免
                同一次 store 变更渲染两遍。
        """
        self._messages = list(messages or [])
        if agent_name_map is not None:
            self._agent_name_map = dict(agent_name_map)
        if self._messages:
            self._initial_loaded = True
        self._sync_list_header()
        if not render:
            return
        self._render_current_mode(auto_scroll=True)

    def _render_current_mode(self, auto_scroll: bool = True) -> None:
        """按当前模式选择渲染器。

        注意**不能**叫 ``_render``：那是 Textual ``Widget._render()`` 的钩子
        （返回 Rich Visual），覆盖它会让整个 widget 渲染出 ``None`` → 崩溃。
        """
        self._sync_list_header()
        if self._display_mode == "detail":
            self._render_message_cards(auto_scroll=auto_scroll)
        else:
            self._render_turn_cards(auto_scroll=auto_scroll)

    def _render_message_cards(self, auto_scroll: bool = True) -> None:
        """渲染明细模式：一条消息一张卡，按 ``message_id`` 就地更新。

        对账以 ``message_id`` 为 key（不是从头做前缀比较）：上滑翻页把更早的一页插到
        列表**头部**时，只有新增的那几张卡会 mount，已有卡片（连同展开状态）原地保留。
        前缀重排的写法会在这里把整列表拆掉重建 —— 既慢，又会把滚动位置压回顶部，
        连带把「上滑继续翻页」的判据一起清掉（表现为「上拉不能加载更多」）。
        """
        try:
            area = self.query_one("#turn-area", Vertical)
            scroll = self.query_one("#turn-scroll", ScrollableContainer)
        except Exception:
            return

        if not self._messages:
            self._detail_window_start = 0
            self._has_hidden_messages = False
            area.remove_children()
            area.mount(Label(self._empty_text(), classes="empty-message"))
            self._note_content_rebuilt()
            return

        # 尾部窗口：贴底时只渲染最后 DETAIL_RENDER_LIMIT 条（切换 / 流式都不 mount
        # 全量卡片，流式每帧的布局也就 O(limit)）；用户上滑读历史时**冻结**起点、
        # 只增不减 —— 既不把正在读的卡片滑掉，又能在上滑到顶时由
        # ``_reveal_more_local`` 逐窗揭示更早的已加载消息。
        total = len(self._messages)
        if self._user_scrolled_up:
            start = min(self._detail_window_start, total)
            # 数据被整体替换（撤销 / 清空）后旧起点可能越过新长度：回落到尾部
            if total and start >= total:
                start = max(0, total - DETAIL_RENDER_LIMIT)
        else:
            start = max(0, total - DETAIL_RENDER_LIMIT)
        self._detail_window_start = start
        self._has_hidden_messages = start > 0
        visible = self._messages[start:]

        # 跳过已投递 Prune 的卡片（同一 tick 里可能连渲染两次）
        existing = [
            child
            for child in area.children
            if isinstance(child, MessageCard) and not getattr(child, "_pruning", False)
        ]
        other_children = [
            child for child in area.children if not isinstance(child, MessageCard)
        ]
        for child in other_children:
            child.remove()

        before = self._capture_anchor()
        desired_ids = [message.get("message_id") for message in visible]
        prepended = self._prepended_count(
            [card.message.get("message_id") for card in existing], desired_ids
        )
        # 用户正在读历史时才需要保位；贴底时由下面的自动贴底逻辑接管。
        keep_anchor = bool(prepended) and self._user_scrolled_up

        # 注意：`Widget.remove()` 只是投递 Prune 消息，`area.children` 在本次事件循环里
        # **还留着**即将消失的卡片。因此「留下谁、插在哪张卡前面」必须记在本地列表里，
        # 不能反复用 `area.children` 当前值（否则会把同一张卡插出两份）。
        wanted = set(desired_ids)
        survivors = [
            card
            for card in existing
            if card.message.get("message_id") in wanted
        ]
        survivor_ids = [card.message.get("message_id") for card in survivors]
        # 顺序兜底：key 对齐只保证「在不在」；顺序若被打乱（撤销 / 历史重排）就整体重建
        if survivor_ids != [mid for mid in desired_ids if mid in set(survivor_ids)]:
            for card in survivors:
                card.remove()
            survivors = []
            self._note_content_rebuilt()
        else:
            for card in existing:
                if card not in survivors:
                    card.remove()

        by_id = {
            card.message.get("message_id"): card
            for card in survivors
            if card.message.get("message_id")
        }
        # 运行中的轮次 id：其消息不得显示撤销入口（对齐简洁模式 TurnCard 只在终态暴露撤销）。
        running_turn_ids = self._running_turn_ids()
        cursor = 0  # 下一个「留下来的卡片」在 survivors 里的下标
        for message in visible:
            message_id = message.get("message_id")
            turn_id = message_turn_id(message)
            undo_blocked = bool(turn_id) and turn_id in running_turn_ids
            card = by_id.get(message_id) if message_id else None
            if card is not None:
                card.update_message(message, self._agent_name_map)
                card.set_undo_blocked(undo_blocked)
                cursor += 1
                continue
            anchor = survivors[cursor] if cursor < len(survivors) else None
            area.mount(
                MessageCard(
                    # 传**源字典本身**（构造时会内部浅拷贝）：卡片用它的身份做
                    # 「这条消息有没有变」的判据（见 `MessageCard.update_message`），
                    # 这里再包一层 `dict(...)` 会让刚挂上来的卡立刻被判成「变了」，
                    # 白白整卡重画一遍 —— 流式高峰期一帧里全是新卡。
                    message=message,
                    agent_name_map=self._agent_name_map,
                    undo_enabled=getattr(self, "_undo_enabled", False),
                    undo_blocked=undo_blocked,
                    current_agent_id=getattr(self, "_current_agent_id", ""),
                ),
                before=anchor,
            )

        if keep_anchor:
            # 翻页 prepend：内容在视口上方变长，把视口挪回去，保住用户正在读的那行
            self._hold_anchor(before)
            return

        if auto_scroll and self.auto_scroll and not self._user_scrolled_up:
            scroll.scroll_end(animate=False)
            self.set_timer(
                0.01,
                lambda: self._safe_scroll_end(),
            )

    def _safe_scroll_end(self) -> None:
        # 拖选途中不滚动（同上：避免选区终点因控件被滚动而错位）。
        if getattr(self.screen, "_selecting", False):
            return
        try:
            self.query_one("#turn-scroll", ScrollableContainer).scroll_end(animate=False)
        except Exception:
            pass
