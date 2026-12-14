"""工具权限分区：说明块 + 逐工具权限下拉 + 删除 + 添加工具。

对齐 Web ``ToolPermissionPanel.vue``：

* 顶部说明块（配置文件读取顺序 + 三个权限值的含义，文案取自配置文件
  ``_description`` / ``_permission_values``，缺失时用同一份兜底文案）；
* 每个工具一行：工具名 / 权限下拉（allow / ask / forbidden）/ 删除；
* 「添加工具」弹窗（空名、重名、非法权限都在弹窗内拦下）。

``_description`` 与 ``_permission_values`` 是只读元数据（保存时原样带回），
不做编辑入口。
"""

from __future__ import annotations

from typing import Any, Iterable, Optional

from textual.containers import Horizontal, Vertical
from textual.widgets import Button, Label, Select, Static

from broca_tui.core.settings_fields import (
    PERMISSION_VALUE_DESCRIPTIONS,
    PERMISSION_VALUES,
    TOOL_PERMISSION_DESCRIPTION,
    FieldSpec,
    validate_tool_permissions,
)
from broca_tui.widgets.dialogs.settings_panels.base import ConfigFormPanel
from broca_tui.widgets.dialogs.settings_panels.dialogs import AddToolDialog

__all__ = ["ToolPermissionPanel"]


class ToolPermissionPanel(ConfigFormPanel):
    """工具权限：每个工具一行，取值 ``allow`` / ``ask`` / ``forbidden``。"""

    panel_id = "toolPermission"
    title = "工具权限"
    hint = "工具权限配置文件（读取顺序：workspace → 全局 → 默认 allow，新 Session 生效）"

    # -- 组合 -------------------------------------------------------------

    def action_buttons(self) -> Iterable[Button]:
        return [
            self.action_button(
                "添加工具", key="add", on_press=lambda: self.open_add_dialog()
            )
        ]

    def build_body(self) -> list[Any]:
        widgets: list[Any] = [self.notice_block()]
        tools = self.tools()
        if not tools:
            widgets.append(
                Static("暂无工具配置，点击「添加工具」创建", classes="settings-empty")
            )
            return widgets
        widgets.append(self.table_head())
        for name in sorted(tools):
            widgets.append(self.tool_row(name, tools[name]))
        return widgets

    def tools(self) -> dict[str, Any]:
        """当前表单里的工具表（非 dict 时返回空表）。"""
        tools = self._form.get("tools")
        return dict(tools) if isinstance(tools, dict) else {}

    def description_text(self) -> str:
        """说明块第一行：优先用配置文件里的 ``_description``。"""
        return str(self._form.get("_description") or TOOL_PERMISSION_DESCRIPTION)

    def permission_description(self, value: str) -> str:
        """权限值含义：优先用 ``_permission_values``，缺失时用兜底文案。"""
        server = self._form.get("_permission_values")
        if isinstance(server, dict) and server.get(value):
            return str(server[value])
        return PERMISSION_VALUE_DESCRIPTIONS.get(value, "")

    def notice_block(self) -> Any:
        """蓝色只读说明块（读取顺序 + 权限值含义）。"""
        meanings = "  ".join(
            f"{value}：{self.permission_description(value)}" for value in PERMISSION_VALUES
        )
        return Vertical(
            Static(self.description_text(), classes="settings-notice-line"),
            Static(f"权限值含义：{meanings}", classes="settings-notice-line"),
            classes="settings-notice",
        )

    def table_head(self) -> Any:
        """表头（工具名 / 权限 / 操作）。"""
        return Horizontal(
            Label("工具名", classes="settings-table-head"),
            Label("权限", classes="settings-table-head"),
            Label("操作", classes="settings-table-head settings-col-action"),
            classes="settings-row settings-table-head-row",
        )

    def tool_row(self, name: str, permission: Any) -> Any:
        """一行工具：名称 + 权限下拉 + 删除按钮。"""
        spec = FieldSpec(
            wire=f"tools.{name}",
            label=str(name),
            kind="str",
            # 选项只显示权限值本身：`allow（直接执行，无需询问）` 这类长文案在窄终端里
            # 会把下拉撑成两行，行高参差；含义已在上方说明块里写清。
            options=tuple((value, value) for value in PERMISSION_VALUES),
        )
        select = self.select_input(spec, permission, key=f"tool-{name}")
        return Horizontal(
            Label(str(name), classes="settings-row-name"),
            select,
            self.action_button(
                "删除",
                key=f"del-{name}",
                on_press=lambda tool=name: self.run_worker(
                    self.remove_tool(tool), group=f"cfg-{self.id_prefix}"
                ),
            ),
            classes="settings-row settings-tool-row",
        )

    # -- 动作 -------------------------------------------------------------

    def open_add_dialog(self) -> None:
        self.app.push_screen(AddToolDialog(), self._on_added)

    def _on_added(self, result: Optional[dict]) -> None:
        if not result:
            return
        tools = self.tools()
        name = result["name"]
        if name in tools:
            self._set_error(f"工具「{name}」已存在")
            return
        tools[name] = result["permission"]
        self._form["tools"] = tools
        self._set_error("")
        self.run_worker(self.refresh_body(), group=f"cfg-{self.id_prefix}-body", exclusive=True)

    async def remove_tool(self, name: str) -> None:
        """删除一个工具（同步删除表单里的键，保存时作为 removals 提交）。"""
        tools = self.tools()
        tools.pop(name, None)
        self._form["tools"] = tools
        await self.refresh_body()

    def validate_form(self) -> Optional[str]:
        return validate_tool_permissions(self._form)

    # -- 断言辅助 ---------------------------------------------------------

    @property
    def tool_names(self) -> list[str]:
        """当前界面上的工具名（按渲染顺序）。"""
        return sorted(self.tools())

    def permission_of(self, name: str) -> str:
        """某工具当前的权限值（验收断言用）。"""
        select = self.query_one(f"#{self.wid('tool-' + name)}", Select)
        return "" if select.value is Select.NULL else str(select.value)
