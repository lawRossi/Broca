"""明细模式消息视图的纯逻辑（对齐 ``packages/features/src/components/message/messageModel.ts``）。

Web / VS Code 的明细模式（一条消息一张卡）与简洁模式（一轮一张卡）共用同一份
``MessageItem.vue``，视图语义全部收敛在 ``messageModel.ts`` 的纯函数里。TUI 的
``widgets/message/message_card.py`` 之前是另一套实现（中文「用户 / 助手」标题、
时间戳原样输出、参数与结果揉成一块），与 Web 明细模式差得比较远。

本模块把这些纯函数逐条搬过来，TUI 的卡片只负责排版：

* ``message_kind`` —— 五类视觉家族（user / agent / tool / system / error）；
* ``message_icon`` —— 工具图标带调用状态（🔧⏳ / 🔧✅ / 🔧❌）；
* ``sender_label`` —— ``You`` / ``You → @agent`` / ``Agent · 来源`` / ``@name - Tool`` / ``Error`` / ``System``；
* ``format_message_time`` —— 今天 ``HH:mm:ss``、今年 ``MM-DD HH:mm``、否则 ``YYYY-MM-DD HH:mm``；
* ``message_text`` —— 正文提取（含 ``command_result`` / ``raw_input`` / 多模态分片 / 附件尾巴）；
* ``tool_*`` —— 参数 / 结果 / 路径 / 状态 / 按工具策略的显隐与默认展开（``DEFAULT_TOOL_DISPLAY``）；
* ``build_line_diff`` —— 内联 diff 预览（有界 LCS，超大输入退化成整块替换）；
* ``fold_text`` —— 用户消息 300 字符折叠 / 最终回复 25 行折叠。

只做纯计算，不依赖 Textual，可脱离 UI 单测（``tests/test_message_view.py``）。
"""

from __future__ import annotations

import json
import re
from datetime import datetime
from typing import Any

from broca_tui.core.turn_messages import (
    agent_message_source,
    is_agent_sourced_user_message,
    is_system_source,
)

__all__ = [
    "DEFAULT_TOOL_DISPLAY",
    "DIFF_PREVIEW_LINES",
    "KIND_ICONS",
    "LONG_RESPONSE_LINES",
    "LONG_USER_CHARS",
    "error_severity",
    "file_icon",
    "format_file_size",
    "format_message_time",
    "message_icon",
    "message_kind",
    "message_text",
    "parse_tool_args",
    "reasoning_text",
    "recovery_hint",
    "sender_label",
    "tool_args_text",
    "tool_display_policy",
    "tool_file_path",
    "tool_name",
    "tool_result_text",
    "tool_status",
    "user_files",
]

#: 五类视觉家族（与 Web ``MessageKind`` 同集合 / 同命名）。
KIND_ICONS = {
    "user": "👤",
    "agent": "🤖",
    "tool": "🔧",
    "system": "💬",
    "error": "⚠️",
}

#: 用户输入折叠阈值（Web ``LONG_USER_CHARS``）。
LONG_USER_CHARS = 300
#: 最终回复折叠阈值（Web ``LONG_RESPONSE_LINES``）。
LONG_RESPONSE_LINES = 25
#: 内联 diff 预览行数（Web ``DIFF_PREVIEW_LINES``）。
DIFF_PREVIEW_LINES = 40

#: 按工具的显隐 / 默认展开策略（Web ``DEFAULT_TOOL_DISPLAY``，逐字照搬）。
DEFAULT_TOOL_DISPLAY = {
    "hide_parameters": ("read_file",),
    "hide_result": ("todo_management", "edit_file", "write_file"),
    "expand_parameters": ("todo_management", "ask_user"),
    "expand_result": ("ask_user",),
}

#: 后端给用户消息追加的附件尾巴（渲染成 chips，正文里要切掉）。
_ATTACHMENT_MARKER = "[附件文件]:"

_ERROR_TYPES = frozenset({"error", "agent_error", "task_error"})
_SYSTEM_TYPES = frozenset({"system_message", "command_result", "agent_system_message"})


def message_kind(message: dict[str, Any]) -> str:
    """消息的视觉家族（Web ``messageKind``）。"""
    msg_type = str(message.get("message_type") or "")
    role = str(message.get("role") or "")
    if msg_type in _ERROR_TYPES:
        return "error"
    if msg_type == "tool_call":
        return "tool"
    if role == "user" or msg_type == "user_message":
        return "user"
    # ``agent_system_message``（上下文压缩提示等）是系统通告，不是助手回答
    if msg_type in _SYSTEM_TYPES or role in ("system", "agent_system"):
        return "system"
    return "agent"


def message_icon(kind: str, status: str = "idle") -> str:
    """家族图标；工具图标额外带调用状态（Web ``messageIcon``）。"""
    if kind != "tool":
        return KIND_ICONS.get(kind, "💬")
    return {"running": "🔧⏳", "success": "🔧✅", "error": "🔧❌"}.get(status, "🔧")


def sender_label(
    message: dict[str, Any],
    kind: str,
    agent_names: dict[str, str] | None = None,
    current_agent_id: str = "",
) -> str:
    """发送者标签（Web ``senderLabel``，中文环境保持同一套英文 token）。"""
    names = agent_names or {}

    def name_of(agent_id: str | None) -> str:
        if not agent_id:
            return ""
        return names.get(agent_id) or agent_id

    data = message.get("data") or {}
    text = message_text(message)

    if kind == "user":
        if is_agent_sourced_user_message(data):
            source = agent_message_source(text)
            # 系统组件（process_manager / scheduler）不是 agent，按名字标注
            if source and is_system_source(source):
                return source
            return f"Agent · {source}" if source else "Agent"
        target = str(message.get("receiver_id") or message.get("agent_id") or "")
        # TUI 增强：注入消息（read_image 等）也是 user_message，但不是人打的字。
        # 保持 Web 的 ``You`` 主体，只加一个后缀，避免误认成用户输入。
        suffix = " · 工具注入" if data.get("tool_injected") else ""
        if target and target != current_agent_id:
            return f"You → @{name_of(target)}{suffix}"
        return f"You{suffix}"
    if kind == "error":
        return "Error"
    if kind == "tool":
        sender = str(message.get("sender_id") or message.get("agent_id") or "")
        # Web 在拿不到显示名时返回空串；TUI 里光秃秃的头部容易被当成「没有作者」，
        # 补一个 ``Tool`` 兜底（工具名本身渲染在头部下一行）。
        return f"@{names[sender]} - Tool" if sender and names.get(sender) else "Tool"
    if kind == "system":
        return "System"
    agent_id = str(message.get("sender_id") or message.get("agent_id") or "")
    if agent_id and names.get(agent_id):
        return f"@{names[agent_id]}"
    return agent_id or "Assistant"


def format_message_time(timestamp: Any, now: datetime | None = None) -> str:
    """``HH:mm:ss``（今天）/ ``MM-DD HH:mm``（今年）/ ``YYYY-MM-DD HH:mm``（更早）。"""
    if timestamp is None or timestamp == "":
        return ""
    moment = timestamp
    if isinstance(moment, (int, float)):
        try:
            moment = datetime.fromtimestamp(moment)
        except (OverflowError, OSError, ValueError):
            return ""
    elif isinstance(moment, str):
        raw = moment.strip()
        if not raw:
            return ""
        try:
            moment = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        except ValueError:
            return raw  # 解析不了就原样展示，别把时间戳吞掉
    if not isinstance(moment, datetime):
        return str(timestamp)
    reference = now or datetime.now()
    if moment.tzinfo is not None and reference.tzinfo is None:
        moment = moment.astimezone().replace(tzinfo=None)
    if moment.date() == reference.date():
        return moment.strftime("%H:%M:%S")
    if moment.year == reference.year:
        return moment.strftime("%m-%d %H:%M")
    return moment.strftime("%Y-%m-%d %H:%M")


def _text_from_parts(value: Any) -> str | None:
    if not isinstance(value, list):
        return None
    chunks: list[str] = []
    for part in value:
        if isinstance(part, dict) and part.get("type") == "text":
            chunks.append(str(part.get("text") or ""))
    return "".join(chunks)


def _unwrap_nested_json(text: str) -> str:
    if not text.startswith("{"):
        return text
    try:
        parsed = json.loads(text)
    except (json.JSONDecodeError, TypeError):
        return text
    inner = parsed.get("content") if isinstance(parsed, dict) else None
    return inner if isinstance(inner, str) else text


def _strip_attachment_trailer(text: str) -> str:
    index = text.find(_ATTACHMENT_MARKER)
    return text[:index].strip() if index != -1 else text


def message_text(message: dict[str, Any]) -> str:
    """正文文本（Web ``messageText`` 的对齐版，含 ``command_result`` 与附件尾巴处理）。"""
    data = message.get("data") or {}
    msg_type = str(message.get("message_type") or "")
    kind = message_kind(message)

    if msg_type == "tool_call":
        name = data.get("tool_name") or data.get("name")
        return str(name) if isinstance(name, str) else ""

    if msg_type == "command_result":
        result = data.get("result")
        if isinstance(result, dict):
            for key in ("message", "value"):
                value = result.get(key)
                if isinstance(value, str) and value:
                    return value
            return format_json(result)
        if isinstance(result, str) and result:
            return result
        fallback = data.get("message")
        return fallback if isinstance(fallback, str) else ""

    raw_input = data.get("raw_input")
    if raw_input is not None and str(raw_input):
        return str(raw_input)

    raw = data.get("content") or data.get("message") or ""
    parts = _text_from_parts(raw)
    if parts is not None:
        return parts
    if isinstance(raw, dict):
        inner_parts = _text_from_parts(raw.get("content"))
        if inner_parts is not None:
            return inner_parts
        inner = raw.get("content")
        if isinstance(inner, str):
            text = _unwrap_nested_json(inner)
            return _strip_attachment_trailer(text) if kind == "user" else text
        return format_json(raw)
    if not isinstance(raw, str):
        return "" if raw is None else str(raw)

    try:
        parsed = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return _strip_attachment_trailer(raw) if kind == "user" else raw
    if isinstance(parsed, dict) and "content" in parsed:
        inner_parts = _text_from_parts(parsed.get("content"))
        if inner_parts is not None:
            return inner_parts
        inner = parsed.get("content")
        if isinstance(inner, str):
            text = _unwrap_nested_json(inner)
            return _strip_attachment_trailer(text) if kind == "user" else text
        if inner is None:
            return ""
        return str(inner)
    return format_json(parsed)


def format_json(value: Any) -> str:
    """能 JSON 化就缩进美化，否则原样字符串化（Web ``formatJson``）。"""
    if value is None:
        return ""
    if isinstance(value, str):
        try:
            return json.dumps(json.loads(value), ensure_ascii=False, indent=2)
        except (json.JSONDecodeError, TypeError):
            return value
    try:
        return json.dumps(value, ensure_ascii=False, indent=2)
    except (TypeError, ValueError):
        return str(value)


def reasoning_text(message: dict[str, Any]) -> str:
    """思考内容：``data.reasoning_content`` 或 JSON ``content`` 里的同名字段。"""
    data = message.get("data") or {}
    direct = data.get("reasoning_content")
    if isinstance(direct, str) and direct:
        return direct
    content = data.get("content")
    if isinstance(content, str):
        try:
            parsed = json.loads(content)
        except (json.JSONDecodeError, TypeError):
            return ""
        if isinstance(parsed, dict):
            inner = parsed.get("reasoning_content")
            if isinstance(inner, str):
                return inner
    return ""


def user_files(message: dict[str, Any]) -> list[dict[str, Any]]:
    """用户消息的附件列表（``data.files``）。"""
    files = (message.get("data") or {}).get("files")
    return [f for f in files if isinstance(f, dict)] if isinstance(files, list) else []


def file_icon(file_type: str | None = None, name: str | None = None) -> str:
    """附件图标（Web ``fileIcon``）。"""
    mime = (file_type or "").lower()
    file_name = (name or "").lower()
    images = re.compile(r"\.(jpg|jpeg|png|gif|bmp|svg|webp)$")
    if mime.startswith("image/") or images.search(file_name):
        return "🖼️"
    if mime.startswith("video/") or re.search(r"\.(mp4|mov|avi|wmv|flv|mkv)$", file_name):
        return "📹"
    if mime.startswith("audio/") or re.search(r"\.(mp3|wav|ogg|m4a)$", file_name):
        return "🎵"
    if "pdf" in mime or file_name.endswith(".pdf"):
        return "📄"
    if "word" in mime or re.search(r"\.(doc|docx)$", file_name):
        return "📝"
    if "excel" in mime or re.search(r"\.(xls|xlsx|csv)$", file_name):
        return "📊"
    if "text/" in mime or re.search(r"\.(txt|md|json|xml|html|css|js|ts)$", file_name):
        return "📃"
    if "zip" in mime or re.search(r"\.(zip|rar|7z|tar|gz)$", file_name):
        return "📦"
    return "📎"


def format_file_size(size: Any) -> str:
    """人类可读的大小（Web ``formatFileSize``）。"""
    if not isinstance(size, (int, float)) or isinstance(size, bool) or size <= 0:
        return ""
    if size < 1024:
        return f"{int(size)} B"
    if size < 1024**2:
        return f"{size / 1024:.1f} KB"
    if size < 1024**3:
        return f"{size / 1024**2:.1f} MB"
    return f"{size / 1024**3:.1f} GB"


def error_severity(message: dict[str, Any]) -> str | None:
    """错误的严重度（``data.severity``，``warning`` / ``critical``）。"""
    severity = (message.get("data") or {}).get("severity")
    return severity if severity in ("warning", "critical") else None


def recovery_hint(message: dict[str, Any]) -> str:
    """错误的恢复建议（``data.recovery_hint``）。"""
    hint = (message.get("data") or {}).get("recovery_hint")
    return hint if isinstance(hint, str) else ""


def parse_tool_args(message: dict[str, Any]) -> dict[str, Any]:
    """工具参数对象（``arguments`` / ``parameters`` / ``args`` 三种键名的联合）。"""
    data = message.get("data") or {}
    raw = data.get("arguments")
    if raw is None:
        raw = data.get("parameters")
    if raw is None:
        raw = data.get("args")
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
        except (json.JSONDecodeError, TypeError):
            return {}
        return parsed if isinstance(parsed, dict) else {}
    return raw if isinstance(raw, dict) else {}


def tool_name(message: dict[str, Any]) -> str:
    """工具名（缺省 ``default``，与 Web 同一兜底）。"""
    data = message.get("data") or {}
    name = data.get("tool_name") or data.get("name") or "default"
    return str(name)


def tool_status(message: dict[str, Any]) -> str:
    """工具调用状态：``running`` / ``success`` / ``error`` / ``idle``（Web ``toolStatus``）。"""
    if message_kind(message) != "tool":
        return "idle"
    data = message.get("data") or {}
    status = data.get("status")
    if status is False or status in ("error", "failed"):
        return "error"
    if status is True or status == "success":
        return "success"
    if data.get("result") is not None:
        return "success"
    return "running"


def tool_file_path(message: dict[str, Any]) -> str | None:
    """工具参数里的 ``path``（Web ``toolFilePath``）。"""
    path = parse_tool_args(message).get("path")
    return path if isinstance(path, str) and path else None


def tool_args_text(message: dict[str, Any]) -> str:
    """工具参数的美化 JSON 文本（Web ``formatJson(arguments)``）。"""
    data = message.get("data") or {}
    raw = data.get("arguments")
    if raw is None:
        raw = data.get("parameters")
    if raw is None:
        raw = data.get("args")
    return format_json(raw)


def tool_result_text(message: dict[str, Any]) -> str:
    """工具返回值文本（Web ``toolResultText``）。"""
    result = (message.get("data") or {}).get("result")
    if result is None:
        return ""
    if isinstance(result, str):
        return result
    if isinstance(result, dict):
        for key in ("message", "value"):
            value = result.get(key)
            if isinstance(value, str):
                return value
    return format_json(result)


def tool_display_policy(message: dict[str, Any]) -> dict[str, bool]:
    """这个工具该不该显示参数 / 结果，默认是否展开（Web ``MessageItem`` 的四个 computed）。"""
    name = tool_name(message)
    show_parameters = (
        name not in DEFAULT_TOOL_DISPLAY["hide_parameters"] and bool(tool_args_text(message))
    )
    show_result = bool(tool_result_text(message)) and name not in DEFAULT_TOOL_DISPLAY["hide_result"]
    return {
        "show_parameters": show_parameters,
        "show_result": show_result,
        "expand_parameters": name in DEFAULT_TOOL_DISPLAY["expand_parameters"],
        "expand_result": name in DEFAULT_TOOL_DISPLAY["expand_result"],
    }

