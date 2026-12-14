"""Agent 配置弹窗的「表单值 ↔ 控件」序列化与校验。

从 `agent_config.py` 拆出，只为守住「每个源文件 ≤500 行」的门禁。
"""

from __future__ import annotations

from typing import Any

from textual.widgets import (
    Input,
    Select,
    SelectionList,
    Switch,
    TextArea,
)
from textual.widgets.selection_list import Selection

from broca_tui.widgets.common.select_utils import select_value_or_none
from broca_tui.widgets.dialogs.agent_config_form import (
    to_number_or_none,
)
from broca_tui.widgets.dialogs.agent_config_sections import BEHAVIOR_SWITCHES


class AgentConfigBindingsMixin:
    """表单值 ↔ 控件（读、写、多选框重建、数值校验）。"""


    def _apply_form_to_widgets(self) -> None:
        """把 ``self._form`` 灌进所有控件（on_mount 取到最新配置后调用一次）。"""
        form = self._form
        self._set_select("#provider-select", form.get("provider"))
        self._set_select("#model-select", form.get("model"))
        self._set_select("#sel-tool-exec-mode", form.get("tool_execution_mode"))
        self._set_select(
            "#sel-skill-loading-mode", form.get("skill_loading_mode") or "eager"
        )
        self._set_select(
            "#compact-strategy", (form.get("compact_config") or {}).get("strategy")
        )

        self.query_one("#config-name", Input).value = str(form.get("name") or "")
        self.query_one("#config-role", Input).value = str(form.get("role") or "")
        self.query_one("#config-max-parallel", Input).value = (
            "" if form.get("max_parallel_tools") is None
            else str(form.get("max_parallel_tools"))
        )
        self.query_one("#config-system-prompt", TextArea).text = str(
            form.get("system_prompt_template") or ""
        )
        self.query_one("#config-environment", TextArea).text = str(
            form.get("environment") or ""
        )
        self.query_one("#config-mcp", TextArea).text = str(
            form.get("mcp_servers") or ""
        )

        for widget_id, field, _label in BEHAVIOR_SWITCHES:
            self.query_one(f"#{widget_id}", Switch).value = bool(form.get(field))

        memory = form.get("persistent_memory_config") or {}
        self.query_one("#sw-auto-extract", Switch).value = bool(
            memory.get("auto_extract")
        )
        for widget_id, field in (
            ("config-min-messages-init", "minimum_messages_to_init"),
            ("config-min-messages-update", "minimum_messages_between_update"),
            ("config-steps-between-updates", "steps_between_updates"),
            ("config-freshness-days", "freshness_warning_days"),
        ):
            self.query_one(f"#{widget_id}", Input).value = (
                "" if memory.get(field) is None else str(memory.get(field))
            )

        compact = form.get("compact_config") or {}
        self.query_one("#compact-sliding-turns", Input).value = (
            "" if compact.get("sliding_window_turns") is None
            else str(compact.get("sliding_window_turns"))
        )
        self.query_one("#compact-trunc-threshold", Input).value = (
            "" if compact.get("session_trunc_threshold") is None
            else str(compact.get("session_trunc_threshold"))
        )
        self.query_one("#compact-trunc-percentage", Input).value = (
            "" if compact.get("session_trunc_percentage") is None
            else str(compact.get("session_trunc_percentage"))
        )
        self.query_one("#compact-keep-steps", Input).value = (
            "" if compact.get("keep_steps") is None
            else str(compact.get("keep_steps"))
        )

        self._rebuild_selection("#config-tools", self._available_tools, form["tools"])
        self._rebuild_selection(
            "#config-skills", self._available_skills, form.get("skills") or []
        )
        self._sync_strategy_rows(str(compact.get("strategy") or "session_memory"))

    def _set_select(self, selector: str, value: Any) -> None:
        """把值写进下拉框；选项里没有时补一条（旧值 / 后端新增值都能展示）。"""
        select = self.query_one(selector, Select)
        if value in (None, ""):
            select.clear()
            return
        text = str(value)
        if text not in self._select_values(select):
            select.set_options([*self._select_options(select), (text, text)])
        select.value = text

    @staticmethod
    def _select_options(select: Select) -> list[tuple[str, Any]]:
        """取当前选项（Textual 内部存 tuple 或 SelectOption，两种都归一成 tuple）。"""
        options: list[tuple[str, Any]] = []
        for option in getattr(select, "_options", []) or []:
            if isinstance(option, tuple):
                options.append((str(option[0]), option[1]))
            else:  # SelectOption
                options.append((str(getattr(option, "prompt", "")), option.value))
        return options

    def _select_values(self, select: Select) -> set[Any]:
        return {option[1] for option in self._select_options(select)}

    def _rebuild_selection(
        self, selector: str, names: list[str], selected: list[str]
    ) -> None:
        """用「可选清单 + 已选集合」重建多选框（未知已选项也保留，避免静默丢弃）。"""
        widget = self.query_one(selector, SelectionList)
        widget.clear_options()
        ordered = list(names) + [name for name in selected if name not in names]
        chosen = set(selected)
        widget.add_options(
            [
                Selection(name, name, name in chosen)
                for name in ordered
                if name
            ]
        )

    def _selected_values(self, selector: str) -> list[str]:
        widget = self.query_one(selector, SelectionList)
        return [str(value) for value in widget.selected]

    def _sync_strategy_rows(self, strategy: str) -> None:
        """按策略显隐：滑动窗口只留 turns，其余只留 keep_steps（对齐 Web ``v-if``）。"""
        sliding = strategy == "sliding_window"
        try:
            self.query_one("#row-sliding-turns").display = sliding
            self.query_one("#row-keep-steps").display = not sliding
        except Exception:
            pass

    # ------------------------------------------------------------- 收集表单值

    def _collect_form(self) -> dict[str, Any]:
        """从控件读回表单值（保存与校验的唯一入口）。"""
        form = dict(self._form)
        form["provider"] = select_value_or_none(
            self.query_one("#provider-select", Select).value
        ) or ""
        form["model"] = select_value_or_none(
            self.query_one("#model-select", Select).value
        ) or ""
        form["name"] = self.query_one("#config-name", Input).value
        form["role"] = self.query_one("#config-role", Input).value
        form["tools"] = self._selected_values("#config-tools")
        form["skills"] = self._selected_values("#config-skills")
        form["mcp_servers"] = self.query_one("#config-mcp", TextArea).text
        form["system_prompt_template"] = self.query_one(
            "#config-system-prompt", TextArea
        ).text
        form["environment"] = self.query_one("#config-environment", TextArea).text
        for widget_id, field, _label in BEHAVIOR_SWITCHES:
            form[field] = self.query_one(f"#{widget_id}", Switch).value
        form["tool_execution_mode"] = select_value_or_none(
            self.query_one("#sel-tool-exec-mode", Select).value
        ) or ""
        form["max_parallel_tools"] = self.query_one(
            "#config-max-parallel", Input
        ).value
        form["skill_loading_mode"] = select_value_or_none(
            self.query_one("#sel-skill-loading-mode", Select).value
        ) or "eager"
        form["persistent_memory_config"] = {
            "auto_extract": self.query_one("#sw-auto-extract", Switch).value,
            "minimum_messages_to_init": self.query_one(
                "#config-min-messages-init", Input
            ).value,
            "minimum_messages_between_update": self.query_one(
                "#config-min-messages-update", Input
            ).value,
            "steps_between_updates": self.query_one(
                "#config-steps-between-updates", Input
            ).value,
            "freshness_warning_days": self.query_one(
                "#config-freshness-days", Input
            ).value,
        }
        form["compact_config"] = {
            "strategy": select_value_or_none(
                self.query_one("#compact-strategy", Select).value
            )
            or "session_memory",
            "sliding_window_turns": self.query_one(
                "#compact-sliding-turns", Input
            ).value,
            "session_trunc_threshold": self.query_one(
                "#compact-trunc-threshold", Input
            ).value,
            "session_trunc_percentage": self.query_one(
                "#compact-trunc-percentage", Input
            ).value,
            "keep_steps": self.query_one("#compact-keep-steps", Input).value,
        }
        self._form = form
        return form


    def _validate_numbers(self, form: dict[str, Any]) -> bool:
        """数值字段只接受空或数字（终端里手打最容易出错的地方）。"""

        raw_values = {
            "最大并行工具数": form.get("max_parallel_tools"),
            "最小消息数(初始化)": form["persistent_memory_config"]["minimum_messages_to_init"],
            "更新间隔消息数": form["persistent_memory_config"]["minimum_messages_between_update"],
            "更新Step数": form["persistent_memory_config"]["steps_between_updates"],
            "新鲜度告警天数": form["persistent_memory_config"]["freshness_warning_days"],
            "滑动窗口保留 Turn 数": form["compact_config"]["sliding_window_turns"],
            "触发截断 Token 阈值": form["compact_config"]["session_trunc_threshold"],
            "截断百分比": form["compact_config"]["session_trunc_percentage"],
            "保留最近 Step 数": form["compact_config"]["keep_steps"],
        }
        for label, value in raw_values.items():
            text = "" if value is None else str(value).strip()
            if text and to_number_or_none(text) is None:
                self._set_error(f"{label} 必须是数字。")
                return False
        return True

