"""MCP 配置分区：服务器卡片（重命名 / 传输方式 / 各自字段）+ 添加 / 删除。

对齐 Web ``McpConfigPanel.vue``：

* 顶部说明块（``command`` 或 ``url`` 二选一 + 读取优先级）；
* 每个服务器一张卡片：服务器名（可重命名）、传输方式（stdio / HTTP）、
  对应字段（stdio: command / cwd / args / env；HTTP: url / headers）、tool_timeout、删除；
* 空状态 + 「添加服务器」弹窗。

传输方式按「字段是否存在」判定（:func:`broca_tui.core.settings_fields.mcp_transport`），
切换时删除另一侧的字段并给必填项补空串 —— 与 Web 的 ``setTransport`` 同语义
（用 truthiness 判定会让「刚切到 HTTP、url 还是空串」立刻弹回 stdio，URL 输入框消失）。
"""

from __future__ import annotations

from typing import Any, Iterable, Optional

from textual.containers import Horizontal, Vertical
from textual.widgets import Button, Label, Static

from broca_tui.core.settings_fields import (
    MCP_HTTP_FIELDS,
    MCP_OPTIONAL_FIELDS,
    MCP_STDIO_FIELDS,
    MCP_TRANSPORT_KEYS,
    MCP_TRANSPORTS,
    FieldSpec,
    dig,
    mcp_transport,
    validate_mcp,
)
from broca_tui.widgets.dialogs.settings_panels.base import ConfigFormPanel
from broca_tui.widgets.dialogs.settings_panels.dialogs import (
    AddMcpServerDialog,
    TextPromptDialog,
)

__all__ = ["McpPanel"]

#: 传输方式下拉的伪 wire 前缀（不写进配置，由本分区拦截）。
TRANSPORT_WIRE_PREFIX = "__transport__."

_MCP_DESCRIPTION = (
    "MCP（Model Context Protocol）服务器配置。每个服务器需配置 command（stdio 子进程）"
    "或 url（HTTP/SSE）之一。"
)
_MCP_PRIORITY = (
    "读取优先级：{workspace}/.broca/mcp_config.json（工作区，最高） > "
    "~/.broca/configs/mcp_config.json（全局，本分区编辑此文件）。"
)


class McpPanel(ConfigFormPanel):
    """MCP 配置：每个服务器一张卡片（整份字段可编辑）。"""

    panel_id = "mcp"
    title = "MCP 配置"
    hint = "MCP 服务器配置（mcp_config.json，新配置对新启动的服务生效）"

    # -- 组合 -------------------------------------------------------------

    def action_buttons(self) -> Iterable[Button]:
        return [
            self.action_button(
                "添加服务器", key="add", on_press=lambda: self.open_add_dialog()
            )
        ]

    def build_body(self) -> list[Any]:
        widgets: list[Any] = [self.notice_block()]
        servers = self.servers()
        if not servers:
            widgets.append(
                Static("暂无 MCP 服务器配置，点击「添加服务器」创建", classes="settings-empty")
            )
            return widgets
        for name in sorted(servers):
            widgets.append(self.server_card(name, servers[name]))
        return widgets

    def servers(self) -> dict[str, Any]:
        """当前表单里的服务器表（跳过只读元数据键）。"""
        return {
            key: value
            for key, value in self._form.items()
            if isinstance(value, dict) and not key.startswith("_")
        }

    def notice_block(self) -> Any:
        return Vertical(
            Static(_MCP_DESCRIPTION, classes="settings-notice-line"),
            Static(_MCP_PRIORITY, classes="settings-notice-line"),
            classes="settings-notice",
        )

    def server_card(self, name: str, server: dict[str, Any]) -> Any:
        """一个服务器的卡片：头部（名字 + 动作）+ 传输方式 + 字段。"""
        transport = mcp_transport(server)
        head = Horizontal(
            Label(f"{name}", classes="settings-card-title"),
            Label("stdio" if transport == "stdio" else "HTTP", classes="settings-tag"),
            self.action_button(
                "重命名",
                key=f"rename-{name}",
                on_press=lambda target=name: self.open_rename_dialog(target),
            ),
            self.action_button(
                "删除服务器",
                key=f"del-{name}",
                on_press=lambda target=name: self.run_worker(
                    self.remove_server(target), group=f"cfg-{self.id_prefix}"
                ),
            ),
            classes="settings-card-head",
        )
        transport_spec = FieldSpec(
            wire=f"{TRANSPORT_WIRE_PREFIX}{name}",
            label="传输方式",
            kind="enum",
            options=MCP_TRANSPORTS,
            hint="stdio 走本地子进程，HTTP 走远程 SSE；切换会清掉另一侧的字段",
        )
        fields = MCP_STDIO_FIELDS if transport == "stdio" else MCP_HTTP_FIELDS
        children: list[Any] = [
            head,
            self.field_block(
                transport_spec,
                self.select_input(transport_spec, transport, key=f"transport-{name}"),
            ),
        ]
        for spec in fields:
            children.append(self.field_block(spec, self.mcp_control(name, spec, server)))
        for spec in MCP_OPTIONAL_FIELDS:
            children.append(self.field_block(spec, self.mcp_control(name, spec, server)))
        return Vertical(*children, classes="settings-card")

    def mcp_control(self, name: str, spec: FieldSpec, server: dict[str, Any]) -> Any:
        """服务器字段控件（写回路径 = ``(服务器名, 字段)``）。"""
        wire = (name, spec.wire)
        key = f"{name}::{spec.wire}"
        value = dig(server, spec.wire)
        if spec.kind == "json":
            return self.json_input(spec, value, height=4, wire=wire, key=key)
        if spec.kind == "lines":
            return self.lines_input(spec, value, height=4, wire=wire, key=key)
        return self.text_input(spec, value, wire=wire, key=key)

    # -- 传输方式切换（伪 wire 拦截）--------------------------------------

    def set_value(self, wire: Any, value: Any) -> None:
        if isinstance(wire, str) and wire.startswith(TRANSPORT_WIRE_PREFIX):
            self.apply_transport(wire[len(TRANSPORT_WIRE_PREFIX) :], str(value))
            return
        super().set_value(wire, value)

    def apply_transport(self, name: str, transport: str) -> None:
        """切换传输方式：删除另一侧字段并补必填空串（与 Web ``setTransport`` 一致）。"""
        server = self._form.get(name)
        if not isinstance(server, dict):
            return
        keep = MCP_TRANSPORT_KEYS.get(transport, ())
        for key in ("command", "url", "args", "env", "cwd", "headers"):
            if key in server and key not in keep:
                del server[key]
        if transport == "stdio":
            server.setdefault("command", "")
        else:
            server.setdefault("url", "")
        self.run_worker(self.refresh_body(), group=f"cfg-{self.id_prefix}-body", exclusive=True)

    # -- 动作 -------------------------------------------------------------

    def open_add_dialog(self) -> None:
        self.app.push_screen(AddMcpServerDialog(), self._on_added)

    def _on_added(self, result: Optional[dict]) -> None:
        if not result:
            return
        name = result["name"]
        if name in self._form:
            self._set_error(f"服务器「{name}」已存在")
            return
        self._set_error("")
        self._form[name] = result["server"]
        self.run_worker(self.refresh_body(), group=f"cfg-{self.id_prefix}-body", exclusive=True)

    def open_rename_dialog(self, name: str) -> None:
        self.app.push_screen(
            TextPromptDialog(
                title=f"重命名 MCP 服务器（{name}）",
                label="新的服务器名",
                placeholder="如 filesystem",
                initial=name,
            ),
            lambda result, old=name: self.rename_server(old, result),
        )

    def rename_server(self, old: str, new: Optional[str]) -> None:
        """重命名（键顺序保持原位；重名只报错不覆盖）。"""
        if not new:
            return
        new = new.strip()
        if not new or new == old:
            return
        if new in self._form:
            self._set_error(f"服务器「{new}」已存在")
            return
        rebuilt: dict[str, Any] = {}
        for key, value in self._form.items():
            rebuilt[new if key == old else key] = value
        self._form = rebuilt
        self._set_error("")
        self.run_worker(self.refresh_body(), group=f"cfg-{self.id_prefix}-body", exclusive=True)

    async def remove_server(self, name: str) -> None:
        self._form.pop(name, None)
        await self.refresh_body()

    def validate_form(self) -> Optional[str]:
        return validate_mcp(self._form)

    # -- 断言辅助 ---------------------------------------------------------

    @property
    def server_names(self) -> list[str]:
        return sorted(self.servers())

    def transport_of(self, name: str) -> str:
        """某服务器当前选中的传输方式（验收断言用）。"""
        server = self._form.get(name)
        return mcp_transport(server if isinstance(server, dict) else {})
