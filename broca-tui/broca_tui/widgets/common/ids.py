"""Textual widget id 清洗 —— broca_tui 内的唯一实现。

Textual 的 id 只允许字母、数字、下划线与连字符，但 agent_id / filename / config 名
都可能带其它字符（点、斜杠、中文）。重构前这份逻辑在 3 处各写一遍
（`layout/agent_card`、`screens/crew_execution_render`、`screens/crew_config_render`）。
"""

import re

__all__ = ["sanitize_id"]

_INVALID_ID_CHARS = re.compile(r"[^a-zA-Z0-9_-]")


def sanitize_id(raw: str) -> str:
    """把任意字符串清洗成合法的 Textual widget id。

    Args:
        raw: 原始字符串（agent_id / 文件名等）。

    Returns:
        仅含 ``[a-zA-Z0-9_-]`` 的字符串；非法字符替换为 ``-``。
    """
    return _INVALID_ID_CHARS.sub("-", raw or "")
