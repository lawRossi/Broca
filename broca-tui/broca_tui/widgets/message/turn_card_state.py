"""TurnCard 的纯判定/格式化辅助（从 turn_card.py 抽出）。

这些方法只读 `self._turn` 并返回字符串/布尔，不含任何 DOM 操作。
"""

from __future__ import annotations

import time

from broca_tui.core.attachments import files_chips_text
from broca_tui.core.message_view import LONG_RESPONSE_LINES, LONG_USER_CHARS
from broca_tui.core.turn_messages import (
    agent_source_label,
    get_display_user_message_entries,
)
from broca_tui.widgets.common.formatting import format_duration


class TurnCardStateMixin:
    """TurnCard 的纯判定/格式化辅助（从 turn_card.py 抽出）。"""

    def _get_simplified_status(self) -> str:
        """获取简化状态（对齐 Web：active/thinking/calling_tool → active）。"""
        if self._turn.status == "completed":
            return "completed"
        if self._turn.status == "error":
            return "error"
        return "active"

    def _get_status_text(self) -> str:
        """获取状态文本。"""
        status_map = {"active": "进行中", "completed": "已完成", "error": "中断"}
        return status_map.get(self._get_simplified_status(), "未知")

    def _get_formatted_duration(self) -> str:
        """格式化耗时（活跃 turn 动态计算，已完成 turn 用缓存的 total_duration）。"""
        if self._turn.is_active:
            seconds = (time.time() * 1000 - self._turn.started_at) / 1000
        else:
            seconds = self._turn.total_duration
        return format_duration(seconds)

    def _get_formatted_completion_time(self) -> str:
        """格式化完成时刻（只有 completed 才有；中断/进行中不显示，对齐 Web）。"""
        if self._turn.status != "completed":
            return ""
        import datetime as dt
        import time as tm

        # 优先用 started_at（活跃 turn 有 ms 时间戳），否则用 created_at（ISO 格式）
        if self._turn.started_at > 0:
            end_ms = self._turn.started_at + self._turn.total_duration * 1000
            d = tm.localtime(end_ms / 1000)
        elif self._turn.created_at:
            try:
                created = dt.datetime.fromisoformat(
                    self._turn.created_at.replace("Z", "+00:00")
                )
                if created.tzinfo is None:
                    created = created.replace(tzinfo=dt.timezone.utc)
                end_ts = created.timestamp() + self._turn.total_duration
                d = tm.localtime(end_ts)
            except Exception:
                return ""
        else:
            return ""

        now = tm.localtime()
        time_str = f"{d.tm_hour:02d}:{d.tm_min:02d}:{d.tm_sec:02d}"
        if d.tm_yday != now.tm_yday or d.tm_year != now.tm_year:
            return f"{d.tm_year}-{d.tm_mon:02d}-{d.tm_mday:02d} {time_str}"
        return time_str

    def _has_tool_execution(self) -> bool:
        """判断是否有工具执行。"""
        return (
            bool(self._turn.tool_call_stats)
            or bool(self._turn.current_tool)
            or self._show_file_path()
            or self._show_todo_list()
            or self._show_changed_files()
        )

    def _show_changed_files(self) -> bool:
        """判断是否有文件变更可展示。"""
        cf = self._turn.changed_files
        if not cf:
            return False
        return (
            cf.get("total_added", 0) > 0
            or cf.get("total_deleted", 0) > 0
            or cf.get("total_modified", 0) > 0
        )

    def _show_file_path(self) -> bool:
        """判断是否显示文件路径。"""
        return bool(
            self._turn.current_file_path
            and self._turn.current_tool
            and self._turn.current_tool in ("read_file", "edit_file", "write_file")
        )

    def _show_todo_list(self) -> bool:
        """判断是否显示 TODO 列表。"""
        return bool(
            self._turn.current_todo_list and len(self._turn.current_todo_list) > 0
        )

    def _get_tool_stats_text(self) -> str:
        return ", ".join(
            f"{s.get('tool_name', s.get('toolName', '?'))} ({s.get('count', 0)}次)"
            for s in self._turn.tool_call_stats
        )

    def _get_agent_display_name(self) -> str:
        """获取 Agent 显示名称。"""
        name = self._agent_name_map.get(self._turn.agent_id) or self._turn.agent_name
        return name or self._turn.agent_id

    @staticmethod
    def _format_response(text: str) -> str:
        """格式化回复内容，确保不同 chunk 之间的 \\n\\n 保留。

        现在不同 message 之间的空行已在 update_turn_on_agent_response 中
        通过追加 \\n\\n 处理，此方法仅做基本清理。
        """
        return text.replace("\r\n", "\n")

    def _can_undo(self) -> bool:
        """判断是否可撤销。

        对齐 Web ``canUndo``：``connected && session_id && runner_alive &&
        !isOrchestration``（由 MessageList 推成 ``_undo_enabled``）以及
        「终态 + 有可定位消息」。
        """
        if not getattr(self, "_undo_enabled", True):
            return False
        return self._turn.status in ("completed", "error") and bool(
            self._turn.last_message_id
        )

    def _needs_fold(self) -> bool:
        """判断回复内容是否需要折叠（超过 ``LONG_RESPONSE_LINES`` 行）。"""
        content = (self._turn.final_response or "").strip()
        if not content:
            return False
        return content.count("\n") > LONG_RESPONSE_LINES

    def _user_entries(self) -> tuple[list[str], list[str]]:
        """用户消息按作者分成 ``(人类输入, Agent/系统来源)`` 两组。"""
        human: list[str] = []
        agent: list[str] = []
        for text, from_agent in get_display_user_message_entries(self._turn):
            (agent if from_agent else human).append(text)
        return human, agent

    def _human_user_text(self) -> str:
        """人类输入分区的正文（多条之间空行分隔）。"""
        human, _agent = self._user_entries()
        return "\n\n".join(human)

    def _agent_user_text(self) -> str:
        """Agent 来源分区的正文（每条带来源标签，对齐 Web 的 agent pane）。"""
        _human, agent = self._user_entries()
        blocks = []
        for text in agent:
            label = agent_source_label(text)
            blocks.append(f"{label}: {text}" if label else text)
        return "\n\n".join(blocks)

    def _human_user_files_text(self) -> str:
        """人类消息带的附件 chips（``data.files``；只发附件、不写字时靠它显示）。"""
        return files_chips_text(list(getattr(self._turn, "user_files", None) or []))

    def _needs_user_fold(self) -> bool:
        """判断人类用户消息是否需要折叠（超过 300 字符，对齐 Web ``maxUserChars``）。"""
        return self._text_needs_fold(self._human_user_text())

    def _needs_agent_fold(self) -> bool:
        """判断 Agent 来源的消息是否需要折叠（同一阈值，见 ``_needs_user_fold``）。

        Agent 来源的 user_message（``communicate`` / ``delegate`` / ``notify`` / 编排提示 /
        定时任务）常常是一段几千字的任务描述或汇报，**曾经完全不折叠** —— 卡里直接铺开，
        一条这样的消息就能把整个屏幕占满，用户滚半天才看得到最终回复。Web 侧对 human /
        agent 两种来源用的是同一套折叠加一个展开按钮，这里保持一致。
        """
        return self._text_needs_fold(self._agent_user_text())

    @staticmethod
    def _text_needs_fold(text: str) -> bool:
        """文本是否超过用户输入折叠阈值（按**渲染出来的正文**计，含来源标签）。"""
        content = (text or "").strip()
        if not content:
            return False
        return len(content) > LONG_USER_CHARS
