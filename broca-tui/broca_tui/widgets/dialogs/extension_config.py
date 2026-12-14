"""扩展配置文件编辑弹窗（JSON 原文 + 提交前校验）。

为什么是「文本编辑」而不是「表单」：扩展配置的形状由扩展自己定（``ASR`` 参数、
飞书凭据……），TUI 侧维护一份 schema 就等于把扩展的私有格式抄进核心，扩展一改字段
TUI 就会误判。Web 侧也是原文编辑 + 校验（``docs/extensions-development.md:407``）。

校验时机（G3 / F6）：

* **提交前**在本地做 JSON 解析 + 「顶层必须是对象」检查；不通过就就地提示，
  **不发 PUT、不落盘**（后端 400 之前就该拦住）；
* 通过后提交**原文**（不重排、不缩进、不丢注释性空白），后端只认字符串。

只对 ``has_config=true`` 的扩展开放入口：后端对没有配置文件的扩展返回 404 且**不会**
顺手创建一个空文件，界面提前门控可以避免用户点了才看到 404。
"""

from __future__ import annotations

import json
from typing import Any, Optional

from textual import on
from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.screen import ModalScreen
from textual.widgets import Button, Label, Static, TextArea

from broca_tui.api.extension import ExtensionAPI
from broca_tui.core.lifecycle import close_api_soon

__all__ = ["ExtensionConfigDialog", "validate_config_text"]

#: 编辑器高度（行）：够看一个中等大小的配置，又不至于把弹窗撑满屏。
_EDITOR_HEIGHT = 16


def validate_config_text(text: str) -> Optional[str]:
    """校验配置原文；合法返回 ``None``，否则返回可直接展示的中文原因。

    只做两件事（与后端 400 的判据保持一致）：能否解析成 JSON、顶层是不是对象。
    ``[]`` / ``"str"`` / ``42`` 一律拒绝 —— 后端服务端配置文件要求顶层是对象。
    """
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        return f"JSON 解析失败：第 {exc.lineno} 行第 {exc.colno} 列，{exc.msg}"
    if not isinstance(payload, dict):
        return f"顶层必须是对象（当前是 {type(payload).__name__}）"
    return None


class ExtensionConfigDialog(ModalScreen):
    """``GET/PUT /api/extensions/{id}/config`` 的文本编辑器。"""

    DEFAULT_CSS = """
    ExtensionConfigDialog {
        align: center middle;
    }

    ExtensionConfigDialog > .dialog {
        width: 90;
        height: auto;
        max-height: 90%;
        background: $surface;
        border: thick $primary;
        padding: 1 2;
    }

    ExtensionConfigDialog .dialog-title {
        text-style: bold;
        padding: 0 0 1 0;
        text-align: center;
    }

    ExtensionConfigDialog .dialog-path {
        color: $text-muted;
        padding: 0 0 1 0;
    }

    ExtensionConfigDialog #ext-config-text {
        height: 16;
        border: solid $border;
    }

    ExtensionConfigDialog #ext-config-error {
        color: $error;
        height: auto;
    }

    ExtensionConfigDialog .dialog-actions {
        height: auto;
        align: right middle;
        padding: 1 0 0 0;
    }
    """

    BINDINGS = [("escape", "cancel", "取消")]

    def __init__(self, extension_id: str, api: Optional[ExtensionAPI] = None) -> None:
        """Args: ``extension_id`` 目标扩展；``api`` 便于测试注入（省略时新建）。"""
        super().__init__()
        self.extension_id = extension_id
        self._api = api or ExtensionAPI()
        #: True = 这条连接由本弹窗自建，卸载时也由本弹窗关闭（注入的归调用方管）
        self._owns_api = api is None
        self._path = ""
        self._loading = True

    # -- 组合 -------------------------------------------------------------

    def compose(self) -> ComposeResult:
        with Vertical(classes="dialog"):
            yield Label(f"扩展配置 · {self.extension_id}", classes="dialog-title")
            yield Static("", id="ext-config-path", classes="dialog-path")
            yield TextArea("", id="ext-config-text")
            yield Static("", id="ext-config-error")
            with Horizontal(classes="dialog-actions"):
                yield Button("保存", id="btn-ext-config-save", variant="primary")
                yield Button("取消", id="btn-ext-config-cancel")

    def on_mount(self) -> None:
        self.run_worker(self.load(), group="ext-config-load", exclusive=True)

    def on_unmount(self) -> None:
        """卸载时关掉自建的 ``ExtensionAPI`` 连接（避免 aiohttp session 泄漏）。"""
        if self._owns_api:
            close_api_soon(self._api)

    # -- 数据 -------------------------------------------------------------

    async def load(self) -> None:
        """拉取配置原文填进编辑器；失败在弹窗内提示（不关窗、不抛）。"""
        self._loading = True
        try:
            payload = await self._api.get_config_text(self.extension_id)
        except Exception as exc:  # 404/网络/解析：都只提示
            self._loading = False
            self._set_error(f"无法加载配置：{type(exc).__name__}: {exc}")
            return
        content = payload.get("content") if isinstance(payload, dict) else None
        self._path = str((payload or {}).get("path") or "") if isinstance(payload, dict) else ""
        self._loading = False
        self._set_text("ext-config-path", self._path)
        self._editor().text = content if isinstance(content, str) else ""

    def text(self) -> str:
        """编辑器当前内容（验收断言用）。"""
        return self._editor().text

    async def save(self) -> bool:
        """校验 → 提交。返回是否真的发出 PUT（非法输入返回 ``False``）。"""
        if self._loading:  # pragma: no cover - 载入中极短窗口
            return False
        content = self._editor().text
        error = validate_config_text(content)
        if error is not None:
            self._set_error(error)
            return False
        try:
            await self._api.put_config_text(self.extension_id, content)
        except Exception as exc:
            self._set_error(f"保存失败：{type(exc).__name__}: {exc}")
            return False
        self._set_error("")
        return True

    # -- 交互 -------------------------------------------------------------

    @on(Button.Pressed, "#btn-ext-config-save")
    def _save_pressed(self, event: Button.Pressed) -> None:
        event.stop()
        self.run_worker(self._save_and_close(), group="ext-config-save", exclusive=True)

    async def _save_and_close(self) -> None:
        if await self.save():
            self.dismiss(True)

    @on(Button.Pressed, "#btn-ext-config-cancel")
    def _cancel_pressed(self, event: Button.Pressed) -> None:
        event.stop()
        self.action_cancel()

    def action_cancel(self) -> None:
        self.dismiss(False)

    # -- 渲染工具 ---------------------------------------------------------

    def _editor(self) -> TextArea:
        return self.query_one("#ext-config-text", TextArea)

    def error_text(self) -> str:
        """当前错误提示（验收断言用）。"""
        return str(self.query_one("#ext-config-error", Static).render())

    def _set_error(self, message: str) -> None:
        try:
            self.query_one("#ext-config-error", Static).update(message)
        except Exception:  # pragma: no cover - 已关闭
            pass

    def _set_text(self, widget_id: str, text: Any) -> None:
        try:
            self.query_one(f"#{widget_id}", Static).update(text)
        except Exception:  # pragma: no cover - 已关闭
            pass
