"""``MessageCard`` 的**纯逻辑**部分（可脱离 Textual 单测）。

从 `message_card.py` 拆出，只为守住 ``tests/test_architecture.py`` 的「每个源文件
≤500 行」门禁。这里只有「一条消息 → 卡片要显示什么」的判定，不碰 DOM：

* 家族（变体）/ 标题 / 正文 / 思考内容的提取口径；
* 撤销层级与两级确认文案（Web ``MessageItem.vue`` 的两次确认）；
* 内联 diff 的着色（``+`` 绿 / ``-`` 红 / 上下文灰）。

渲染那一侧（``MessageCard`` 本身：分区显隐、折叠状态、样式重算）留在
``message_card.py``；两者共用同一份判定，避免卡片和单测各理解一遍规则。
"""

from __future__ import annotations

from typing import Any

from rich.text import Text

from broca_tui.core.message_view import message_kind
from broca_tui.core.tool_payload import todo_icon
from broca_tui.widgets.message.message_card_sections import (
    body_section,
    card_title,
    error_section,
    reasoning_section,
    user_section,
)

__all__ = [
    "CAN_UNDO_MESSAGE_TYPES",
    "UNDO_CONFIRM_TEXTS",
    "VARIANT_CLASSES",
    "custom_tool_text",
    "diff_text",
    "message_card_body",
    "message_card_reasoning",
    "message_card_title",
    "message_card_variant",
    "message_turn_id",
    "message_undo_confirm_text",
    "message_undo_level",
]

#: 可以撤销的消息类型（与 Web ``MessageItem.vue:137`` 同一集合）。
CAN_UNDO_MESSAGE_TYPES = ("user_message", "tool_call", "agent_response")

#: 撤销层级文案（Web ``MessageItem.vue:213-215`` 的两次确认）。
UNDO_CONFIRM_TEXTS = {
    "turn": "确定要撤销此操作（整轮）吗？此操作将同时撤销后续的相关操作。",
    "step": "确定要撤销到这一步吗？此操作将同时撤销后续的相关操作。",
}

#: 家族 → 卡片样式类后缀（只用五个家族，见 ``message_view.message_kind``）。
VARIANT_CLASSES = ("user", "agent", "tool", "system", "error", "other")


def message_undo_level(message: dict[str, Any]) -> str | None:
    """这条消息的撤销层级：``user_message`` → 整轮，``tool_call``/``agent_response`` → 该步。

    返回 ``None`` 表示这条消息不提供撤销入口（与 Web ``undoable`` 一致）。
    """
    msg_type = str(message.get("message_type") or "")
    if msg_type not in CAN_UNDO_MESSAGE_TYPES:
        return None
    data = message.get("data") or {}
    if data.get("tool_injected"):
        # 工具注入消息（read_image 之类）虽然也是 user_message，但不是用户输入，
        # 没有「撤销用户操作」的语义（与简洁模式过滤它同一条理由，见 F7）。
        return None
    return "turn" if msg_type == "user_message" else "step"


def message_undo_confirm_text(level: str) -> str:
    """撤销确认文案（两种层级必须区分，见 G2 / F3）。"""
    return UNDO_CONFIRM_TEXTS.get(level, UNDO_CONFIRM_TEXTS["step"])


def message_turn_id(message: dict[str, Any]) -> str:
    """消息所属的轮次 id（顶层 ``turn_id`` 优先，回落到 ``data.turn_id``）。

    对齐 Web ``MessageList.vue`` 的 ``isMessageInRunningTurn``：明细模式据此判断
    这条消息是否属于「运行中」的一轮（运行中的轮次不得显示撤销入口）。
    """
    turn_id = message.get("turn_id") or (message.get("data") or {}).get("turn_id")
    return str(turn_id) if turn_id else ""


def message_card_variant(message: dict[str, Any]) -> str:
    """卡片样式变体 = 消息家族（user / agent / tool / system / error）。"""
    return message_kind(message)


def message_card_title(
    message: dict[str, Any],
    agent_name_map: dict[str, str] | None = None,
    current_agent_id: str = "",
) -> str:
    """卡片标题 = 发送者标签（Web ``senderLabel``：``You`` / ``@name - Tool`` / …）。"""
    return card_title(message, agent_name_map, current_agent_id)


def message_card_reasoning(message: dict[str, Any]) -> str:
    """思考内容（仅 agent 家族，取自 ``data.reasoning_content`` 或 JSON ``content``）。"""
    return reasoning_section(message)


def message_card_body(message: dict[str, Any]) -> str:
    """卡片正文文本（工具/错误卡片的分区内容分别见 ``tool_`` / ``error_`` 区段）。"""
    kind = message_kind(message)
    if kind == "tool":
        return ""
    if kind == "user":
        return user_section(message)["text"]
    if kind == "error":
        return error_section(message)["text"]
    return body_section(message)["text"]


def diff_text(lines: list[tuple[str, str]], limit: int | None) -> Text:
    """diff 行 → 带颜色的 rich ``Text``（``+`` 绿 / ``-`` 红 / 上下文灰）。"""
    visible = lines if limit is None else lines[:limit]
    text = Text()
    styles = {"added": "green", "removed": "red", "unchanged": "grey58"}
    prefixes = {"added": "+ ", "removed": "- ", "unchanged": "  "}
    for index, (kind, content) in enumerate(visible):
        if index:
            text.append("\n")
        text.append(
            f"{prefixes.get(kind, '  ')}{content}",
            style=styles.get(kind, "grey58"),
        )
    return text


def custom_tool_text(body: dict[str, Any], limit: int | None = None) -> Text:
    """专用工具正文 → rich ``Text``（Web ``tool-edit_file`` / ``tool-write_file`` /
    ``tool-todo_management`` 三个槽的内容）。

    * ``diff``    —— 全部行直接铺开着色（Web 的槽没有折叠，也没有 40 行预览）；
    * ``content`` —— 写入的文件正文原样输出；
    * ``todos``   —— 每项一行 ``✅ / ⏳ / ⬜️ + 名称``；
    * ``ask``     —— 问题 + ``• 名称 - 说明`` 选项 + ``用户回答：`` 行。

    ``limit`` 非 ``None`` 时只铺前 ``limit`` 行（超长正文折叠，见
    ``core/tool_payload.CUSTOM_PREVIEW_LINES``）；``todos`` / ``ask`` 不参与折叠。
    """
    kind = body.get("kind")
    if kind == "diff":
        return diff_text(list(body.get("lines") or []), limit)
    if kind == "content":
        text = str(body.get("text") or "")
        if limit is not None:
            text = "\n".join(text.splitlines()[:limit])
        return Text(text)
    if kind == "todos":
        text = Text()
        for index, item in enumerate(body.get("items") or []):
            if index:
                text.append("\n")
            text.append(f"{todo_icon(item.get('status'))} {item.get('name', '')}")
        return text
    if kind == "ask":
        # Web `tool-ask_user` 槽：问题一行、每个选项一行 `• 名称 - 说明`、
        # 有回答再来一行 `用户回答：`。三段都缺时 payload 会退回通用分区。
        chunks: list[Text] = []
        if body.get("question"):
            question = Text(str(body["question"]))
            question.stylize("bold")  # Web `.broca-tool-ask__question` font-weight: 500
            chunks.append(question)
        for option in body.get("options") or []:
            chunk = Text(f"• {option.get('name', '')}")
            chunk.stylize("bold")
            if option.get("description"):
                chunk.append(f" - {option['description']}", style="grey58")
            chunks.append(chunk)
        if body.get("answer"):
            answer = Text("用户回答：", style="grey58")
            answer.append(str(body["answer"]))
            chunks.append(answer)
        text = Text()
        for index, chunk in enumerate(chunks):
            if index:
                text.append("\n")
            text.append_text(chunk)
        return text
    return Text("")
