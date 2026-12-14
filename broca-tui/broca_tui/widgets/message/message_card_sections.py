"""明细卡片的「分区内容」纯计算（对齐 Web ``MessageItem.vue`` 的模板分支）。

注：文件名刻意不叫 ``message_card_*`` 之外的 ``message_card_sections`` 之外的名字，
方便和简洁模式的 ``turn_card_sections.py`` 对照阅读——两级卡片的分区一一对应。

Web 明细卡片按消息家族分成五个互斥的正文分支（``MessageItem.vue:381-490``）：

* ``tool``   —— 工具名 + 路径 + 参数 / 结果 / diff 三段可折叠；
* ``user``   —— 纯文本（300 字符折叠）+ 附件 chips；
* ``error``  —— 严重度标签 + 错误原文 + 恢复建议；
* 其它（agent / system / command_result）—— Markdown 正文；
* 外加所有家族共用的思考（reasoning）折叠区块。

这里只产出**字符串与显隐标志**，排版交给 ``message_card.MessageCard``，因此可以
脱离 Textual 单测（``tests/test_message_view.py``）。
"""

from __future__ import annotations

from typing import Any

from broca_tui.core.message_diff import tool_diff
from broca_tui.core.message_view import (
    DEFAULT_TOOL_DISPLAY,
    DIFF_PREVIEW_LINES,
    KIND_ICONS,
    LONG_USER_CHARS,
    error_severity,
    file_icon,
    format_file_size,
    format_message_time,
    message_icon,
    message_kind,
    message_text,
    reasoning_text,
    recovery_hint,
    sender_label,
    tool_args_text,
    tool_display_policy,
    tool_file_path,
    tool_name,
    tool_result_text,
    tool_status,
    user_files,
)
from broca_tui.core.tool_payload import (
    COLLAPSIBLE_TOOL_BODIES,
    CUSTOM_PREVIEW_LINES,
    custom_body_lines,
    tool_custom_body,
)

__all__ = [
    "SEVERITY_LABELS",
    "body_section",
    "card_icon",
    "card_title",
    "diff_toggle_label",
    "error_section",
    "files_text",
    "params_toggle_label",
    "reasoning_section",
    "reasoning_toggle_label",
    "result_toggle_label",
    "tool_section",
    "user_section",
]

#: 严重度标签（Web ``严重`` / ``警告``）。
SEVERITY_LABELS = {"critical": "严重", "warning": "警告"}

#: 用户消息折叠阈值（与 Web ``maxUserChars`` 默认值一致）。
USER_TEXT_LIMIT = LONG_USER_CHARS


def card_icon(message: dict[str, Any]) -> str:
    """卡片头部图标（agent 来源的 user_message 用 🤖，与 Web 一致）。"""
    kind = message_kind(message)
    if kind == "user" and (message.get("data") or {}).get("from_agent") is True:
        return "🤖"
    return message_icon(kind, tool_status(message))


def card_title(
    message: dict[str, Any],
    agent_name_map: dict[str, str] | None = None,
    current_agent_id: str = "",
) -> str:
    """卡片标题 = 发送者标签（Web ``senderLabel``）。"""
    return sender_label(
        message, message_kind(message), agent_name_map or {}, current_agent_id
    )


def reasoning_section(message: dict[str, Any]) -> str:
    """思考内容（只有 agent 家族才有）。"""
    if message_kind(message) != "agent":
        return ""
    return reasoning_text(message)


def reasoning_toggle_label(expanded: bool) -> str:
    return "▼ 思考" if expanded else "▶ 思考"


def params_toggle_label(expanded: bool) -> str:
    return "▼ 参数" if expanded else "▶ 参数"


def result_toggle_label(expanded: bool) -> str:
    return "▼ 结果" if expanded else "▶ 结果"


def diff_toggle_label(expanded: bool) -> str:
    return "▼ 收起 diff" if expanded else "▶ 查看 diff"


def tool_section(message: dict[str, Any]) -> dict[str, Any]:
    """工具卡片的分区内容与显隐（专用正文 / 参数 / 结果 / diff）。

    **专用正文优先**（对齐 Web ``MessageItem.vue`` 的 ``tool-<name>`` 槽）：Web 一旦
    提供了 ``tool-edit_file`` / ``tool-write_file`` / ``tool-todo_management`` 槽，
    槽内容就**替换**通用的三段；TUI 同理 —— 专用正文有内容时参数 / 结果 / diff
    全部不出现，没有专用内容时（如 ``todo_management`` 的 read 调用）回落通用三段。
    """
    policy = tool_display_policy(message)
    path = tool_file_path(message)
    name = tool_name(message)
    head = f"{name}   {path}" if path else name

    diff = tool_diff(message)
    diff_lines: list[tuple[str, str]] = list(diff["lines"]) if diff else []
    # diff 预算一次、两处复用（专用正文 + 兜底 diff 段）
    custom = tool_custom_body(message, name, diff)
    replaced = bool(custom["kind"])
    # 超长专用正文折叠（Web 靠 `max-height: 24rem` 滚动，TUI 折叠成前 N 行 + 按钮）。
    # 未超长时 `collapsible=False`，卡片不出现「显示全部」按钮，正文原样铺开。
    total_lines = custom_body_lines(custom)
    return {
        "name": name,
        "head": head,
        "path": path,
        "custom": {
            "visible": replaced,
            **custom,
            "total_lines": total_lines,
            "preview_lines": CUSTOM_PREVIEW_LINES,
            "collapsible": (
                replaced
                and name in COLLAPSIBLE_TOOL_BODIES
                and total_lines > CUSTOM_PREVIEW_LINES
            ),
        },
        "params": {
            "visible": policy["show_parameters"] and not replaced,
            "text": tool_args_text(message),
            "expanded": policy["expand_parameters"],
        },
        "result": {
            "visible": policy["show_result"] and not replaced,
            "text": tool_result_text(message),
            "expanded": policy["expand_result"],
        },
        "diff": {
            "visible": diff is not None and not replaced,
            "lines": diff_lines,
            "preview_lines": DIFF_PREVIEW_LINES,
            "hidden_lines": max(0, len(diff_lines) - DIFF_PREVIEW_LINES),
        },
    }


def files_text(files: list[dict[str, Any]]) -> str:
    """附件 chips 的纯文本版：``🖼️ mock.png  1.2 KB · image/png``。"""
    lines: list[str] = []
    for file in files:
        name = str(file.get("name") or "")
        meta = [
            part
            for part in (
                format_file_size(file.get("size")),
                str(file.get("type") or ""),
            )
            if part
        ]
        icon = file_icon(file.get("type"), name)
        suffix = f"  {' · '.join(meta)}" if meta else ""
        lines.append(f"{icon} {name}{suffix}".rstrip())
    return "\n".join(lines)


def user_section(message: dict[str, Any]) -> dict[str, Any]:
    """用户消息：纯文本 + 是否超长（超过阈值折叠）+ 附件 chips。"""
    text = message_text(message)
    files = user_files(message)
    return {
        "text": text,
        "is_long": len(text) > USER_TEXT_LIMIT,
        "limit": USER_TEXT_LIMIT,
        "files": files,
        "files_text": files_text(files),
    }


def error_section(message: dict[str, Any]) -> dict[str, Any]:
    """错误消息：严重度标签 + 原文 + 恢复建议。"""
    severity = error_severity(message)
    return {
        "severity": severity,
        "severity_label": SEVERITY_LABELS.get(severity or "", ""),
        "text": message_text(message),
        "hint": recovery_hint(message),
    }


def body_section(message: dict[str, Any]) -> dict[str, Any]:
    """主体正文（``markdown`` 为真时按 Markdown 渲染，否则纯文本）。

    对齐 Web：``user`` / ``tool`` / ``error`` 都不走 Markdown，其余
    （``agent`` / ``system`` / ``command_result``）走 Markdown。
    """
    kind = message_kind(message)
    if kind in ("tool", "user", "error"):
        return {"markdown": False, "text": ""}
    return {"markdown": True, "text": message_text(message)}


def time_text(message: dict[str, Any]) -> str:
    """头部时间（Web ``formatMessageTime``）。"""
    return format_message_time(message.get("timestamp"))


def kind_icon(kind: str) -> str:
    """家族图标（无工具状态时）。"""
    return KIND_ICONS.get(kind, "💬")


def default_tool_display() -> dict[str, tuple[str, ...]]:
    """暴露默认工具显示策略（测试与扩展共用一份）。"""
    return dict(DEFAULT_TOOL_DISPLAY)
