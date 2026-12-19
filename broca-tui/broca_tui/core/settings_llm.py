"""LLM 配置分区：字段表、结构读取与校验。

``llm_config.json`` 的形状是「提供商 → models → 模型」，而模型别名里可能有小数点
（``glm-4.7``），所以结构读取一律走这里提供的函数，界面层不自己拆字符串。
"""

from __future__ import annotations

from typing import Any, Optional

from broca_tui.core.settings_spec import (
    LLM_DEFAULT_KEY,
    LLM_MODALITIES,
    MODEL_EXTRA_EXCLUDED,
    FieldSpec,
)

__all__ = [
    "LLM_CONTEXT_WINDOW_WIRE",
    "LLM_EXTRA",
    "LLM_FILES_API_FIELDS",
    "LLM_MODALITIES",
    "LLM_MODEL_FIELDS",
    "LLM_MODALITY_PARAMS",
    "LLM_OMITTED",
    "LLM_PROVIDER_FIELDS",
    "llm_defaults",
    "llm_models",
    "llm_providers",
    "model_extra_param_keys",
    "model_modality",
    "validate_llm",
    "validate_llm_default",
]


# ---------------------------------------------------------------------------
# LLM 分区
# ---------------------------------------------------------------------------

#: 提供商对象上的字段（``base_url`` / ``api_key`` / ``files_api``）。
LLM_PROVIDER_FIELDS: tuple[FieldSpec, ...] = (
    FieldSpec("base_url", "Base URL", placeholder="https://api.example.com/v1", hint="兼容 OpenAI 的接口地址"),
    FieldSpec("api_key", "API Key", placeholder="sk-...", hint="保存后对新启动的 Session 生效", secret=True),
)

#: ``files_api``（大文件上传）子字段。
LLM_FILES_API_FIELDS: tuple[FieldSpec, ...] = (
    FieldSpec("type", "Type（策略类型）", placeholder="如 deepseek"),
    FieldSpec("purpose", "Purpose（上传用途）", placeholder="如 user_data"),
    FieldSpec("max_size_mb", "Max Size (MB)", kind="int", minimum=1, placeholder="默认 64"),
    FieldSpec("expires_seconds", "Expires（秒，可选）", kind="int", minimum=3600, placeholder="默认不过期"),
)

#: 模型对象上的固定字段（其余键都按「额外参数」处理）。
LLM_MODEL_FIELDS: tuple[FieldSpec, ...] = (
    FieldSpec("model", "实际模型名", placeholder="如 openai/deepseek-v4-flash"),
    FieldSpec("max_tokens", "Max Tokens", kind="int", minimum=1, placeholder="留空使用默认"),
)

#: ``meta.context_window`` 前端的扁平写法（模型卡片上的一列）。
LLM_CONTEXT_WINDOW_WIRE = "meta.context_window"

#: 多模态参数在模型上的位置前缀（``meta.modality.<key>``）。
LLM_MODALITY_PARAMS = "meta.modality"

#: LLM 分区展示的键（4 个模态 + 提供商/模型的固定字段）。
LLM_OMITTED: dict[str, str] = {}

#: LLM 分区「生成表之外但 Web 同样编辑」的键。
LLM_EXTRA: dict[str, str] = {
    "__default__": "llm_config.json 的全局默认提供商/模型（Web「默认提供商 / 默认模型」卡片）",
    "base_url": "Web 提供商卡片的 Base URL",
    "api_key": "Web 提供商卡片的 API Key",
    "files_api": "Web 提供商卡片的 Files API（大文件上传）配置块",
    "model": "Web 模型表格的「实际模型名 (model)」列",
    "max_tokens": "Web 模型表格的 Max Tokens 列",
    "meta.context_window": "Web 模型表格的「上下文窗口」列（存于 meta.context_window）",
    "extra_body": "Web 模型表格的 extra_body（JSON）列（Web 点该列入口按钮在弹窗里编辑）",
}


def validate_llm(config: dict) -> Optional[str]:
    """LLM 配置校验（与 Web ``LLMConfigPanel.vue`` 的 ``validate()`` 同判据）。"""
    for provider_id, provider in (config or {}).items():
        if provider_id == LLM_DEFAULT_KEY:
            continue
        if not isinstance(provider, dict):
            return f"提供商「{provider_id}」必须是对象"
        if not str(provider.get("base_url") or "").strip():
            return f"提供商「{provider_id}」的 base_url 不能为空"
        if not isinstance(provider.get("api_key", ""), str):
            return f"提供商「{provider_id}」的 api_key 必须为字符串"
        models = provider.get("models") or {}
        if not isinstance(models, dict):
            return f"提供商「{provider_id}」的 models 必须是对象"
        for alias, model in models.items():
            if not str(alias).strip():
                return f"提供商「{provider_id}」存在空的模型别名"
            if not isinstance(model, dict):
                return f"模型「{alias}」必须是对象"
            if not str(model.get("model") or "").strip():
                return f"模型「{alias}」的实际模型名（model）不能为空"
            meta = model.get("meta")
            if not isinstance(meta, dict) or not isinstance(meta.get("modality"), dict):
                return f"模型「{alias}」缺少多模态配置（meta.modality）"
            extra_body = model.get("extra_body")
            if extra_body is not None and not isinstance(extra_body, dict):
                return f"模型「{alias}」的 extra_body 必须是 JSON 对象"
    return validate_llm_default(config)


def validate_llm_default(config: dict) -> Optional[str]:
    """校验保留键 ``__default__``（与后端 ``_validate_llm_default`` 的成对规则一致）。

    后端要求 provider 与 model **必须成对设置**（或同时留空）：只设其中一个会被
    ``PUT /api/config/llm`` 以 400 拒绝（``'provider' and 'model' must be set together``）。
    TUI 提前在这里拦住并给出可读提示，避免用户撞上后端那条生硬错误。
    """
    defaults = config.get(LLM_DEFAULT_KEY)
    if defaults is None:
        return None
    if not isinstance(defaults, dict):
        return "__default__ 必须是对象"
    provider = defaults.get("provider")
    model = defaults.get("model")
    has_provider = isinstance(provider, str) and bool(provider.strip())
    has_model = isinstance(model, str) and bool(model.strip())
    if has_provider != has_model:
        return "__default__ 的「默认提供商」与「默认模型」必须同时设置（或同时留空）"
    return None


# ---------------------------------------------------------------------------
# LLM / MCP 结构读取（面板与测试共用，避免在 UI 里重写一遍分片逻辑）
# ---------------------------------------------------------------------------


def llm_providers(config: dict) -> dict[str, dict]:
    """取出 ``config`` 里的提供商（跳过保留键 ``__default__``）。"""
    return {
        key: value
        for key, value in (config or {}).items()
        if key != LLM_DEFAULT_KEY and isinstance(value, dict)
    }


def llm_defaults(config: dict) -> dict[str, str]:
    """取出全局默认 ``{provider, model}``（缺失时返回空串）。"""
    defaults = (config or {}).get(LLM_DEFAULT_KEY) or {}
    if not isinstance(defaults, dict):
        defaults = {}
    return {"provider": str(defaults.get("provider") or ""), "model": str(defaults.get("model") or "")}


def llm_models(provider: dict) -> dict[str, dict]:
    """取某个提供商的模型表（非 dict 值被忽略）。"""
    models = (provider or {}).get("models") or {}
    if not isinstance(models, dict):
        return {}
    return {key: value for key, value in models.items() if isinstance(value, dict)}


def model_modality(model: dict) -> dict[str, Any]:
    """取模型的 ``meta.modality``（缺失时返回空 dict）。"""
    meta = (model or {}).get("meta") or {}
    modality = meta.get("modality") if isinstance(meta, dict) else None
    return dict(modality) if isinstance(modality, dict) else {}


def model_extra_param_keys(model: dict) -> list[str]:
    """模型上除保留字段之外的全部键（「更多参数」）。"""
    return [key for key in (model or {}) if key not in MODEL_EXTRA_EXCLUDED]
