"""LLM 模型的 JSON 整块编辑弹窗（extra_body / 更多参数 / 多模态参数）。

对齐 Web：这三块在 Web 上都是弹窗（模型表格的单元格只留入口按钮），TUI 原来把 JSON
文本域摊在模型卡片里，又高又挤。挪进弹窗后模型卡片只剩紧凑的一行字段。

拆成单独文件的原因：``dialogs.py`` 已经接近 500 行的架构门禁（``tests/test_architecture.py``）。
弹窗骨架 ``_Dialog`` 仍住在 ``dialogs.py``，这里只借用它。
"""

from __future__ import annotations

from textual.app import ComposeResult
from textual.widgets import Static, TextArea

from broca_tui.core.settings_fields import display_json, parse_json_object
from broca_tui.widgets.dialogs.settings_panels.dialogs import _Dialog

__all__ = ["JsonEditDialog", "ModalityParamsDialog"]


class JsonEditDialog(_Dialog):
    """编辑一个 JSON 对象（``extra_body`` / 更多参数）：空 = 清空，非法 JSON 就地拦下。"""

    confirm_label = "确定"

    def __init__(self, title: str, hint: str, initial: dict) -> None:
        super().__init__()
        self.title_text = title
        self._hint = hint
        self._initial = initial or {}

    def compose_body(self) -> ComposeResult:
        yield Static(self._hint, classes="dialog-hint")
        yield self.field(
            "JSON 对象（留空 = 清空）",
            TextArea(display_json(self._initial), id="dialog-json", classes="dialog-text"),
        )

    def on_mount(self) -> None:
        self.query_one("#dialog-json", TextArea).styles.height = 10

    def submit(self) -> None:
        text = self.query_one("#dialog-json", TextArea).text.strip()
        if not text:
            self.dismiss({})  # 空对象 = 清空该键（与 Web 的「留空清空」同语义）
            return
        try:
            payload = parse_json_object(text, "JSON")
        except ValueError as exc:
            self.set_error(str(exc))
            return
        self.dismiss(payload)


class ModalityParamsDialog(_Dialog):
    """多模态参数：每个已启用模态（图片/音频/视频）一个 JSON 文本域。

    对齐 Web 的「参数」弹窗：勾选哪些非文本模态，就给出对应模态的参数 JSON 编辑区。
    ``modalities`` 是 ``[(key, label, current_value), ...]``（已排除 text）。
    """

    confirm_label = "确定"

    def __init__(self, title: str, modalities: list[tuple[str, str, dict]]) -> None:
        super().__init__()
        self.title_text = title
        self._modalities = modalities

    def compose_body(self) -> ComposeResult:
        if not self._modalities:
            yield Static(
                "没有可配置参数的模态（先勾选图片 / 音频 / 视频）", classes="dialog-hint"
            )
            return
        for key, label, value in self._modalities:
            yield self.field(
                f"{label}参数（JSON 对象）",
                TextArea(
                    display_json(value or {}),
                    id=f"dialog-modality-{key}",
                    classes="dialog-text",
                ),
            )

    def on_mount(self) -> None:
        for area in self.query(TextArea):
            area.styles.height = 5

    def submit(self) -> None:
        result: dict[str, dict] = {}
        for key, label, _value in self._modalities:
            text = self.query_one(f"#dialog-modality-{key}", TextArea).text.strip()
            if not text:
                result[key] = {}
                continue
            try:
                result[key] = parse_json_object(text, f"{label}参数")
            except ValueError as exc:
                self.set_error(str(exc))
                return
        self.dismiss(result)
