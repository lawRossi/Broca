"""LLM 配置分区：默认提供商/模型 + 提供商卡片（含 Files API）+ 模型表。

对齐 Web ``LLMConfigPanel.vue`` 的可编辑面：

* 默认提供商 / 默认模型（``__default__``）；
* 提供商：``base_url`` / ``api_key`` / ``files_api``（type / purpose / max_size_mb /
  expires_seconds）、删除提供商、添加提供商；
* 模型：别名（**点击别名标签直接内联改名**，无独立「重命名」按钮）、``model``、``max_tokens``、``context_window``、
  ``extra_body``（JSON）、多模态（text/image/audio/video 勾选 + 各自参数 JSON）、
  额外参数（除保留字段外的所有键，整块 JSON）、复制模型、删除模型、添加模型。

两处与 Web 的形态差异（不是功能差异）：

* **多模态参数**在 Web 是弹窗（一次编三个模态），TUI 把每个已启用模态的 JSON 直接
  摊在模型卡片里 —— 少一层弹窗，键盘路径更短；
* **额外参数**在 Web 是「逐行 key/value + 弹窗添加」，TUI 是一整块 JSON 编辑区：
  键名里带点号/斜杠时 JSON 才表达得准确，也避免在窄终端里排 4 列。
"""

from __future__ import annotations

import copy
import re
from typing import Any, Iterable, Optional

from textual import events
from textual.containers import Horizontal, Vertical
from textual.widgets import Button, Input, Label, Static

from broca_tui.core.settings_fields import (
    LLM_DEFAULT_KEY,
    LLM_FILES_API_FIELDS,
    LLM_PROVIDER_FIELDS,
    FieldSpec,
    assign_path,
    dig,
    llm_defaults,
    llm_models,
    llm_providers,
    validate_llm,
)
from broca_tui.widgets.dialogs.settings_panels.base import ConfigFormPanel, Wire
from broca_tui.widgets.dialogs.settings_panels.dialogs import (
    AddModelDialog,
    AddProviderDialog,
)
from broca_tui.widgets.dialogs.settings_panels.llm_model import ModelCardMixin

__all__ = ["LLMPanel"]

#: Files API 开关按钮的 id 片段。
_FILES_API_KEY = "files-api"


class LLMPanel(ModelCardMixin, ConfigFormPanel):
    """LLM 配置：提供商 / 模型全量编辑（``llm_config.json``）。"""

    panel_id = "llm"
    title = "LLM 配置"
    hint = "配置文件：~/.broca/configs/llm_config.json（保存后对新启动的 Session 生效）"

    def __init__(self, api: Any = None, **kwargs: Any) -> None:
        super().__init__(api=api, **kwargs)
        #: 展开的提供商（默认全部收起，与 Web ``resetView`` 一致）。
        self._open: set[str] = set()

    def on_config_loaded(self) -> None:
        """（重新）加载配置时把所有提供商卡片收起（与 Web ``resetView`` 一致）。

        用户进设置页先看到提供商清单，想编辑哪一张再点开；「重置」也回到全收起。
        """
        self._open = set()

    # -- 组合 -------------------------------------------------------------

    def action_buttons(self) -> Iterable[Button]:
        return [
            self.action_button(
                "添加提供商", key="add-provider", on_press=lambda: self.open_provider_dialog()
            )
        ]

    def build_body(self) -> list[Any]:
        providers = llm_providers(self._form)
        self._set_count(
            f"{len(providers)} 个提供商 · "
            f"{sum(len(llm_models(p)) for p in providers.values())} 个模型"
        )
        if not providers:
            return [Static("暂无 LLM 提供商配置，点击「添加提供商」创建", classes="settings-empty")]
        widgets: list[Any] = [self.defaults_block(providers)]
        for provider_id in sorted(providers):
            widgets.append(self.provider_card(provider_id, providers[provider_id]))
        return widgets

    # -- 默认提供商 / 默认模型 --------------------------------------------

    def defaults_block(self, providers: dict[str, dict]) -> Any:
        defaults = llm_defaults(self._form)
        provider_ids = sorted(providers)
        provider_spec = FieldSpec(
            wire=f"{LLM_DEFAULT_KEY}.provider",
            label="默认提供商",
            kind="enum",
            options=tuple((pid, pid) for pid in provider_ids),
            hint="未指定 provider / model 的 Agent 与选择「默认」的会话将使用此配置（保存后生效）",
        )
        model_ids = sorted(llm_models(providers.get(defaults["provider"], {})))
        model_spec = FieldSpec(
            wire=f"{LLM_DEFAULT_KEY}.model",
            label="默认模型",
            kind="enum",
            options=tuple((mid, mid) for mid in model_ids),
            hint="先选提供商，再选该提供商下的模型别名",
        )
        children: list[Any] = [
            self.section_title("默认提供商 / 默认模型"),
            self.field_block(
                provider_spec,
                self.select_input(
                    provider_spec,
                    defaults["provider"],
                    blank_label="（未指定）",
                    wire=(LLM_DEFAULT_KEY, "provider"),
                    key="default-provider",
                ),
            ),
        ]
        if not defaults["provider"]:
            children.append(Static("先选择默认提供商，才能选择默认模型", classes="settings-hint"))
        else:
            children.append(
                self.field_block(
                    model_spec,
                    self.select_input(
                        model_spec,
                        defaults["model"],
                        blank_label="（未指定）",
                        wire=(LLM_DEFAULT_KEY, "model"),
                        key="default-model",
                    ),
                )
            )
        return Vertical(*children, classes="settings-block")

    # -- 提供商卡片 -------------------------------------------------------

    def provider_card(self, provider_id: str, provider: dict[str, Any]) -> Any:
        models = llm_models(provider)
        is_open = provider_id in self._open
        head = Horizontal(
            Label(f"{provider_id}（{len(models)} 个模型）", classes="settings-card-title"),
            self.action_button(
                "收起" if is_open else "展开",
                key=f"toggle-{provider_id}",
                on_press=lambda target=provider_id: self.toggle_provider(target),
            ),
            self.action_button(
                "删除提供商",
                key=f"del-provider-{provider_id}",
                on_press=lambda target=provider_id: self.remove_provider(target),
            ),
            classes="settings-card-head",
        )
        children: list[Any] = [head]
        if not is_open:
            return Vertical(*children, classes="settings-card is-collapsed")

        for spec in LLM_PROVIDER_FIELDS:
            children.append(
                self.field_block(
                    spec,
                    self.text_input(
                        spec,
                        dig(provider, spec.wire),
                        wire=(provider_id, spec.wire),
                        key=f"{provider_id}::{spec.wire}",
                    ),
                )
            )
        children.append(self.files_api_block(provider_id, provider))
        children.append(self.models_block(provider_id, models))
        return Vertical(*children, classes="settings-card")

    def files_api_block(self, provider_id: str, provider: dict[str, Any]) -> Any:
        files_api = provider.get("files_api")
        enabled = isinstance(files_api, dict)
        head = Horizontal(
            Label(
                f"Files API（大文件上传）{'· ' + str(files_api.get('type') or '') if enabled else ''}",
                classes="settings-block-title",
            ),
            self.action_button(
                "移除 Files API" if enabled else "配置 Files API",
                key=f"files-api-{provider_id}",
                on_press=lambda target=provider_id: self.toggle_files_api(target),
            ),
            classes="settings-card-head",
        )
        children: list[Any] = [head]
        if enabled:
            for spec in LLM_FILES_API_FIELDS:
                children.append(
                    self.field_block(
                        spec,
                        self.text_input(
                            spec,
                            dig(files_api, spec.wire),
                            wire=(provider_id, "files_api", spec.wire),
                            key=f"{provider_id}::files-api-{spec.wire}",
                        ),
                    )
                )
            children.append(
                Static(
                    "配置后，超过阈值的文件将通过该供应商 Files API 上传而非 base64 内联。",
                    classes="settings-field-hint",
                )
            )
        return Vertical(*children, classes="settings-block")

    def models_block(self, provider_id: str, models: dict[str, dict]) -> Any:
        children: list[Any] = [
            Horizontal(
                Label("模型列表", classes="settings-block-title"),
                self.action_button(
                    "添加模型",
                    key=f"add-model-{provider_id}",
                    on_press=lambda target=provider_id: self.open_model_dialog(target),
                ),
                classes="settings-card-head",
            )
        ]
        if not models:
            children.append(Static("暂无模型，点击「添加模型」创建", classes="settings-empty"))
            return Vertical(*children, classes="settings-block")
        for alias in sorted(models):
            children.append(self.model_card(provider_id, alias, models[alias]))
        return Vertical(*children, classes="settings-block")

    # -- 伪 wire 拦截 -----------------------------------------------------

    def set_value(self, wire: Wire, value: Any) -> None:
        """拦截「不对应单个配置路径」的编辑（默认提供商变化需联动默认模型）。"""
        if isinstance(wire, tuple) and wire:
            if wire[0] == LLM_DEFAULT_KEY and wire[1:] == ("provider",):
                provider = None if value in (None, "") else value
                super().set_value(wire, provider)
                # 默认提供商变了 → 默认模型的可选项跟着变，且要收敛到合法值（对齐 Web）
                self._sync_default_model(provider)
                # 默认模型的选择随之变化，必须重绘
                self._rerender()
                return
        super().set_value(wire, value)

    def _sync_default_model(self, provider: Optional[str]) -> None:
        """默认提供商变化后，把 ``__default__`` 收敛到后端接受的合法状态。

        后端要求 ``__default__`` 的 provider 与 model **必须成对出现**（只设其一会被
        ``PUT /api/config/llm`` 以 400 拒绝）。这里对齐 Web ``watch(defaults.provider)``：

        * 提供商清空 → 整个 ``__default__`` 清掉（否则会只剩 ``{"model": ...}`` 半个键）；
        * 提供商下有模型 → 当前模型不属于它时，落到该提供商的第一个模型；
        * 提供商下没有模型 → 整个 ``__default__`` 清掉（没有模型的默认提供商本就不合法）。
        """
        if not provider:
            self._form.pop(LLM_DEFAULT_KEY, None)
            return
        models = sorted(llm_models(self._form.get(provider, {})))
        current = llm_defaults(self._form)["model"]
        if current and current in models:
            return
        if models:
            assign_path(self._form, (LLM_DEFAULT_KEY, "model"), models[0])
        else:
            self._form.pop(LLM_DEFAULT_KEY, None)

    # -- 动作 -------------------------------------------------------------

    def open_provider_dialog(self) -> None:
        self.app.push_screen(AddProviderDialog(), self._on_provider_added)

    def _on_provider_added(self, result: Optional[dict]) -> None:
        if not result:
            return
        provider_id = result["provider_id"]
        if provider_id in self._form:
            self._set_error(f"提供商「{provider_id}」已存在")
            return
        self._set_error("")
        self._form[provider_id] = {"base_url": "", "api_key": "", "models": {}}
        self._open.add(provider_id)
        self._rerender()

    def toggle_provider(self, provider_id: str) -> None:
        if provider_id in self._open:
            self._open.discard(provider_id)
        else:
            self._open.add(provider_id)
        self._rerender()

    def remove_provider(self, provider_id: str) -> None:
        self._form.pop(provider_id, None)
        self._open.discard(provider_id)
        if llm_defaults(self._form)["provider"] == provider_id:
            self._form.pop(LLM_DEFAULT_KEY, None)
        self._rerender()

    def toggle_files_api(self, provider_id: str) -> None:
        provider = self._form.get(provider_id)
        if not isinstance(provider, dict):
            return
        if isinstance(provider.get("files_api"), dict):
            provider.pop("files_api", None)
        else:
            provider["files_api"] = {"type": "deepseek"}
        self._rerender()

    def open_model_dialog(self, provider_id: str) -> None:
        self.app.push_screen(
            AddModelDialog(provider_id),
            lambda result, pid=provider_id: self._on_model_added(pid, result),
        )

    def _on_model_added(self, provider_id: str, result: Optional[dict]) -> None:
        if not result:
            return
        provider = self._form.get(provider_id)
        if not isinstance(provider, dict):
            return
        models = provider.setdefault("models", {})
        alias = result["alias"]
        if alias in models:
            self._set_error(f"模型别名「{alias}」已存在")
            return
        self._set_error("")
        modality = {key: ("" if key == "text" else {}) for key in result["modalities"]}
        config: dict[str, Any] = {"model": result["model"], "meta": {"modality": modality}}
        if result.get("max_tokens") is not None:
            config["max_tokens"] = result["max_tokens"]
        if result.get("context_window") is not None:
            config["meta"]["context_window"] = result["context_window"]
        models[alias] = config
        self._rerender()

    def rename_model(self, provider_id: str, old_alias: str, new_alias: Optional[str]) -> bool:
        """把模型别名 ``old_alias`` 改为 ``new_alias``（键顺序保持原位；重名只报错不覆盖）。

        只改 ``self._form``，**不重绘**（由调用方统一 ``_rerender``）；成功返回 ``True``。
        """
        if not new_alias:
            return False
        new_alias = new_alias.strip()
        if not new_alias or new_alias == old_alias:
            return False
        provider = self._form.get(provider_id)
        if not isinstance(provider, dict):
            return False
        models = llm_models(provider)
        if new_alias in models:
            self._set_error(f"模型别名「{new_alias}」已存在")
            return False
        rebuilt: dict[str, Any] = {}
        for key, value in provider.get("models", {}).items():
            rebuilt[new_alias if key == old_alias else key] = value
        provider["models"] = rebuilt
        defaults = llm_defaults(self._form)
        if defaults["provider"] == provider_id and defaults["model"] == old_alias:
            self._form[LLM_DEFAULT_KEY] = {"provider": provider_id, "model": new_alias}
        self._set_error("")
        return True

    def model_table(self, provider_id: str) -> dict[str, Any]:
        """取（必要时补建）某提供商的 ``models`` 表，保证是可写的 dict。"""
        provider = self._form.get(provider_id)
        if not isinstance(provider, dict):
            return {}
        raw = provider.get("models")
        if not isinstance(raw, dict):
            raw = provider["models"] = {}
        return raw

    def unique_copy_alias(self, provider_id: str, alias: str) -> str:
        """生成不与现有别名冲突的复制别名（``fast`` → ``fast-copy`` → ``fast-copy2``）。"""
        models = llm_models(self._form.get(provider_id, {}))
        base = re.sub(r"-copy\d*$", "", alias)
        candidate = f"{base}-copy"
        index = 2
        while candidate in models:
            candidate = f"{base}-copy{index}"
            index += 1
        return candidate

    def duplicate_model(self, provider_id: str, alias: str) -> None:
        """复制一行模型配置：新增一条与源行完全一致的配置（同 Web「复制」）。"""
        models = self.model_table(provider_id)
        model = models.get(alias)
        if not isinstance(model, dict):
            return
        models[self.unique_copy_alias(provider_id, alias)] = copy.deepcopy(model)
        self._set_error("")
        self._rerender()

    def remove_model(self, provider_id: str, alias: str) -> None:
        provider = self._form.get(provider_id)
        if not isinstance(provider, dict):
            return
        provider.get("models", {}).pop(alias, None)
        if llm_defaults(self._form)["provider"] == provider_id:
            # 删掉的可能是默认模型 → 收敛到该提供商剩余模型（或清空 __default__），
            # 不能留下 {"provider": ..., "model": ""} 这种会被后端 400 拒的半截配置。
            self._sync_default_model(provider_id)
        self._rerender()

    # -- 别名内联改名（点别名标签直接改，替代原「重命名」按钮）---------------

    def on_click(self, event: events.Click) -> None:
        """点别名标签 → 就地进入内联改名（只接管可编辑标签的点击）。"""
        widget = event.widget
        if widget is not None and widget.has_class("settings-tag-editable"):
            event.stop()
            self.start_alias_edit(widget)

    def on_input_submitted(self, event: Input.Submitted) -> None:
        if event.input.id == self.wid("alias-edit"):
            event.stop()
            self.commit_alias_edit(event.input)

    def on_input_blurred(self, event: Input.Blurred) -> None:
        if event.input.id == self.wid("alias-edit"):
            event.stop()
            self.commit_alias_edit(event.input)

    def _rerender(self) -> None:
        """结构变化后重绘（值都在 ``self._form`` 里，重绘不丢草稿）。"""
        self._schedule_rerender()

    def validate_form(self) -> Optional[str]:
        return validate_llm(self._form)

    # -- 断言辅助 ---------------------------------------------------------

    @property
    def provider_ids(self) -> list[str]:
        return sorted(llm_providers(self._form))

    def model_aliases(self, provider_id: str) -> list[str]:
        return sorted(llm_models(self._form.get(provider_id, {})))

    def is_provider_open(self, provider_id: str) -> bool:
        """卡片是否展开（默认全部收起）。"""
        return provider_id in self._open
