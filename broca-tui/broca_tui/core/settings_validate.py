"""分区级校验（与 Web 面板的 ``validate()`` 同判据、同文案）。

放在 ``core/`` 而不是界面层：校验是纯函数，脱屏就能单测；界面只负责把返回的错误
文案显示出来，不写第二份规则。
"""

from __future__ import annotations

from typing import Optional

from broca_tui.core.settings_general import GENERAL_FIELDS
from broca_tui.core.settings_spec import (
    LOG_LEVELS,
    PERMISSION_VALUES,
    dig,
)

__all__ = ["TOOL_PERMISSION_OMITTED", "validate_general", "validate_tool_permissions"]


# ---------------------------------------------------------------------------
# 分区级校验（与 Web 面板的 ``validate()`` 同文案）
# ---------------------------------------------------------------------------


def validate_general(config: dict) -> Optional[str]:
    """基础配置校验；返回可直接展示的错误文案，通过时返回 ``None``。"""
    level = str(config.get("log_level") or "")
    if level and level not in LOG_LEVELS:
        return f"log_level 必须是 {' / '.join(LOG_LEVELS)} 之一"

    for spec in GENERAL_FIELDS:
        if spec.kind not in ("int", "float"):
            continue
        value = dig(config, spec.wire)
        if value is None:
            continue
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return f"{spec.label} 必须是数字"
        if spec.minimum is not None and value < spec.minimum:
            return f"{spec.label} 必须是不小于 {_num(spec.minimum)} 的数字"

    backend = str(dig(config, "storage.backend") or "")
    required = {
        "cloudflare": (
            ("storage.cloudflare_account_id", "Account ID"),
            ("storage.cloudflare_access_key_id", "Access Key ID"),
            ("storage.cloudflare_secret_access_key", "Secret Access Key"),
        ),
        "supabase": (
            ("storage.supabase_url", "Project URL"),
            ("storage.supabase_s3_access_key_id", "S3 Access Key ID"),
            ("storage.supabase_s3_access_key_secret", "S3 Secret Access Key"),
        ),
    }
    labels = {"cloudflare": "Cloudflare R2", "supabase": "Supabase S3"}
    for wire, label in required.get(backend, ()):
        if not str(dig(config, wire) or "").strip():
            return f"选择 {labels[backend]} 后，{label} 为必填项"

    for spec in GENERAL_FIELDS:
        if spec.kind != "enum" or not spec.options:
            continue
        value = dig(config, spec.wire)
        if value in (None, ""):
            continue
        allowed = [option for option, _ in spec.options]
        if value not in allowed:
            return f"{spec.label} 必须是 {' / '.join(allowed)} 之一（当前 {value!r}）"
    return None


def _num(value: float) -> str:
    """``1.0`` → ``"1"``（错误文案里不出现多余小数点）。"""
    return str(int(value)) if float(value).is_integer() else str(value)


def validate_tool_permissions(config: dict) -> Optional[str]:
    """工具权限校验（工具名非空 + 取值在 ``allow/ask/forbidden`` 内）。"""
    tools = config.get("tools")
    if tools is None:
        return None
    if not isinstance(tools, dict):
        return "tools 必须是对象"
    for name, value in tools.items():
        if not str(name).strip():
            return "存在空的工具名"
        if value not in PERMISSION_VALUES:
            return f"工具「{name}」的权限必须是 {' / '.join(PERMISSION_VALUES)} 之一"
    return None


# ---------------------------------------------------------------------------
# 工具权限分区
# ---------------------------------------------------------------------------

TOOL_PERMISSION_OMITTED: dict[str, str] = {
    "_description": "服务端说明文本，只读（界面在说明块里原样展示）",
    "_permission_values": "权限取值说明，只读（界面在说明块里原样展示）",
}

