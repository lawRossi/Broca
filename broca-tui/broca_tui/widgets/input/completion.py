"""输入框的命令与路径补全（从 widgets/chat_input.py 抽出）。

补全列表的显示/隐藏/导航/选中，以及触发补全的输入变化判定；
`_handle_input_change` 是唯一入口。

三个触发符：

* ``/`` 命令（只在行首）
* ``@`` agent 提及
* ``#`` 引用文件（把路径插进正文，Agent 用 read_file 读）
* ``!`` **上传附件**（选中即上传，结果进 ``data.files``，与 Web 的 📎 同一条链路）

``#`` 与 ``!`` 共用同一个文件补全接口（``GET /files/complete``），差别只在"选中之后
做什么"：前者插文本，后者走上传。
"""

from __future__ import annotations

from typing import Any, Dict, List, Tuple

from textual.widgets import Label, ListItem, ListView

from broca_tui.api.session import SessionAPI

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


#: 文件补全的两个触发符（``#`` 引用 / ``!`` 上传）。
FILE_TRIGGERS = ("#", "!")


def _active_file_trigger(value: str) -> tuple[int, str] | None:
    """找出最后一个「还活着」的文件触发符；没有则 ``None``。

    "还活着"= 触发符之后**没有空格**（有了空格说明这份补全已经结束）。两个触发符
    取更靠后的那个，这样 ``#a !b`` 里的 ``!`` 生效、``!a #b`` 里的 ``#`` 生效。

    ``!`` 额外要求前面是行首或空白：中文输入里 ``！`` 之外的半角 ``!`` 常常出现在
    ``hello!`` / ``a != b`` 这种正文中，不放这条限制会在打字时无缘无故弹补全。
    """
    best: tuple[int, str] | None = None
    for trigger in FILE_TRIGGERS:
        index = value.rfind(trigger)
        if index < 0:
            continue
        if " " in value[index + 1 :]:
            continue
        if trigger == "!" and index > 0 and not value[index - 1].isspace():
            continue
        if best is None or index > best[0]:
            best = (index, trigger)
    return best


class ChatInputCompletionMixin:
    """输入框的命令与路径补全（从 widgets/chat_input.py 抽出）。"""

    def _navigate_autocomplete(self, direction: str) -> bool:
        """Navigate autocomplete list with up/down keys.

        Args:
            direction: "up" or "down"

        Returns:
            True if autocomplete was navigated, False if no autocomplete visible
        """
        if not self._autocomplete_type or not self._filtered_items:
            return False
        list_view = self.query_one("#autocomplete-list", ListView)
        if not list_view.display:
            return False

        current = list_view.index or 0
        total = len(self._filtered_items)
        if direction == "up":
            list_view.index = max(0, current - 1)
        elif direction == "down":
            list_view.index = min(total - 1, current + 1)
        return True

    def _show_autocomplete(self, items: List[Any], type: str):
        """Show the autocomplete dropdown.

        Args:
            items: List of autocomplete items
            type: "command" / "mention" / "path"
        """
        if not items:
            self._hide_autocomplete()
            return

        self._autocomplete_type = type
        self._filtered_items = items
        self._selected_index = 0

        list_view = self.query_one("#autocomplete-list", ListView)
        list_view.clear()

        list_items: List[ListItem] = []
        for item in items:
            if type == "command":
                cmd_name, cmd_desc = item
                label = f"{cmd_name}  — {cmd_desc}"
            elif type in ("path", "upload"):
                path = item.get("path", item.get("name", ""))
                is_dir = item.get("is_dir", False)
                suffix = "/" if is_dir else ""
                label = f"{'!' if type == 'upload' else '#'}{path}{suffix}"
            else:
                agent_name = item.get("name", item.get("agent_id", "Unknown"))
                label = f"@{agent_name}"
            list_item = ListItem(Label(label))
            list_items.append(list_item)
            list_view.append(list_item)

        list_view.display = True
        list_view.index = 0
        # ``clear()`` 回收旧项是异步的（旧项仍留在 ``_nodes`` 里且排在新项之前），
        # 因此 ``index = 0`` 可能命中一个正在销毁的旧项 —— 新列表就一个高亮都没有。
        # 直接对刚建好的首项打高亮，保证补全列表一旦弹出就选中第一项。
        list_items[0].highlighted = True

    def _hide_autocomplete(self):
        """Hide the autocomplete dropdown."""
        self._autocomplete_type = None
        self._filtered_items = []
        self._selected_index = 0
        self.query_one("#autocomplete-list", ListView).display = False

    def _handle_input_change(self, value: str):
        """Handle input value changes for autocomplete.

        Args:
            value: Current input value
        """
        if self._suppress_next_change:
            self._suppress_next_change = False
            self._hide_autocomplete()
            return
        if not value:
            self._hide_autocomplete()
            return

        # Command autocomplete (/ at start) — uses dynamically loaded commands
        if value.startswith("/"):
            parts = value.split(" ")
            if len(parts) == 1:
                cmd_prefix = parts[0].lower()
                matches = [
                    cmd for cmd in self._commands if cmd[0].startswith(cmd_prefix)
                ]
                self._show_autocomplete(matches, "command")
                return

        # Mention autocomplete (@)
        if "@" in value:
            # Find the last @ in the text
            at_index = value.rfind("@")
            if at_index >= 0:
                after_at = value[at_index + 1 :]
                mention_text = after_at.split(" ")[0]

                # 如果 @ 后面有空格，说明 mention 已补全完成（名字后已有空格）
                if " " in after_at:
                    self._hide_autocomplete()
                    return

                # 如果 mention 文本已精确匹配某个 agent 名字，不再弹出
                if mention_text:
                    exact_match = any(
                        mention_text.lower() == agent.get("name", "").lower()
                        or mention_text.lower() == agent.get("agent_id", "").lower()
                        for agent in self._agents
                    )
                    if exact_match:
                        self._hide_autocomplete()
                        return

                mention_matches = [
                    agent
                    for agent in self._agents
                    if not mention_text  # 无过滤文本时匹配全部
                    or mention_text.lower() in agent.get("name", "").lower()
                    or mention_text.lower() in agent.get("agent_id", "").lower()
                ]
                if mention_matches:
                    self._show_autocomplete(mention_matches, "mention")
                    return

        # 文件补全（# 引用 / ! 上传）— 优先级低于 /command 与 @mention（互斥）
        trigger_hit = _active_file_trigger(value)
        if trigger_hit is not None:
            trigger_index, trigger = trigger_hit
            self._request_path_completions(
                value[trigger_index + 1 :], upload=(trigger == "!")
            )
            return

        self._hide_autocomplete()

    def _request_path_completions(self, search_term: str, upload: bool = False):
        """Request # / ! path completions from backend asynchronously.

        Uses a request sequence + input snapshot for race protection:
        only the latest request's response is applied, and only when the
        input hasn't changed since the request was sent.

        Args:
            search_term: prefix text after the trigger char (e.g. "src/", "comp", "")
            upload: ``True`` = 由 ``!`` 触发（选中后上传为附件），``False`` = ``#``
        """
        self._path_request_seq += 1
        seq = self._path_request_seq
        input_snapshot = self._get_input_value()
        kind = "upload" if upload else "path"

        async def _fetch():
            try:
                api = SessionAPI()
                completions = await api.complete_files(self._workspace, search_term)
                await api.close()
            except Exception:
                completions = []
            # 竞态保护：仅采纳最后一次请求，且输入未再变化
            if seq != self._path_request_seq:
                return
            if self._get_input_value() != input_snapshot:
                return
            if completions:
                self._show_autocomplete(completions, kind)
            else:
                self._hide_autocomplete()

        self.run_worker(_fetch())

    def _select_autocomplete(self):
        """Select the currently highlighted autocomplete item."""
        if not self._autocomplete_type or not self._filtered_items:
            return

        list_view = self.query_one("#autocomplete-list", ListView)
        if list_view.index is None:
            return

        idx = list_view.index
        if idx >= len(self._filtered_items):
            return

        value = self._get_input_value()

        if self._autocomplete_type == "command":
            selected_cmd = self._filtered_items[idx][0]
            # Replace the partial command
            self._set_input_value(selected_cmd + " ")
        elif self._autocomplete_type == "mention":
            selected_agent = self._filtered_items[idx]
            agent_name = selected_agent.get("name", selected_agent.get("agent_id", ""))
            # Replace the @mention text
            at_index = value.rfind("@")
            if at_index >= 0:
                before = value[:at_index]
                after = value[at_index:].split(" ", 1)
                rest = after[1] if len(after) > 1 else ""
                self._set_input_value(f"{before}@{agent_name} {rest}")
        elif self._autocomplete_type == "path":
            selected_item = self._filtered_items[idx]
            path = selected_item.get("path", "")
            is_dir = selected_item.get("is_dir", False)
            # Replace the #path text
            hash_index = value.rfind("#")
            if hash_index >= 0:
                before = value[:hash_index]
                after = value[hash_index:].split(" ", 1)
                rest = after[1] if len(after) > 1 else ""
                if is_dir:
                    # 选中目录 → 插入 #path/ 并继续钻取（不抑制 Changed，由输入变化自然触发下一级补全）
                    self._set_input_value(f"{before}#{path}/{rest}")
                    self._hide_autocomplete()
                    self._focus_input()
                    self.set_timer(0.01, self._move_cursor_to_end)
                    return
                # 选中文件 → 插入 path（不带 #）+ 尾随空格
                self._set_input_value(f"{before}{path} {rest}")
        elif self._autocomplete_type == "upload":
            selected_item = self._filtered_items[idx]
            path = selected_item.get("path", "")
            is_dir = selected_item.get("is_dir", False)
            bang_index = value.rfind("!")
            if bang_index >= 0:
                before = value[:bang_index]
                after = value[bang_index:].split(" ", 1)
                rest = after[1] if len(after) > 1 else ""
                if is_dir:
                    # 目录 → 继续钻取（与 # 同款），不触发上传
                    self._set_input_value(f"{before}!{path}/{rest}")
                    self._hide_autocomplete()
                    self._focus_input()
                    self.set_timer(0.01, self._move_cursor_to_end)
                    return
                # 文件 → **不插入路径**，而是把它变成待发送附件（上传后进 data.files）。
                # ``!`` 的语义就是"上传"，插路径的话用户还得手动再选一次。
                self._set_input_value(f"{before}{rest}")
                self._suppress_next_change = True
                self._hide_autocomplete()
                self._focus_input()
                self.attach_paths([self.workspace_path(path)], source="picker")
                self.set_timer(0.01, self._move_cursor_to_end)
                return

        # 抑制本次补全触发的 Changed 事件重新弹出下拉
        self._suppress_next_change = True
        self._hide_autocomplete()
        self._focus_input()
        # 补全后将光标移到末尾（延迟执行，确保文本渲染完成）
        self.set_timer(0.01, self._move_cursor_to_end)

    def on_list_view_selected(self, event: ListView.Selected) -> None:
        """Handle autocomplete selection.

        Args:
            event: ListView selected event
        """
        self._select_autocomplete()
