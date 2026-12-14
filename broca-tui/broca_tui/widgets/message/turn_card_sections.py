"""TurnCard 的分区显隐与折叠（从 turn_card.py 抽出）。

`_update_all_sections` 是「数据 → 各分区」的唯一入口；折叠状态在 `_toggle_display` 里集中处理。
"""

from __future__ import annotations

from textual.containers import Vertical
from textual.widgets import Label

from broca_tui.core.tool_payload import TODO_ICONS, todo_icon

__all__ = ["TODO_ICONS", "TurnCardSectionsMixin", "todo_icon"]

def _set_label_text(label: Label, text: str) -> None:
    """只有文本真的变了才 ``update``。

    ``Label.update`` 在 Textual 里带 ``refresh(layout=True)``（整屏 reflow），而
    ``_render_todo_items`` / ``_render_changed_files`` 在流式更新里以 ≤5Hz 反复执行 ——
    绝大多数时候文案一个字都没变。
    """
    if getattr(label, "content", None) != text:
        label.update(text)


class TurnCardSectionsMixin:
    """TurnCard 的分区显隐与折叠（从 turn_card.py 抽出）。"""

    #: TODO 条目 / 变更文件每组的懒创建上限（id 编号规则与旧实现一致）。
    MAX_TODO_ITEMS = 50
    MAX_FILES_PER_GROUP = 50

    #: 变更文件三组：``(id 基址, 本组标题, 插在谁之前, changed_files 里的键)``。
    #: ``id`` 编号与旧实现保持一致（0-49 新增 / 50-99 删除 / 100-149 修改），
    #: 点击 ``#cf-file-*`` 打开 diff 的判据不受影响。
    CF_GROUPS = (
        (0, "#cf-head-added", "#cf-head-deleted", "files_added"),
        (50, "#cf-head-deleted", "#cf-head-modified", "files_deleted"),
        (100, "#cf-head-modified", None, "files_modified"),
    )

    # ------------------------------------------------------------------
    # 懒创建正文 Label
    # ------------------------------------------------------------------
    #
    # 曾经 ``compose()`` 一次性预创建 50 个 ``#todo-item-*`` + 150 个 ``#cf-file-*``，
    # 内容靠 ``update`` 填。代价是**每张卡永久占 250 个 widget**：200 轮的历史会话
    # 就是 5 万个常驻 widget，光是建出来/挂上去就要几百毫秒，内存也翻几倍 —— 而绝大
    # 多数卡片上根本没有 50 条任务、150 个变更文件。
    #
    # 现在按「当前条数」懒创建（上限仍是 50，id 编号规则不变，点文件看 diff 不受影响）：
    # 典型卡片只多出 3~10 个 Label，整卡 widget 数 250 → ~50。
    # 注意：隐藏（``display: none``）的子节点不参与布局，所以这项改动**不改善**每帧
    # re-arrange 的成本（那由「可见 widget 数 × 卡片数」决定，实测 ~0.17ms/卡）；
    # 它省的是建卡/挂载时间与常驻内存，以及每帧对 205 个槽位的无谓遍历。

    def _todo_pool(self) -> list[Label]:
        """已创建的 ``#todo-item-*`` 列表（长度只增不减，最多 50）。"""
        pool = self.__dict__.get("_todo_label_pool")
        if pool is None:
            pool = self.__dict__["_todo_label_pool"] = []
        return pool

    def _ensure_todo_labels(self, count: int) -> list[Label]:
        """保证 ``#todo-item-0..count-1`` 存在，返回已创建的池子。"""
        pool = self._todo_pool()
        count = min(count, self.MAX_TODO_ITEMS)
        if len(pool) >= count:
            return pool
        try:
            container = self.query_one("#todo-list", Vertical)
        except Exception:  # 还没挂载完 —— 下一帧再补
            return pool
        new = []
        for index in range(len(pool), count):
            label = Label("", classes="turn-todo-item", id=f"todo-item-{index}")
            label.display = False
            new.append(label)
        pool.extend(new)
        container.mount(*new)
        return pool

    def _cf_pool(self, base: int) -> list[Label]:
        """某一组（新增 / 删除 / 修改）已创建的 ``#cf-file-*`` 列表。"""
        pools = self.__dict__.get("_cf_label_pools")
        if pools is None:
            pools = self.__dict__["_cf_label_pools"] = {}
        return pools.setdefault(base, [])

    def _ensure_cf_labels(self, base: int, paths: list) -> list[Label]:
        """保证某一组的前 ``len(paths)`` 个 ``#cf-file-*`` 存在（插在下一组标题之前）。"""
        pool = self._cf_pool(base)
        count = min(len(paths), self.MAX_FILES_PER_GROUP)
        if len(pool) >= count:
            return pool
        anchor_selector = next(
            (
                anchor
                for group_base, _head, anchor, _key in self.CF_GROUPS
                if group_base == base
            ),
            None,
        )
        try:
            container = self.query_one("#changed-files-detail", Vertical)
        except Exception:  # 还没挂载完 —— 下一帧再补
            return pool
        # DOM 顺序是「新增标题 → 新增文件 → 删除标题 → 删除文件 → 修改标题 → 修改文件」，
        # 所以本组的文件必须插在**下一组标题之前**（最后一组直接追加到末尾）。
        anchor: Label | None = None
        if anchor_selector:
            try:
                anchor = self.query_one(anchor_selector, Label)
            except Exception:
                anchor = None
        new = []
        for offset in range(len(pool), count):
            label = Label("", id=f"cf-file-{base + offset}")
            label.display = False
            new.append(label)
        pool.extend(new)
        if anchor is None:
            container.mount(*new)
        else:
            container.mount(*new, before=anchor)
        return pool

    def _render_user_messages(self) -> None:
        """把人类 / Agent 两个来源的正文写进各自的 Label。

        历史快照直接 ``compose()`` 出卡片（不走 ``update_turn``），正文由 ``compose()``
        填好；这里再统一填一次，保证「流式路径」与「历史路径」用的是同一段格式化逻辑
        （``_human_user_text`` / ``_agent_user_text``）。
        """
        for selector, text in (
            ("#user-msg-text", self._human_user_text()),
            ("#agent-msg-text", self._agent_user_text()),
        ):
            try:
                _set_label_text(self.query_one(selector, Label), text)
            except Exception:
                pass
        # 附件 chips：没有附件就整行隐藏（否则空 Label 也占一行高度，
        # 「只发附件」和「只发文字」两种卡片的行数会莫名其妙地一样）
        try:
            files_label = self.query_one("#user-files", Label)
            files_text = self._human_user_files_text()
            _set_label_text(files_label, files_text)
            files_label.display = bool(files_text)
        except Exception:
            pass

    def _render_todo_items(self):
        """把 ``current_todo_list`` 写进 ``#todo-item-*``（逐项渲染，对齐 Web）。

        历史快照直接 ``compose()`` 出卡片（不走 ``update_turn``），内容必须由这里填，
        否则「📝 任务」下面一片空白。
        """
        todos = [todo for todo in (self._turn.current_todo_list or [])]
        pool = self._ensure_todo_labels(len(todos))
        for index, label in enumerate(pool):
            if index >= len(todos):
                label.display = False
                continue
            todo = todos[index] if isinstance(todos[index], dict) else {}
            _set_label_text(label, f"{todo_icon(todo.get('status'))} {todo.get('name', '')}")
            label.display = True

    def _render_changed_files(self):
        """把 ``changed_files`` 写进统计行 + 三组文件名（对齐 Web 的分组明细）。"""
        cf = self._turn.changed_files or {}
        try:
            toggle_icon = "▼" if self._show_changed_files_detail else "▶"
            self.query_one("#changed-files-summary", Label).update(
                f"+{cf.get('total_added', 0)} -{cf.get('total_deleted', 0)}"
                f" ~{cf.get('total_modified', 0)} {toggle_icon}"
            )
        except Exception:
            pass

        self._file_diff_paths.clear()
        for base, head_selector, _anchor, key in self.CF_GROUPS:
            paths = cf.get(key) or []
            self._toggle_display(head_selector, bool(paths))
            for offset, label in enumerate(self._ensure_cf_labels(base, paths)):
                if offset >= len(paths):
                    label.display = False
                    continue
                path = str(paths[offset])
                _set_label_text(label, path)
                label.display = True
                self._file_diff_paths[base + offset] = path

    def _update_all_sections(self):
        """根据当前 _turn 数据，更新所有条件渲染区域的显隐 + 内容。

        所有区域已在 compose() 中预创建，这里只做：
        1. display 切换（永不重建 DOM）
        2. 文本内容更新（in-place）
        """
        # 用户消息：人类输入 / Agent（或系统组件）来源各占一个分区（对齐 Web panes）
        human_entries, agent_entries = self._user_entries()
        has_human = bool(human_entries)
        has_agent_entries = bool(agent_entries)
        self._toggle_display("#user-msg-section", has_human)
        self._toggle_display("#agent-msg-section", has_agent_entries)
        # 两个分区各自独立折叠：Agent 来源的消息常常是几千字的任务描述 / 汇报，
        # 不折叠的话一条就能把卡片撑满整个屏幕。
        needs_user_fold = has_human and self._needs_user_fold()
        self._toggle_display("#toggle-user-msg", needs_user_fold)
        if has_human:
            self._user_msg_expanded = self._sync_fold_state(
                needs_fold=needs_user_fold,
                expanded=self._user_msg_expanded,
                manually_toggled=self._user_msg_manually_toggled,
            )
            self._update_user_msg_visibility()
        needs_agent_fold = has_agent_entries and self._needs_agent_fold()
        self._toggle_display("#toggle-agent-msg", needs_agent_fold)
        if has_agent_entries:
            self._agent_msg_expanded = self._sync_fold_state(
                needs_fold=needs_agent_fold,
                expanded=self._agent_msg_expanded,
                manually_toggled=self._agent_msg_manually_toggled,
            )
            self._update_agent_msg_visibility()

        # 执行摘要整体
        has_tool = self._has_tool_execution()
        self._toggle_display("#tool-summary-section", has_tool)
        if has_tool:
            # TODO 列表
            self._toggle_display("#todo-list", self._show_todo_list())
            # 工具调用统计
            self._toggle_display("#tool-stats-row", bool(self._turn.tool_call_stats))
            # 文件变更
            show_cf = self._show_changed_files()
            self._toggle_display("#changed-files-row", show_cf)
            self._toggle_display(
                "#changed-files-detail", show_cf and self._show_changed_files_detail
            )

        # 回复区域
        has_response = bool(self._turn.final_response)
        self._toggle_display("#response-section", has_response)
        needs_fold = has_response and self._needs_fold()
        self._toggle_display("#toggle-response", needs_fold)
        # 内容首次超过阈值时自动折叠，且每次更新都维持折叠/展开状态
        # 注意：用户手动切换后（_response_manually_toggled=True），不再自动折叠/展开
        if has_response:
            if not self._response_manually_toggled:
                if needs_fold and self._response_expanded:
                    # 内容刚超过阈值，自动折叠
                    self._response_expanded = False
                elif not needs_fold and not self._response_expanded:
                    # 内容被缩短到阈值以下，自动展开
                    self._response_expanded = True
            self._update_response_visibility()

        # 当前调用 — 显示条件与 Web 一致：`currentTool && simplifiedStatus === 'active'`
        # （`current_tool` 由 step_end 清空，所以「工具结束后仍显示」不会发生）
        show_call = bool(
            self._turn.current_tool and self._get_simplified_status() == "active"
        )
        self._toggle_display("#current-call-section", show_call)
        if show_call:
            try:
                path_label = self.query_one("#current-call-path", Label)
                if self._show_file_path():
                    path_label.update(self._turn.current_file_path or "")
                    path_label.display = True
                else:
                    path_label.display = False
            except Exception:
                pass

        # 推理内容（可折叠）— 与"当前调用"互斥，不在 calling_tool 状态时显示
        # 包括 thinking（agent 思考/回复时）、completed（回看记录时）
        show_reasoning = bool(self._turn.reasoning_content and not show_call)
        self._toggle_display("#reasoning-toggle", show_reasoning)
        self._toggle_display(
            "#reasoning-content", show_reasoning and self._show_reasoning
        )
        if show_reasoning:
            try:
                toggle = self.query_one("#reasoning-toggle", Label)
                toggle_icon = "▼" if self._show_reasoning else "▶"
                toggle.update(f"{toggle_icon} 思考")
            except Exception:
                pass

        # 撤销按钮
        self._toggle_display("#undo-container", self._can_undo())

    def _toggle_display(self, selector: str, show: bool) -> None:
        """Toggle widget display by selector.

        Args:
            selector: CSS selector for the widget
            show: True to show, False to hide
        """
        try:
            widget = self.query_one(selector)
            widget.display = show
        except Exception:
            pass

    @staticmethod
    def _sync_fold_state(
        *, needs_fold: bool, expanded: bool, manually_toggled: bool
    ) -> bool:
        """是否展开：用户手动切换过就不再自动改（对齐 Web 的 ``expandedUsers``）。

        内容首次超过阈值自动折叠；又缩回阈值以下时自动展开。
        """
        if manually_toggled:
            return expanded
        return not needs_fold

    def _update_fold_visibility(
        self, *, content_selector: str, toggle_selector: str, expanded: bool
    ) -> None:
        """把折叠状态写到 DOM（``.collapsed`` class + 「折叠 / 展开全部」按钮文案）。"""
        try:
            content = self.query_one(content_selector, Vertical)
            if expanded:
                content.remove_class("collapsed")
            else:
                content.add_class("collapsed")
        except Exception:
            pass
        try:
            toggle = self.query_one(toggle_selector, Label)
            # 每次 ``_update_all_sections`` 都会走到这里（流式时每帧一次），
            # 文案多半没变 —— 用 ``_set_label_text`` 避免无谓的整屏 reflow。
            _set_label_text(toggle, "折叠" if expanded else "展开全部")
        except Exception:
            pass

    def _update_user_msg_visibility(self):
        """更新人类输入分区的折叠状态。"""
        self._update_fold_visibility(
            content_selector="#user-msg-content",
            toggle_selector="#toggle-user-msg",
            expanded=self._user_msg_expanded,
        )

    def _update_agent_msg_visibility(self):
        """更新 Agent 来源分区的折叠状态。"""
        self._update_fold_visibility(
            content_selector="#agent-msg-content",
            toggle_selector="#toggle-agent-msg",
            expanded=self._agent_msg_expanded,
        )

    def _update_response_visibility(self):
        """更新回复内容的折叠状态。"""
        self._update_fold_visibility(
            content_selector="#response-content",
            toggle_selector="#toggle-response",
            expanded=self._response_expanded,
        )
