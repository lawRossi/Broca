"""LLM 分区的「模型卡片」这一半（``ModelCardMixin``）。

拆分原因：单文件 ≤500 行的架构门禁。这里只放单个模型卡片的渲染与它自己的两处
「整块编辑」（多模态勾选、额外参数 JSON），因为它们共享同一组辅助函数且互相引用：
``model_card`` 调用 ``modality_block`` / ``extra_body_block`` / ``extra_params_block``，
而多模态勾选与额外参数写回又都要按 ``(提供商, 模型别名)`` 定位配置路径。
"""

from __future__ import annotations

from typing import Any

from textual.containers import Horizontal, Vertical
from textual.widgets import Label

from broca_tui.core.settings_fields import (
    LLM_MODALITIES,
    MODEL_EXTRA_EXCLUDED,
    FieldSpec,
    dig,
    model_extra_param_keys,
    model_modality,
)

__all__ = ["ModelCardMixin", "PARAMS_WIRE"]

#: 额外参数整块编辑的伪 wire 头（``(PARAMS_WIRE, 提供商, 别名)``）。
PARAMS_WIRE = "__params__"


class ModelCardMixin:
    """单个模型卡片（字段 / 多模态 / extra_body / 额外参数）。"""

    def model_card(self, provider_id: str, alias: str, model: dict[str, Any]) -> Any:
        meta = model.get("meta") if isinstance(model.get("meta"), dict) else {}
        head = Horizontal(
            Label(f"{alias}", classes="settings-tag"),
            self.action_button(
                "重命名",
                key=f"rename-model-{provider_id}-{alias}",
                on_press=lambda p=provider_id, a=alias: self.open_rename_model(p, a),
            ),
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
            classes="settings-card-head",
        )
        children: list[Any] = [head]

        model_spec = FieldSpec(wire="model", label="实际模型名", placeholder="如 openai/deepseek-v4-flash")
        children.append(
            self.field_block(
                model_spec,
                self.text_input(
                    model_spec,
                    model.get("model"),
                    wire=(provider_id, "models", alias, "model"),
                    key=f"{provider_id}::{alias}::model",
                ),
            )
        )
        max_tokens_spec = FieldSpec(wire="max_tokens", label="Max Tokens", kind="int", minimum=1)
        children.append(
            self.field_block(
                max_tokens_spec,
                self.text_input(
                    max_tokens_spec,
                    model.get("max_tokens"),
                    wire=(provider_id, "models", alias, "max_tokens"),
                    key=f"{provider_id}::{alias}::max-tokens",
                ),
            )
        )
        context_spec = FieldSpec(
            wire="meta.context_window", label="上下文窗口", kind="int", minimum=1
        )
        children.append(
            self.field_block(
                context_spec,
                self.text_input(
                    context_spec,
                    meta.get("context_window"),
                    wire=(provider_id, "models", alias, "meta", "context_window"),
                    key=f"{provider_id}::{alias}::context-window",
                ),
            )
        )
        children.append(self.modality_block(provider_id, alias, model))
        children.append(self.extra_body_block(provider_id, alias, model))
        children.append(self.extra_params_block(provider_id, alias, model))
        return Vertical(*children, classes="settings-subcard")

    def modality_block(self, provider_id: str, alias: str, model: dict[str, Any]) -> Any:
        modality = model_modality(model)
        toggles: list[Any] = [Label("多模态", classes="settings-field-title")]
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
        children: list[Any] = [Horizontal(*toggles, classes="settings-inline-toggles")]
        for key, label in LLM_MODALITIES:
            if key not in modality or key == "text":
                continue
            spec = FieldSpec(wire=f"modality.{key}", label=f"{label}参数（JSON）", kind="json")
            children.append(
                self.field_block(
                    spec,
                    self.json_input(
                        spec,
                        modality.get(key) or {},
                        wire=(provider_id, "models", alias, "meta", "modality", key),
                        key=f"{provider_id}::{alias}::modality-params-{key}",
                    ),
                )
            )
        return Vertical(*children, classes="settings-block")

    def extra_body_block(self, provider_id: str, alias: str, model: dict[str, Any]) -> Any:
        spec = FieldSpec(
            wire="extra_body",
            label="extra_body（JSON 对象）",
            kind="json",
            hint='未配置可留空，如 {"thinking": {"type": "enabled"}}',
        )
        return self.field_block(
            spec,
            self.json_input(
                spec,
                model.get("extra_body") or {},
                wire=(provider_id, "models", alias, "extra_body"),
                key=f"{provider_id}::{alias}::extra-body",
            ),
        )

    def extra_params_block(self, provider_id: str, alias: str, model: dict[str, Any]) -> Any:
        params = {key: model[key] for key in model_extra_param_keys(model)}
        spec = FieldSpec(
            wire="params",
            label="额外参数（JSON 对象）",
            kind="json",
            hint="除 model / max_tokens / extra_body / meta 之外的所有键（如 temperature、top_p）",
        )
        return self.field_block(
            spec,
            self.json_input(
                spec,
                params,
                wire=(PARAMS_WIRE, provider_id, alias),
                key=f"{provider_id}::{alias}::params",
            ),
        )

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
