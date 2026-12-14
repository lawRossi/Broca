"""工具专用载荷（对齐 Web ``ChatWorkspace.vue`` 的 ``tool-*`` 槽与 ``messageModel.ts``）。

Web 明细模式里，四个工具由宿主提供的**专用渲染**接管（``MessageList`` 的
``tool-<name>`` 槽），一旦槽产出内容就**替换**通用的「参数 / 结果 / diff」三段：

=======================  ==================================================
工具                      Web 专用槽的正文
=======================  ==================================================
``edit_file``            ``scope.diff.lines`` —— 行级 diff 直接铺开（不折叠）
``write_file``           ``writeFileContent()`` —— 写入的文件正文
``todo_management``      ``todoItems()`` —— ✅ / ⏳ / ⬜️ + 待办名称
``ask_user``             问题 + 选项（• 名称 - 说明）+ 「用户回答：」行
=======================  ==================================================

本模块只做「从消息里把这几类载荷取出来」的纯计算（不依赖 Textual），
渲染与显隐在 ``widgets/message/message_card_sections.py`` 里决定。

Web 的三个槽外面套的是 ``max-height: 24rem; overflow: auto`` 的滚动框，所以超长
diff / 大文件正文不会把页面顶长；TUI 卡片里没有嵌套滚动（外层消息列表已经在滚），
等价口径是**折叠**：超过 :data:`CUSTOM_PREVIEW_LINES` 行只铺前若干行，并给出
「显示全部 N 行 / 收起」按钮（与兜底 diff 段的预览同一套交互）。
"""

from __future__ import annotations

from typing import Any

from broca_tui.core.message_diff import tool_diff
from broca_tui.core.message_view import (
    message_kind,
    parse_tool_args,
    tool_result_text,
    tool_status,
)

__all__ = [
    "COLLAPSIBLE_TOOL_BODIES",
    "CUSTOM_PREVIEW_LINES",
    "TODO_ICON_DEFAULT",
    "TODO_ICONS",
    "ask_user_payload",
    "custom_body_lines",
    "todo_icon",
    "todo_items",
    "tool_custom_body",
    "write_file_content",
]

#: 待办条目的状态图标（Web ``TurnCard.vue`` / ``ChatWorkspace.vue`` 的 ✅ / ⏳ / ⬜️）。
#: 简洁模式（``current_todo_list``）与明细模式（``todo_management`` 工具卡）共用一份，
#: 免得同一个状态在两种模式下画成两个图标。
TODO_ICONS = {"completed": "✅", "in_progress": "⏳"}
#: 未开始 / 未知状态的图标。
TODO_ICON_DEFAULT = "⬜️"

#: 有专用正文的工具（Web ``ChatWorkspace.vue`` 的 ``tool-edit_file`` / ``tool-write_file`` /
#: ``tool-todo_management`` / ``tool-ask_user`` 四个槽）。``read_file`` 不在其中 —— 它没有
#: 专用槽，通用渲染（无参数段 + 结果段折叠）本来就与 Web 一致。
CUSTOM_TOOL_BODIES = ("edit_file", "write_file", "todo_management", "ask_user")

#: 专用载荷的空值（``kind`` 为空 = 没有专用正文，调用方回落到通用分区）。
EMPTY_BODY: dict[str, Any] = {"kind": "", "lines": [], "text": "", "items": []}

#: 专用正文的折叠阈值（行）。Web 的 ``.broca-tool-diff`` / ``.broca-tool-write`` 是
#: ``max-height: 24rem; overflow: auto`` 的滚动框；TUI 卡片里没有嵌套滚动（外层消息
#: 列表已经在滚），等价做法是「只铺前 N 行 + 『显示全部 N 行』按钮」——和兜底 diff
#: 段的预览同一套交互。
CUSTOM_PREVIEW_LINES = 15

#: 超长会折叠的专用正文。``todo_management`` 的清单天生是几句话，折叠它反而多一次点击。
COLLAPSIBLE_TOOL_BODIES = ("edit_file", "write_file")


def todo_icon(status: object) -> str:
    """待办条目的状态图标。"""
    return TODO_ICONS.get(str(status or ""), TODO_ICON_DEFAULT)


def todo_items(message: dict[str, Any]) -> list[dict[str, str]]:
    """``todo_management`` 参数里的 ``todos`` → 清单项（Web ``todoItems``）。

    ``action=read`` 这类没有 ``todos`` 的调用返回空列表，渲染层据此回落到通用分区
    （Web 的槽在这种情况下会画出一张只剩标题的空卡，这里不复刻那个缺陷）。
    """
    if message_kind(message) != "tool":
        return []
    raw = parse_tool_args(message).get("todos")
    if not isinstance(raw, list):
        return []
    return [
        {
            "name": str(item.get("name") or ""),
            "status": str(item.get("status") or "pending"),
        }
        for item in raw
        if isinstance(item, dict)
    ]


def write_file_content(message: dict[str, Any]) -> str:
    """``write_file`` 写入的文件正文（Web ``writeFileContent``：三个历史键名都认）。"""
    if message_kind(message) != "tool":
        return ""
    args = parse_tool_args(message)
    for key in ("content", "file_content", "content_str"):
        value = args.get(key)
        if isinstance(value, str):
            return value
    return ""


def custom_body_lines(body: dict[str, Any]) -> int:
    """专用正文的行数（``diff`` 数行 / ``content`` 数行 / ``todos`` 数项）。"""
    kind = body.get("kind")
    if kind == "diff":
        return len(body.get("lines") or [])
    if kind == "content":
        return len(str(body.get("text") or "").splitlines())
    return len(body.get("items") or [])


def ask_user_payload(message: dict[str, Any]) -> dict[str, Any] | None:
    """``ask_user`` 的 问题 / 选项 / 用户回答（Web ``askUser``）。

    * 问题优先取 ``data.question``，其次参数里的 ``question``，最后退回 ``data.content``；
    * 选项取 ``data.options``，没有就取参数里的 ``options``；
    * 回答就是工具结果，但**只在成功时**采信 —— 失败结果是「No answer received from
      user.」这类超时 / 投递错误，不能画成用户真的回答过；
    * 三者全空返回 ``None``（渲染层回落通用分区，不画空卡）。
    """
    if message_kind(message) != "tool":
        return None
    data = message.get("data") or {}
    args = parse_tool_args(message)
    question = ""
    for candidate in (data.get("question"), args.get("question"), data.get("content")):
        if isinstance(candidate, str) and candidate:
            question = candidate
            break
    raw_options = data.get("options")
    if not isinstance(raw_options, list):
        raw_options = args.get("options")
    options = [
        {
            "name": str(item.get("name") or ""),
            "description": str(item.get("description") or ""),
        }
        for item in (raw_options if isinstance(raw_options, list) else [])
        if isinstance(item, dict)
    ]
    answer = tool_result_text(message) if tool_status(message) == "success" else ""
    if not question and not options and not answer:
        return None
    return {"question": question, "options": options, "answer": answer}


def tool_custom_body(
    message: dict[str, Any],
    name: str | None = None,
    diff: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """这条工具消息的专用正文（``kind`` ∈ ``diff`` / ``content`` / ``todos`` / ``ask`` / ``""``）。

    返回 ``kind=""`` 表示「没有专用正文」，此时渲染层照旧走通用的「参数 / 结果 / diff」。
    ``diff`` 可由调用方预算好传进来（``tool_diff`` 是 O(n·m) 的有界 LCS，
    流式更新时每帧都重算两遍没必要）。
    """
    tool = name or str((message.get("data") or {}).get("tool_name") or "")
    if tool not in CUSTOM_TOOL_BODIES:
        return dict(EMPTY_BODY)
    if tool == "edit_file":
        payload = tool_diff(message) if diff is None else diff
        lines = list(payload["lines"]) if payload else []
        return {"kind": "diff", "lines": lines, "text": "", "items": []} if lines else dict(EMPTY_BODY)
    if tool == "write_file":
        content = write_file_content(message)
        return (
            {"kind": "content", "lines": [], "text": content, "items": []}
            if content
            else dict(EMPTY_BODY)
        )
    if tool == "ask_user":
        payload = ask_user_payload(message)
        if payload is None:
            return dict(EMPTY_BODY)
        return {"kind": "ask", "lines": [], "text": "", "items": [], **payload}
    todos = todo_items(message)
    return {"kind": "todos", "lines": [], "text": "", "items": todos} if todos else dict(EMPTY_BODY)
