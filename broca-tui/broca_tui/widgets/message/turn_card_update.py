"""TurnCard 的 `update_turn`（从 turn_card.py 抽出，208 行合并逻辑）。

负责把新的 TurnSummary 合并进当前渲染状态（正文不累加、当前调用、变更文件等）。
"""

from __future__ import annotations

import copy
import time
from typing import Dict, Optional

from rich.markdown import Markdown
from textual.widgets import Label, Static

from broca_tui.core.models import TurnSummary
from broca_tui.widgets.message.turn_card_signature import turn_render_signature


class TurnCardUpdateMixin:
    """TurnCard 的 `update_turn`（从 turn_card.py 抽出，208 行合并逻辑）。"""

    def render_signature(self, turn: TurnSummary | None = None) -> tuple:
        """``turn``（默认当前渲染的 ``self._turn``）对应的渲染指纹。

        注意 ``update_turn`` 必须**传参**算新数据的指纹：不传就是拿旧 ``self._turn``
        和自己比，永远相等 → 每张卡从第二次更新起就再也不刷新（内容僵死）。
        """
        return turn_render_signature(
            self._turn if turn is None else turn,
            consecutive_agent=self._consecutive_agent,
            undo_enabled=self._undo_enabled,
            agent_name_map=self._agent_name_map,
        )

    def update_turn(
        self, turn: TurnSummary, agent_name_map: Optional[Dict[str, str]] = None
    ):
        """更新卡片内容（仅 in-place 更新，永不重建 DOM），用于流式更新避免闪烁。

        **内容没变就直接返回**：``_reconcile_children`` 每次 store 变更都会对所有卡片
        调用本方法，而这里每一次 ``Label.update`` / ``Static.update`` 都会把整个屏幕的
        布局标脏（Textual 里这两个 API 都是 ``refresh(layout=True)``）。不早退等于把
        N 张卡的几十个 Label 全部重写一遍 + 一次全屏 re-arrange —— 实测 120 张卡
        「内容未变」的一次推送：**125ms → 0.7ms**（含一帧真实布局）。

        Args:
            turn: 新的 TurnSummary 数据
            agent_name_map: 可选的 agent 名称映射更新
        """
        if agent_name_map is not None:
            self._agent_name_map = agent_name_map
        signature = self.render_signature(turn)
        if signature == self._render_signature and not self._pending_flush:
            # 一个字段都没影响显示：不 deepcopy、不 query、不 update(布局零改动)
            return

        self._turn = copy.deepcopy(turn)
        paused_section = False

        # 更新标题栏（始终有）
        try:
            self.query_one(".turn-agent-name", Label).update(
                self._get_agent_display_name()
            )
        except Exception:
            pass
        try:
            self.query_one(".turn-duration", Label).update(
                f"⏱️ {self._get_formatted_duration()}"
            )
        except Exception:
            pass

        # 更新完成时刻
        try:
            ct_label = self.query_one("#turn-completion-time", Label)
            ct = self._get_formatted_completion_time()
            if ct:
                ct_label.update(f"🕐 {ct}")
                ct_label.display = True
            else:
                ct_label.display = False
        except Exception:
            pass

        # 更新状态点 + 状态文本（根据 simplified_status 切换 class 和文字）
        simplified = self._get_simplified_status()
        try:
            dot = self.query_one(".turn-status-dot", Label)
            dot.classes = f"turn-status-dot {simplified}"
        except Exception:
            pass
        try:
            status_text = self.query_one("#turn-status-text", Label)
            status_text.update(self._get_status_text())
            status_text.classes = f"turn-status-text {simplified}"
        except Exception:
            pass

        # 更新用户消息文本（人类 / Agent 两个分区）
        self._render_user_messages()

        # 更新回复内容（节流，避免频繁 Markdown 重渲染）
        if self._turn.final_response:
            try:
                resp_text = self.query_one("#response-text", Static)
                now = time.time()
                if now - self._last_response_update >= 0.020:
                    resp_text.update(
                        Markdown(
                            self._format_response(self._turn.final_response),
                            code_theme="friendly",
                        )
                    )
                    self._last_response_update = now
                else:
                    paused_section = True
            except Exception:
                pass

        # 更新推理内容（节流：折叠时 ≤0.5Hz，展开时 ≤2.5Hz）
        if self._turn.reasoning_content:
            try:
                reasoning_label = self.query_one("#reasoning-text", Label)
                now = time.time()
                throttle = 2.0 if not self._show_reasoning else 0.4
                if now - self._last_reasoning_update < throttle:
                    # 折叠状态不必补画：内容看不见，展开时 ``on_click`` 会立刻刷最新值。
                    # 展开状态才置 ``_pending_flush``（窗口 0.4s，代价可控）。
                    paused_section = paused_section or self._show_reasoning
                else:
                    reasoning_label.update(self._turn.reasoning_content)
                    self._last_reasoning_update = now
            except Exception:
                pass

        # 更新步骤数
        try:
            self.query_one("#turn-steps-value", Label).update(
                str(self._turn.total_steps)
            )
        except Exception:
            pass

        # 更新工具调用统计 + 当前工具名 + 任务列表 + 变更文件（节流 ≤5Hz）
        # 这几个分区都是「预创建 Label + update」，节流只为减少无谓刷新；
        # 内容填充统一走 mixin，避免历史快照（不经过本方法）留成空白。
        try:
            now = time.time()
            if now - self._last_tool_update >= 0.2:
                stats_label = self.query_one("#tool-stats-text", Label)
                stats_label.update(self._get_tool_stats_text())

                tool_label = self.query_one("#current-call-tool", Label)
                tool_label.update(self._turn.current_tool or "")
                path_label = self.query_one("#current-call-path", Label)
                if self._show_file_path():
                    path_label.update(self._turn.current_file_path or "")
                self._render_todo_items()
                self._render_changed_files()
                self._last_tool_update = now
            else:
                paused_section = True
        except Exception:
            pass

        # 更新卡片基础 class（status / consecutive 变化时切换）
        base_class = f"turn-card status-{self._get_simplified_status()}"
        if self._consecutive_agent:
            base_class += " consecutive-agent"
        self.classes = base_class

        # 更新各区域显隐（所有区域已预创建，只切换 display）
        self._update_all_sections()

        # 记账：本次实际画出来的内容 + 是否有分区因节流被跳过后还没补画
        self._render_signature = signature
        self._pending_flush = paused_section
