"""明细模式「消息可见性」纯逻辑（对齐 Web ``messagesSlice.isMessageVisible``）。

侧边栏的 agent 勾选是**纯前端过滤**，服务端并不知道用户勾了谁。分页循环要按
「可见行」判断有没有进展，渲染层要按同一判据过滤 —— 两套判据一旦分叉，就会重新
出现「服务端有行、列表空白、加载更多点不动」的死角。所以判据只在这里定义一次。

消息形状用明细模式的扁平字典（见 ``stores/chat/messages.py``）：
``message_id`` / ``message_type`` / ``role`` / ``sender_id`` / ``receiver_id`` / ``agent_id``。
"""

from __future__ import annotations

from typing import Any

__all__ = ["filter_messages", "is_message_visible", "visibility_filter"]


def is_message_visible(
    message: dict[str, Any], visible: list[str], all_selected: bool
) -> bool:
    """单条消息在当前 agent 勾选下是否可见。

    Args:
        message: 扁平消息字典
        visible: 当前勾选的 agent id 列表
        all_selected: 是否「全部可见」（可见数 ≥ agent 总数），用于兜底没有归属的消息
    """
    role = str(message.get("role") or "")
    msg_type = str(message.get("message_type") or "")

    if role == "user" or (not role and msg_type == "user_message"):
        receiver_id = message.get("receiver_id")
        if receiver_id:
            return receiver_id in visible
        agent_id = message.get("agent_id")
        if agent_id:
            return agent_id in visible
        return all_selected

    if role == "system" or msg_type == "system_message":
        return True
    if msg_type in ("error", "agent_error"):
        return True

    sender_id = message.get("sender_id")
    agent_id = message.get("agent_id")
    return bool(
        (sender_id and sender_id in visible) or (agent_id and agent_id in visible)
    )


def visibility_filter(
    visible: list[str], all_agent_count: int
) -> Any:
    """返回 ``(message) -> bool`` 判据；``visible`` 为空表示「不过滤」。"""
    if not visible:
        return lambda message: True
    all_selected = all_agent_count > 0 and len(visible) >= all_agent_count
    return lambda message: is_message_visible(message, visible, all_selected)


def filter_messages(
    messages: list[dict[str, Any]], visible: list[str], all_agent_count: int
) -> list[dict[str, Any]]:
    """按 agent 勾选过滤消息列表（``visible`` 为空 → 原样返回）。"""
    if not visible:
        return list(messages)
    keep = visibility_filter(visible, all_agent_count)
    return [message for message in messages if keep(message)]
