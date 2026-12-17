"""ChatInput 的 TextArea 子类（从 widgets/chat_input.py 抽出）。

负责按键拦截（Enter 发送 / 方向键补全导航 / Esc 取消 / Ctrl+V 附件 / Ctrl+O 清空附件）
与**粘贴拦截** —— 与输入框布局无关。

粘贴为什么要拦：终端只能把文本交给应用，用户从 Finder / 文件管理器把文件拖进终端
时，Terminal / iTerm2 粘出来的是**路径文本**。原样插进输入框等于把「附件」变成
「一句话」；这里先把文本交给宿主判断（是纯路径 → 变附件），不是路径才按普通文本插入。
"""

from __future__ import annotations

from typing import Callable, Optional

from textual import events
from textual.events import Key
from textual.widgets import TextArea


class _ChatTextArea(TextArea):
    """TextArea subclass: Enter sends message, Shift+Enter inserts newline."""

    def __init__(
        self,
        on_send: Optional[Callable] = None,
        nav_autocomplete: Optional[Callable] = None,
        on_paste_text: Optional[Callable[[str], bool]] = None,
        on_clipboard: Optional[Callable[[], None]] = None,
        on_clear_attachments: Optional[Callable[[], None]] = None,
        **kwargs,
    ):
        """Initialize.

        Args:
            on_send: Enter 触发（发送）
            nav_autocomplete: 上下键触发（补全导航），返回是否消费了按键
            on_paste_text: 粘贴文本的宿主钩子；返回 ``True`` = 已消费（不再插入文本）
            on_clipboard: Ctrl+V 触发（宿主去问系统剪贴板要图片/文件）
            on_clear_attachments: Ctrl+O 触发（清空待发送附件）
        """
        super().__init__(**kwargs)
        self._on_send = on_send
        self._nav_autocomplete = nav_autocomplete
        self._paste_text = on_paste_text
        self._clipboard = on_clipboard
        self._clear_attachments = on_clear_attachments

    async def _on_key(self, event: Key) -> None:
        """Override TextArea._on_key to send on Enter instead of newline."""
        key = event.key
        if key in ("up", "down"):
            # 上下键优先导航补全列表
            if self._nav_autocomplete and self._nav_autocomplete(key):
                event.stop()
                event.prevent_default()
                return
            # 无补全列表时走默认行为
            await super()._on_key(event)
            return
        if key in ("ctrl+v", "super+v") and self._clipboard is not None:
            # 终端不会把图片交给应用（截图粘贴在 TUI 里"按了没反应"），
            # 所以 Ctrl+V 改成主动问系统剪贴板 —— 顺带补上 Textual 缺失的
            # "从系统剪贴板粘贴文本"（app.clipboard 只会被本应用写入）。
            #
            # macOS 上用户习惯按 ⌘V：**默认情况下它到不了应用**（Terminal /
            # iTerm2 把 ⌘V 当自己的「粘贴为文本」快捷键，剪贴板里是图片时
            # 终端没有文本可贴，于是什么都不发生）。这里额外认出 ``super+v``，
            # 只在终端把该键透传上来（kitty / ghostty 的 kitty 键盘协议等）时
            # 才生效 —— 属于多一个不影响正确性的兜底。
            event.stop()
            event.prevent_default()
            self._clipboard()
            return
        if key == "ctrl+o" and self._clear_attachments is not None:
            event.stop()
            event.prevent_default()
            self._clear_attachments()
            return
        if key == "enter":
            event.stop()
            event.prevent_default()
            if self._on_send:
                self._on_send()
            return
        if key == "shift+enter":
            event.stop()
            event.prevent_default()
            self.insert("\n")
            return
        await super()._on_key(event)

    async def _on_paste(self, event: events.Paste) -> None:
        """粘贴：整段都是真实文件路径 → 交给宿主变附件；否则按普通文本插入。

        ⚠️ 普通文本分支**必须**在 ``super()._on_paste()`` 之后 ``prevent_default()``：
        Textual 的消息分发（``MessagePump._get_dispatch_methods``）会沿 MRO 依次调用
        每个类自己定义的 ``_on_paste``。``TextArea._on_paste`` 本来就会被独立调用一次
        负责插入文本，这里手动 ``super()`` 再调一次就把内容插了两遍（「粘贴重复两遍」
        的根因）；而 ``TextArea._on_paste`` 又不像 ``_on_key`` 那样自己
        ``prevent_default()``，所以得由我们补上，掐断后续那次重复分发。
        """
        if (
            self._paste_text is not None
            and not self.read_only
            and not self.disabled
            and self._paste_text(event.text)
        ):
            event.stop()
            event.prevent_default()
            # 粘贴后焦点要留在输入框（用户接着可能要打字），与默认分支一致。
            self.focus()
            return
        await super()._on_paste(event)
        event.prevent_default()
