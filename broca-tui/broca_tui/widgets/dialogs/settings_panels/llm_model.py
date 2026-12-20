"""LLM 分区的「模型卡片」这一半（``ModelCardMixin``）。

对齐 Web 的模型表格行：一行一个模型 ——

* 卡片头：别名（**点击别名标签直接内联改名**，无独立「重命名」按钮）+ 复制 / 删除模型；
* **字段行**：实际模型名 / Max Tokens / 上下文窗口 **并排一行**（不是三行堆叠）；
* **多模态行**：4 个模态勾选 + 「参数」按钮；
* **高级行**：``extra_body`` / 更多参数 两个入口按钮。

Web 上 ``extra_body`` / 更多参数 / 多模态参数都是弹窗（单元格只剩入口按钮），这里也
改成「按钮 + 弹窗编辑」——JSON 文本域不再摊在卡片里，模型卡片因此变得紧凑。多模态
勾选与 Web 一样仍内联。

拆分原因：单文件 ≤500 行的架构门禁。``model_card`` 组合字段行 / 多模态行 / 高级行，
弹窗写回都按 ``(提供商, 模型别名)`` 定位配置路径。
"""

from __future__ import annotations

from typing import Any

from textual.containers import Horizontal, Vertical
from textual.widgets import Input, Label

from broca_tui.core.settings_fields import (
    LLM_MODALITIES,
    MODEL_EXTRA_EXCLUDED,
    FieldSpec,
    dig,
    model_extra_param_keys,
    model_modality,
)
from broca_tui.widgets.dialogs.settings_panels.json_dialogs import (
    JsonEditDialog,
    ModalityParamsDialog,
)

__all__ = ["ModelCardMixin"]


class ModelCardMixin:
    """单个模型卡片（字段行 / 多模态行 / 高级行 + 三个弹窗写回）。"""

    # -- 组合 -------------------------------------------------------------

    def _inline_field(self, spec: FieldSpec, control: Any, *, wide: bool = False) -> Any:
        """字段行里的一格：标签 + 输入框（宽度 1fr，三格并排占满一行；``wide`` 占 2fr）。"""
        classes = "settings-inline-field settings-inline-field--wide" if wide else "settings-inline-field"
        return Horizontal(
            Label(spec.label, classes="settings-inline-label"),
            control,
            classes=classes,
        )

    @staticmethod
    def _has_extra_body(model: dict[str, Any]) -> bool:
        body = model.get("extra_body")
        return isinstance(body, dict) and bool(body)

    def model_card(self, provider_id: str, alias: str, model: dict[str, Any]) -> Any:
        meta = model.get("meta") if isinstance(model.get("meta"), dict) else {}
        children: list[Any] = [
            self.model_head(provider_id, alias),
            self.model_fields_row(provider_id, alias, model, meta),
            self.modality_row(provider_id, alias, model),
            self.model_advanced_row(provider_id, alias, model),
        ]
        return Vertical(*children, classes="settings-subcard settings-model-card")

    def model_head(self, provider_id: str, alias: str) -> Any:
        """卡片头：可点击内联改名的别名标签 + 复制 / 删除模型。"""
        alias_label = Label(f"{alias}", classes="settings-tag settings-tag-editable")
        # 别名里有小数点（glm-4.7）不能用 id 反解，直接把定位信息挂在控件上（点击处理器读）。
        alias_label.provider_id = provider_id  # type: ignore[attr-defined]
        alias_label.alias = alias  # type: ignore[attr-defined]
        return Horizontal(
            alias_label,
            self.action_button(
                "复制",
                key=f"copy-model-{provider_id}-{alias}",
                on_press=lambda p=provider_id, a=alias: self.duplicate_model(p, a),
            ),
            self.action_button(
                "删除模型",
                key=f"del-model-{provider_id}-{alias}",
                on_press=lambda p=provider_id, a=alias: self.remove_model(p, a),
            ),
            classes="settings-card-head settings-model-head",
        )

    # -- 别名内联改名 ------------------------------------------------------

    def start_alias_edit(self, label: Any) -> None:
        """点别名标签 → 就地换成输入框（回车 / 失焦提交，值不变则还原）。"""
        provider_id = getattr(label, "provider_id", None)
        alias = getattr(label, "alias", None)
        parent = label.parent
        if not provider_id or alias is None or parent is None:
            return
        edit = Input(
            value=alias,
            id=self.wid("alias-edit"),
            classes="settings-alias-input",
        )
        edit.provider_id = provider_id  # type: ignore[attr-defined]
        edit.original_alias = alias  # type: ignore[attr-defined]
        label.remove()
        parent.mount(edit, before=0)
        self.set_timer(0.05, lambda: edit.focus())

    def commit_alias_edit(self, edit: Any) -> None:
        """提交内联改名：空 / 未变只还原，否则改名后统一重绘（成功与失败都还原成标签）。"""
        if getattr(edit, "_alias_committed", False):
            return
        edit._alias_committed = True  # type: ignore[attr-defined]
        provider_id = getattr(edit, "provider_id", None)
        old_alias = getattr(edit, "original_alias", None)
        new_alias = (edit.value or "").strip()
        if provider_id and old_alias is not None:
            self.rename_model(provider_id, old_alias, new_alias)
        self._rerender()

    def model_fields_row(
        self, provider_id: str, alias: str, model: dict[str, Any], meta: dict[str, Any]
    ) -> Any:
        """标量字段并排一行：实际模型名 / Max Tokens / 上下文窗口。"""
        model_spec = FieldSpec(
            wire="model", label="实际模型名", placeholder="如 openai/deepseek-v4-flash"
        )
        max_tokens_spec = FieldSpec(
            wire="max_tokens", label="Max Tokens", kind="int", minimum=1, placeholder="默认"
        )
        context_spec = FieldSpec(
            wire="meta.context_window", label="上下文窗口", kind="int", minimum=1, placeholder="默认"
        )
        return Horizontal(
            self._inline_field(
                model_spec,
                self.text_input(
                    model_spec,
                    model.get("model"),
                    wire=(provider_id, "models", alias, "model"),
                    key=f"{provider_id}::{alias}::model",
                ),
                wide=True,
            ),
            self._inline_field(
                max_tokens_spec,
                self.text_input(
                    max_tokens_spec,
                    model.get("max_tokens"),
                    wire=(provider_id, "models", alias, "max_tokens"),
                    key=f"{provider_id}::{alias}::max-tokens",
                ),
            ),
            self._inline_field(
                context_spec,
                self.text_input(
                    context_spec,
                    meta.get("context_window"),
                    wire=(provider_id, "models", alias, "meta", "context_window"),
                    key=f"{provider_id}::{alias}::context-window",
                ),
            ),
            classes="settings-model-fields-row",
        )

    def modality_row(self, provider_id: str, alias: str, model: dict[str, Any]) -> Any:
        """多模态：4 个勾选 + 「参数」弹窗入口（对齐 Web 的 modality 单元格）。"""
        modality = model_modality(model)
        toggles: list[Any] = [Label("多模态", classes="settings-inline-label")]
        for key, label in LLM_MODALITIES:
            toggles.append(
                self.checkbox_input(
                    label,
                    key in modality,
                    key=f"{provider_id}::{alias}::modality-{key}",
                    on_change=lambda checked, p=provider_id, a=alias, m=key: self.toggle_modality(
                        p, a, m, checked
                    ),
                )
            )
        toggles.append(
            self.action_button(
                "参数",
                key=f"{provider_id}::{alias}::modality-params",
                on_press=lambda p=provider_id, a=alias: self.open_modality_params_dialog(p, a),
            )
        )
        return Horizontal(
            *toggles, classes="settings-model-modality-row settings-inline-toggles"
        )

    def model_advanced_row(
        self, provider_id: str, alias: str, model: dict[str, Any]
    ) -> Any:
        """高级：``extra_body`` / 更多参数 两个弹窗入口（文案对齐 Web 的「已配置 / 未配置」）。"""
        body_label = "已配置" if self._has_extra_body(model) else "未配置"
        params_count = len(model_extra_param_keys(model))
        params_label = f"配置 ({params_count})" if params_count else "未配置"
        return Horizontal(
            Label("extra_body", classes="settings-inline-label"),
            self.action_button(
                body_label,
                key=f"{provider_id}::{alias}::extra-body",
                on_press=lambda p=provider_id, a=alias: self.open_extra_body_dialog(p, a),
            ),
            Label("更多参数", classes="settings-inline-label settings-advanced-label"),
            self.action_button(
                params_label,
                key=f"{provider_id}::{alias}::params",
                on_press=lambda p=provider_id, a=alias: self.open_extra_params_dialog(p, a),
            ),
            classes="settings-model-advanced-row",
        )

    # -- extra_body 弹窗 ---------------------------------------------------

    def open_extra_body_dialog(self, provider_id: str, alias: str) -> None:
        model = dig(self._form, (provider_id, "models", alias))
        if not isinstance(model, dict):
            return
        body = model.get("extra_body")
        initial = body if isinstance(body, dict) else {}
        self.app.push_screen(
            JsonEditDialog(
                title=f"extra_body（{provider_id}/{alias}）",
                hint='未配置可留空，如 {"thinking": {"type": "enabled"}}',
                initial=initial,
            ),
            lambda result, p=provider_id, a=alias: self._on_extra_body_result(p, a, result),
        )

    def _on_extra_body_result(
        self, provider_id: str, alias: str, result: Any
    ) -> None:
        if result is None:
            return
        model = dig(self._form, (provider_id, "models", alias))
        if not isinstance(model, dict):
            return
        if result:
            model["extra_body"] = result
        else:
            model.pop("extra_body", None)
        self._rerender()

    # -- 更多参数弹窗 ------------------------------------------------------

    def open_extra_params_dialog(self, provider_id: str, alias: str) -> None:
        model = dig(self._form, (provider_id, "models", alias))
        if not isinstance(model, dict):
            return
        params = {key: model[key] for key in model_extra_param_keys(model)}
        self.app.push_screen(
            JsonEditDialog(
                title=f"更多参数（{provider_id}/{alias}）",
                hint="除 model / max_tokens / extra_body / meta 之外的所有键（如 temperature、top_p）",
                initial=params,
            ),
            lambda result, p=provider_id, a=alias: self._on_extra_params_result(p, a, result),
        )

    def _on_extra_params_result(
        self, provider_id: str, alias: str, result: Any
    ) -> None:
        if result is None:
            return
        self.apply_extra_params(provider_id, alias, result)
        self._rerender()

    def apply_extra_params(self, provider_id: str, alias: str, value: Any) -> None:
        """整块替换模型的「额外参数」（保留字段不动）。"""
        model = dig(self._form, (provider_id, "models", alias))
        if not isinstance(model, dict):
            return
        for key in list(model):
            if key not in MODEL_EXTRA_EXCLUDED:
                del model[key]
        if isinstance(value, dict):
            for key, item in value.items():
                if key in MODEL_EXTRA_EXCLUDED:
                    continue
                model[key] = item
        self.refresh_status()

    # -- 多模态参数弹窗 ----------------------------------------------------

    def open_modality_params_dialog(self, provider_id: str, alias: str) -> None:
        model = dig(self._form, (provider_id, "models", alias))
        if not isinstance(model, dict):
            return
        modality = model_modality(model)
        items = [
            (key, label, modality.get(key) or {})
            for key, label in LLM_MODALITIES
            if key in modality and key != "text"
        ]
        self.app.push_screen(
            ModalityParamsDialog(
                title=f"多模态参数（{provider_id}/{alias}）", modalities=items
            ),
            lambda result, p=provider_id, a=alias: self._on_modality_params_result(
                p, a, result
            ),
        )

    def _on_modality_params_result(
        self, provider_id: str, alias: str, result: Any
    ) -> None:
        if result is None:
            return
        model = dig(self._form, (provider_id, "models", alias))
        if not isinstance(model, dict):
            return
        meta = model.setdefault("meta", {})
        if not isinstance(meta, dict):
            meta = model["meta"] = {}
        values = meta.setdefault("modality", {})
        if not isinstance(values, dict):
            values = meta["modality"] = {}
        for key, value in result.items():
            if key in values:
                values[key] = value
        self._rerender()

    # -- 多模态勾选 --------------------------------------------------------

    def toggle_modality(self, provider_id: str, alias: str, modality: str, checked: bool) -> None:
        """勾选/取消某个模态（取消 = 删除 ``meta.modality.<key>``）。"""
        model = dig(self._form, (provider_id, "models", alias))
        if not isinstance(model, dict):
            return
        meta = model.setdefault("meta", {})
        if not isinstance(meta, dict):
            meta = model["meta"] = {}
        values = meta.setdefault("modality", {})
        if not isinstance(values, dict):
            values = meta["modality"] = {}
        if checked:
            values.setdefault(modality, "" if modality == "text" else {})
        else:
            values.pop(modality, None)
        self._rerender()
