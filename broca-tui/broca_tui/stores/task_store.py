"""任务（Task）列表 / 详情状态管理。

对齐 Web 共享 store ``packages/features/src/stores/taskSlice.ts``：同一份筛选字段、
同一套「筛选变化 → 页码归 1 → 重新请求」语义、同一个 ``skip = (page-1) * page_size``
分页公式。列表屏与详情屏各建一个 store 实例（与 ``SessionStore`` / ``CrewStore``
的用法一致），屏幕只渲染、不取数。
"""

from __future__ import annotations

import asyncio
from typing import Any, Callable, Dict, List, Optional

from broca_tui.api.task import TaskAPI
from broca_tui.core.errors import clean_error_message


class TaskStore:
    """Store for the task list + task detail."""

    def __init__(self, api: Optional[TaskAPI] = None):
        """Initialize task store.

        Args:
            api: TaskAPI instance. Creates a new one if not provided.
        """
        self._api = api or TaskAPI()

        # 列表状态
        self.tasks: List[Dict[str, Any]] = []
        self.total: int = 0
        self.page: int = 1
        self.page_size: int = 20
        self.loading: bool = False

        # 筛选（与 Web store 一一对应；空串 = 不过滤）
        self.keyword: str = ""
        self.status_filter: str = ""
        self.priority_filter: str = ""
        self.assignee_filter: str = ""
        self.session_filter: str = ""
        self.parent_filter: str = ""

        # 多选（对齐 Web 的 `selectedTasks`）
        self.selected_task_ids: List[str] = []

        # 详情
        self.selected_task_id: Optional[str] = None
        self.detail: Optional[Dict[str, Any]] = None
        self.detail_loading: bool = False

        # 错误与回调
        self.error_message: Optional[str] = None
        self.last_error: Optional[str] = None
        self._on_change: Optional[Callable[[], None]] = None
        self._on_error: Optional[Callable[[str], None]] = None
        # 代际号：丢弃被新一轮请求取代的旧回包（搜索/翻页交错时不再闪旧数据）
        self._gen: int = 0

    # -- callbacks ----------------------------------------------------------

    def on_change(self, callback: Callable[[], None]) -> None:
        """Register callback for state changes."""
        self._on_change = callback

    def on_error(self, callback: Callable[[str], None]) -> None:
        """Register callback for errors."""
        self._on_error = callback

    def _notify_change(self) -> None:
        if self._on_change:
            self._on_change()

    def _notify_error(self, message: str) -> None:
        self.error_message = clean_error_message(message)
        self.last_error = self.error_message
        if self._on_error:
            self._on_error(self.error_message)

    def clear_error(self) -> None:
        """Clear the current error message."""
        self.error_message = None
        self.last_error = None
        self._notify_change()

    # -- derived ------------------------------------------------------------

    @property
    def page_count(self) -> int:
        """总页数（至少 1）。"""
        return max(1, (self.total + self.page_size - 1) // self.page_size)

    @property
    def skip(self) -> int:
        """服务端跳过的条数（与 Web store 同一公式）。"""
        return (self.page - 1) * self.page_size

    @property
    def detail_task(self) -> Optional[Dict[str, Any]]:
        """详情里的任务主体（后端返回 ``{task, comments, children}``）。"""
        if not self.detail:
            return None
        return self.detail.get("task")

    @property
    def comments(self) -> List[Dict[str, Any]]:
        """详情里的评论列表。"""
        return list((self.detail or {}).get("comments") or [])

    @property
    def children(self) -> List[Dict[str, Any]]:
        """详情里的子任务列表。"""
        return list((self.detail or {}).get("children") or [])

    # -- filters ------------------------------------------------------------

    def _reset_page(self) -> None:
        self.page = 1

    def set_keyword(self, value: str) -> None:
        self.keyword = value.strip()
        self._reset_page()

    def set_status_filter(self, value: str) -> None:
        self.status_filter = value
        self._reset_page()

    def set_priority_filter(self, value: str) -> None:
        self.priority_filter = value
        self._reset_page()

    def set_assignee_filter(self, value: str) -> None:
        self.assignee_filter = value.strip()
        self._reset_page()

    def set_session_filter(self, value: str) -> None:
        self.session_filter = value
        self._reset_page()

    def set_parent_filter(self, value: str) -> None:
        self.parent_filter = value
        self._reset_page()

    def set_page(self, page: int) -> None:
        self.page = max(1, min(page, self.page_count))

    def set_page_size(self, size: int) -> None:
        self.page_size = max(1, size)
        self._reset_page()

    # -- data loading -------------------------------------------------------

    async def load_tasks(self) -> None:
        """按当前筛选与页码拉一页任务。"""
        self._gen += 1
        generation = self._gen
        self.loading = True
        self._notify_change()
        try:
            result = await self._api.list_tasks(
                skip=self.skip,
                limit=self.page_size,
                status=self.status_filter or None,
                priority=self.priority_filter or None,
                assignee=self.assignee_filter or None,
                session_id=self.session_filter or None,
                parent_id=self.parent_filter or None,
                keyword=self.keyword or None,
            )
            if generation != self._gen:
                return
            self.tasks = list(result.get("tasks") or [])
            self.total = int(result.get("total") or len(self.tasks))
            # 删到本页空了 → 回退一页，避免停在空白页
            if not self.tasks and self.page > 1:
                self.page -= 1
                self.loading = False
                self._notify_change()
                await self.load_tasks()
                return
            # 列表刷新后丢掉已不存在的选中项
            existing = {t.get("task_id") for t in self.tasks}
            self.selected_task_ids = [i for i in self.selected_task_ids if i in existing]
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - 统一转成可读错误消息
            self._notify_error(f"加载任务列表失败: {exc}")
        finally:
            self.loading = False
            self._notify_change()

    async def refresh(self) -> None:
        """重新拉列表；详情打开时一并刷新详情。"""
        await self.load_tasks()
        if self.selected_task_id:
            await self.load_detail(self.selected_task_id)

    # -- detail -------------------------------------------------------------

    async def load_detail(self, task_id: str) -> None:
        """拉一个任务的详情（任务主体 + 评论 + 子任务）。"""
        self.selected_task_id = task_id
        self.detail_loading = True
        self._notify_change()
        try:
            self.detail = await self._api.get_task_detail(task_id)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            self.detail = None
            self._notify_error(f"加载任务详情失败: {exc}")
        finally:
            self.detail_loading = False
            self._notify_change()

    def close_detail(self) -> None:
        """关掉详情（回到列表）。"""
        self.selected_task_id = None
        self.detail = None
        self.detail_loading = False
        self._notify_change()

    # -- mutations ----------------------------------------------------------

    async def create_task(
        self, name: str, description: str, **fields: Any
    ) -> Optional[Dict[str, Any]]:
        """新建任务；默认挂到当前会话筛选上（与 Web ``createTask`` 一致）。"""
        payload = dict(fields)
        if self.session_filter and "session_id" not in payload:
            payload["session_id"] = self.session_filter
        try:
            result = await self._api.create_task(name, description, **payload)
            await self.load_tasks()
            return (result or {}).get("task")
        except Exception as exc:  # noqa: BLE001
            self._notify_error(f"创建任务失败: {exc}")
            return None

    async def update_task(self, task_id: str, **fields: Any) -> bool:
        """更新任务字段；成功后刷新列表（详情打开时同步刷新详情）。"""
        try:
            await self._api.update_task(task_id, **fields)
        except Exception as exc:  # noqa: BLE001
            self._notify_error(f"更新任务失败: {exc}")
            return False
        await self.load_tasks()
        if self.selected_task_id == task_id:
            await self.load_detail(task_id)
        return True

    async def delete_task(self, task_id: str) -> bool:
        """删除任务。

        注意：**不在这里弹确认**（确认是 UI 的事，Web 的 store 用 ``feedback.confirm``）；
        屏幕先问用户，再调这里。
        """
        try:
            await self._api.delete_task(task_id)
        except Exception as exc:  # noqa: BLE001
            self._notify_error(f"删除任务失败: {exc}")
            return False
        self.selected_task_ids = [i for i in self.selected_task_ids if i != task_id]
        if self.selected_task_id == task_id:
            self.close_detail()
        await self.load_tasks()
        return True

    async def add_comment(self, task_id: str, author: str, content: str) -> bool:
        """追加一条评论；成功后刷新详情。"""
        try:
            await self._api.add_comment(task_id, author, content)
        except Exception as exc:  # noqa: BLE001
            self._notify_error(f"添加评论失败: {exc}")
            return False
        if self.selected_task_id == task_id:
            await self.load_detail(task_id)
        return True

    # -- selection ----------------------------------------------------------

    def select_task(self, task_id: str) -> None:
        if task_id and task_id not in self.selected_task_ids:
            self.selected_task_ids.append(task_id)
            self._notify_change()

    def deselect_task(self, task_id: str) -> None:
        if task_id in self.selected_task_ids:
            self.selected_task_ids = [
                i for i in self.selected_task_ids if i != task_id
            ]
            self._notify_change()

    def toggle_select(self, task_id: str) -> None:
        if task_id in self.selected_task_ids:
            self.deselect_task(task_id)
        else:
            self.select_task(task_id)

    def select_all(self) -> None:
        for task in self.tasks:
            task_id = task.get("task_id")
            if task_id and task_id not in self.selected_task_ids:
                self.selected_task_ids.append(task_id)
        self._notify_change()

    def deselect_all(self) -> None:
        self.selected_task_ids = []
        self._notify_change()

    def get_task(self, task_id: str) -> Optional[Dict[str, Any]]:
        """List-cache lookup (no request)."""
        for task in self.tasks:
            if task.get("task_id") == task_id:
                return task
        return None

    async def close(self) -> None:
        """Close the underlying API client."""
        await self._api.close()
