"""统计数值的口径 —— ``extensions/message-stats/src/frontend/statsModel.ts`` 的 Python 镜像。

抽成独立模块的两个理由与 TS 版一致：卡片 widget 不能 export 纯函数给单测；口径本身
（两套 key、缺省 0、可选 ``runner`` 键）是需要被单独钉住的业务规则 —— 它决定
「后端换了枚举序列化方式后卡片是不是静默归零」。

**两套 key 的由来**（见 ``statsModel.ts`` 与迁移前的 ``ChatInfoSidebar.num()``）：
``/api/session/{id}/stats`` 里 ``messages_by_type`` 的 key 既可能是枚举名
（``MessageType.USER_MESSAGE``）也可能是裸值（``USER_MESSAGE``）。两种写法都认、都缺才回 0。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping

__all__ = [
    "AGENT_RESPONSE_KEYS",
    "POLL_INTERVAL_SECONDS",
    "TOOL_CALL_KEYS",
    "USER_MESSAGE_KEYS",
    "StatsCounts",
    "parse_stats",
    "stat_count",
]

#: 四行统计各自的候选 key（顺序即优先级）。
USER_MESSAGE_KEYS: tuple[str, ...] = ("MessageType.USER_MESSAGE", "USER_MESSAGE")
AGENT_RESPONSE_KEYS: tuple[str, ...] = ("MessageType.AGENT_RESPONSE", "AGENT_RESPONSE")
TOOL_CALL_KEYS: tuple[str, ...] = ("MessageType.TOOL_CALL", "TOOL_CALL")

#: 卡片自带轮询的周期（对齐 ``statsModel.ts`` 的 ``POLL_INTERVAL_MS = 10_000``）。
#: 卡片不再随侧栏刷新按钮一起被调用，必须自己跟上会话进度。
POLL_INTERVAL_SECONDS: float = 10.0


def stat_count(mapping: Mapping[str, Any] | None, *keys: str) -> int:
    """按候选 key 取一个计数（都缺 → 0；非数字 → 0，不让显示逻辑抛异常）。"""
    if not mapping:
        return 0
    for key in keys:
        value = mapping.get(key)
        if value is None:
            continue
        try:
            return int(value)
        except (TypeError, ValueError):
            return 0
    return 0


@dataclass(frozen=True)
class StatsCounts:
    """卡片上的四个数字（顺序与 Web 卡片一致）。"""

    user_messages: int = 0
    assistant_messages: int = 0
    tool_calls: int = 0
    tool_errors: int = 0


def parse_stats(payload: Any) -> StatsCounts:
    """把 ``/session/{id}/stats`` 的响应体解析成四个计数。

    容忍三种现实形状：完整形状、缺 ``messages_by_type``（老后端/异常）、``None``。
    ``payload["runner"]`` **可能不存在**（后端只在 ``RunnerManager.get_status()`` 为真时
    才附加），因此这里不读它 —— runner 存活态由宿主作用域提供。
    """
    if not isinstance(payload, Mapping):
        return StatsCounts()
    by_type = payload.get("messages_by_type")
    mapping = by_type if isinstance(by_type, Mapping) else None
    return StatsCounts(
        user_messages=stat_count(mapping, *USER_MESSAGE_KEYS),
        assistant_messages=stat_count(mapping, *AGENT_RESPONSE_KEYS),
        tool_calls=stat_count(mapping, *TOOL_CALL_KEYS),
        tool_errors=stat_count({"tool_call_errors": payload.get("tool_call_errors")}, "tool_call_errors"),
    )
