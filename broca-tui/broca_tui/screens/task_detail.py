"""任务详情屏（**整屏**，不是抽屉）。

Web 端详情是右侧抽屉（``UiDrawer``）；终端里没有浮层抽屉的位置，因此对齐的是
**内容与交互**而不是容器形态：详情单独占一屏，列表留在屏幕栈下方，``Esc`` /
「← 返回」回到列表，返回后列表自动刷新（``on_screen_resume``）。

一个任务在这里能做的事（与 Web 一致）：
- 改状态 / 优先级（``Select``）/ 分配对象（回车保存）
- 就地编辑名称 / 描述 / 详细描述
- 删除任务（确认弹窗）
- 打开子任务详情（再 push 一层）
- 查看评论、展开全部、发表评论
"""

from __future__ import annotations

from typing import Any, Dict, Optional

from textual.app import ComposeResult
from textual.containers import Horizontal, ScrollableContainer, Vertical
from textual.screen import Screen
from textual.widgets import Button, Input, Label, Select, Static, TextArea

from broca_tui.screens.crew_execution_dialogs import ConfirmDialog
from broca_tui.screens.task_detail_render import TaskDetailRenderMixin
from broca_tui.stores.task_store import TaskStore
from broca_tui.widgets.common.ids import sanitize_id
from broca_tui.widgets.common.select_utils import select_value_or_none

#: 评论作者名（Web 是 ``web-user``，TUI 用 ``tui-user``，两端都不猜对方的名字）。
COMMENT_AUTHOR = "tui-user"


class TaskDetailScreen(TaskDetailRenderMixin, Screen):
    """单个任务的详情屏。"""

    BINDINGS = [("escape", "back", "返回")]

    def __init__(
        self,
        task_id: str,
        start_editing: bool = False,
        store: Optional[TaskStore] = None,
        **kwargs,
    ):
        """Initialize task detail screen.

        Args:
            task_id: 要展示的任务 id。
            start_editing: 进来就进编辑态（列表卡片上的「编辑」直接走这里）。
            store: 测试注入用；缺省新建一个 ``TaskStore``。
        """
        super().__init__(**kwargs)
        self._task_id = task_id
        self._store = store or TaskStore()
        self._editing = start_editing
        self._show_all_children = False
        self._show_all_comments = False
        self._render_pending = False

    # ------------------------------------------------------------------
    # 布局
    # ------------------------------------------------------------------

    def compose(self) -> ComposeResult:
        with Vertical(classes="work-screen"):
            with Horizontal(classes="work-header"):
                yield Label("📋 任务详情", classes="work-title")
                yield Label("", id="task-detail-title", classes="work-count")
                yield Static("", classes="header-spacer")
                yield Button("← 返回", id="btn-back", classes="nav-button")

            with ScrollableContainer(id="task-detail", classes="work-detail"):
                with Vertical(id="task-detail-body", classes="work-detail-body"):
                    yield Static("加载中...", classes="work-loading")

    # ------------------------------------------------------------------
    # 生命周期
    # ------------------------------------------------------------------

    def on_mount(self) -> None:
        self._store.on_change(self._schedule_render)
        self._store.on_error(self._schedule_error)
        self.run_worker(self._store.load_detail(self._task_id))

    def on_unmount(self) -> None:
        self.call_later(self._close_store)

    async def _close_store(self) -> None:
        try:
            await self._store.close()
        except Exception:
            pass

    def _schedule_render(self) -> None:
        """store 变化 → 一次 exclusive 渲染 worker（清空要 ``await``）。"""
        if self._render_pending:
            return
        self._render_pending = True
        self.run_worker(self._render_all(), group="task-detail-render", exclusive=True)

    def _schedule_error(self, message: str) -> None:
        self.set_timer(
            0.01, lambda: self.notify(message, severity="error", timeout=5, markup=False)
        )

    async def _render_all(self) -> None:
        """重建主体并把任务名同步到页头。"""
        try:
            task = self._store.detail_task or {}
            try:
                self.query_one("#task-detail-title", Label).update(
                    str(task.get("name") or "")
                )
            except Exception:
                pass
            await self._render_detail()
        finally:
            self._render_pending = False

    def _rerender(self) -> None:
        """用户动作（编辑 / 取消 / 展开全部）触发的即时重渲染。"""
        self.run_worker(self._render_detail(), group="task-detail-render", exclusive=True)

    # ------------------------------------------------------------------
    # 交互
    # ------------------------------------------------------------------

    def on_button_pressed(self, event: Button.Pressed) -> None:
        button_id = event.button.id or ""
        if button_id == "btn-back":
            self.action_back()
        elif button_id == "btn-edit-task":
            self._editing = True
            self._rerender()
        elif button_id == "btn-cancel-edit":
            self._editing = False
            self._rerender()
        elif button_id == "btn-save-edit":
            self.run_worker(self._save_edit())
        elif button_id == "btn-delete-task":
            self.run_worker(self._confirm_delete())
        elif button_id == "btn-refresh-detail":
            self.run_worker(self._store.load_detail(self._task_id))
        elif button_id == "btn-show-all-children":
            self._show_all_children = True
            self._rerender()
        elif button_id == "btn-show-all-comments":
            self._show_all_comments = True
            self._rerender()
        elif button_id == "btn-add-comment":
            self.run_worker(self._add_comment())
        elif button_id.startswith("task-open-child-"):
            self._open_child(button_id[len("task-open-child-") :])

    def on_select_changed(self, event: Select.Changed) -> None:
        """状态下拉 / 优先级下拉 → 保存。

        必须与当前值比较：``Select`` 在挂载时会走一次 ``_init_selected_option`` →
        ``self.value = ...`` → 发 ``Changed``。不比较的话，**打开详情页本身**就会把
        当前状态/优先级 PUT 一遍（每次重渲染还会再来一次）。
        """
        task = self._store.detail_task or {}
        value = select_value_or_none(event.value)
        if not value:
            return
        if event.select.id == "task-detail-status" and value != task.get("status"):
            self.run_worker(self._update(status=str(value)))
        elif event.select.id == "task-detail-priority" and value != task.get("priority"):
            self.run_worker(self._update(priority=str(value)))

    def on_input_submitted(self, event: Input.Submitted) -> None:
        input_id = event.input.id or ""
        if input_id == "task-detail-assignee":
            self.run_worker(self._update(assignee=event.value.strip()))
        elif input_id == "task-comment-input":
            self.run_worker(self._add_comment())

    # ------------------------------------------------------------------
    # 动作
    # ------------------------------------------------------------------

    async def _update(self, **fields: Any) -> None:
        """保存一个字段；成功与否由 store 的 toast（notify）统一反馈。"""
        if await self._store.update_task(self._task_id, **fields):
            self.notify("任务已更新", severity="information", timeout=2, markup=False)

    async def _save_edit(self) -> None:
        """把编辑表单里的三项一起提交（对齐 Web 的 ``saveEdit``）。"""
        try:
            name = self.query_one("#task-edit-name", Input).value.strip()
            description = self.query_one("#task-edit-description", Input).value.strip()
            details = self.query_one("#task-edit-details", TextArea).text
        except Exception:
            return
        if not name:
            self.notify("任务名称不能为空", severity="warning", timeout=3, markup=False)
            return
        self._editing = False
        await self._update(name=name, description=description, details=details)

    async def _add_comment(self) -> None:
        try:
            comment_input = self.query_one("#task-comment-input", Input)
        except Exception:
            return
        content = comment_input.value.strip()
        if not content:
            return
        comment_input.value = ""
        if await self._store.add_comment(self._task_id, COMMENT_AUTHOR, content):
            self.notify("评论已发表", severity="information", timeout=2, markup=False)

    async def _confirm_delete(self) -> None:
        task: Dict[str, Any] = self._store.detail_task or {}
        name = task.get("name") or self._task_id
        dialog = ConfirmDialog(
            "确认删除", f"确定要删除任务「{name}」吗？此操作不可恢复。"
        )
        result = await self.app.push_screen_wait(dialog)
        if not (result and result.get("confirmed")):
            return
        if await self._store.delete_task(self._task_id):
            self.notify("任务已删除", severity="information", timeout=2, markup=False)
            self.app.pop_screen()

    def _open_child(self, safe_child_id: str) -> None:
        """打开子任务详情：再 push 一层详情屏（返回时回到当前任务）。"""
        for child in self._store.children:
            if sanitize_id(str(child.get("task_id") or "")) == safe_child_id:
                self.app.push_screen(TaskDetailScreen(task_id=str(child.get("task_id"))))
                return

    def action_back(self) -> None:
        """``Esc`` / 「← 返回」：编辑中先退出编辑，否则回到列表。"""
        if self._editing:
            self._editing = False
            self._rerender()
            return
        self.app.pop_screen()
