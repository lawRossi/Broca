"""设置页里「添加 X」用的模态弹窗（工具 / MCP 服务器 / LLM 提供商 / LLM 模型）。

为什么用 ``ModalScreen`` + ``dismiss(payload)``：添加动作要改的是**分区表单**的
``self._form``，弹窗只负责收集一份合法 payload 并返回。校验在弹窗内完成（不通过时
就地提示、不关闭），分区收到 payload 后统一走 ``refresh_body()`` 重绘 —— 校验规则与
Web 的弹窗同文案（``ToolPermissionPanel.vue`` / ``McpConfigPanel.vue`` /
``LLMConfigPanel.vue`` 的 ``confirmAdd*``）。

返回 ``None`` = 用户取消（Esc / 取消按钮 / 点关闭）。
"""

from __future__ import annotations

from typing import Any, Optional

from textual import on
from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.screen import ModalScreen
from textual.widgets import Button, Input, Label, Select, Static, TextArea

from broca_tui.core.settings_fields import (
    LLM_MODALITIES,
    PERMISSION_VALUE_DESCRIPTIONS,
    PERMISSION_VALUES,
    parse_json_object,
    parse_lines,
)

__all__ = [
    "AddToolDialog",
    "AddMcpServerDialog",
    "AddProviderDialog",
    "AddModelDialog",
    "TextPromptDialog",
]

_DIALOG_CSS = """
    /* 选择器必须以 `_Dialog`（本类名）开头：Textual 会把 DEFAULT_CSS 的作用域
    前置到首选择器，若写 `ModalScreen` 会被拼成 `_Dialog ModalScreen ...`（ModalScreen
    就是本类自身、不是其后代），整段规则全部失效。对齐 Web 的弹窗尺寸：定宽 + 最大
    高度 90% + 内容超高时滚动，避免撑满整屏。 */
    _Dialog {
        align: center middle;
    }

    _Dialog > .dialog {
        width: 76;
        height: auto;
        max-height: 90%;
        overflow-y: auto;
        background: $surface;
        border: thick $primary;
        padding: 1 2;
    }

    _Dialog .dialog-title {
        text-style: bold;
        padding: 0 0 1 0;
        text-align: center;
        width: 1fr;
    }

    _Dialog .dialog-field {
        height: auto;
        margin: 0 0 1 0;
    }

    _Dialog .dialog-field Label {
        width: 1fr;
        color: $text-muted;
    }

    _Dialog .dialog-input {
        width: 1fr;
        height: 1;
        border: none;
        background: $surface-lighten-1;
    }

    _Dialog .dialog-select {
        width: 1fr;
        height: 3;
    }

    _Dialog .dialog-text {
        width: 1fr;
        border: solid $border;
    }

    _Dialog .dialog-error {
        color: $error;
        height: auto;
    }

    _Dialog .dialog-hint {
        color: $text-muted;
        height: auto;
    }

    _Dialog .dialog-actions {
        height: auto;
        align: right middle;
        padding: 1 0 0 0;
    }

    _Dialog .dialog-actions Button {
        margin: 0 0 0 1;
    }
"""


class _Dialog(ModalScreen):
    """弹窗公共骨架：标题 + 内容 + 错误行 + 取消/确定。"""

    DEFAULT_CSS = _DIALOG_CSS
    BINDINGS = [("escape", "cancel", "取消")]
    #: 标题文案。
    title_text: str = ""
    #: 确定按钮文案。
    confirm_label: str = "添加"

    def compose(self) -> ComposeResult:
        with Vertical(classes="dialog"):
            yield Label(self.title_text, classes="dialog-title")
            yield from self.compose_body()
            yield Static("", id="dialog-error", classes="dialog-error")
            with Horizontal(classes="dialog-actions"):
                yield Button(self.confirm_label, id="btn-dialog-confirm", variant="primary")
                yield Button("取消", id="btn-dialog-cancel")

    def compose_body(self) -> ComposeResult:
        """子类实现：弹窗表单内容。"""
        raise NotImplementedError

    # -- 交互 -------------------------------------------------------------

    @on(Button.Pressed)
    def _button_pressed(self, event: Button.Pressed) -> None:
        event.stop()
        if event.button.id == "btn-dialog-confirm":
            self.submit()
        else:
            self.dismiss(None)

    def action_cancel(self) -> None:
        self.dismiss(None)

    def submit(self) -> None:
        """校验并返回 payload（不通过时只显示错误）。"""
        raise NotImplementedError

    # -- 工具 -------------------------------------------------------------

    def field(self, label: str, control: Any) -> Vertical:
        return Vertical(Label(label, classes="dialog-field-label"), control, classes="dialog-field")

    def inline(self, label: str, control: Any) -> Horizontal:
        return Horizontal(Label(label, classes="dialog-field-label"), control, classes="dialog-field")

    def set_error(self, message: str) -> None:
        self.query_one("#dialog-error", Static).update(message)


# ---------------------------------------------------------------------------
# 工具权限
# ---------------------------------------------------------------------------


class AddToolDialog(_Dialog):
    """添加工具：工具名 + 初始权限。"""

    title_text = "添加工具"

    def compose_body(self) -> ComposeResult:
        yield self.field(
            "工具名（如 read_file、bash）",
            Input(placeholder="如 read_file", id="dialog-tool-name", classes="dialog-input"),
        )
        yield self.field(
            "权限",
            Select(
                [
                    (f"{value}（{PERMISSION_VALUE_DESCRIPTIONS[value]}）", value)
                    for value in PERMISSION_VALUES
                ],
                value="allow",
                allow_blank=False,
                id="dialog-tool-permission",
                classes="dialog-select",
            ),
        )
        yield Static(
            "读取顺序：workspace → 全局 → 默认 allow", classes="dialog-hint"
        )

    def submit(self) -> None:
        name = self.query_one("#dialog-tool-name", Input).value.strip()
        if not name:
            self.set_error("工具名不能为空")
            return
        permission = self.query_one("#dialog-tool-permission", Select).value
        self.dismiss({"name": name, "permission": str(permission)})


# ---------------------------------------------------------------------------
# MCP 服务器
# ---------------------------------------------------------------------------


class AddMcpServerDialog(_Dialog):
    """添加 MCP 服务器：名称 + 传输方式 + 对应字段。"""

    title_text = "添加 MCP 服务器"

    def compose_body(self) -> ComposeResult:
        yield self.field(
            "服务器名",
            Input(placeholder="如 filesystem", id="dialog-mcp-name", classes="dialog-input"),
        )
        yield self.field(
            "传输方式",
            Select(
                [("stdio（本地子进程）", "stdio"), ("HTTP（远程 SSE）", "http")],
                value="stdio",
                allow_blank=False,
                id="dialog-mcp-transport",
                classes="dialog-select",
            ),
        )
        with Vertical(id="dialog-mcp-stdio"):
            yield self.field(
                "Command",
                Input(placeholder="如 npx / uvx", id="dialog-mcp-command", classes="dialog-input"),
            )
            yield self.field(
                "Args（每行一个）",
                TextArea("", id="dialog-mcp-args", classes="dialog-text"),
            )
            yield self.field(
                "Env（JSON 对象，可留空）",
                TextArea("", id="dialog-mcp-env", classes="dialog-text"),
            )
        with Vertical(id="dialog-mcp-http"):
            yield self.field(
                "URL",
                Input(
                    placeholder="https://api.example.com/mcp",
                    id="dialog-mcp-url",
                    classes="dialog-input",
                ),
            )
            yield self.field(
                "Headers（JSON 对象，可留空）",
                TextArea("", id="dialog-mcp-headers", classes="dialog-text"),
            )
        yield self.field(
            "工具超时（秒，可留空）",
            Input(placeholder="留空使用默认", id="dialog-mcp-timeout", classes="dialog-input"),
        )

    def on_mount(self) -> None:
        for area in self.query(TextArea):
            area.styles.height = 4
        self._sync_transport()

    @on(Select.Changed, "#dialog-mcp-transport")
    def _transport_changed(self, event: Select.Changed) -> None:
        event.stop()
        self._sync_transport()

    def _sync_transport(self) -> None:
        transport = self.query_one("#dialog-mcp-transport", Select).value
        stdio = str(transport) != "http"
        self.query_one("#dialog-mcp-stdio").display = stdio
        self.query_one("#dialog-mcp-http").display = not stdio

    def submit(self) -> None:
        name = self.query_one("#dialog-mcp-name", Input).value.strip()
        if not name:
            self.set_error("服务器名不能为空")
            return
        transport = str(self.query_one("#dialog-mcp-transport", Select).value)
        server: dict[str, Any] = {}
        if transport == "http":
            url = self.query_one("#dialog-mcp-url", Input).value.strip()
            if not url:
                self.set_error("HTTP 传输需要填写 url")
                return
            headers_text = self.query_one("#dialog-mcp-headers", TextArea).text.strip()
            if headers_text:
                try:
                    headers = parse_json_object(headers_text, "请求头")
                except ValueError as exc:
                    self.set_error(str(exc))
                    return
                if headers:
                    server["headers"] = headers
            server["url"] = url
        else:
            command = self.query_one("#dialog-mcp-command", Input).value.strip()
            if not command:
                self.set_error("stdio 传输需要填写 command")
                return
            env_text = self.query_one("#dialog-mcp-env", TextArea).text.strip()
            if env_text:
                try:
                    env = parse_json_object(env_text, "环境变量")
                except ValueError as exc:
                    self.set_error(str(exc))
                    return
                if env:
                    server["env"] = env
            server["command"] = command
            args = parse_lines(self.query_one("#dialog-mcp-args", TextArea).text)
            if args:
                server["args"] = args
        timeout_text = self.query_one("#dialog-mcp-timeout", Input).value.strip()
        if timeout_text:
            try:
                server["tool_timeout"] = float(timeout_text)
            except ValueError:
                self.set_error("工具超时必须是数字")
                return
        self.dismiss({"name": name, "server": server})


# ---------------------------------------------------------------------------
# LLM 提供商 / 模型
# ---------------------------------------------------------------------------


class AddProviderDialog(_Dialog):
    """添加提供商：只需要一个 id（其余字段在卡片里填）。"""

    title_text = "添加提供商"

    def compose_body(self) -> ComposeResult:
        yield self.field(
            "提供商 ID",
            Input(
                placeholder="如 deepseek、openrouter",
                id="dialog-provider-id",
                classes="dialog-input",
            ),
        )
        yield Static(
            "添加后在该提供商的卡片里填 Base URL / API Key", classes="dialog-hint"
        )

    def submit(self) -> None:
        provider_id = self.query_one("#dialog-provider-id", Input).value.strip()
        if not provider_id:
            self.set_error("提供商 ID 不能为空")
            return
        self.dismiss({"provider_id": provider_id})


class AddModelDialog(_Dialog):
    """添加模型：别名 / 实际模型名 / max_tokens / 上下文窗口 / 多模态。"""

    title_text = "添加模型"

    def __init__(self, provider_id: str) -> None:
        super().__init__()
        self.provider_id = provider_id
        self.title_text = f"添加模型（{provider_id}）"

    def compose_body(self) -> ComposeResult:
        yield self.field(
            "模型别名",
            Input(
                placeholder="如 deepseek-v4-flash",
                id="dialog-model-alias",
                classes="dialog-input",
            ),
        )
        yield self.field(
            "实际模型名",
            Input(
                placeholder="如 openai/deepseek-v4-flash",
                id="dialog-model-name",
                classes="dialog-input",
            ),
        )
        yield self.field(
            "Max Tokens（可留空）",
            Input(placeholder="留空使用默认", id="dialog-model-max-tokens", classes="dialog-input"),
        )
        yield self.field(
            "上下文窗口（可留空）",
            Input(placeholder="留空使用默认", id="dialog-model-context", classes="dialog-input"),
        )
        with Horizontal(classes="dialog-field"):
            for key, label in LLM_MODALITIES:
                yield _ModalityToggle(key, label)

    def submit(self) -> None:
        alias = self.query_one("#dialog-model-alias", Input).value.strip()
        if not alias:
            self.set_error("模型别名不能为空")
            return
        model_name = self.query_one("#dialog-model-name", Input).value.strip()
        if not model_name:
            self.set_error("实际模型名不能为空")
            return
        selected = [toggle.modality for toggle in self.query(_ModalityToggle) if toggle.value]
        if not selected:
            self.set_error("请至少勾选一项多模态能力")
            return
        payload: dict[str, Any] = {"alias": alias, "model": model_name, "modalities": selected}
        max_tokens = self._optional_number("#dialog-model-max-tokens", "Max Tokens")
        if max_tokens is None and self._has_error:
            return
        if max_tokens is not None:
            payload["max_tokens"] = int(max_tokens)
        context = self._optional_number("#dialog-model-context", "上下文窗口")
        if context is None and self._has_error:
            return
        if context is not None:
            payload["context_window"] = int(context)
        self.dismiss(payload)

    _has_error = False

    def _optional_number(self, selector: str, label: str) -> Optional[float]:
        text = self.query_one(selector, Input).value.strip()
        if not text:
            return None
        try:
            return float(text)
        except ValueError:
            self._has_error = True
            self.set_error(f"{label} 必须是数字")
            return None


class _ModalityToggle(Static):
    """多模态勾选（用 Checkbox 渲染，见 ``compose``）。"""

    def __init__(self, modality: str, label: str) -> None:
        super().__init__()
        self.modality = modality
        self.label_text = label

    def compose(self) -> ComposeResult:
        from textual.widgets import Checkbox

        yield Checkbox(self.label_text, value=self.modality == "text", id=f"dialog-modality-{self.modality}")

    @property
    def value(self) -> bool:
        from textual.widgets import Checkbox

        return bool(self.query_one(Checkbox).value)


# ---------------------------------------------------------------------------
# 通用文本输入弹窗（重命名等）
# ---------------------------------------------------------------------------


class TextPromptDialog(_Dialog):
    """单行文本输入弹窗（返回去掉首尾空白的字符串；空串不提交）。"""

    title_text = "输入"
    confirm_label = "确定"

    def __init__(self, title: str, label: str, placeholder: str = "", initial: str = "") -> None:
        super().__init__()
        self.title_text = title
        self.label_text = label
        self.placeholder_text = placeholder
        self.initial_text = initial

    def compose_body(self) -> ComposeResult:
        yield self.field(
            self.label_text,
            Input(
                value=self.initial_text,
                placeholder=self.placeholder_text,
                id="dialog-prompt-value",
                classes="dialog-input",
            ),
        )

    @on(Input.Submitted, "#dialog-prompt-value")
    def _submitted(self, event: Input.Submitted) -> None:
        event.stop()
        self.submit()

    def submit(self) -> None:
        value = self.query_one("#dialog-prompt-value", Input).value.strip()
        if not value:
            self.set_error("不能为空")
            return
        self.dismiss(value)

