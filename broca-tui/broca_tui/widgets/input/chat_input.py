from __future__ import annotations

from typing import Any, Callable, Dict, List, Optional, Tuple

from textual import events
from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.reactive import reactive
from textual.widgets import Button, Label, ListView, TextArea

from broca_tui.api.session import SessionAPI
from broca_tui.widgets.input.attachment_bar import AttachmentBar
from broca_tui.widgets.input.completion import ChatInputCompletionMixin
from broca_tui.widgets.input.input_attachments import ChatInputAttachmentsMixin
from broca_tui.widgets.input.text_area import _ChatTextArea

# Fallback commands (used when API call fails)
FALLBACK_COMMANDS: List[Tuple[str, str]] = [
    ("/help", "显示命令帮助"),
    ("/abort", "中止当前执行"),
    ("/undo", "撤销上一步操作"),
    ("/redo", "重做上一步撤销"),
    ("/plan", "生成实施计划文档"),
    ("/init", "初始化项目并生成概要"),
    ("/clear_context", "清除当前 Agent 的上下文"),
    ("/clear_all_context", "清除所有 Agent 的上下文"),
    ("/clear_history", "清除所有 Agent 的消息历史"),
    ("/execute-plan", "按阶段执行计划文档"),
    ("/review-code", "系统化代码评审"),
    ("/debug", "系统化 Debug 修复 Bug"),
]


def _format_command_tuple(cmd: Dict[str, str]) -> Tuple[str, str]:
    """Convert API command dict to (name, short_description) tuple.

    Args:
        cmd: Command dict from API

    Returns:
        Tuple of (name, short_description)
    """
    name = cmd.get("name", "/unknown")
    if not name.startswith("/"):
        name = f"/{name}"
    short_desc = cmd.get("short_description", "") or cmd.get("description", "")
    return (name, short_desc)


class ChatInput(
    ChatInputCompletionMixin,
    ChatInputAttachmentsMixin,
    Vertical,
):
    """Input widget with autocomplete support."""

    DEFAULT_CSS = """
    ChatInput {
        width: 1fr;
        height: auto;
        layout: vertical;
        overflow: hidden hidden;
    }
    AttachmentBar {
        /* 附件栏最多两行高（多出来的靠 ctrl+o 清空，不在输入框里做成可滚动区）。 */
        max-height: 6;
    }
    TextArea#chat-input-field {
        height: auto;
        max-height: 8;
        min-height: 1;
        border: none;
        background: transparent;
        padding: 0 1;
        margin: 0;
        color: $broca-primary-800;
    }
    """

    disabled = reactive(False)

    target_agent = reactive("")

    def __init__(
        self,
        placeholder: str = "输入/执行命令，@指定agent，#引用文件，!上传附件",
        **kwargs,
    ):
        """Initialize chat input.

        Args:
            placeholder: Input placeholder text
        """
        super().__init__(**kwargs)
        self._placeholder = placeholder
        self._agents: List[Dict[str, Any]] = []
        self._main_agent_id: str = ""
        self._commands: List[Tuple[str, str]] = list(FALLBACK_COMMANDS)
        self._autocomplete_type: Optional[str] = None  # "command" / "mention" / "path"
        self._filtered_items: List[Any] = []
        self._selected_index: int = 0
        self._workspace: str = ""  # # 路径补全根目录（会话 workspace，空串 → 后端回退 cwd）
        self._path_completions: List[Dict[str, Any]] = []
        self._path_request_seq: int = 0  # 异步补全请求序号（竞态保护）
        self._on_send: Optional[Callable] = None
        self._on_abort: Optional[Callable] = None
        self._suppress_next_change: bool = False  # 补全后抑制一次 Input.Changed
        self._init_attachments()
        #: ``AudioInput`` component token 的实现（None = 没有插件提供 = 不渲染麦克风）
        self._audio_input: Any = None
        #: token 变化订阅句柄（扩展晚激活 / 运行期启停都要让麦克风跟着变）
        self._audio_subscription: Any = None

    def compose(self) -> ComposeResult:
        """Create the input layout."""
        with Vertical(classes="chat-input-container"):
            # Autocomplete dropdown (shown above input)
            yield ListView(id="autocomplete-list", classes="autocomplete")

            # Send target indicator
            yield Label("", id="target-indicator", classes="target-indicator")

            # 待发送附件（粘贴 / ! 选择上传后出现在这里；空列表时整栏隐藏）
            yield AttachmentBar()

            # Input row
            with Horizontal(classes="input-row"):
                yield _ChatTextArea(
                    on_send=self._send_message,
                    nav_autocomplete=self._navigate_autocomplete,
                    on_paste_text=self.handle_paste_text,
                    on_clipboard=self.probe_clipboard,
                    on_clear_attachments=self.clear_attachments,
                    id="chat-input-field",
                    classes="chat-input-field",
                    soft_wrap=True,
                )
                yield Button(
                    "发送", id="btn-send", variant="primary", classes="send-button"
                )

    def set_agents(self, agents: List[Dict[str, Any]], main_agent_id: str = ""):
        """Set available agents for @mention, and optionally set the main agent ID.

        Args:
            agents: List of agent dicts
            main_agent_id: ID of the main agent (used as default target when no @mention)
        """
        self._agents = agents
        if main_agent_id:
            self._main_agent_id = main_agent_id

    def set_workspace(self, workspace: str):
        """Set workspace as the # path completion root.

        Args:
            workspace: Session workspace path (may be empty → backend falls back to cwd)
        """
        self._workspace = workspace or ""

    def set_on_send(self, callback: Callable):
        """Set callback for message send.

        Args:
            callback: Called with ``(text, target_agent_id, files)`` —— ``files`` 是
                已上传附件的元数据列表（``data.files``，与 Web 同形状；无附件时为空
                列表）。回调请声明成 ``def cb(text, target, files=None)``，否则
                只传两个参数的老写法会在这里 TypeError。
        """
        self._on_send = callback

    def set_on_abort(self, callback: Callable):
        """Set callback for abort.

        Args:
            callback: Called with ()
        """
        self._on_abort = callback

    def watch_disabled(self, is_disabled: bool):
        """Update input state when disabled changes.

        Args:
            is_disabled: Whether input is disabled
        """
        input_field = self.query_one("#chat-input-field", _ChatTextArea)
        input_field.disabled = is_disabled
        send_btn = self.query_one("#btn-send", Button)
        send_btn.disabled = is_disabled
        if is_disabled:
            input_field.placeholder = "Runner 未运行，无法发送消息..."
        else:
            input_field.placeholder = self._placeholder

    async def load_commands(self):
        """Load commands from API with fallback to hardcoded list.

        Called on mount to populate command autocomplete.
        Web: uses commandStore.fetchCommands() with get_commands API.
        """
        try:
            api = SessionAPI()
            api_commands = await api.get_commands()
            await api.close()
            if api_commands:
                self._commands = [_format_command_tuple(cmd) for cmd in api_commands]
        except Exception:
            self._commands = list(FALLBACK_COMMANDS)

    def watch_target_agent(self, agent_name: str):
        """Update target indicator.

        Args:
            agent_name: Target agent name
        """
        indicator = self.query_one("#target-indicator", Label)
        if agent_name:
            indicator.update(f"发送给: {agent_name}")
            indicator.styles.display = "block"
        else:
            indicator.update("")
            indicator.styles.display = "none"

    def _get_input_value(self) -> str:
        """Get current input value."""
        return self.query_one("#chat-input-field", _ChatTextArea).text

    def _set_input_value(self, value: str):
        """Set input value."""
        self.query_one("#chat-input-field", _ChatTextArea).text = value

    def _focus_input(self):
        """Focus the input field."""
        self.query_one("#chat-input-field", _ChatTextArea).focus()

    def _move_cursor_to_end(self):
        """Move cursor to end of text."""
        try:
            input_field = self.query_one("#chat-input-field", _ChatTextArea)
            input_field.action_cursor_line_end()
        except Exception:
            pass

    def _send_message(self):
        """Send the current message.

        语音输入正在录音（或有未落地的残句）时，先收尾再发 —— 与 Web ``ChatInput``
        「发送前先 commitAndStop」的时序契约一致（G4 / F4）；收尾是异步的，所以这里把
        真正的发送交给 worker，避免在按键回调里阻塞。
        """
        if self._autocomplete_type and self._filtered_items:
            self._select_autocomplete()
            return

        if self.disabled:
            return

        audio = self._audio_input
        if audio is not None and (
            getattr(audio, "is_recording", False) or getattr(audio, "partial_text", "")
        ):
            self.run_worker(self._send_after_voice())
            return

        self._do_send()

    async def _send_after_voice(self):
        """先收尾识别（残句落进草稿），再发送。"""
        audio = self._audio_input
        if audio is not None:
            try:
                chunk = await audio.commit_and_stop()
            except Exception:
                chunk = ""
            if chunk:
                self._append_text(str(chunk))
        self._do_send()

    def _do_send(self):
        """真正的发送动作（解析 @mention，交出发送文本 + 附件，并清空输入框）。

        与 Web ``ChatInput.submit`` 同一套门禁顺序：**先看附件能不能发**（上传中 /
        有失败项一律拒发），再看文本 —— 因为「只有附件、没有文字」是合法的一条消息
        （Web 明确支持，Web 端用例 ``sends attachment-only messages``）。
        """

        blocked = self.attachment_block_reason()
        if blocked:
            self.app.notify(blocked, severity="warning")
            return

        value = self._get_input_value().strip()
        files = self.attachment_files()
        if not value and not files:
            return

        # Clear input + 附件（附件已经随这条消息发出去了）
        self._set_input_value("")
        self.clear_attachments()

        # Parse @mention to find target agent
        target_agent_id = None
        clean_text = value
        if "@" in value:
            import re

            mention_match = re.search(r"@(\S+)", value)
            if mention_match:
                mention = mention_match.group(1)
                # Remove the @mention from text
                clean_text = re.sub(r"@\S+\s*", "", value, count=1).strip()
                # Find agent by name or ID
                for agent in self._agents:
                    agent_name = agent.get("name", "")
                    agent_id = agent.get("agent_id", "")
                    if mention == agent_name or mention == agent_id:
                        target_agent_id = agent_id
                        break

        # Default to main agent when no @mention
        if target_agent_id is None and self._main_agent_id:
            target_agent_id = self._main_agent_id

        if self._on_send:
            self._on_send(clean_text, target_agent_id, files)

    def on_text_area_changed(self, event: TextArea.Changed) -> None:
        """Handle input text changes.

        Args:
            event: TextArea changed event
        """
        if event.text_area.id == "chat-input-field":
            self._handle_input_change(event.text_area.text)

    def on_button_pressed(self, event: Button.Pressed) -> None:
        """Handle send button press.

        Args:
            event: Button pressed event
        """
        if event.button.id == "btn-send":
            self._send_message()

    def on_click(self, event: events.Click) -> None:
        """点击输入区空白处时，把焦点交给文本域。

        输入行（``Horizontal``）的高度由发送按钮撑到 3 行，而空输入时文本域只有 1
        行高，于是文本域下方（以及上边框）那几行虽然看着是「输入框」，却落在不可聚焦
        的容器上。Textual 的 focus-on-click 只在点到**可聚焦控件**时才 ``set_focus``
        （点空白甚至不会把焦点清成 ``None``，而是保持原样），所以点这些空白 →
        焦点不动、光标不出来，用户看到的就是「点了没反应」。

        这里兜底：点击落在 ChatInput 内、且沿途没有可聚焦控件（文本域本身 / 发送 / 麦克风
        按钮 / 补全列表都会各自拿到焦点），就把焦点交给文本域。
        """
        if self.disabled:
            return
        widget = event.widget
        if widget is None:
            return
        # 点在文本域或任一可聚焦控件上时，Screen 的 focus-on-click 已经处理，别抢。
        for node in widget.ancestors_with_self:
            if node is self:
                break
            if node.focusable:
                return
        # 点的是输入区里不可聚焦的容器（空白 / 上边框）→ 兜底聚焦文本域。
        self._focus_input()

    def on_mount(self) -> None:
        """Focus input on mount, mount the mic (if a plugin provides one), load commands."""
        self._hide_autocomplete()
        self._mount_audio_input()
        self._focus_input()
        self.run_worker(self.load_commands())

    def on_unmount(self) -> None:
        """离开页面：退订 token 变化（麦克风自己会在 ``on_unmount`` 里释放设备）。"""
        subscription, self._audio_subscription = self._audio_subscription, None
        if subscription is not None:
            try:
                subscription.dispose()
            except Exception:  # pragma: no cover - 已撤销
                pass
        self._audio_input = None

    # -- 插件提供的语音输入（component token：AudioInput） ------------------

    def _mount_audio_input(self) -> None:
        """订阅 ``AudioInput`` token：有实现就渲染麦克风，撤销就拆掉。

        走 ``app.extensions.components`` 这个**方法名契约**（鸭子类型），因此本文件不需要
        import ``plugins`` —— 依赖方向仍是 ``widgets → stores → api → core``。

        必须**订阅**而不是只读一次：扩展激活是启动期的异步 worker（先 ``GET /api/extensions``
        再 activate），完全可能晚于输入框挂载；运行期在设置屏启停扩展同理（G3）。
        """
        registry = getattr(getattr(self, "app", None), "extensions", None)
        components = getattr(registry, "components", None)
        subscribe = getattr(components, "subscribe", None)
        if callable(subscribe):
            try:
                self._audio_subscription = subscribe("AudioInput", self._sync_audio_input)
            except Exception:  # pragma: no cover - 宿主实现异常不影响输入框
                self._audio_subscription = None
            return
        # 宿主没有订阅通道（老实现/测试桩）：退化成「挂载时取一次」
        getter = getattr(components, "get", None)
        if callable(getter):
            self._sync_audio_input(getter("AudioInput"))

    def _sync_audio_input(self, implementation: Any) -> None:
        """token 实现变化 → 挂上或拆掉麦克风（幂等）。"""
        if not callable(implementation):
            self._remove_audio_input()
            return
        if self._audio_input is not None:
            return  # 已经有了一份，不重复挂（G3：再启用只出现一份）
        try:
            widget = implementation()
            self.query_one(".input-row").mount(widget, before=self.query_one("#btn-send"))
        except Exception:  # pragma: no cover - 容器尚未 compose
            return
        self._audio_input = widget

    def _remove_audio_input(self) -> None:
        """拆掉麦克风（扩展被停用）。"""
        widget, self._audio_input = self._audio_input, None
        if widget is None:
            return
        try:
            widget.remove()
        except Exception:  # pragma: no cover - 已随父容器销毁
            pass

    def on_mic_text(self, event: Any) -> None:
        """插件识别出的一段文本 → **追加**到草稿末尾（原有草稿保留，G4 / F4）。"""
        chunk = getattr(event, "chunk", "")
        if not chunk:
            return
        event.stop()
        self._append_text(str(chunk))

    def _append_text(self, chunk: str) -> None:
        """把文本拼到输入框末尾并把光标挪到最后（不覆盖用户已输入的内容）。"""
        current = self._get_input_value()
        self._suppress_next_change = True
        self._set_input_value(f"{current}{chunk}")
        self._move_cursor_to_end()
