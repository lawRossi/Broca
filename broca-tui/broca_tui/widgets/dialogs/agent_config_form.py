"""Agent 配置表单的**纯逻辑**（无 UI 依赖，可直接单测）。

与 Web `AgentConfigDialog.vue:99-345` 逐条对应：

* :func:`default_form` —— 表单默认值（``:99-133``）；
* :func:`apply_from_config` —— 把服务端 ``config_content`` 映射成表单值（``:174-196``）；
* :func:`build_config_content` —— ``{**rawConfig, **form}`` 合并 + ``skills`` 哨兵（``:283-319``）；
* :func:`is_all_skills_selected` —— 「全选 = ``"all"`` 哨兵」判定（``:246-250``）；
* :func:`validate_name` —— 必填校验（``:327``）。

这一层存在的理由：7 个分区的控件读写很啰嗦，但**语义只有这几条**；把它们抽成纯函数后
「保存不得抹掉未展示字段」「skills 哨兵双向转换」这类合同可以用普通断言锁住，
而不是靠点 UI 才能验证。
"""

from __future__ import annotations

import json
from typing import Any

__all__ = [
    "DEFAULTS",
    "SKILL_LOADING_OPTIONS",
    "SKILLS_ALL_SENTINEL",
    "STRATEGY_OPTIONS",
    "TOOL_EXEC_OPTIONS",
    "apply_from_config",
    "build_config_content",
    "csv_to_list",
    "default_form",
    "is_all_skills_selected",
    "mcp_to_text",
    "parse_mcp_servers",
    "to_number_or_none",
    "validate_name",
]

#: ``skills`` 的「全部技能」哨兵值（后端语义：跟随新增，而不是固定集合）。
SKILLS_ALL_SENTINEL = "all"

TOOL_EXEC_OPTIONS: tuple[tuple[str, str], ...] = (
    ("Parallel", "parallel"),
    ("Serial", "serial"),
)
SKILL_LOADING_OPTIONS: tuple[tuple[str, str], ...] = (
    ("Eager", "eager"),
    ("Lazy", "lazy"),
)
STRATEGY_OPTIONS: tuple[tuple[str, str], ...] = (
    ("会话记忆提取 (session_memory)", "session_memory"),
    ("滑动窗口 (sliding_window)", "sliding_window"),
)

#: 表单默认值（与 Web ``defaultForm()`` 一字不差）。
DEFAULTS: dict[str, Any] = {
    "name": "",
    "role": "",
    "server_url": "",
    "provider": "",
    "model": "",
    "tools": [],
    "skills": [],
    "mcp_servers": "",
    "interactive": True,
    "save_history": True,
    "enable_context_compression": False,
    "enable_snapshot_tracking": True,
    "bash_security_check": True,
    "tool_execution_mode": "",
    "max_parallel_tools": None,
    "skill_loading_mode": "eager",
    "environment": "",
    "system_prompt_template": "",
    "persistent_memory_config": {
        "auto_extract": False,
        "minimum_messages_to_init": None,
        "minimum_messages_between_update": None,
        "steps_between_updates": None,
        "freshness_warning_days": None,
    },
    "compact_config": {
        "strategy": "session_memory",
        "sliding_window_turns": 1,
        "session_trunc_threshold": 250000,
        "session_trunc_percentage": 0.5,
        "keep_steps": 5,
    },
}


def default_form() -> dict[str, Any]:
    """返回一份全新的默认表单（深拷贝，调用方可随意改）。"""
    return json.loads(json.dumps(DEFAULTS))


def csv_to_list(value: Any) -> list[str]:
    """``"a,b"`` / ``["a","b"]`` / ``None`` → ``["a","b"]`` / ``[]``。"""
    if isinstance(value, (list, tuple)):
        return [str(item) for item in value]
    if value is None or value == "":
        return []
    return [part.strip() for part in str(value).split(",") if part.strip()]


def to_number_or_none(value: Any) -> float | int | None:
    """``""`` / ``None`` / 非数字 → ``None``；数字串 → 数字。"""
    if value is None:
        return None
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return value
    text = str(value).strip()
    if not text:
        return None
    try:
        number = float(text)
    except ValueError:
        return None
    return int(number) if number.is_integer() else number


def mcp_to_text(value: Any) -> str:
    """``mcp_servers`` → 文本框内容（对象缩进 2，缺失给空串）。"""
    if value is None or value == "":
        return ""
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False, indent=2)


def parse_mcp_servers(text: str, fallback: Any = None) -> tuple[Any, bool]:
    """解析 MCP JSON 文本框，返回 ``(值, 是否解析成功)``。

    空文本 → ``(None, True)``（表示「没有 mcp_servers 字段」）；
    非法 JSON → ``(fallback, False)``（与 Web 一样**退回原始值**，不丢配置）。
    """
    stripped = (text or "").strip()
    if not stripped:
        return None, True
    try:
        return json.loads(stripped), True
    except (json.JSONDecodeError, TypeError):
        return fallback, False


def apply_from_config(content: dict[str, Any] | None) -> dict[str, Any]:
    """服务端 ``config_content`` → 表单值（缺字段用默认值补）。

    ``skills`` 保留 ``"all"`` 原样返回为 ``["all"]``：展开成具体技能列表需要
    可用技能清单，由调用方（拿到 ``/skills`` 之后）决定，见
    :func:`expand_all_skills`。
    """
    config = content or {}
    form = default_form()
    for key in (
        "name",
        "role",
        "server_url",
        "provider",
        "model",
        "environment",
        "system_prompt_template",
    ):
        if config.get(key) is not None:
            form[key] = config[key]
    form["tools"] = csv_to_list(config.get("tools"))
    raw_skills = config.get("skills")
    form["skills"] = (
        [SKILLS_ALL_SENTINEL]
        if raw_skills == SKILLS_ALL_SENTINEL
        else csv_to_list(raw_skills)
    )
    form["mcp_servers"] = mcp_to_text(config.get("mcp_servers"))
    for flag in (
        "interactive",
        "save_history",
        "enable_context_compression",
        "enable_snapshot_tracking",
        "bash_security_check",
    ):
        if isinstance(config.get(flag), bool):
            form[flag] = config[flag]
    if config.get("tool_execution_mode") is not None:
        form["tool_execution_mode"] = config["tool_execution_mode"]
    form["max_parallel_tools"] = to_number_or_none(config.get("max_parallel_tools"))
    if config.get("skill_loading_mode"):
        form["skill_loading_mode"] = config["skill_loading_mode"]

    memory = config.get("persistent_memory_config")
    if isinstance(memory, dict):
        if isinstance(memory.get("auto_extract"), bool):
            form["persistent_memory_config"]["auto_extract"] = memory["auto_extract"]
        for key in (
            "minimum_messages_to_init",
            "minimum_messages_between_update",
            "steps_between_updates",
            "freshness_warning_days",
        ):
            form["persistent_memory_config"][key] = to_number_or_none(memory.get(key))

    compact = config.get("compact_config")
    if isinstance(compact, dict):
        if compact.get("strategy"):
            form["compact_config"]["strategy"] = compact["strategy"]
        for key in (
            "sliding_window_turns",
            "session_trunc_threshold",
            "session_trunc_percentage",
            "keep_steps",
        ):
            form["compact_config"][key] = to_number_or_none(compact.get(key))
    return form


def expand_all_skills(
    form: dict[str, Any], available_skills: list[str]
) -> dict[str, Any]:
    """``skills == ["all"]`` 且已知可用技能 → 展开成具体列表（多选框才能勾选）。

    对应 Web ``AgentConfigDialog.vue:236-239``：保存时再由
    :func:`is_all_skills_selected` 折回 ``"all"``。
    """
    skills = form.get("skills") or []
    if skills == [SKILLS_ALL_SENTINEL] and available_skills:
        form["skills"] = list(available_skills)
    return form


def is_all_skills_selected(form: dict[str, Any], available_skills: list[str]) -> bool:
    """当前选择是否等价于「全部技能」（保存时写回 ``"all"`` 哨兵）。"""
    skills = list(form.get("skills") or [])
    if skills == [SKILLS_ALL_SENTINEL]:
        return True
    if not available_skills:
        return False
    return len(skills) == len(available_skills) and all(
        skill in skills for skill in available_skills
    )


def build_config_content(
    raw_config: dict[str, Any] | None,
    form: dict[str, Any],
    available_skills: list[str] | None = None,
) -> dict[str, Any]:
    """``{**rawConfig, **form}`` —— 保存以**原始配置为基底**，未展示字段不得被抹掉。

    ``raw_config`` 应当是**保存时刻最新**的服务端配置（不是打开弹窗时的快照），
    这样有其它端在弹窗打开期间新增的字段也能留下（G5 / F4）。
    """
    original = dict(raw_config or {})
    content: dict[str, Any] = {**original}

    content["name"] = str(form.get("name") or "").strip()
    content["role"] = form.get("role") or ""
    content["server_url"] = form.get("server_url") or ""
    content["tools"] = list(form.get("tools") or [])
    skills = list(form.get("skills") or [])
    content["skills"] = (
        SKILLS_ALL_SENTINEL
        if is_all_skills_selected(form, available_skills or [])
        else ",".join(skills)
    )
    for flag in (
        "interactive",
        "save_history",
        "enable_context_compression",
        "enable_snapshot_tracking",
        "bash_security_check",
    ):
        content[flag] = bool(form.get(flag))

    # 空 = 跟随全局：这两个字段「空」时要**删掉**，不能写成空串/0
    mode = form.get("tool_execution_mode") or ""
    if mode:
        content["tool_execution_mode"] = mode
    else:
        content.pop("tool_execution_mode", None)

    max_parallel = to_number_or_none(form.get("max_parallel_tools"))
    if max_parallel:
        content["max_parallel_tools"] = max_parallel
    else:
        content.pop("max_parallel_tools", None)

    content["skill_loading_mode"] = form.get("skill_loading_mode") or "eager"
    content["environment"] = form.get("environment") or ""
    content["system_prompt_template"] = form.get("system_prompt_template") or ""
    content["persistent_memory_config"] = dict(
        form.get("persistent_memory_config") or {}
    )
    content["compact_config"] = dict(form.get("compact_config") or {})

    mcp_value, parsed = parse_mcp_servers(
        str(form.get("mcp_servers") or ""), fallback=original.get("mcp_servers")
    )
    if not parsed:
        # JSON 语法错误：退回原始值（不因为一次手滑把 mcp 配置清空）
        if "mcp_servers" in original:
            content["mcp_servers"] = original["mcp_servers"]
        else:
            content.pop("mcp_servers", None)
    elif mcp_value is None:
        content.pop("mcp_servers", None)
    else:
        content["mcp_servers"] = mcp_value

    provider = form.get("provider") or ""
    if provider:
        content["provider"] = provider
    model = form.get("model") or ""
    if model:
        content["model"] = model
    return content


def validate_name(form: dict[str, Any]) -> str:
    """必填校验：返回错误文案，通过则返回空串（Web ``submit()`` 同一条文案）。"""
    if not str(form.get("name") or "").strip():
        return "Agent name is required."
    return ""
