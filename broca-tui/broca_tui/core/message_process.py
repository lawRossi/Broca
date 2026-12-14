"""明细模式「这条消息进不进列表」的判定（对齐 Web ``messagesSlice.processMessage``）。

Web 的明细列表只有一个入口把 socket 消息 / 历史行变成列表项，**实时与历史走同一套
判据**（``messagesSlice.ts`` 的 ``processMessage`` 既用于 ``handleMessage``，也用于
``loadMessages`` 里 ``response.messages.map(processMessage)``）。TUI 之前只在实时路径
做了过滤，历史行 ``_normalize_history_row`` 原样进列表，于是不渲染的行全变成了空卡片：

* ``step_start`` / ``step_end``：每个 step 一对，正文为空（一次会话几千条）；
* ``turn_start`` / ``turn_end``：轮次标记，正文同样为空；
* ``agent_response`` 里 ``content`` 为 ``""`` 且带 ``tool_calls`` 的行 —— 模型决定
  调工具的那一次回答没有正文，Web 直接丢弃（工具调用本身另有 ``tool_call`` 卡片）。

判据集中在这里，实时与历史两条路径共用一份，避免再次分叉。
"""

from __future__ import annotations

import json
from typing import Any

__all__ = [
    "CONNECTION_HINTS",
    "FILTERED_TYPES",
    "STEP_TYPES",
    "TURN_TYPES",
    "process_message",
]

#: 协议层消息，不进入消息列表（Web ``filteredTypes``，逐条照搬）。
FILTERED_TYPES = frozenset(
    {
        "command",
        "permission_request",
        "permission_response",
        "agent_query",
        "user_answer",
        "request_resolved",
        "subscribe",
        "unsubscribe",
        "connect",
        "disconnect",
        "ping",
        "pong",
        "task_start",
        "task_complete",
        "task_error",
    }
)

#: step 边界标记（Web 单独判断，语义是「永不渲染」）。
STEP_TYPES = frozenset({"step_start", "step_end"})
#: turn 边界标记。
TURN_TYPES = frozenset({"turn_start", "turn_end"})

#: 连接 / 订阅提示（服务端握手时会广播，不是会话内容）。
CONNECTION_HINTS = ("connected to", "subscribed to")


def _agent_response_is_empty(content: Any) -> bool:
    """``agent_response`` 的 ``content`` 是否是「没有正文也没有思考」的空载荷。

    对齐 Web：``content`` 不是字符串时不做判断（历史里的老数据可能没有该字段）；
    是字符串但解析不出 JSON 时同样**丢弃**（Web ``catch`` 分支返回 ``null``）；
    ``content`` 与 ``reasoning_content`` 都为空时丢弃。
    """
    if not isinstance(content, str):
        return False
    try:
        parsed = json.loads(content)
    except (json.JSONDecodeError, TypeError):
        return True
    if not isinstance(parsed, dict):
        return True
    return not parsed.get("content") and not parsed.get("reasoning_content")


def process_message(message: dict[str, Any]) -> dict[str, Any] | None:
    """返回可渲染的消息本体；``None`` 表示这条消息不该出现在明细列表里。

    入参是被渲染层消费的扁平字典（``message_type`` / ``data`` / ``reverted`` …），
    实时消息与 ``/messages`` 历史行归一化后形状一致，所以两条路径共用本函数。
    """
    msg_type = str(message.get("message_type") or "")
    if not msg_type:  # 没有类型的载荷无从判断，当脏数据丢掉
        return None
    if msg_type in STEP_TYPES or msg_type in TURN_TYPES:
        return None
    if msg_type in FILTERED_TYPES or message.get("reverted"):
        return None

    data = message.get("data") or {}
    # 别的 agent / 系统组件发的 user_message 不进明细（除非是编排任务回执）
    if msg_type == "user_message" and data.get("from_agent") and not data.get("task_id"):
        return None
    if msg_type == "agent_response" and _agent_response_is_empty(data.get("content")):
        return None

    content = data.get("content")
    if isinstance(content, str):
        lowered = content.lower()
        if any(hint in lowered for hint in CONNECTION_HINTS):
            return None
    return message
