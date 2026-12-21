"""MessageList 的滚动切片：贴底姿势、上滑翻页触发、翻页后的视口保全。

从 `message_list.py` 拆出，只为守住「每个源文件 ≤500 行」的门禁。

三件事必须一起看，它们互相咬合：

1. **贴底**（``_user_scrolled_up``）—— 用户上滑看历史时，流式新内容不得把他拽回底部；
2. **上滑翻页**（``_check_scroll_position``）—— 轮询 ``scroll_y``，到顶且有更多历史时触发；
3. **翻页后保位**（``_hold_anchor``）—— 「加载更多」把更早的一页插到顶部，内容是在
   视口**上方**变长；不保位的话 ``scroll_y`` 会被压回 0，用户正在读的那一行跑掉，而且
   「``_prev_scroll_y > 2`` 才算用户主动上滑」的判据再也武装不起来 —— 表现为
   **「上拉不能加载更多」**（必须先滚下去再滚上来，或者干脆翻不动）。

保位为什么不能用「一次算完的 ``max_scroll_y`` 差值」：卡片 mount 之后虚拟高度会分几帧
才收敛（先按原始 payload 排一遍版，再按解析后的正文收缩），中间会冒出一个偏大的高度；
一次性平移会把目标算到「虚拟底部」，等高度缩回去时已经被 clamp 到真实底部 ——
反而把用户甩到最新消息。所以 ``_hold_anchor`` 改成**增量跟踪内容高度**，盯到稳定为止。

细节：``_SCROLL_COOLDOWN`` 的 1 秒限流不能吞掉用户意图。用户在冷却窗口内滚到顶部时
``_prev_scroll_y`` 已经被记成 0，冷却结束后判据再也不会成立，所以这里用
``_pending_load_more`` 把「想翻页」记下来，限流一结束立刻补一次。
"""

from __future__ import annotations

from textual.containers import ScrollableContainer

from broca_tui.widgets.message.message_list_concise import CONCISE_RENDER_LIMIT
from broca_tui.widgets.message.message_list_modes import DETAIL_RENDER_LIMIT

__all__ = ["MessageListScrollMixin"]

#: 保位校准的时间参数：卡片 mount 后的虚拟高度分几帧才收敛（先按原始 payload 排一遍、
#: 再按解析后的正文收缩），所以按 20ms 的节奏盯 15 次（≈0.3s），直到高度稳定为止。
_ANCHOR_SETTLE_INTERVAL = 0.02
_ANCHOR_SETTLE_TICKS = 15

#: 内容被整体重建后，接下来几轮轮询只「重取基准」、不做上滑判定（0.3s/轮 ≈ 0.9s）。
_REBASELINE_TICKS = 3

#: 「贴底」容差（行）。滚动位置与 ``max_scroll_y`` 差这么几行仍算在底部 —— 换行重排、
#: 边框/边距的计算误差都会带来 1~2 行的抖动，卡太死会频繁误判。
_BOTTOM_TOLERANCE = 2


class MessageListScrollMixin:
    """滚动姿态与翻页触发（由 :class:`MessageList` 装配）。"""

    # -- 渲染窗口（尾部窗口）的「上滑揭示」 ----------------------------------

    def _has_hidden_items(self) -> bool:
        """当前渲染窗口之外是否还有更早的数据（已加载但被尾部窗口挡掉）。"""
        if getattr(self, "_display_mode", "concise") == "detail":
            return bool(getattr(self, "_has_hidden_messages", False))
        return bool(getattr(self, "_has_hidden_turns", False))

    def _reveal_more_local(self) -> bool:
        """把尾部窗口往前再放一窗（揭示已加载但还没渲染的更早项）。

        返回 ``True`` 表示本次「加载更多」由本地揭示满足，不需要去服务器翻页。
        只有本地没有更早的数据（窗口已顶到数据源头部）时才返回 ``False``，让上层
        走真正的翻页请求。
        """
        if not self._has_hidden_items():
            return False
        detail = getattr(self, "_display_mode", "concise") == "detail"
        if detail:
            before = getattr(self, "_detail_window_start", 0)
            new = max(0, before - DETAIL_RENDER_LIMIT)
            if new >= before:
                return False
            self._detail_window_start = new
            self._render_message_cards(auto_scroll=False)
            # 贴底规则可能把窗口又推回尾部（内容装得下视口时）：那并没有真的揭示出
            # 更早的消息，返回 False 让上层走服务器翻页、也避免每次轮询空转重渲染。
            return getattr(self, "_detail_window_start", before) < before
        before = getattr(self, "_concise_window_start", 0)
        new = max(0, before - CONCISE_RENDER_LIMIT)
        if new >= before:
            return False
        self._concise_window_start = new
        self._render_turn_cards(auto_scroll=False)
        return getattr(self, "_concise_window_start", before) < before

    # -- 翻页 prepend 的判定 ------------------------------------------------

    @staticmethod
    def _prepended_count(previous_keys: list, desired_keys: list) -> int:
        """``desired_keys`` 在「原来第一项」之前插入了多少个新项（0 = 没有 prepend）。

        这是「内容是在视口上方变长」的唯一可靠信号：追加（append）落在视口下方，
        不能动滚动位置；插入到顶部（翻页）必须补位。
        """
        if not previous_keys or not desired_keys:
            return 0
        first = previous_keys[0]
        if first is None:
            return 0
        try:
            return desired_keys.index(first)
        except ValueError:
            # 原来第一项已经不在了（整页重载 / 撤销）：不是 prepend，按新内容贴底
            return 0

    # -- 视口锚点 -----------------------------------------------------------

    def _capture_anchor(self) -> int | None:
        """翻页**之前**记下当前 ``max_scroll_y``（内容高度的基准）。

        Returns:
            翻页前的 ``max_scroll_y``；拿不到滚动容器时返回 ``None``（此时不保位）。
        """
        try:
            scroll = self.query_one("#turn-scroll", ScrollableContainer)
        except Exception:
            return None
        return int(scroll.max_scroll_y)

    def _hold_anchor(self, before_max: int | None) -> None:
        """翻页 prepend 后把视口一起下推，保住用户正在读的那一行。

        做法是**增量跟踪内容高度**：每次看 ``max_scroll_y`` 比上次多了多少，就把目标
        位置同步推多少，一直盯到高度稳定为止。

        为什么不一次算完：卡片 mount 之后虚拟高度会分好几帧收敛（先按原始 payload
        排一遍版、再按解析后的正文收缩），中间会出现一个偏大的高度。一次性拿增长量
        平移会把目标算到「虚拟底部」，等高度缩回去时已经被 clamp 到真实底部 ——
        用户反而被甩到最新消息。增量跟踪对**先涨后缩**同样成立，最终落点与真实增长一致。

        Args:
            before_max: 翻页前的 ``max_scroll_y``（见 :meth:`_capture_anchor`）。
        """
        if before_max is None:
            return
        try:
            scroll = self.query_one("#turn-scroll", ScrollableContainer)
        except Exception:
            return

        target = int(scroll.scroll_y)
        state = {"max": before_max, "left": _ANCHOR_SETTLE_TICKS}

        def _tick() -> None:
            nonlocal target
            state["left"] -= 1
            self._anchor_settling = max(state["left"], 0)
            try:
                current_max = int(scroll.max_scroll_y)
            except Exception:
                self._anchor_settling = 0
                return
            growth = current_max - state["max"]
            if growth:
                # 累积到「意图位置」上，再按当前真实上限裁剪：高度先涨后缩也能落对
                state["max"] = current_max
                target = max(0, target + growth)
            wanted = min(target, current_max)
            if scroll.scroll_y != wanted:
                scroll.scroll_to(y=wanted, animate=False)
            if state["left"] <= 0:
                # 轮询用 ``_prev_scroll_y`` 判「用户主动上滑」：补位后必须刷新它，
                # 否则归零的现值会让下一次上滑被当成初始加载而不再翻页
                self._prev_scroll_y = scroll.scroll_y
                self._prev_max_scroll_y = scroll.max_scroll_y
                return
            self.set_timer(_ANCHOR_SETTLE_INTERVAL, _tick)

        # 内容高度的新值要等布局跑完才算得出来：下一帧起，每 20ms 校一次
        self.call_after_refresh(_tick)

    # -- 轮询：贴底 / 上滑翻页 ----------------------------------------------

    def _note_content_rebuilt(self) -> None:
        """内容被**整体重建**（换渲染器 / 撤销后重载 / 空态占位）：通知轮询重取基准。

        重建会把 ``scroll_y`` 一把压回顶部，而轮询分辨「用户上滑」的唯一依据就是
        「位置变小了」。不在这里打招呼，重建那一跳就会被记成「用户在看历史」，
        贴底从此失效 —— 用户看到的正是「新消息来了列表不动、底部一片空白」。
        """
        self._scroll_rebaseline_ticks = _REBASELINE_TICKS

    def _check_scroll_position(self) -> None:
        """周期检查滚动位置：贴底状态、布局补滚、上滑翻页。

        Textual 不会为程序化滚动发 Scroll 事件，只能轮询 ``scroll_y``。
        """
        # 翻页保位正在校准内容高度：这时量到的 ``max_scroll_y`` 是中间态，轮询插手
        # 只会把视口拽到底部（保位结束后会自己刷新 ``_prev_*``）。
        if getattr(self, "_anchor_settling", 0) > 0:
            return

        # 用户正在拖选（mouse_down→mouse_up 之间）时绝不能自动滚动：Textual 的单控件
        # 选区把偏移存成「控件本地坐标」，而 mouse_up 那一刻才用当时的屏幕坐标反查
        # 本地行号 —— 拖选途中若因内容增高（流式追加 / 刚渲染完）把列表滚到底，回复
        # 控件被整体上移，同一个屏幕行就落到完全不同的本地行，选区终点算错、高亮
        # 铺到拖拽范围之外（bug：「高亮出现在拖动范围前面」）。
        if getattr(self.screen, "_selecting", False):
            return

        try:
            scroll = self.query_one("#turn-scroll", ScrollableContainer)
        except Exception:
            return

        current_scroll_y = scroll.scroll_y
        max_scroll_y = scroll.max_scroll_y

        # 内容刚被整体重建（位置会被压回顶部）：这一轮只把基准换成新值，
        # 不做「有没有变小」的判定，否则重建本身就等于一次「用户上滑」。
        # 但「贴底」姿态要保住：重建后内容高度也是刚定下来的，这一滚正好落在真实底部，
        # 不能因为「基准已经换成新值、看不出增长」就停在离底部一两行的位置。
        if getattr(self, "_scroll_rebaseline_ticks", 0) > 0:
            self._scroll_rebaseline_ticks -= 1
            if not self._user_scrolled_up and self.auto_scroll:
                # 已经贴底时是一次空操作；差一两行也要补上 —— 重建后
                # 「基准已经是新值」，后面再也看不出「增长」了。
                scroll.scroll_end(animate=False)
                current_scroll_y = scroll.scroll_y
            self._prev_scroll_y = current_scroll_y
            self._prev_max_scroll_y = max_scroll_y

        at_bottom = (
            current_scroll_y >= max_scroll_y - _BOTTOM_TOLERANCE
            if max_scroll_y > 0
            else True
        )

        # 「用户主动上滑」的唯一判据：``scroll_y`` 相对上次观察**真的变小了**。
        # 不能写成 ``not at_bottom``：内容变高（流式追加 / 换行重排 / 卡片展开）时
        # 这一帧本来就还没贴回底部，但用户根本没动过。一旦把它记成「上滑」，贴底就
        # 永久失效，最新的字全跑到视口下方 —— 流式输出快的时候尤其容易触发（渲染
        # 一慢，高度增长就跑在滚动前面），表现为「列表卡在中间、底部像是没内容」。
        # Textual 不为程序化滚动发 Scroll 事件，只能靠「位置有没有变小」来分辨。
        #
        # 但「位置变小」还有一个非用户的来源：内容**变短**（撤销 / 折叠卡片 / 换行
        # 重排）时 Textual 会把 ``scroll_y`` 夹回新的上限。那是一次夹取、落点就是
        # 新的底部，不能当成上滑，否则拖着流式内容一起失控。
        shrunk = max_scroll_y < self._prev_max_scroll_y - _BOTTOM_TOLERANCE
        clamped = shrunk and at_bottom
        if current_scroll_y < self._prev_scroll_y - _BOTTOM_TOLERANCE and not clamped:
            self._user_scrolled_up = True
        elif at_bottom:
            self._user_scrolled_up = False

        # 内容变高了（换渲染器 / 侧栏开合 / 换行重排 / 流式追加）且用户没在翻历史 →
        # 这是**布局变化**，不是用户上滑：自动补滚到底。
        # 注意不要再叠「``current <= prev_max``」这个条件：滚动位置可能已经被本帧的
        # 渲染提前推了一段，它一成立不了就再也不补滚了。
        if (
            max_scroll_y > self._prev_max_scroll_y
            and not self._user_scrolled_up
            and self.auto_scroll
        ):
            scroll.scroll_end(animate=False)
            current_scroll_y = scroll.scroll_y
        self._prev_max_scroll_y = max_scroll_y

        # 到顶判据：用 _prev_scroll_y 区分「初始加载 scroll_y=0」和「用户主动滚到顶部」
        # - 初始加载：prev=0, current=0 → is_at_top=False（prev 没有 > 0）
        # - 用户滚回顶部：prev=12, current=0 → is_at_top=True（prev 曾 > 0）
        # - 内容没占满一页（max_scroll_y=0）：初始加载完成后即可触发，否则永远翻不动
        if max_scroll_y <= 0:
            is_at_top = current_scroll_y <= 0 and self._initial_loaded
        else:
            is_at_top = current_scroll_y <= 0 and self._prev_scroll_y > 2
        self._prev_scroll_y = current_scroll_y

        wants_more = bool(
            is_at_top
            and (self.has_more or self._has_hidden_items())
            and self._on_load_more_turns
            and self._initial_loaded
            and not self.loading
            and not self.loading_more
        )
        if not wants_more:
            self._pending_load_more = False
            return
        if self._scroll_cooldown_active:
            # 限流窗口内不重复发请求，但要把意图记住（否则就永远丢了）
            self._pending_load_more = True
            return
        self._trigger_load_more()

    def _trigger_load_more(self) -> None:
        """发一次「加载更多」并开启限流窗口。"""
        self._pending_load_more = False
        # 先看本地尾部窗口外还有没有已加载的更早项：有就直接揭示（不再请求服务器），
        # 否则才去服务器翻页。揭示要重排卡片，靠 `_hold_anchor` 把视口钉住。
        if self._reveal_more_local():
            return
        self._scroll_cooldown_active = True
        if self._on_load_more_turns:
            self._on_load_more_turns()
        self.set_timer(self._SCROLL_COOLDOWN, self._reset_scroll_cooldown)

    def _reset_scroll_cooldown(self) -> None:
        """限流窗口结束：如果这期间用户还停在顶部想翻页，补一次。"""
        self._scroll_cooldown_active = False
        if not self._pending_load_more:
            return
        self._pending_load_more = False
        if self.has_more and not self.loading and not self.loading_more:
            self._trigger_load_more()
