"""设置屏的 4 个服务端分区：基础配置 / LLM 配置 / 工具权限 / MCP 配置。

每个分区都做到与 Web ``packages/features/src/components/settings/`` 的对应面板
**功能对齐**（字段面、枚举取值、条件区块、增删条目、校验文案）：

* :class:`~broca_tui.widgets.dialogs.settings_panels.general.GeneralPanel`
  ↔ ``GeneralConfigPanel.vue``（六个区块）；
* :class:`~broca_tui.widgets.dialogs.settings_panels.llm.LLMPanel`
  ↔ ``LLMConfigPanel.vue``（默认项 + 提供商 + 模型 + Files API + 多模态 + 额外参数）；
* :class:`~broca_tui.widgets.dialogs.settings_panels.tool_permission.ToolPermissionPanel`
  ↔ ``ToolPermissionPanel.vue``（说明块 + 权限表 + 添加工具）；
* :class:`~broca_tui.widgets.dialogs.settings_panels.mcp.McpPanel`
  ↔ ``McpConfigPanel.vue``（服务器卡片 + 传输方式 + 添加/删除/重命名）。

公共骨架在 :mod:`.base`：加载 / 合并式保存 / 重置 / 脏状态 / 控件工厂。所有字段表、
路径工具与校验函数在 :mod:`broca_tui.core.settings_fields`（纯函数、脱屏可测）。
"""

from __future__ import annotations

from broca_tui.core.settings_fields import (
    GENERAL_FIELDS,
    GENERAL_OMITTED,
    GENERAL_SECTIONS,
    LLM_MODALITIES,
    LLM_OMITTED,
    MCP_OMITTED,
    MCP_SHOWN,
    TOOL_PERMISSION_OMITTED,
    TOOL_PERMISSION_SHOWN,
    FieldSpec,
    Section,
    deep_merge,
    split_wire,
)
from broca_tui.screens.settings import SettingsPanel, register_panel
from broca_tui.widgets.dialogs.settings_panels.base import ConfigFormPanel
from broca_tui.widgets.dialogs.settings_panels.general import GeneralPanel
from broca_tui.widgets.dialogs.settings_panels.llm import LLMPanel
from broca_tui.widgets.dialogs.settings_panels.mcp import McpPanel
from broca_tui.widgets.dialogs.settings_panels.tool_permission import ToolPermissionPanel

__all__ = [
    "GENERAL_FIELDS",
    "GENERAL_OMITTED",
    "GENERAL_SECTIONS",
    "LLM_MODALITIES",
    "LLM_OMITTED",
    "MCP_OMITTED",
    "MCP_SHOWN",
    "TOOL_PERMISSION_OMITTED",
    "TOOL_PERMISSION_SHOWN",
    "ConfigFormPanel",
    "FieldSpec",
    "GeneralPanel",
    "LLMPanel",
    "McpPanel",
    "Section",
    "ToolPermissionPanel",
    "deep_merge",
    "register",
    "split_wire",
]


def register() -> None:
    """把 4 个服务端分区插到「客户端」之前（顺序即 Web 顺序）。"""
    for panel_class, panel_id, label in (
        (GeneralPanel, "general", "基础配置"),
        (LLMPanel, "llm", "LLM 配置"),
        (ToolPermissionPanel, "toolPermission", "工具权限"),
        (McpPanel, "mcp", "MCP 配置"),
    ):
        register_panel(
            SettingsPanel(
                id=panel_id,
                label=label,
                factory=lambda cls=panel_class, pid=panel_id: cls(
                    id=f"settings-panel-{pid}"
                ),
            ),
            before="client",
        )
