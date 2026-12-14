"""历史加载与对账（**分页取数**职责）。

只负责「从 API 拉 → 交给 turns 合并」，不持有渲染状态。

**逐条对齐 Web ``packages/features/src/stores/turnsSlice.ts`` 的 ``loadTurnHistory``**：

* 一页 :data:`TURN_PAGE_SIZE` 条（与 Web 同一个 ``TURN_PAGE_SIZE``）；
* 一次加载最多连翻 :data:`MAX_TURN_PAGING_PAGES` 页，判据是**可见 turn**
  （整页都被取消勾选的 agent 占满时不能停在原地）；
* 已渲染的列表始终是合并基准：分页取回的是**更早**的一页，只能合并不能替换；
  同名 turn 以本地实时状态为准（它带着流式内容 / reasoning / 进行中的时长）；
* 游标只在换会话 / 显式重置时归零；同会话刷新必须保留翻页进度，否则「加载更多」
  会拉到已渲染的一页（看起来点了没反应）；
* 游标按后端 ``next_skip`` 前进并保证单调（内部子 agent 的 turn 附加在每页里但不
  占配额，用行数推进会整页跳过主 agent 的 turn）。
"""

import time
from typing import Any

from broca_tui.core.models import TurnSummary
from broca_tui.core.turn_order import parse_iso_timestamp, sort_turns

__all__ = [
    "MAX_TURN_PAGING_PAGES",
    "RECONCILE_MIN_LIMIT",
    "TURN_PAGE_SIZE",
    "turn_summary_from_row",
]

#: 简洁模式一页拉多少条 turn（对齐 Web ``TURN_PAGE_SIZE``）。
TURN_PAGE_SIZE = 5

#: 单次加载最多连翻几页（对齐 Web ``MAX_TURN_PAGING_PAGES``）。
MAX_TURN_PAGING_PAGES = 20

#: 对账一次性最多拉多少行（对齐 Web ``Math.max(5, activeIds.length)``）。
RECONCILE_MIN_LIMIT = 5


def turn_summary_from_row(row: dict[str, Any]) -> TurnSummary:
    """把 ``GET /session/{id}/turns`` 的一行映射成 :class:`TurnSummary`。

    取值口径与 Web ``fetchTurnPage`` 一致：
    * ``status``：``error`` 保持 error；没有 ``ended_at`` 视为 active；其余 completed；
    * ``is_active``：后端给了就以它为准，否则按「没有 ended_at」推断；
    * 结束时间 ``ended_at`` 是排序的权威依据（``started_at`` 为空的老数据只能靠它）；
    * 「当前调用」相关字段一律从空开始（实时归并才有），但历史快照里的
      ``current_file_path`` / ``current_todo_list`` 照常带上。
    """
    started_at = parse_iso_timestamp(row.get("started_at"))
    ended_at = parse_iso_timestamp(row.get("ended_at"))
    raw_status = str(row.get("status") or "")
    is_active = row.get("is_active")
    if is_active is None:
        is_active = ended_at is None
    if raw_status == "error":
        status = "error"
    elif ended_at is None:
        status = "active"
    else:
        status = "completed"

    tool_stats = [
        {
            "tool_name": stat.get("tool_name") or stat.get("toolName") or "",
            "count": int(stat.get("count") or 0),
        }
        for stat in (row.get("tool_call_stats") or [])
        if isinstance(stat, dict)
    ]
    user_messages = list(row.get("user_messages") or [])
    if not user_messages and row.get("user_message"):
        user_messages = [row["user_message"]]
    from_agent = list(row.get("user_messages_from_agent") or [])
    while len(from_agent) < len(user_messages):
        from_agent.append(False)
    user_files = row.get("user_files")

    return TurnSummary(
        turn_id=str(row.get("turn_id") or ""),
        sequence_number=int(row.get("sequence_number") or 0),
        agent_id=str(row.get("agent_id") or ""),
        agent_name=str(row.get("agent_name") or "Unknown"),
        user_message=row.get("user_message"),
        user_messages=user_messages,
        user_message_from_agent=from_agent[: len(user_messages)],
        user_files=list(user_files or []) if isinstance(user_files, list) else [],
        status=status,
        current_tool=None,
        current_file_path=row.get("current_file_path"),
        current_tool_call_id=None,
        current_todo_list=list(row.get("current_todo_list") or []),
        total_duration=float(row.get("duration_seconds") or 0.0),
        total_steps=int(row.get("total_steps") or 0),
        tool_call_stats=tool_stats,
        final_response=str(row.get("final_response") or ""),
        reasoning_content="",
        is_active=bool(is_active),
        started_at=started_at if started_at is not None else time.time() * 1000,
        ended_at=ended_at if ended_at is not None else 0.0,
        created_at=str(row.get("created_at") or ""),
        last_message_id=row.get("last_message_id"),
        changed_files=row.get("changed_files"),
    )


class ChatHistoryMixin:
    """历史加载与对账（**分页取数**职责）。"""

    async def load_history(self, is_load_more: bool = False):
        """Load message history (简洁模式: 使用 load_turn_history 替代).

        保留此方法以防向后兼容，但内部不再执行消息级加载。
        渲染使用 load_turn_history() 加载的 turn_summaries。

        Args:
            is_load_more: Kept for API compatibility, unused
        """

    # ==================== 可见性 ====================

    def _turn_visible(self, turn: TurnSummary) -> bool:
        """该 turn 在当前 agent 勾选下是否可见（``visible_agent_ids`` 为空 = 不过滤）。"""
        visible = self.visible_agent_ids
        return not visible or turn.agent_id in visible

    # ==================== 简洁模式分页 ====================

    async def load_turn_history(
        self,
        is_load_more: bool = False,
        filter_execution_id: str | None = None,
        reset_existing: bool = False,
    ):
        """加载 turn 历史（简洁模式）。

        Args:
            is_load_more: 是否加载更多（滚动到顶部触发）
            filter_execution_id: 可选，按编排执行 ID 过滤
            reset_existing: 是否丢弃已渲染的卡片与实时归并状态（undo / redo /
                clear_history 这类「后端权威」重载才置 True；同会话刷新保持合并）
        """
        session_id = self.session_id
        if not session_id:
            return

        if is_load_more:
            # 首屏还在路上时不能翻页：此刻已加载范围还没确定，并发请求会算出错误的
            # skip，导致中间一页 turn 被永远跳过（列表出现缺口）。
            if self.loading_more_turns or self.loading or not self.has_more_turns:
                return
            self.loading_more_turns = True
        else:
            # 只在**卡片被丢掉**（reset_existing）时清实时归并状态；同会话刷新保留
            # 本地实时卡片（见 `_fetch_turn_page` 的合并规则），它们的 tracker 仍然
            # 有效 —— 清掉会把正在流式输出的那次调用误判成「新调用」，正文被截断。
            if reset_existing:
                self.turn_summaries = []
                self.clear_turn_trackers()
            # 只有换会话 / 显式重置才把游标归零：同会话刷新（例如从明细切回简洁）
            # 必须保留翻页进度。
            if reset_existing or self._turns_loaded_session != session_id:
                self.turn_history_skip = 0
                self._turn_load_generation += 1
            self._turns_loaded_session = session_id
            self.loading = True
            # 乐观值：首屏请求落地后由 `skip < total` 收敛（空会话 → False）
            self.has_more_turns = True
            self.active_turn_index = -1

        self._notify_change()
        generation = self._turn_load_generation

        try:
            # 一次加载可能要连翻几页：整页都是已撤销 / 已渲染 / 被取消勾选的 agent 的
            # turn 时不能停在原地干等下一次点击。判据是**可见 turn**。
            for _ in range(MAX_TURN_PAGING_PAGES):
                result = await self._fetch_turn_page(
                    session_id, filter_execution_id, generation
                )
                # `None` 表示会话已切换 / 整页重载已取代本次请求（响应过期）。
                if result is None:
                    break
                visible_added, visible_rows = result
                if visible_added > 0:
                    break
                # 首屏：时间线里本来就有可见 turn（例如实时卡片）⇒ 屏幕不是空的。
                # 翻页不能套用这条，否则「这一页什么也没加」会被误判成收敛。
                if not is_load_more and visible_rows > 0:
                    break
                if not self.has_more_turns:
                    break
            if not is_load_more:
                self.active_turn_index = next(
                    (i for i, t in enumerate(self.turn_summaries) if t.is_active), -1
                )
        except Exception as e:
            self._notify_error(f"加载 Turn 历史失败: {e}")
        finally:
            # 只有「当前这一代」的请求才拥有标志位：被取代的响应收尾时不能把新一轮
            # 加载的 loading 提前灭掉。
            if generation == self._turn_load_generation:
                self.loading_more_turns = False
                self.loading = False
            self._notify_change(force=True)

    async def _fetch_turn_page(
        self, session_id: str, execution_id: str | None, generation: int
    ) -> tuple[int, int] | None:
        """取一页 turn 历史并合并进时间线。

        Returns:
            ``(visible_added, visible_rows)``；``None`` 表示响应已过期必须丢弃。
        """
        skip = self.turn_history_skip
        limit = TURN_PAGE_SIZE
        result = await self._api.get_session_turns(
            session_id,
            skip=skip,
            limit=limit,
            execution_id=execution_id,
        )
        # 会话已切换 / 整页重载已取代本次请求：迟到的响应不能被合并进来。
        if self.session_id != session_id or generation != self._turn_load_generation:
            return None
        result = result or {}
        total = int(result.get("total") or 0)
        rows = [
            row
            for row in (result.get("turns") or [])
            if isinstance(row, dict) and not row.get("is_reverted", False)
        ]
        incoming = [turn_summary_from_row(row) for row in rows]

        # 已渲染的列表始终是合并基准：同名 turn 以本地实时状态为准（它带着流式内容、
        # reasoning、进行中的时长/工具/待办，接口只返回落库后的快照）。
        known = {turn.turn_id for turn in self.turn_summaries}
        merged: dict[str, TurnSummary] = {t.turn_id: t for t in incoming}
        for turn in self.turn_summaries:
            merged[turn.turn_id] = turn
        self.turn_summaries = sort_turns(list(merged.values()))
        # 合并后清掉已消失 turn 的实时归并状态（存活 turn 的 tracker 必须保留）
        self.prune_turn_trackers()

        # 游标只能按「消耗分页配额的行数」前进，用后端给的 `next_skip`：默认模式下内部
        # 子 agent 的 turn 会附加在每页结果里但不占 limit 配额。旧后端没有 `next_skip`
        # 时退回 `skip + limit`。游标必须单调前进，否则「加载更多」会变成死循环点击。
        raw_next = result.get("next_skip")
        next_skip = (
            raw_next
            if isinstance(raw_next, int) and not isinstance(raw_next, bool)
            else skip + limit
        )
        self.turn_history_skip = max(next_skip, skip + (1 if rows else 0))
        self.has_more_turns = self.turn_history_skip < total

        visible_added = sum(
            1
            for turn in self.turn_summaries
            if self._turn_visible(turn) and turn.turn_id not in known
        )
        visible_rows = sum(1 for turn in self.turn_summaries if self._turn_visible(turn))
        return visible_added, visible_rows

    # ==================== 断线对账 ====================

    async def reconcile_active_turns(self, force_terminal: bool = False):
        """按后端权威状态纠正本地仍 active 的 turn 卡片。

        断线期间可能丢失补偿 turn_end 广播；本方法只读 ``get_session_turns``，
        **不替换** ``turn_summaries``、也不改分页游标（区别于 load_turn_history）。
        只有后端明确给出终态（is_active=False 或 ended_at 非空）才终结卡片；
        ``force_terminal=True`` 时后端缺失的 turn 也按 error 终结。

        失败必须**静默**（对齐 Web：对账是 best-effort，不能打断连接/订阅，也不该弹错）。
        """
        session_id = self.session_id
        if not session_id:
            return
        active_turns = [t for t in self.turn_summaries if t.is_active]
        if not active_turns:
            return

        generation = self._turn_load_generation
        try:
            result = await self._api.get_session_turns(
                session_id,
                skip=0,
                limit=max(RECONCILE_MIN_LIMIT, len(active_turns)),
                execution_id=self.execution_id,
            )
        except Exception:
            return
        if generation != self._turn_load_generation or self.session_id != session_id:
            return

        backend_turns = (result or {}).get("turns", []) or []
        by_id = {
            row.get("turn_id"): row
            for row in backend_turns
            if isinstance(row, dict) and row.get("turn_id")
        }

        for turn in active_turns:
            # 请求在飞时这轮可能已经结束（turn_end 到达）：再确认一次
            if not any(
                t.turn_id == turn.turn_id and t.is_active for t in self.turn_summaries
            ):
                continue
            row = by_id.get(turn.turn_id)
            if row is None:
                if force_terminal:
                    self.finalize_turn_summary(turn.turn_id, "error")
                continue

            # 只认后端明确的终态信号；仍 active / 字段未知时保持本地卡片不动
            ended_at = row.get("ended_at")
            if row.get("is_active") is not False and not ended_at:
                continue

            raw_status = str(row.get("status") or "").lower()
            status = "error" if raw_status in ("error", "aborted") else "completed"
            self.finalize_turn_summary(
                turn.turn_id,
                status,
                turn_end_msg_id=row.get("last_message_id"),
            )
