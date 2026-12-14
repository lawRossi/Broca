"""MCP 配置分区：字段表、传输方式判定与校验。

传输方式按「字段是否存在」判定（不能用值的 truthiness）：Web 切到 HTTP 时 ``url``
会先被置成空串，按 truthiness 判定会立刻回落 stdio，URL 输入框随之消失。
"""

from __future__ import annotations

from typing import Optional

from broca_tui.core.settings_spec import (
    MCP_SHOWN,
    MCP_TRANSPORT_KEYS,
    MCP_TRANSPORTS,
    FieldSpec,
)

__all__ = [
    "MCP_EXTRA",
    "MCP_HTTP_FIELDS",
    "MCP_OMITTED",
    "MCP_OPTIONAL_FIELDS",
    "MCP_SHARED_FIELDS",
    "MCP_SHOWN",
    "MCP_STDIO_FIELDS",
    "MCP_TRANSPORTS",
    "MCP_TRANSPORT_KEYS",
    "mcp_transport",
    "validate_mcp",
]


# ---------------------------------------------------------------------------
# MCP 分区
# ---------------------------------------------------------------------------

#: stdio 传输的服务器字段（``args`` 逐行、``env`` 是字符串映射）。
MCP_STDIO_FIELDS: tuple[FieldSpec, ...] = (
    FieldSpec("command", "Command", placeholder="如 npx / uvx", hint="stdio 传输必填：启动 MCP 服务器的可执行文件"),
    FieldSpec("cwd", "工作目录（cwd）", placeholder="留空 = 继承后端进程的工作目录"),
    FieldSpec("args", "Args（每行一个）", kind="lines", hint="传给 command 的参数，一行一个"),
    FieldSpec("env", "Env（JSON 对象）", kind="json", hint='形如 {"KEY": "value"}，值必须是字符串'),
)

#: http 传输的服务器字段。
MCP_HTTP_FIELDS: tuple[FieldSpec, ...] = (
    FieldSpec("url", "URL", placeholder="https://api.example.com/mcp", hint="HTTP 传输必填：MCP 服务端地址"),
    FieldSpec("headers", "Headers（JSON 对象）", kind="json", hint='形如 {"Authorization": "Bearer ..."}'),
)

#: 两种传输共用的可选字段。
MCP_OPTIONAL_FIELDS: tuple[FieldSpec, ...] = (
    FieldSpec("tool_timeout", "工具超时（秒）", kind="float", minimum=0, placeholder="留空使用默认"),
)

#: 服务器名（重命名入口）在生成表里的键。
MCP_SHARED_FIELDS: tuple[FieldSpec, ...] = (FieldSpec("name", "服务器名"),)

#: MCP 分区没有省略生成表里的任何键（7 个键都展示）。
MCP_OMITTED: dict[str, str] = {}

#: MCP 分区「生成表之外但 Web 同样编辑」的键。
MCP_EXTRA: dict[str, str] = {
    "tool_timeout": "Web 服务器卡片的「工具超时」（tool_timeout）输入框",
}


def mcp_transport(server: dict) -> str:
    """按「字段是否存在」判定传输方式（不能用值的 truthiness，见 Web 的回归注释）。"""
    if "command" in (server or {}):
        return "stdio"
    return "http" if "url" in (server or {}) else "stdio"


def validate_mcp(config: dict) -> Optional[str]:
    """MCP 配置校验（与 Web ``McpConfigPanel.vue`` 的 ``validate()`` 同判据）。"""
    for name, server in (config or {}).items():
        if not str(name).strip():
            return "MCP 服务器名不能为空"
        if not isinstance(server, dict):
            return f"服务器「{name}」必须是对象"
        has_command = "command" in server
        has_url = "url" in server
        if not has_command and not has_url:
            return f"服务器「{name}」必须配置 command（stdio）或 url（HTTP）"
        if has_command and not str(server.get("command") or "").strip():
            return f"服务器「{name}」的 command 不能为空"
        args = server.get("args")
        if args is not None and (
            not isinstance(args, list) or any(not isinstance(item, str) for item in args)
        ):
            return f"服务器「{name}」的 args 必须是字符串数组"
        for field_name, label in (("env", "env"), ("headers", "headers")):
            mapping = server.get(field_name)
            if mapping is None:
                continue
            if not isinstance(mapping, dict) or any(
                not isinstance(value, str) for value in mapping.values()
            ):
                return f"服务器「{name}」的 {label} 必须是「字符串 → 字符串」对象"
        cwd = server.get("cwd")
        if cwd is not None and not isinstance(cwd, str):
            return f"服务器「{name}」的 cwd 必须是字符串"
        if has_url and not str(server.get("url") or "").strip():
            return f"服务器「{name}」的 url 不能为空"
        timeout = server.get("tool_timeout")
        if timeout is not None and (
            isinstance(timeout, bool)
            or not isinstance(timeout, (int, float))
            or timeout <= 0
        ):
            return f"服务器「{name}」的 tool_timeout 必须是正数"
    return None
