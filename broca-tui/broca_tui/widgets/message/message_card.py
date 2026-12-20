"""明细模式的消息卡片（**逐条消息渲染**），对齐 Web ``MessageItem.vue``。

与 ``turn_card.TurnCard`` 的分工：

* :class:`TurnCard` —— 简洁模式，一轮一张卡，只给结论（用户消息 / 执行摘要 / 最终回复）；
* :class:`MessageCard` —— 明细模式，**一条消息一张卡**，把简洁模式折叠掉的东西摊开：
  工具参数 / 返回值 / 内联 diff、思考过程、注入消息、错误原文与恢复建议。

两者是**并列的两种视图**，不是同一视图的详略档位：切换时数据源也从 ``/turns``
换成 ``/messages``（见 ``stores/chat/messages.py``）。

渲染口径与 Web 明细模式逐条对齐（纯逻辑在 ``core/message_view.py``，分区在
``message_card_sections.py``）：

* 头部 = 图标（工具带 🔧⏳/✅/❌ 状态）+ 发送者标签 + 时间；``system`` 家族不显示头部；
* 思考默认收起，点「思考」展开；
* 工具卡片：``edit_file``/``write_file``/``todo_management``/``ask_user`` 走专用正文
  （对齐 Web 的 ``tool-*`` 槽：diff 铺开、文件正文、待办清单、问答复述），其余按
  ``DEFAULT_TOOL_DISPLAY`` 拆「参数 / 结果 / diff」三段；超长专用正文折叠成前 N 行；
* 用户消息纯文本渲染，超过 300 字符折叠 + 「展开」；附件渲染成 chips；
* 错误消息带严重度标签（严重 / 警告）+ ``💡`` 恢复建议；
* 其余家族（agent / system / command_result）走 Markdown。

本模块只做「渲染」，不发请求、不改状态；「一条消息要显示什么」的纯判定
（家族 / 标题 / 正文 / 撤销层级 / diff 着色）在 ``message_card_model.py``，
可以脱离 Textual 单测（``tests/test_message_view.py``）。

**性能红线**：明细模式一次重绘会顺带核对 N 张卡，但只有真正变化的那一两条允许
真的重绘（见 ``update_message`` 的变更检测）。任何让「未变的卡也重绘」的改动都会把
一帧从 O(1) 变成 O(N²)（Textual 的 class 变更要重算本节点整棵子树的样式），
流式输出会立刻卡住、页面底部停在空白上。
"""

from __future__ import annotations

from typing import Any

from rich.markdown import Markdown
from rich.text import Text
from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.widgets import Button, Label, Static

from broca_tui.core.message_view import message_kind
from broca_tui.widgets.common.events import UndoRequested
from broca_tui.widgets.common.selectable_static import SelectableStatic
from broca_tui.widgets.message.message_card_css import MESSAGE_CARD_CSS
from broca_tui.widgets.message.message_card_model import (
    CAN_UNDO_MESSAGE_TYPES,
    VARIANT_CLASSES,
    custom_tool_text,
    diff_text,
    message_card_body,
    message_card_reasoning,
    message_card_title,
    message_card_variant,
    message_undo_confirm_text,
    message_undo_level,
)
from broca_tui.widgets.message.message_card_sections import (
    body_section,
    card_icon,
    card_title,
    diff_toggle_label,
    error_section,
    params_toggle_label,
    reasoning_section,
    reasoning_toggle_label,
    result_toggle_label,
    time_text,
    tool_section,
    user_section,
)

__all__ = [
    "CAN_UNDO_MESSAGE_TYPES",
    "MessageCard",
    "message_card_body",
    "message_card_reasoning",
    "message_card_title",
    "message_card_variant",
    "message_undo_confirm_text",
    "message_undo_level",
]


class MessageCard(Vertical):
    """一条消息的明细卡片（分区显隐见模块 docstring）。"""

    DEFAULT_CSS = MESSAGE_CARD_CSS

    def __init__(
        self,
        message: dict[str, Any] | None = None,
        agent_name_map: dict[str, str] | None = None,
        undo_enabled: bool = False,
        undo_blocked: bool = False,
        current_agent_id: str = "",
        **kwargs,
    ):
        super().__init__(**kwargs)
        self._message: dict[str, Any] = dict(message or {})
        self._agent_name_map: dict[str, str] = dict(agent_name_map or {})
        # 是否允许撤销（四个前置条件的**合取**结果，由 MessageList 统一算，见
        # `message_list.set_undo_enabled`）。不可用时入口不出现，而不是灰掉。
        self._undo_enabled = undo_enabled
        # 所属轮次运行中时也不显示撤销（对齐 TurnCard 只在终态暴露撤销）。
        self._undo_blocked = bool(undo_blocked)
        # 「当前 agent」：决定用户消息是否渲染成 `You → @agent`（Web `currentAgentId`）
        self._current_agent_id = current_agent_id
        # 上一次渲染用的**源消息对象**（不是副本）：明细列表每次 store 变更都会把
        # 整份消息数组重新推下来，但只有真正变化的那一两条换了对象。用身份比较做
        # 变更检测，未变的卡片整卡跳过重绘（见 `update_message`）。
        self._source_message: dict[str, Any] | None = (
            message if isinstance(message, dict) else None
        )
        # 当前生效的变体 class。换 class 会触发 Textual 对整棵子树重算样式表，因此
        # 只在变体真的变了时才动，并且**挂载前**就写进去（`update=False` 只记录 class、
        # 不触发样式重算）—— 否则 N 张卡一帧是 O(N²)，流式输出会直接卡住。
        initial_variant = message_kind(self._message)
        self._variant = (
            initial_variant if initial_variant in VARIANT_CLASSES else "other"
        )
        self.add_class(f"message-{self._variant}", update=False)
        # 分区展开状态（同一卡片就地更新时保留，流式增量不会把用户展开的内容收回去）
        self._open = {
            "reasoning": False,
            "params": False,
            "result": False,
            "diff": False,
            "diff_all": False,
            "custom_all": False,
            "user": False,
        }
        self._tool_signature = ""

    def compose(self) -> ComposeResult:
        with Horizontal(classes="message-card-header", id="message-card-header"):
            yield Label("", classes="message-card-icon", id="message-card-icon")
            yield Label("", classes="message-card-title", id="message-card-title")
            yield Label("", classes="message-card-spacer")
            # 撤销入口放在标题行右侧（时间戳左边），不额外占一行
            yield Button("↩ 撤销", id="btn-message-undo", classes="message-undo-button")
            yield Label("", classes="message-card-meta", id="message-card-meta")

        with Vertical(classes="message-card-section", id="message-reasoning-section"):
            yield Button(
                reasoning_toggle_label(False),
                id="btn-message-reasoning",
                classes="section-toggle",
            )
            yield Static("", classes="message-card-section-static", id="reasoning-text")

        with Vertical(classes="message-card-section", id="message-tool-section"):
            yield Label("", classes="message-card-tool-head", id="message-tool-head")
            # 专用正文（Web `tool-edit_file` / `tool-write_file` / `tool-todo_management`
            # 三个槽）：有内容时它就顶掉下面的参数 / 结果 / diff 三段。
            yield Static("", classes="message-card-section-static", id="tool-custom")
            # 超长专用正文（Web 侧是 `max-height: 24rem` 滚动框）的折叠开关
            yield Button("显示全部", id="btn-tool-custom-all", classes="section-toggle")
            with Vertical(classes="message-card-section", id="message-params-section"):
                yield Button(
                    params_toggle_label(False),
                    id="btn-message-params",
                    classes="section-toggle",
                )
                yield Static("", classes="message-card-section-static", id="tool-args")
            with Vertical(classes="message-card-section", id="message-result-section"):
                yield Button(
                    result_toggle_label(False),
                    id="btn-message-result",
                    classes="section-toggle",
                )
                yield Static("", classes="message-card-section-static", id="tool-result")
            with Vertical(classes="message-card-section", id="message-diff-section"):
                yield Button(
                    diff_toggle_label(False),
                    id="btn-message-diff",
                    classes="section-toggle",
                )
                yield Static("", classes="message-card-section-static", id="tool-diff")
                yield Button(
                    "显示全部",
                    id="btn-message-diff-all",
                    classes="section-toggle",
                )

        with Vertical(classes="message-card-section", id="message-user-section"):
            yield Static("", classes="message-card-body", id="user-text")
            yield Button("展开 ▼", id="btn-message-expand", classes="section-toggle")
            yield Static("", classes="message-card-files", id="user-files")

        with Vertical(classes="message-card-section", id="message-error-section"):
            yield Label("", classes="message-card-error-text", id="error-severity")
            yield Static("", classes="message-card-error-text", id="error-text")
            yield Label("", classes="message-card-recovery-hint", id="recovery-hint")

        # SelectableStatic：明细模式正文（Markdown）也要能选中复制，理由见该模块 docstring
        yield SelectableStatic("", classes="message-card-body", id="message-card-body")

    def on_mount(self) -> None:
        # 首帧直接画分区，不走 `update_message`：那条路会做变更检测，把
        # ``_source_message`` 记成构造时的**副本**，于是列表紧接着推下来的同一份
        # 源字典被判成「变了」，刚挂上来的卡立刻整卡重画一遍（流式高峰期一帧里
        # 全是刚 mount 的卡，白白多画一倍）。
        self._render_sections()

    # -- 外部接口 ---------------------------------------------------------

    @property
    def message(self) -> dict[str, Any]:
        return self._message

    @property
    def open_sections(self) -> dict[str, bool]:
        """分区展开状态（只读快照，测试与宿主用）。"""
        return dict(self._open)

    def set_undo_enabled(self, enabled: bool) -> None:
        """外部条件（连接 / runner / 编排）变化时刷新入口显隐。"""
        self._undo_enabled = bool(enabled)
        self._sync_undo_button()

    def set_undo_blocked(self, blocked: bool) -> None:
        """所属轮次「运行中」变化时刷新入口显隐（运行中不显示撤销）。"""
        blocked = bool(blocked)
        if blocked == self._undo_blocked:
            return
        self._undo_blocked = blocked
        self._sync_undo_button()

    def set_current_agent(self, agent_id: str) -> None:
        """当前 agent 变化时重算用户消息的 ``You → @agent`` 标签。"""
        if agent_id == self._current_agent_id:
            return
        self._current_agent_id = agent_id or ""
        self.update_message(self._message, None)

    def update_message(
        self, message: dict[str, Any], agent_name_map: dict[str, str] | None = None
    ) -> None:
        """就地更新卡片（切模式 / 流式增量都复用同一个 DOM 节点）。

        **变更检测**：``message`` 就是列表推下来的那份源字典时，用身份比较判断
        「这条消息一个字都没变」，未变直接返回。这条早退是明细模式实时渲染的生死线：
        一次 store 变更里真正变的通常只有流式那一条，其余 N-1 张卡若也走一遍
        ``set_class`` + 各分区 ``update()``，一帧就是 O(N²)（class 变更会触发整棵树
        的样式重算），消息一快就画不完，页面底部留白。
        """
        if (
            message is self._source_message
            and (agent_name_map is None or agent_name_map == self._agent_name_map)
        ):
            return
        self._source_message = message
        self._message = dict(message or {})
        if agent_name_map is not None:
            self._agent_name_map = dict(agent_name_map)
        self._sync_variant()
        self._render_sections()

    def _sync_variant(self) -> None:
        """变体 class 跟着家族走（只在真的变了时才动，见 ``__init__`` 的注释）。"""
        kind = message_kind(self._message)
        variant = kind if kind in VARIANT_CLASSES else "other"
        if variant == self._variant:
            return
        if self._variant:
            self.set_class(False, f"message-{self._variant}")
        self._variant = variant
        self.set_class(True, f"message-{variant}")

    def _render_sections(self) -> None:
        """把所有分区按 ``self._message`` 重画一遍（不参与变更检测，调用方决定）。"""
        kind = message_kind(self._message)
        try:
            self._update_header(kind)
            self._update_reasoning(kind)
            self._update_tool(kind)
            self._update_user(kind)
            self._update_error(kind)
            self._update_body(kind)
        except Exception:
            # 未挂载完成（或已在卸载）时静默跳过：下一次 update 会补上
            return

    # -- 内部渲染 ---------------------------------------------------------

    def _widget(self, selector: str, expected: type):
        try:
            return self.query_one(selector, expected)
        except Exception:
            return None

    def _update_header(self, kind: str) -> None:
        header = self._widget("#message-card-header", Horizontal)
        if header is not None:
            # Web: `v-if="kind !== 'system'"` —— 系统通告不占头部
            header.display = kind != "system"
        icon = self._widget("#message-card-icon", Label)
        if icon is not None:
            icon.update(card_icon(self._message))
        title = self._widget("#message-card-title", Label)
        if title is not None:
            title.update(card_title(self._message, self._agent_name_map, self._current_agent_id))
        meta = self._widget("#message-card-meta", Label)
        if meta is not None:
            meta.update(time_text(self._message))
        self._sync_undo_button()

    def _sync_undo_button(self) -> None:
        button = self._widget("#btn-message-undo", Button)
        if button is None:
            return
        # 不可用时**不出现**（Web 的 v-if），不是 disabled
        level = message_undo_level(self._message)
        button.display = self._undo_enabled and not self._undo_blocked and level is not None

    def _set_section(self, section_id: str, visible: bool) -> None:
        block = self._widget(f"#{section_id}", Vertical)
        if block is not None:
            block.display = visible

    def _toggle_label(self, selector: str, label: str) -> None:
        button = self._widget(selector, Button)
        if button is not None:
            button.label = label

    def _update_reasoning(self, kind: str) -> None:
        reasoning = reasoning_section(self._message)
        self._set_section("message-reasoning-section", bool(reasoning))
        if not reasoning:
            return
        self._toggle_label("#btn-message-reasoning", reasoning_toggle_label(self._open["reasoning"]))
        text = self._widget("#reasoning-text", Static)
        if text is not None:
            text.display = self._open["reasoning"]
            if self._open["reasoning"]:
                text.update(Text(reasoning, style="italic grey62"))

    def _update_tool(self, kind: str) -> None:
        is_tool = kind == "tool"
        self._set_section("message-tool-section", is_tool)
        if not is_tool:
            return
        section = tool_section(self._message)
        head = self._widget("#message-tool-head", Label)
        if head is not None:
            head.update(section["head"])

        # 专用正文（diff / 文件正文 / 待办清单 / 问答复述）：Web 的 tool-* 槽一旦有内容就顶掉
        # 通用三段，这里保持同一条口径 —— 显隐由 `tool_section` 里的 custom/params/
        # result/diff 统一决定，下面只是把文本刷进去。
        custom = section["custom"]
        custom_text = self._widget("#tool-custom", Static)
        if custom_text is not None:
            custom_text.display = custom["visible"]
            if custom["visible"]:
                expanded = self._open["custom_all"]
                limit = None if expanded or not custom["collapsible"] else custom["preview_lines"]
                custom_text.update(custom_tool_text(custom, limit))
        # 超长专用正文（Web 侧是 max-height 滚动框）的折叠开关，未超长时不出现
        all_custom = self._widget("#btn-tool-custom-all", Button)
        if all_custom is not None:
            all_custom.display = bool(custom["visible"] and custom["collapsible"])
            all_custom.label = (
                "收起 ▲" if self._open["custom_all"] else f"显示全部 {custom['total_lines']} 行"
            )

        # 换了一条工具调用就把展开状态回落到该工具的默认策略
        if section["name"] != self._tool_signature:
            self._tool_signature = section["name"]
            self._open["params"] = section["params"]["expanded"]
            self._open["result"] = section["result"]["expanded"]
            self._open["diff"] = False
            self._open["diff_all"] = False
            self._open["custom_all"] = False

        # 参数 / 结果两段同构：「段可见 → 按钮文案 → 正文显隐」，共用一份循环
        for key, text_selector in (("params", "#tool-args"), ("result", "#tool-result")):
            data = section[key]
            self._set_section(f"message-{key}-section", data["visible"])
            if not data["visible"]:
                continue
            toggle = params_toggle_label if key == "params" else result_toggle_label
            self._toggle_label(f"#btn-message-{key}", toggle(self._open[key]))
            widget = self._widget(text_selector, Static)
            if widget is not None:
                widget.display = self._open[key]
                if self._open[key]:
                    widget.update(Text(data["text"]))

        diff = section["diff"]
        self._set_section("message-diff-section", diff["visible"])
        if not diff["visible"]:
            return
        self._toggle_label("#btn-message-diff", diff_toggle_label(self._open["diff"]))
        widget = self._widget("#tool-diff", Static)
        if widget is not None:
            widget.display = self._open["diff"]
            if self._open["diff"]:
                limit = None if self._open["diff_all"] else diff["preview_lines"]
                widget.update(diff_text(diff["lines"], limit))
        all_button = self._widget("#btn-message-diff-all", Button)
        if all_button is not None:
            hidden = diff["hidden_lines"]
            all_button.display = bool(self._open["diff"] and hidden)
            if hidden:
                all_button.label = f"显示全部 {len(diff['lines'])} 行"

    def _update_user(self, kind: str) -> None:
        self._set_section("message-user-section", kind == "user")
        if kind != "user":
            return
        section = user_section(self._message)
        text_widget = self._widget("#user-text", Static)
        if text_widget is not None:
            shown = section["text"]
            if section["is_long"] and not self._open["user"]:
                shown = f"{section['text'][: section['limit']]}…"
            text_widget.update(Text(shown))
        expand = self._widget("#btn-message-expand", Button)
        if expand is not None:
            expand.display = section["is_long"]
            expand.label = "收起 ▲" if self._open["user"] else "展开 ▼"
        files = self._widget("#user-files", Static)
        if files is not None:
            files.display = bool(section["files_text"])
            files.update(Text(section["files_text"]))

    def _update_error(self, kind: str) -> None:
        self._set_section("message-error-section", kind == "error")
        if kind != "error":
            return
        section = error_section(self._message)
        severity = self._widget("#error-severity", Label)
        if severity is not None:
            severity.display = bool(section["severity_label"])
            severity.update(section["severity_label"])
        text = self._widget("#error-text", Static)
        if text is not None:
            text.update(Text(section["text"]))
        hint = self._widget("#recovery-hint", Label)
        if hint is not None:
            hint.display = bool(section["hint"])
            hint.update(f"💡 {section['hint']}" if section["hint"] else "")

    def _update_body(self, kind: str) -> None:
        section = body_section(self._message)
        body = self._widget("#message-card-body", Static)
        if body is None:
            return
        body.display = bool(section["text"])
        if not section["text"]:
            body.update("")
        elif section["markdown"]:
            body.update(Markdown(section["text"], code_theme="friendly"))
        else:
            body.update(Text(section["text"]))

    # -- 交互 -------------------------------------------------------------

    def on_button_pressed(self, event: Button.Pressed) -> None:
        button_id = event.button.id or ""
        if button_id == "btn-message-undo":
            self._request_undo(event)
            return
        toggles = {
            "btn-message-reasoning": "reasoning",
            "btn-message-params": "params",
            "btn-message-result": "result",
            "btn-message-diff": "diff",
            "btn-tool-custom-all": "custom_all",
            "btn-message-expand": "user",
        }
        if button_id == "btn-message-diff-all":
            event.stop()
            self._open["diff_all"] = True
            self._update_tool(message_kind(self._message))
            return
        key = toggles.get(button_id)
        if key is None:
            return
        event.stop()
        self._open[key] = not self._open[key]
        if key in ("params", "result", "diff", "custom_all"):
            self._update_tool(message_kind(self._message))
        elif key == "reasoning":
            self._update_reasoning(message_kind(self._message))
        else:
            self._update_user(message_kind(self._message))

    def _request_undo(self, event: Button.Pressed) -> None:
        level = message_undo_level(self._message)
        if not self._undo_enabled or level is None:
            return
        event.stop()
        self.post_message(
            UndoRequested(
                message_id=str(self._message.get("message_id") or ""), level=level
            )
        )
