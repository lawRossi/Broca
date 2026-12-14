"""明细卡片的内联 diff 与文本折叠（对齐 Web ``messageModel.ts`` 的同名函数）。

拆成独立模块有两个原因：

* ``core/message_view.py`` 已经承载了「五类家族 / 发送者标签 / 正文提取 / 工具策略」
  一整套视图语义，再塞 LCS 会撞上 500 行门禁（``tests/test_architecture.py``）；
* diff 是**纯文本算法**，与消息家族无关，单独放一份更好测（``tests/test_message_view.py``）。

策略与 Web ``buildLineDiff`` 一致：先裁掉公共前后缀，中间用**有界** LCS
（400 行 / 40000 单元格上限），超限退化成「整块删 + 整块加」，避免终端里算到卡死。
"""

from __future__ import annotations

from typing import Any

__all__ = ["build_line_diff", "count_lines", "fold_text", "tool_diff"]

#: LCS 的规模上限（与 Web 的 400 行 / 40000 单元格一致）。
_MAX_MIDDLE_LINES = 400
_MAX_LCS_CELLS = 40_000


def count_lines(text: str) -> int:
    return len(text.split("\n")) if text else 0


def fold_text(text: str, limit: int, mode: str = "chars") -> tuple[str, bool]:
    """折叠文本：``chars`` 截断追加省略号；``lines`` 只判断是否超行数。

    返回 ``(展示文本, 是否超长)``。``lines`` 模式下正文原样返回，由渲染层截行。
    """
    if mode == "none" or limit <= 0 or len(text) <= limit:
        return text, False
    if mode == "lines":
        return text, count_lines(text) > limit
    return f"{text[:limit]}…", True


def build_line_diff(old_text: str, new_text: str) -> list[tuple[str, str]]:
    """行级 diff，每项 ``(type, content)``，type ∈ ``added`` / ``removed`` / ``unchanged``。"""
    before = (old_text or "").split("\n")
    after = (new_text or "").split("\n")
    prefix = 0
    while prefix < len(before) and prefix < len(after) and before[prefix] == after[prefix]:
        prefix += 1
    suffix = 0
    while (
        suffix < len(before) - prefix
        and suffix < len(after) - prefix
        and before[len(before) - 1 - suffix] == after[len(after) - 1 - suffix]
    ):
        suffix += 1

    old_middle = before[prefix : len(before) - suffix]
    new_middle = after[prefix : len(after) - suffix]
    head = [("unchanged", line) for line in before[:prefix]]
    tail = [("unchanged", line) for line in before[len(before) - suffix :]]

    if (
        len(old_middle) > _MAX_MIDDLE_LINES
        or len(new_middle) > _MAX_MIDDLE_LINES
        or len(old_middle) * len(new_middle) > _MAX_LCS_CELLS
    ):
        middle = [("removed", line) for line in old_middle] + [
            ("added", line) for line in new_middle
        ]
        return head + middle + tail

    rows = len(old_middle) + 1
    cols = len(new_middle) + 1
    table = [[0] * cols for _ in range(rows)]
    for i in range(len(old_middle) - 1, -1, -1):
        row = table[i]
        next_row = table[i + 1]
        for j in range(len(new_middle) - 1, -1, -1):
            row[j] = (
                next_row[j + 1] + 1
                if old_middle[i] == new_middle[j]
                else max(next_row[j], row[j + 1])
            )
    middle: list[tuple[str, str]] = []
    i = j = 0
    while i < len(old_middle) and j < len(new_middle):
        if old_middle[i] == new_middle[j]:
            middle.append(("unchanged", old_middle[i]))
            i += 1
            j += 1
        elif table[i + 1][j] >= table[i][j + 1]:
            middle.append(("removed", old_middle[i]))
            i += 1
        else:
            middle.append(("added", new_middle[j]))
            j += 1
    middle.extend(("removed", line) for line in old_middle[i:])
    middle.extend(("added", line) for line in new_middle[j:])
    return head + middle + tail


def tool_diff(message: dict[str, Any]) -> dict[str, Any] | None:
    """工具参数里的 old/new 文本 → 内联 diff（Web ``toolDiff``）。

    没有 ``old_text``/``new_text`` 类参数（非编辑类工具）时返回 ``None``。
    """
    from broca_tui.core.message_view import message_kind, parse_tool_args, tool_file_path

    if message_kind(message) != "tool":
        return None
    args = parse_tool_args(message)

    def pick(*keys: str) -> str:
        for key in keys:
            value = args.get(key)
            if isinstance(value, str):
                return value
        return ""

    old_text = pick("old_text", "oldText", "old_string", "oldString")
    new_text = pick("new_text", "newText", "new_string", "newString")
    if not old_text and not new_text:
        return None
    return {
        "path": tool_file_path(message),
        "old_text": old_text,
        "new_text": new_text,
        "lines": build_line_diff(old_text, new_text),
    }
