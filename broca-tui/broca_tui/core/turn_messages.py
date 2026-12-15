"""简洁模式「轮次内用户消息聚合」纯逻辑。

对齐 ``packages/protocol/src/logic/turnUserMessages.ts``（Web / VS Code 共用）：

非阻塞执行模式下，**一个 turn 内可以出现多条 user_message**：

* 首条在 turn 开始时由 ``LifecycleBroadcastHook`` 广播；
* 用户在 agent 执行途中继续输入时，engine 会在 step 之间 drain 出这些消息，
  以相同 ``turn_id`` 广播（``_inject_user_message``）；
* 另外，agent 之间互发（communicate / delegate）、编排提示、定时任务也会产生
  ``from_agent=True`` 的 user_message —— 它们**不是人类用户输入**，卡片必须能区分。

因此聚合规则与 Web 完全一致：

1. ``data.tool_injected`` 的内部消息（``read_image`` 注入的图片消息等）跳过；
2. 按 ``message_id`` 去重（mid-step 广播可能对同一条消息推送两次）；
3. 文本追加到 ``user_messages``，``user_message`` 始终保留第一条（向后兼容）；
4. ``user_message_from_agent`` 与 ``user_messages`` **逐项对齐**，标记作者是不是 agent；
5. 附件（``data.files``）跨多条消息累积到 ``user_files``。

本模块只做纯计算，不依赖 UI，也不改 store 状态。
"""

from __future__ import annotations

import json
import re
from typing import Any

__all__ = [
    "accumulate_user_message",
    "agent_message_source",
    "agent_source_label",
    "extract_user_message_text",
    "get_display_user_message_entries",
    "get_display_user_messages",
    "is_agent_sourced_user_message",
    "is_process_manager_message",
    "is_system_source",
]

#: 「来自 Agent」的 user_message 文本前缀（``communicate`` / ``delegate`` / ``notify``）。
#: 与 Web ``messageModel.ts:AGENT_MESSAGE_PATTERNS`` 同一套正则。
_AGENT_MESSAGE_PATTERNS = (
    re.compile(r"^\[Request from ([^\]]+)\]"),
    re.compile(r"^\[Delegate task [^\]]*?from ([^\]]+)\]"),
    re.compile(r"^\[Notify from ([^\]]+)\]"),
)

#: 系统组件（非 Agent）来源：后台命令完成通知、cron 提醒（同样 ``from_agent=True``）。
_SYSTEM_MESSAGE_SOURCES = frozenset({"process_manager", "scheduler"})


def is_agent_sourced_user_message(data: dict[str, Any] | None) -> bool:
    """这条 user_message 是不是「另一个 agent / 系统组件」发的。

    后端为 agent 来源的轮次会持久化 ``data.from_agent``（见
    ``LoopEngine._save_user_message``）；人类用户实时发送的消息从不带它。
    """
    return isinstance(data, dict) and data.get("from_agent") is True


def extract_user_message_text(data: dict[str, Any] | None) -> str | None:
    """从 user_message 的 ``data`` 里取要展示的纯文本。

    优先 ``raw_input``（后端下发的纯文本）；否则解析 JSON ``content`` 取其中
    的 ``content`` 字段。``raw_input`` 为 ``null`` / 空串都视为「没有」——
    后端某些真实场景（如 mid-turn 注入的 communicate 通知）会把它序列化成
    JSON ``null``，直接 ``str()`` 会在界面上显示成字面量 "null"。
    """
    if not isinstance(data, dict):
        return None
    raw_input = data.get("raw_input")
    if raw_input is not None:
        text = str(raw_input)
        if text:
            return text

    raw = data.get("content")
    if not raw:
        return None
    try:
        parsed = json.loads(raw) if isinstance(raw, str) else raw
    except (json.JSONDecodeError, TypeError):
        return str(raw)
    if isinstance(parsed, dict):
        inner = parsed.get("content")
        return str(inner) if inner else str(parsed)
    return str(parsed)


def accumulate_user_message(
    turn: Any,
    message_id: str,
    data: dict[str, Any] | None,
    seen_ids: set[str],
) -> bool:
    """把一条 user_message 累积进 turn（对齐 Web ``accumulateUserMessage``）。

    Args:
        turn: :class:`broca_tui.core.models.TurnSummary`（就地修改）
        message_id: 消息 ID（去重键）
        data: 消息的 ``data`` 字段
        seen_ids: 该轮已处理过的 ``message_id`` 集合（就地更新）

    Returns:
        是否真的追加了一条新消息（未跳过、未重复）。
    """
    if not isinstance(data, dict):
        data = {}
    if data.get("tool_injected"):
        return False
    key = str(message_id or "")
    if key:
        if key in seen_ids:
            return False
        seen_ids.add(key)

    text = extract_user_message_text(data)
    if text is not None:
        turn.user_messages.append(text)
        turn.user_message_from_agent.append(is_agent_sourced_user_message(data))
        # 向后兼容：`user_message` 始终是第一条
        turn.user_message = turn.user_messages[0] if turn.user_messages else None

    files = data.get("files")
    if isinstance(files, list) and files:
        turn.user_files = list(turn.user_files or []) + [
            f for f in files if isinstance(f, dict)
        ]

    return True


def agent_message_source(text: str) -> str | None:
    """从 agent 来源的 user_message 文本里解析真实来源（``@name`` / 组件名）。"""
    if not isinstance(text, str):
        return None
    stripped = text.lstrip()
    for pattern in _AGENT_MESSAGE_PATTERNS:
        match = pattern.match(stripped)
        if match and match.group(1):
            return match.group(1).strip()
    return None


def is_system_source(source: str | None) -> bool:
    """解析出的来源是不是系统组件（而不是某个 Agent）。"""
    return bool(source) and source in _SYSTEM_MESSAGE_SOURCES


def agent_source_label(text: str) -> str:
    """Agent 分区的来源标签：``来自 Agent · X`` / ``来自 <组件>`` / ``来自 Agent``。"""
    source = agent_message_source(text)
    if not source:
        return "来自 Agent"
    return f"来自 {source}" if is_system_source(source) else f"来自 Agent · {source}"


def is_process_manager_message(text: str) -> bool:
    """这条 user_message 是不是 process_manager 的完成通知（后台命令回执）。"""
    return isinstance(text, str) and text.lstrip().startswith("[Notify from process_manager]")


def _raw_user_message_texts(turn: Any) -> list[str]:
    """原始（未过滤）用户消息文本：``user_messages`` 优先，回退单条 ``user_message``。"""
    messages = list(getattr(turn, "user_messages", None) or [])
    if messages:
        return messages
    single = getattr(turn, "user_message", None)
    return [single] if single else []


def get_display_user_messages(turn: Any) -> list[str]:
    """卡片实际要展示的用户消息列表（兼容只有 ``user_message`` 的旧数据）。

    过滤规则与 Web ``getDisplayUserMessages`` 一致：**本轮存在其它消息（真人输入或
    Agent 消息）时，process_manager 的完成通知不再展示**；若整轮只有它，则保留，
    避免卡片变成空白。
    """
    return [text for text, _from_agent in get_display_user_message_entries(turn)]


def get_display_user_message_entries(turn: Any) -> list[tuple[str, bool]]:
    """同 :func:`get_display_user_messages`，但保留每条的作者标记（``(文本, 是否 agent)``）。

    标记缺失 / 短于文本列表时按 ``False``（= 人类）兜底，保持旧数据可渲染。
    """
    flags = list(getattr(turn, "user_message_from_agent", None) or [])
    entries = [
        (text, bool(flags[index]) if index < len(flags) else False)
        for index, text in enumerate(_raw_user_message_texts(turn))
    ]
    relevant = [entry for entry in entries if not is_process_manager_message(entry[0])]
    return relevant or entries
