"""Textual ``Select`` 值归一化工具。

Textual 8.0（https://github.com/Textualize/textual/pull/6374）把
``Select.BLANK`` 重命名为 ``Select.NULL``，因为 ``Widget.BLANK`` 变成了一个
新的 Classvar（值 ``False``）。后果很隐蔽：

    >>> Select.BLANK  # Textual >= 8.0
    False             # ← 不再抛 AttributeError，而是继承了 Widget.BLANK
    >>> Select.NULL
    Select.NULL

也就是说 ``select.value is Select.BLANK`` 在 8.x 下**永远为 False**（旧代码会
静默失效，而不是报错）。同时 ``bool(Select.NULL) is True``，不能用真值判断。

所有需要区分「用户没选（NoSelection 哨兵）」与「选了空字符串（默认项）」的
地方都应走这里的函数，而不是直接比较 ``Select.BLANK`` / 依赖真值判断。
"""

from __future__ import annotations

from typing import Any

from textual.widgets import Select

__all__ = ["NULL", "is_null", "select_value_or_none"]

#: 当前 Textual 版本的 NoSelection 哨兵（8.x 起为 ``Select.NULL``）
NULL = Select.NULL


def is_null(value: Any) -> bool:
    """判断 ``value`` 是否是 ``Select`` 的 NoSelection 哨兵。"""
    return value is Select.NULL


def select_value_or_none(value: Any) -> Any:
    """把 Select 的当前值归一化为业务值。

    - NoSelection 哨兵（``Select.NULL``）→ ``None``
    - 空字符串 ``""``（"默认" 选项）→ ``None``
    - 其他值原样返回
    """
    if value is Select.NULL or value == "":
        return None
    return value
