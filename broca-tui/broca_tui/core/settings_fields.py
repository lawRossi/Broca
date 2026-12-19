"""设置屏字段契约的**统一出口**（纯数据 + 纯函数，无 UI 依赖）。

为什么拆成一层 facade：设置页对齐 Web 后，字段表、校验与解析加起来有两千多行，
超过 `broca_tui` 的单文件 500 行门禁。模块拆开后，调用方仍然只 import 这一个模块
（``from broca_tui.core.settings_fields import GENERAL_SECTIONS``），内部结构变化不会
扩散到界面层与测试：

* :mod:`broca_tui.core.settings_spec` —— ``FieldSpec`` / ``Section`` / 取值域 /
  路径与解析工具（``dig`` / ``diff_maps`` / ``parse_scalar`` …）；
* :mod:`broca_tui.core.settings_general` —— 基础配置的六个区块（对齐
  ``GeneralConfigPanel.vue``）与「展示 / 省略 / 生成表之外的键」三本账；
* :mod:`broca_tui.core.settings_llm` —— LLM 的提供商 / 模型 / 模态 / files_api 结构；
* :mod:`broca_tui.core.settings_mcp` —— MCP 的传输方式与服务器字段；
* :mod:`broca_tui.core.settings_validate` —— 四个分区共用的校验（与 Web 同文案）。

**字段 key 的来源**：``packages/features/src/components/settings/generatedFieldMap.ts``
覆盖 Web 面板里挂了 ``data-testid`` 的键。Web 面板还有一批**没有 testid** 的键
（``execution.tool_execution_mode``、``storage.*``、``search.default_*``、
``mcp.tool_timeout``、LLM 的 ``base_url/api_key/files_api/model/...``），TUI 要与 Web
功能对齐就必须也展示它们，因此逐个登记在 :data:`GENERAL_EXTRA` / :data:`LLM_EXTRA` /
:data:`MCP_EXTRA` 里并写明来源；``tests/test_settings_server_panels.py`` 会核账
「展示的键 ∈ 生成表 ∪ EXTRA」与「生成表的键要么展示、要么写进 ``*_OMITTED`` 及理由」。
"""

from __future__ import annotations

from broca_tui.core.settings_general import (
    GENERAL_EXTRA,
    GENERAL_FIELDS,
    GENERAL_OMITTED,
    GENERAL_SECTIONS,
    iter_sections,
)
from broca_tui.core.settings_llm import (
    LLM_CONTEXT_WINDOW_WIRE,
    LLM_EXTRA,
    LLM_FILES_API_FIELDS,
    LLM_MODALITY_PARAMS,
    LLM_MODEL_FIELDS,
    LLM_OMITTED,
    LLM_PROVIDER_FIELDS,
    llm_defaults,
    llm_models,
    llm_providers,
    model_extra_param_keys,
    model_modality,
    validate_llm,
    validate_llm_default,
)
from broca_tui.core.settings_mcp import (
    MCP_EXTRA,
    MCP_HTTP_FIELDS,
    MCP_OMITTED,
    MCP_OPTIONAL_FIELDS,
    MCP_SHARED_FIELDS,
    MCP_SHOWN,
    MCP_STDIO_FIELDS,
    MCP_TRANSPORT_KEYS,
    MCP_TRANSPORTS,
    mcp_transport,
    validate_mcp,
)
from broca_tui.core.settings_spec import (
    EXECUTION_MODES,
    FETCH_PROVIDERS,
    LLM_DEFAULT_KEY,
    LLM_MODALITIES,
    LOG_LEVELS,
    MODEL_EXTRA_EXCLUDED,
    PERMISSION_VALUE_DESCRIPTIONS,
    PERMISSION_VALUES,
    SEARCH_PROVIDERS,
    TOOL_EXECUTION_MODES,
    TOOL_PERMISSION_DESCRIPTION,
    TOOL_PERMISSION_SHOWN,
    FieldSpec,
    Section,
    assign_path,
    deep_delete,
    deep_merge,
    diff_maps,
    dig,
    display_json,
    display_lines,
    display_value,
    parse_json_object,
    parse_lines,
    parse_scalar,
    slug,
    split_wire,
)
from broca_tui.core.settings_validate import (
    TOOL_PERMISSION_OMITTED,
    validate_general,
    validate_tool_permissions,
)

__all__ = [
    "CLIENT_OMITTED",
    "EXECUTION_MODES",
    "FETCH_PROVIDERS",
    "FieldSpec",
    "GENERAL_EXTRA",
    "GENERAL_FIELDS",
    "GENERAL_OMITTED",
    "GENERAL_SECTIONS",
    "LLM_DEFAULT_KEY",
    "LLM_EXTRA",
    "LLM_FILES_API_FIELDS",
    "LLM_CONTEXT_WINDOW_WIRE",
    "LLM_MODALITIES",
    "LLM_MODALITY_PARAMS",
    "LLM_MODEL_FIELDS",
    "LLM_OMITTED",
    "LLM_PROVIDER_FIELDS",
    "LOG_LEVELS",
    "MCP_EXTRA",
    "MCP_HTTP_FIELDS",
    "MCP_OMITTED",
    "MCP_OPTIONAL_FIELDS",
    "MCP_SHARED_FIELDS",
    "MCP_SHOWN",
    "MCP_STDIO_FIELDS",
    "MCP_TRANSPORTS",
    "MCP_TRANSPORT_KEYS",
    "MODEL_EXTRA_EXCLUDED",
    "PERMISSION_VALUES",
    "PERMISSION_VALUE_DESCRIPTIONS",
    "SEARCH_PROVIDERS",
    "Section",
    "TOOL_EXECUTION_MODES",
    "TOOL_PERMISSION_DESCRIPTION",
    "TOOL_PERMISSION_OMITTED",
    "TOOL_PERMISSION_SHOWN",
    "assign_path",
    "deep_delete",
    "deep_merge",
    "diff_maps",
    "dig",
    "display_json",
    "display_lines",
    "display_value",
    "iter_sections",
    "llm_defaults",
    "llm_models",
    "llm_providers",
    "mcp_transport",
    "model_extra_param_keys",
    "model_modality",
    "parse_json_object",
    "parse_lines",
    "parse_scalar",
    "slug",
    "split_wire",
    "validate_general",
    "validate_llm",
    "validate_llm_default",
    "validate_mcp",
    "validate_tool_permissions",
]

#: 「客户端」分区不展示的 key：TUI 的后端/Socket 地址来自服务端 ``configs.json``，
#: 不存在 VS Code 扩展那套「本机覆盖」概念（``serverUrl`` / ``wsUrl`` 是 VS Code 专属）。
CLIENT_OMITTED: dict[str, str] = {
    "serverUrl": "VS Code 扩展的本机覆盖项；TUI 直接读服务端配置",
    "wsUrl": "VS Code 扩展的本机覆盖项；TUI 直接读服务端配置",
}
