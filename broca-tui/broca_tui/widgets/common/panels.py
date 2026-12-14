"""侧栏/卡片里反复出现的「标签 + 值」小结构原语。

重构前这类两列行在 info 侧栏里手写了 5 次、统计卡片 4 次、Agent 卡片 2×2 网格 4 次，
每处的 classes 还得保持一致，任何一次样式调整都要改 N 个地方。

三个原语的分工：

- :func:`info_row`   —— 横向「标签: 值」行（Session Info / Runner Status 用）
- :func:`info_block` —— 纵向「标签在上、值在下」块（Session ID / Workspace 用）
- :func:`stat_block` —— 2×2 统计网格里的一格（标签在上、数字在下）

它们只返回 Textual 容器（未挂载），由调用方 ``yield``，因此既能在 ``compose`` 里用，
也能在动态追加时用。
"""

from __future__ import annotations

from textual.containers import Horizontal, Vertical
from textual.widget import Widget
from textual.widgets import Label, Static

__all__ = ["info_block", "info_row", "stat_block"]


def info_row(
    label: str,
    value: str = "-",
    value_id: str | None = None,
    row_class: str = "info-row",
    row_id: str | None = None,
    tooltip: str | None = None,
) -> Horizontal:
    """一行「标签: 值」。

    Args:
        label: 左侧标签文本。
        value: 初始值文本。
        value_id: 值 Label 的 widget id（便于后续 ``query_one`` 更新）。
        row_class: 容器的 class（默认 ``info-row``）。
        row_id: 容器的 widget id（可点击的行靠它被 ``on_click`` 认出）。
        tooltip: 悬停提示（可点击的行用它说明「点进去看什么」）。
    """
    row = Horizontal(
        Label(label, classes="info-label"),
        Label(value, classes="info-value", id=value_id),
        classes=row_class,
    )
    if row_id:
        row.id = row_id
    if tooltip:
        row.tooltip = tooltip
    return row


def info_block(
    label: str,
    value: str = "未设置",
    value_id: str | None = None,
    action: Widget | None = None,
) -> Vertical:
    """纵向块「标签在上、值在下」（长值不折行挤压布局）。

    Args:
        label: 上行的标签文本。
        value: 下行值的初始文本。
        value_id: 值 Label 的 widget id（便于后续 ``query_one`` 更新）。
        action: 可选的动作控件（如「复制」图标按钮），贴在标签行右端。
            标签行是 ``.info-block-head`` 容器：标签吃剩余宽度（``1fr`` + 不折行），
            动作按钮因此被顶到行尾；侧栏窄到放不下时先压缩标签的显示宽度，
            也不会把按钮挤出容器（挤出去会被 Textual 直接裁掉）。
    """
    head: list[Widget] = [Label(label, classes="info-label")]
    if action is not None:
        head.append(action)
    return Vertical(
        Horizontal(*head, classes="info-block-head"),
        Label(value, classes="info-value", id=value_id),
        classes="info-block",
    )


def stat_block(label: str, value: str = "0", value_id: str | None = None) -> Vertical:
    """2×2 统计网格里的一格（标签在上、数字在下）。"""
    return Vertical(
        Static(label, classes="stat-label"),
        Static(value, classes="stat-value", id=value_id),
        classes="stat-block",
    )
