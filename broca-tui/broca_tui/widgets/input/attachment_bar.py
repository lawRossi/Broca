"""输入框上方的「待发送附件」栏（Web 的 chip 行在终端里的等价物）。

只负责**展示**：把 :class:`broca_tui.core.attachments.Attachment` 列表渲染成
「图标 + 文件名 + 大小/类型 + 状态」的几行文本，没有附件时整栏隐藏（不占高度）。
上传、移除、发送前的门禁都在 :mod:`broca_tui.widgets.input.input_attachments`。

为什么用单个 ``Static`` 而不是「一个附件一个 widget」：附件最多几个，但这是一条
随每次上传状态变化重绘的区域；一条 ``Static`` 的 update 只有一次 reflow，而
逐项挂载/卸载要处理 Textual 的挂载时序（``clear()`` 后的节点在新节点之前），
在测试里也会变成不稳定的等待点。
"""

from __future__ import annotations

from typing import Any, List, Sequence

from textual.widgets import Static

from broca_tui.core.attachments import Attachment, describe_attachment

__all__ = ["AttachmentBar"]


class AttachmentBar(Static):
    """待发送附件栏（空列表时自动隐藏）。"""

    DEFAULT_CSS = """
    AttachmentBar {
        height: auto;
        padding: 0 1;
        color: $broca-gray-800;
        background: $broca-gray-50;
    }
    """

    def __init__(self, **kwargs: Any):
        kwargs.setdefault("id", "attachment-bar")
        kwargs.setdefault("markup", False)
        super().__init__("", **kwargs)
        self.display = False

    def set_attachments(self, attachments: Sequence[Attachment]) -> None:
        """按当前附件列表刷新文案（空列表 → 整栏隐藏）。"""
        text = self.build_text(attachments)
        if getattr(self, "content", None) != text:
            self.update(text)
        self.display = bool(text)

    @staticmethod
    def build_text(attachments: Sequence[Attachment]) -> str:
        """附件栏的纯文本（抽成静态方法，测试无需挂载 widget 即可断言）。"""
        items: List[Attachment] = list(attachments)
        if not items:
            return ""
        lines = [f"📎 附件 {len(items)} · ctrl+o 清空"]
        lines.extend(describe_attachment(item) for item in items)
        return "\n".join(lines)
