"""Turn 摘要的合并与终态收敛（**turn 合并**职责）。

创建 / 更新 / 收敛 TurnSummary，过滤与排序，孤儿 turn 的终态补偿。

**逐条对齐 Web ``packages/features/src/stores/turnsSlice.ts``**：

* ``step_start`` 幂等累加步骤数、``step_end`` 清掉「当前调用」（工具名 / 代表调用 id / 路径）；
* ``tool_call`` 的「当前调用」以**轮次内首个**调用为代表，后续并行/连续调用不覆盖；
* ``agent_response`` 只展示**当前这一次 LLM 调用**的输出（同 message_id 拼接、否则覆盖），
  且按 ``message_id:index`` 去重，重放不会重复拼正文；
* ``user_message`` 走 ``core/turn_messages.py`` 的聚合逻辑（多条 / 作者标记 / 附件累积）；
* 终态只由 ``turn_end`` 触发（``is_active`` 是唯一权威标记），**错误通知不终结轮次**。
"""

import json
import time
from datetime import datetime
from typing import Any

from broca_tui.core.models import TurnSummary
from broca_tui.core.turn_messages import accumulate_user_message
from broca_tui.core.turn_order import sort_turns

#: 文件类工具：只有它们会把 `arguments.path` 写进「当前调用」的路径（对齐 Web）。
_FILE_TOOLS = ("read_file", "edit_file", "write_file")


def _as_dict(value: Any) -> dict[str, Any]:
    """把 ``arguments``（dict 或 JSON 字符串）统一成 dict；非法输入返回空 dict。"""
    if isinstance(value, dict):
        return value
    if isinstance(value, str) and value.strip():
        try:
            parsed = json.loads(value)
        except (json.JSONDecodeError, TypeError):
            return {}
        return parsed if isinstance(parsed, dict) else {}
    return {}


class ChatTurnMixin:
    """Turn 摘要的合并与终态收敛（**turn 合并**职责）。"""

    def _find_turn(self, turn_id: str) -> TurnSummary | None:
        """根据 turn_id 查找 TurnSummary。

        Args:
            turn_id: Turn ID to find

        Returns:
            TurnSummary if found, None otherwise
        """
        for t in self.turn_summaries:
            if t.turn_id == turn_id:
                return t
        return None

    # ==================== 实时归并 tracker ====================

    def clear_turn_trackers(self) -> None:
        """清空全部实时归并状态（切会话 / 撤销后整页重载时用）。"""
        self._turn_content_msg_id.clear()
        self._turn_last_response_msg_id.clear()
        self._turn_seen_tool_call_ids.clear()
        self._turn_seen_user_msg_ids.clear()
        self._turn_seen_chunk_keys.clear()
        self._turn_seen_step_ids.clear()

    def prune_turn_trackers(self) -> None:
        """丢掉已经不存在的 turn 的归并状态。

        同会话刷新会**保留本地实时卡片**（见 ``history.py`` 的合并规则），此时它们的
        tracker 必须保留：正文仍是同一次调用的增量，清掉就会把「拼接」变成「覆盖」，
        正在流式输出的正文会被后半段截断。
        """
        alive = {turn.turn_id for turn in self.turn_summaries}
        for mapping in (
            self._turn_content_msg_id,
            self._turn_last_response_msg_id,
            self._turn_seen_tool_call_ids,
            self._turn_seen_user_msg_ids,
            self._turn_seen_chunk_keys,
            self._turn_seen_step_ids,
        ):
            for turn_id in [key for key in mapping if key not in alive]:
                mapping.pop(turn_id, None)

    def _drop_turn_trackers(self, turn_id: str) -> None:
        """单轮结束时的归并状态清理。"""
        self._turn_content_msg_id.pop(turn_id, None)
        self._turn_last_response_msg_id.pop(turn_id, None)
        self._turn_seen_tool_call_ids.pop(turn_id, None)
        self._turn_seen_user_msg_ids.pop(turn_id, None)
        self._turn_seen_chunk_keys.pop(turn_id, None)
        self._turn_seen_step_ids.pop(turn_id, None)

    def set_visible_agents(
        self, visible_agent_ids: list[str] | None, all_agent_ids: list[str] | None
    ) -> None:
        """记录当前 agent 勾选（分页循环按「可见 turn」判断有没有进展）。"""
        self.visible_agent_ids = list(visible_agent_ids or [])
        self.all_agent_ids = list(all_agent_ids or [])

    def create_turn_summary(self, turn_id: str, agent_id: str, agent_name: str):
        """创建新的 TurnSummary（turn_start 事件触发）。

        Args:
            turn_id: Turn ID
            agent_id: Agent ID
            agent_name: Agent display name
        """
        # 检查是否已存在（避免重复）
        if any(t.turn_id == turn_id for t in self.turn_summaries):
            return

        # 轮次序号 = 已有最大序号 + 1（对齐 Web 版）
        max_seq = max((t.sequence_number for t in self.turn_summaries), default=0)
        summary = TurnSummary(
            turn_id=turn_id,
            sequence_number=max_seq + 1,
            agent_id=agent_id,
            agent_name=agent_name,
            is_active=True,
            status="active",
            started_at=time.time() * 1000,
            ended_at=0.0,
            created_at=datetime.now().isoformat(),
        )
        self.turn_summaries.append(summary)
        # 时间线语义排序（进行中恒在最后 / 终态按结束时间），见 core/turn_order.py
        self.turn_summaries = sort_turns(self.turn_summaries)
        self.active_turn_index = next(
            (i for i, t in enumerate(self.turn_summaries) if t.is_active), -1
        )
        # 不再启动 1s 定时器更新耗时，改为消息驱动（tool_call/agent_response/step_start 时计算）
        self._notify_change(force=True)

    # ==================== step 标记 ====================

    def increment_turn_steps(self, turn_id: str, step_id: str | None = None):
        """``step_start`` 到达时增加对应 turn 的步骤计数（对重复投递幂等）。

        ``total_steps`` 是派生状态，任何一条 ``step_start`` 被处理两遍都会让「步骤」
        直接翻倍，而消息列表按 id 去重、看不出这类问题。``step_id`` 缺失时退化为
        「照单全收」——宁可多算一步也不要永远停在 0。

        Args:
            turn_id: Turn ID
            step_id: 可选的 step 标识（去重键）
        """
        turn = self._find_turn(turn_id)
        if not turn:
            return
        if isinstance(step_id, str) and step_id:
            seen = self._turn_seen_step_ids.setdefault(turn_id, set())
            if step_id in seen:
                return
            seen.add(step_id)
        turn.total_steps += 1
        self._notify_change()

    def update_turn_on_step_event(
        self, message_type: str, turn_id: str, data: dict[str, Any] | None = None
    ) -> None:
        """step 边界消息 → 推进 turn 卡片（对齐 Web ``updateTurnSummaryOnStepEvent``）。

        ``step_start`` 只累加步骤数；``step_end`` 表示这一段执行结束，「当前调用」
        （工具名 / 代表调用 id / 路径）属于上一个 step，必须一起清掉——否则下一步的
        预览消息（不带 arguments）会挂上上一步残留的路径。
        """
        if not turn_id:
            return
        if message_type == "step_start":
            payload = data or {}
            self.increment_turn_steps(turn_id, payload.get("step_id"))
            return
        turn = self._find_turn(turn_id)
        if not turn:
            return
        turn.current_tool = None
        turn.current_tool_call_id = None
        turn.current_file_path = None
        self._notify_change()

    # ==================== 工具调用 ====================

    def update_turn_on_tool_call(
        self, turn_id: str, data: dict[str, Any], message_id: str = ""
    ):
        """工具调用消息到达时更新 turn 状态（对齐 Web ``tool_call`` 分支）。

        同一 ``tool_call_id`` 会收到 preview→actual→result 三次：
        * 工具统计只在**首次见到**该 id 时 +1；
        * 「当前调用」以轮次内**首个** tool_call 为代表，后续并行/连续调用不覆盖它
          （清空只发生在 ``step_end``）；
        * 路径只接受代表当前调用的那条消息（同 id 的正式消息会补上 ``arguments.path``）。

        Args:
            turn_id: Turn ID
            data: tool_call 消息的 data 字段
            message_id: 消息 ID（用于「当前正文归属」判定，对齐 Web 的 lastResponseIds）
        """
        turn = self._find_turn(turn_id)
        if not turn:
            return

        tool_name = data.get("tool_name", "")
        if not tool_name:
            return

        raw_id = data.get("tool_call_id")
        # 无 id 的旧消息用工具名做哨兵，避免和别的调用串味。
        call_id = (
            raw_id
            if isinstance(raw_id, str) and raw_id
            else f"anonymous:{tool_name}"
        )
        is_first_seen = True
        if isinstance(raw_id, str) and raw_id:
            seen_ids = self._turn_seen_tool_call_ids.setdefault(turn_id, set())
            is_first_seen = raw_id not in seen_ids
            seen_ids.add(raw_id)

        if not turn.current_tool:
            turn.current_tool = tool_name
            turn.current_tool_call_id = call_id
        if is_first_seen:
            for stat in turn.tool_call_stats:
                if stat.get("tool_name") == tool_name:
                    stat["count"] = stat.get("count", 0) + 1
                    break
            else:
                turn.tool_call_stats.append({"tool_name": tool_name, "count": 1})

        if (
            turn.current_tool_call_id == call_id
            and tool_name in _FILE_TOOLS
            and data.get("arguments")
        ):
            args = _as_dict(data.get("arguments"))
            path = args.get("path")
            turn.current_file_path = path if isinstance(path, str) else None

        # TODO 列表：只有成功返回时才更新（对齐 Web 的 status === 'success'）
        if (
            tool_name == "todo_management"
            and data.get("status") == "success"
            and data.get("arguments")
        ):
            todos = _as_dict(data.get("arguments")).get("todos")
            if isinstance(todos, list):
                turn.current_todo_list = todos

        # 收到 tool_call → 思考阶段已结束（进入工具执行），清空 reasoning_content
        turn.reasoning_content = ""
        if turn.is_active:
            turn.status = "calling_tool"
        if message_id:
            self._turn_last_response_msg_id[turn_id] = message_id
        self._notify_change()

    # ==================== 用户消息 ====================

    def update_turn_on_user_message(
        self, turn_id: str, message_id: str, data: dict[str, Any] | None
    ) -> bool:
        """把一条 ``user_message`` 累积进 turn（对齐 Web ``accumulateUserMessage``）。

        Returns:
            是否真的追加了一条新消息（注入类 / 重复投递返回 False）。
        """
        turn = self._find_turn(turn_id)
        if not turn:
            return False
        seen = self._turn_seen_user_msg_ids.setdefault(turn_id, set())
        added = accumulate_user_message(turn, message_id, data, seen)
        if added and message_id:
            # 正文归属切到这条 user_message：后续同 id 之外的 agent_response 视为新调用
            self._turn_last_response_msg_id[turn_id] = message_id
        if added:
            self._notify_change()
        return added

    # ==================== 回复正文 ====================

    def update_turn_on_agent_response(
        self, turn_id: str, data: dict[str, Any], message_id: str = ""
    ):
        """Agent 回复正文到达时更新卡片的 finalResponse。

        卡片只展示**当前这一次 LLM 调用**的输出：
        - 同一 message_id 的 streaming chunks 连续拼接（同一调用的输出流片段）；
        - 不同 / 未知 message_id（新调用，或刷新后卡片正文来自历史快照）→ **覆盖**，
          不是拼接、也不加空行分隔（对齐 Web `turnsSlice.foldResponseText`）；
        - 同一 ``message_id:index`` 的分片只折一次（重放不得重复拼正文）。

        注意：对齐 Web 行为，不清除 current_tool / current_file_path / current_todo_list；
        TurnCard 的显隐条件（status + 字段值）控制各区域。

        Args:
            turn_id: Turn ID
            data: agent_response 消息的 data 字段
            message_id: 消息 ID，用于判断是否属于同一 LLM 调用
        """
        turn = self._find_turn(turn_id)
        if not turn:
            return

        content_str = data.get("content", "")
        if isinstance(content_str, str) and content_str.strip():
            try:
                parsed = json.loads(content_str)
            except (json.JSONDecodeError, TypeError):
                parsed = None

            if isinstance(parsed, dict):
                # 分片去重：`message_id:index` 已在正文里出现过 → 直接忽略
                raw_index = parsed.get("index")
                chunk_key = f"{message_id}:{raw_index if isinstance(raw_index, int) else 0}"
                seen_chunks = self._turn_seen_chunk_keys.setdefault(turn_id, set())
                if chunk_key in seen_chunks:
                    return
                seen_chunks.add(chunk_key)

                content = parsed.get("content", "") or ""
                reasoning = parsed.get("reasoning_content", "") or ""

                # Determine if this is a new LLM call (different message_id)
                last_msg_id = self._turn_last_response_msg_id.get(turn_id, "")
                is_new_response = last_msg_id != message_id

                if content:
                    prev_msg_id = self._turn_content_msg_id.get(turn_id, "")
                    if prev_msg_id != message_id:
                        turn.final_response = content  # 新消息流，替换
                    else:
                        turn.final_response += content  # 同一消息流，拼接
                    if message_id:
                        self._turn_content_msg_id[turn_id] = message_id

                if reasoning:
                    if is_new_response:
                        turn.reasoning_content = reasoning  # 新 LLM 调用，重新开始
                    else:
                        turn.reasoning_content += reasoning  # 同调用流，连续拼接

                # 收到回复正文 → 思考阶段已结束，清空 reasoningContent
                if content and turn.reasoning_content:
                    turn.reasoning_content = ""

                if message_id:
                    self._turn_last_response_msg_id[turn_id] = message_id
            else:
                prev_msg_id = self._turn_content_msg_id.get(turn_id, "")
                if prev_msg_id != message_id:
                    turn.final_response = content_str  # 新消息流，替换
                else:
                    turn.final_response += content_str  # 同一消息流，拼接
                if message_id:
                    self._turn_content_msg_id[turn_id] = message_id
                    self._turn_last_response_msg_id[turn_id] = message_id

        turn.status = "thinking"
        self._notify_change()

    # ==================== 终态 ====================

    def finalize_turn_summary(
        self,
        turn_id: str,
        status: str | None = None,
        turn_end_msg_id: str | None = None,
        changed_files: dict[str, Any] | None = None,
    ):
        """终结 TurnSummary（turn_end 事件触发）。

        重复广播是 no-op：已经终态的卡片不得被重置耗时/状态（对齐 Web ``finalizeTurn``）。

        Args:
            turn_id: Turn ID
            status: turn_end 消息的 status 值（"completed"/"error"/"aborted"）
            turn_end_msg_id: turn_end 消息自身的 ID（中止时最后的响应消息已被删，用它做撤销定位）
            changed_files: 文件变更摘要字典
        """
        turn = self._find_turn(turn_id)
        if not turn:
            return
        if not turn.is_active:
            return

        turn.is_active = False
        is_error = status in ("error", "aborted") if status else False
        turn.status = "error" if is_error else "completed"
        turn.ended_at = time.time() * 1000
        turn.total_duration = (turn.ended_at - turn.started_at) / 1000

        # 保存文件变更信息
        if changed_files:
            turn.changed_files = changed_files

        # 保存 turn_end 消息 ID 用于撤销定位（始终安全，后端可能已删除最后响应消息）
        if turn_end_msg_id:
            turn.last_message_id = turn_end_msg_id

        # 终态卡片按结束时间回到时间线位置；进行中的卡片仍保持在末尾
        self.turn_summaries = sort_turns(self.turn_summaries)
        self.active_turn_index = next(
            (i for i, t in enumerate(self.turn_summaries) if t.is_active), -1
        )
        self._drop_turn_trackers(turn_id)

        # 触发 UI 更新（_process_incoming_message 跳过了 turn_end 类型，需手动通知）
        self._notify_change()
        self._notify_change(force=True)

    # ==================== 过滤 ====================

    def get_filtered_turns(
        self,
        visible_agent_ids: list[str] | None = None,
        all_agent_ids: list[str] | None = None,
    ) -> list[TurnSummary]:
        """根据 Agent 可见性过滤 turn。

        Args:
            visible_agent_ids: Currently visible agent IDs（缺省用 store 里记录的那份）
            all_agent_ids: All agent IDs in the session（缺省同上）

        Returns:
            Filtered list of TurnSummary，**按时间线语义排好序**（进行中恒在最后、
            终态按结束时间升序，见 :mod:`broca_tui.core.turn_order` 与
            ``docs/clients.md:28-35``）。排序放在这里而不是渲染层：列表顺序是
            数据契约，视图只负责画。
        """
        visible = (
            self.visible_agent_ids
            if visible_agent_ids is None
            else list(visible_agent_ids or [])
        )
        all_ids = (
            self.all_agent_ids if all_agent_ids is None else list(all_agent_ids or [])
        )
        if not visible or (all_ids and len(visible) >= len(all_ids)):
            return sort_turns(list(self.turn_summaries))
        return sort_turns([t for t in self.turn_summaries if t.agent_id in visible])
