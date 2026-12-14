"""设置字段的**类型、取值域与路径/解析工具**（无 UI 依赖，纯函数）。

拆分原因：`broca_tui/` 有「单文件 ≤500 行」的架构门禁，而设置页对齐 Web 后字段表
本身就有几百行。这里只放三样东西：

* :class:`FieldSpec` / :class:`Section` —— 字段与区块的描述；
* 取值域常量（日志级别、权限值、存储后端、搜索 provider、MCP 传输方式、模态……）；
* 路径与值工具：``dig`` / ``assign_path`` / ``deep_merge`` / :func:`diff_maps`（合并式
  保存的核心）/ 文本解析。

字段表在 :mod:`broca_tui.core.settings_general` / ``settings_llm`` / ``settings_mcp``，
校验在 :mod:`broca_tui.core.settings_validate`；对外统一从
:mod:`broca_tui.core.settings_fields` 导出。
"""

from __future__ import annotations

import copy
import json
import re
from dataclasses import dataclass, field
from typing import Any, Optional, Sequence, Union

__all__ = [
    "EXECUTION_MODES",
    "Wire",
    "FETCH_PROVIDERS",
    "FieldSpec",
    "LLM_DEFAULT_KEY",
    "LLM_MODALITIES",
    "LOG_LEVELS",
    "MCP_SHOWN",
    "MCP_TRANSPORTS",
    "MCP_TRANSPORT_KEYS",
    "MODEL_EXTRA_EXCLUDED",
    "PERMISSION_VALUES",
    "PERMISSION_VALUE_DESCRIPTIONS",
    "SEARCH_PROVIDERS",
    "STORAGE_BACKENDS",
    "Section",
    "TOOL_EXECUTION_MODES",
    "TOOL_PERMISSION_DESCRIPTION",
    "TOOL_PERMISSION_SHOWN",
    "assign_path",
    "deep_delete",
    "deep_merge",
    "diff_maps",
    "dig",
    "display_json",
    "display_lines",
    "display_value",
    "parse_json_object",
    "parse_lines",
    "parse_scalar",
    "slug",
    "split_wire",
]


# ---------------------------------------------------------------------------
# 取值域（与 ``packages/protocol/src/types/config.ts`` 保持一致）
# ---------------------------------------------------------------------------

#: 日志级别（``LOG_LEVELS``）。
#: 配置路径：``"a.b.c"``（点号）或 ``("provider", "models", alias, "model")``（元组）。
#:
#: LLM 的模型别名里可能带小数点（``glm-4.7``），所以路径必须能表达成元组 —— 控件 id
#: 是 slug 过的另一套字符串，两者解耦。
Wire = Union[str, Sequence[str]]

LOG_LEVELS: tuple[str, ...] = ("DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL")

#: 工具执行方式（``execution.tool_execution_mode``）。
TOOL_EXECUTION_MODES: tuple[tuple[str, str], ...] = (
    ("parallel", "Parallel（并行）"),
    ("serial", "Serial（串行）"),
)

#: Agent 执行模式（``execution.execution_mode``）。
EXECUTION_MODES: tuple[tuple[str, str], ...] = (
    ("non_blocking", "Non-blocking（非阻塞，默认）"),
    ("blocking", "Blocking（阻塞）"),
)

#: 文件上传存储后端（``storage.backend``）。
STORAGE_BACKENDS: tuple[tuple[str, str], ...] = (
    ("cloudflare", "Cloudflare R2（推荐，免费额度高，全球加速）"),
    ("supabase", "Supabase S3"),
)

#: 搜索默认 provider（``SEARCH_PROVIDERS``）。
SEARCH_PROVIDERS: tuple[str, ...] = ("tavily", "anysearch")

#: 抓取默认 provider（``FETCH_PROVIDERS``）。
FETCH_PROVIDERS: tuple[str, ...] = ("anysearch", "playwright")

#: 权限取值域（与后端 ``tool_permission_config.json`` 的 ``_permission_values`` 一致）。
PERMISSION_VALUES: tuple[str, ...] = ("allow", "ask", "forbidden")

#: 权限取值含义（Web 说明块里的同一份文案；服务端配置文件缺失时用它兜底）。
PERMISSION_VALUE_DESCRIPTIONS: dict[str, str] = {
    "allow": "直接执行，无需询问",
    "ask": "每次执行前询问用户",
    "forbidden": "禁止执行",
}

#: 工具权限配置文件的读取顺序说明（Web 说明块文案）。
TOOL_PERMISSION_DESCRIPTION = (
    "工具权限配置文件。读取顺序（找到第一个即停）："
    "① workspace/.broca/ → ② ~/.broca/configs/ → ③ 全部默认 allow"
)

#: LLM 配置里的保留键（全局默认提供商/模型）。
LLM_DEFAULT_KEY = "__default__"

#: 多模态键与中文标签（顺序即界面顺序）。
LLM_MODALITIES: tuple[tuple[str, str], ...] = (
    ("text", "文本"),
    ("image", "图片"),
    ("audio", "音频"),
    ("video", "视频"),
)

#: 模型对象上的保留字段：除它们之外的所有键都算「额外参数」。
MODEL_EXTRA_EXCLUDED: frozenset[str] = frozenset({"model", "max_tokens", "extra_body", "meta"})

#: MCP 传输方式（``MCP_TRANSPORTS``）。
MCP_TRANSPORTS: tuple[tuple[str, str], ...] = (
    ("stdio", "stdio（本地子进程）"),
    ("http", "HTTP（远程 SSE）"),
)

#: 每种传输方式独占的服务器字段（切换传输方式时另一侧的字段被删除）。
MCP_TRANSPORT_KEYS: dict[str, tuple[str, ...]] = {
    "stdio": ("command", "args", "env", "cwd"),
    "http": ("url", "headers"),
}

#: MCP 服务器的键集合（生成表里的 ``mcp`` 分区就是这些 + ``tool_timeout``）。
MCP_SHOWN: tuple[str, ...] = (
    "args",
    "command",
    "cwd",
    "env",
    "headers",
    "name",
    "url",
)

#: 工具权限分区展示的键（``tools`` 逐行编辑）。
TOOL_PERMISSION_SHOWN: tuple[str, ...] = ("tools",)


# ---------------------------------------------------------------------------
# 字段描述
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class FieldSpec:
    """一个可编辑字段。

    Attributes:
        wire: 点号路径（与生成的字段表同写法）。
        label: 中文标签（与 Web 面板文案一致）。
        kind: ``str`` / ``int`` / ``float`` / ``bool`` / ``enum`` / ``json`` / ``lines``。
        hint: 字段下方的说明文案（Web 的 ``broca-general__hint``）。
        unit: 数字字段的单位（``秒`` / ``个`` …）。
        placeholder: 输入框占位文案。
        options: ``enum`` 的取值域 ``((value, label), ...)``。
        minimum: 数字字段的最小值（与 Web 校验一致）。
        secret: 是否为敏感值（输入框按密码渲染）。
        group: 条件分组的 key（``storage:cloudflare`` 等；空串 = 常显）。
    """

    wire: str
    label: str
    kind: str = "str"
    hint: str = ""
    unit: str = ""
    placeholder: str = ""
    options: tuple[tuple[str, str], ...] = ()
    minimum: Optional[float] = None
    secret: bool = False
    group: str = ""


@dataclass(frozen=True)
class Section:
    """一个配置区块（Web 的 ``broca-general__section``）。"""

    key: str
    title: str
    hint: str
    fields: tuple[FieldSpec, ...] = field(default_factory=tuple)


# ---------------------------------------------------------------------------
# 路径与值工具（纯函数）
# ---------------------------------------------------------------------------


def split_wire(wire: str) -> tuple[str, ...]:
    """``"execution.max_parallel_tools"`` → ``("execution", "max_parallel_tools")``。"""
    return tuple(part for part in wire.split(".") if part)


def slug(wire: str) -> str:
    """wire key → widget id 片段（点号换成连字符）。"""
    return re.sub(r"[^a-z0-9]+", "-", wire.lower()).strip("-")


def dig(config: Any, wire: str | Sequence[str], default: Any = None) -> Any:
    """按点号路径（或路径元组）取值；缺失返回 ``default``。"""
    parts = split_wire(wire) if isinstance(wire, str) else tuple(wire)
    node = config
    for part in parts:
        if not isinstance(node, dict) or part not in node:
            return default
        node = node[part]
    return node


def assign_path(target: dict, path: Sequence[str] | str, value: Any) -> None:
    """把 ``value`` 写到 ``target`` 的 ``path``（中间缺失的 dict 会被创建）。"""
    parts = split_wire(path) if isinstance(path, str) else tuple(path)
    if not parts:
        return
    node = target
    for part in parts[:-1]:
        child = node.get(part)
        if not isinstance(child, dict):
            child = {}
            node[part] = child
        node = child
    node[parts[-1]] = value


def deep_delete(target: Any, path: Sequence[str] | str) -> bool:
    """删除 ``target`` 上 ``path`` 指向的键；返回是否真的删掉了。"""
    parts = split_wire(path) if isinstance(path, str) else tuple(path)
    node = target
    for part in parts[:-1]:
        if not isinstance(node, dict) or part not in node:
            return False
        node = node[part]
    if not isinstance(node, dict) or not parts:
        return False
    if parts[-1] in node:
        del node[parts[-1]]
        return True
    return False


def deep_merge(base: Any, patch: Any) -> Any:
    """把 ``patch`` 深合并进 ``base`` 的副本（dict 递归，其余整体替换）。"""
    result = copy.deepcopy(base)
    if not isinstance(result, dict) or not isinstance(patch, dict):
        return copy.deepcopy(patch)
    for key, value in patch.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = deep_merge(result[key], value)
        else:
            result[key] = copy.deepcopy(value)
    return result


def diff_maps(base: Any, new: Any) -> tuple[dict, list[tuple[str, ...]]]:
    """算出「把 ``base`` 变成 ``new``」需要的最小补丁与删除路径。

    返回 ``(patch, removals)``：

    * ``patch`` 可直接 :func:`deep_merge` 到服务端最新值上；
    * ``removals`` 是被删掉的 dict 键的完整路径（列表/标量按整体替换处理）。

    这正是「以服务端最新值为基底合并表单差异」的实现基础：用户没动过的键（包括 TUI
    不展示、或 Web 侧刚加的键）不会出现在补丁里，因此不会被覆盖掉（G8 / F3）。
    """
    patch: dict = {}
    removals: list[tuple[str, ...]] = []

    def walk(left: Any, right: Any, path: tuple[str, ...]) -> None:
        if isinstance(left, dict) and isinstance(right, dict):
            for key in left:
                if key not in right:
                    removals.append(path + (key,))
            for key, value in right.items():
                if key not in left:
                    assign_path(patch, path + (key,), value)
                    continue
                walk(left[key], value, path + (key,))
            return
        if left != right:
            if not path:
                raise ValueError("顶层必须是比较两个 dict")
            assign_path(patch, path, copy.deepcopy(right))

    walk(base, new, ())
    return patch, removals


def display_value(value: Any) -> str:
    """把配置值渲染成输入框文本（bool 用 true/false，对象用紧凑 JSON）。"""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False)
    return "" if value is None else str(value)


def display_lines(value: Any) -> str:
    """把列表渲染成「一行一个」的文本（MCP args 用）。"""
    if not isinstance(value, list):
        return "" if value is None else str(value)
    return "\n".join(str(item) for item in value)


def display_json(value: Any) -> str:
    """把对象渲染成缩进 JSON（TextArea 用）；空对象渲染成空串。"""
    if value is None:
        return ""
    if isinstance(value, dict) and not value:
        return ""
    return json.dumps(value, ensure_ascii=False, indent=2)


def parse_scalar(text: str, kind: str, label: str) -> Any:
    """按字段类型解析输入文本；非法时抛 ``ValueError``（文案可直接展示）。"""
    raw = text.strip()
    if kind == "bool":
        lowered = raw.lower()
        if lowered in ("true", "1", "yes", "on", "是"):
            return True
        if lowered in ("false", "0", "no", "off", "否"):
            return False
        raise ValueError(f"「{label}」需要布尔值（true/false）")
    if kind == "int":
        try:
            return int(raw)
        except ValueError:
            pass
        # configs.json 里的「整数」字段可能被写成 2.0（JSON 数字不区分 int/float），
        # 只要数值本身是整数就接受，避免「进去看一眼就报错」。
        try:
            value = float(raw)
        except ValueError as exc:
            raise ValueError(f"「{label}」需要整数（当前 {raw!r}）") from exc
        if value.is_integer():
            return int(value)
        raise ValueError(f"「{label}」需要整数（当前 {raw!r}）")
    if kind == "float":
        try:
            value = float(raw)
        except ValueError as exc:
            raise ValueError(f"「{label}」需要数字（当前 {raw!r}）") from exc
        return int(value) if value.is_integer() and "." not in raw else value
    return text


def parse_json_object(text: str, label: str) -> dict:
    """解析 JSON 对象；非法/非对象时抛 ``ValueError``。"""
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ValueError(
            f"「{label}」不是合法 JSON：第 {exc.lineno} 行第 {exc.colno} 列，{exc.msg}"
        ) from exc
    if not isinstance(payload, dict):
        raise ValueError(f"「{label}」必须是 JSON 对象（当前是 {type(payload).__name__}）")
    return payload


def parse_lines(text: str) -> list[str]:
    """把「一行一个」的文本解析成字符串列表（空行忽略）。"""
    return [line.strip() for line in text.splitlines() if line.strip()]
