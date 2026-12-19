"""基础配置分区：与 Web ``GeneralConfigPanel.vue`` 的区块一一对应。

区块顺序（= Web）：基础信息 → 执行引擎配置 → Agent 暂停 → Session Runner →
搜索 API。每个字段的标签、单位、提示、枚举取值、最小值全部来自
:mod:`broca_tui.core.settings_fields` 的 :data:`GENERAL_SECTIONS`，本文件只负责
把 :class:`FieldSpec` 变成控件（换成 Web 的某个控件时不用改这里）。
"""

from __future__ import annotations

from typing import Any, Optional

from broca_tui.core.settings_fields import (
    GENERAL_SECTIONS,
    FieldSpec,
    Section,
    dig,
    validate_general,
)
from broca_tui.widgets.dialogs.settings_panels.base import ConfigFormPanel

__all__ = ["GeneralPanel"]


class GeneralPanel(ConfigFormPanel):
    """基础配置（``configs.json``）：逐字段编辑。"""

    panel_id = "general"
    title = "基础配置"
    hint = "配置文件：~/.broca/configs/configs.json（保存后对新启动的服务生效）"

    # -- 组合 -------------------------------------------------------------

    def build_body(self) -> list[Any]:
        widgets: list[Any] = []
        for index, section in enumerate(GENERAL_SECTIONS):
            if index:
                widgets.append(self.section_separator())
            widgets.extend(self.section_widgets(section))
        return widgets

    def section_separator(self) -> Any:
        """区块之间的分隔线（Web 用 ``border-top``）。"""
        from textual.widgets import Static

        return Static("", classes="settings-divider")

    def section_widgets(self, section: Section) -> list[Any]:
        """一个区块：标题 + 说明 + 字段。"""
        widgets: list[Any] = [self.section_title(section.title)]
        if section.hint:
            widgets.append(self.section_hint(section.hint))
        for spec in section.fields:
            widgets.append(self.field_block(spec, self.field_control(spec)))
        return widgets

    def field_control(self, spec: FieldSpec) -> Any:
        """按字段类型选控件（开关 / 下拉 / 文本）。"""
        value = dig(self._form, spec.wire)
        if spec.kind == "bool":
            return self.switch_input(spec, value, default=True)
        if spec.kind == "enum":
            clearable = spec.wire in (
                "search.default_search_provider",
                "search.default_fetch_provider",
            )
            blank = "（默认）" if clearable else ""
            return self.select_input(spec, value, blank_label=blank)
        return self.text_input(spec, value)

    def validate_form(self) -> Optional[str]:
        return validate_general(self._form)
