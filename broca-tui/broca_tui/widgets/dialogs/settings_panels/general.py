"""基础配置分区：与 Web ``GeneralConfigPanel.vue`` 的六个区块一一对应。

区块顺序（= Web）：基础信息 → 执行引擎配置 → Agent 暂停 → Session Runner →
文件上传存储 → 搜索 API。每个字段的标签、单位、提示、枚举取值、最小值全部来自
:mod:`broca_tui.core.settings_fields` 的 :data:`GENERAL_SECTIONS`，本文件只负责
把 :class:`FieldSpec` 变成控件（换成 Web 的某个控件时不用改这里）。

`storage.*` 的两个分支（Cloudflare / Supabase）按 ``storage.backend`` 条件展示：
切换后端会整体重绘表单（值都在 ``self._form`` 里，重绘不丢草稿）。
"""

from __future__ import annotations

from typing import Any, Optional

from textual.widgets import Select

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
    """基础配置（``configs.json``）：六个区块、逐字段编辑。"""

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
        """一个区块：标题 + 说明 + 字段（``storage`` 按后端条件过滤）。"""
        widgets: list[Any] = [self.section_title(section.title)]
        if section.hint:
            widgets.append(self.section_hint(section.hint))
        backend = str(dig(self._form, "storage.backend") or "")
        for spec in section.fields:
            if spec.group and spec.group != backend:
                continue
            widgets.append(self.field_block(spec, self.field_control(spec)))
        return widgets

    def field_control(self, spec: FieldSpec) -> Any:
        """按字段类型选控件（开关 / 下拉 / 文本）。"""
        value = dig(self._form, spec.wire)
        if spec.kind == "bool":
            return self.switch_input(spec, value, default=True)
        if spec.kind == "enum":
            blank = "（不启用）" if spec.wire == "storage.backend" else "（默认）"
            clearable = spec.wire in (
                "storage.backend",
                "search.default_search_provider",
                "search.default_fetch_provider",
            )
            return self.select_input(spec, value, blank_label=blank if clearable else "")
        return self.text_input(spec, value)

    # -- 交互 -------------------------------------------------------------

    def set_value(self, wire: str, value: Any) -> None:
        """``storage.backend`` 变化要重绘（另一分支的字段显隐跟着变）。"""
        super().set_value(wire, value)
        if wire == "storage.backend":
            self.run_worker(
                self.refresh_body(), group=f"cfg-{self.id_prefix}-body", exclusive=True
            )

    @property
    def storage_backend(self) -> str:
        """当前选中的存储后端（验收断言与条件渲染共用）。"""
        try:
            select = self.control("storage-backend")
        except Exception:  # pragma: no cover - 未渲染
            return str(dig(self._form, "storage.backend") or "")
        value = select.value if isinstance(select, Select) else ""
        return "" if value is Select.NULL else str(value)

    def validate_form(self) -> Optional[str]:
        return validate_general(self._form)
