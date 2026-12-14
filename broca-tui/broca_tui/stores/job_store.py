"""定时任务（Job）列表 / 详情状态管理。

对齐 Web 共享 store ``packages/features/src/stores/jobSlice.ts``：同一份筛选字段、
「筛选变化 → 页码归 1 → 重新请求」、同一套动作（立即执行 / 暂停 / 恢复 / 删除）
与执行中的本地标记（``executing_job_ids``）。
"""

from __future__ import annotations

import asyncio
from typing import Any, Callable, Dict, List, Optional, Set

from broca_tui.api.job import JobAPI
from broca_tui.core.errors import clean_error_message


class JobStore:
    """Store for the scheduled-job list + job detail."""

    def __init__(self, api: Optional[JobAPI] = None):
        """Initialize job store.

        Args:
            api: JobAPI instance. Creates a new one if not provided.
        """
        self._api = api or JobAPI()

        # 列表状态
        self.jobs: List[Dict[str, Any]] = []
        self.total: int = 0
        self.page: int = 1
        self.page_size: int = 20
        self.loading: bool = False

        # 筛选（空串 = 不过滤）
        self.keyword: str = ""
        self.status_filter: str = ""
        self.job_type_filter: str = ""
        self.session_filter: str = ""

        # 多选与「立即执行」中的任务
        self.selected_job_ids: List[str] = []
        self.executing_job_ids: Set[str] = set()

        # 详情
        self.selected_job_id: Optional[str] = None
        self.detail: Optional[Dict[str, Any]] = None
        self.detail_loading: bool = False

        # 错误与回调
        self.error_message: Optional[str] = None
        self.last_error: Optional[str] = None
        self._on_change: Optional[Callable[[], None]] = None
        self._on_error: Optional[Callable[[str], None]] = None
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
        """服务端跳过的条数。"""
        return (self.page - 1) * self.page_size

    @property
    def detail_job(self) -> Optional[Dict[str, Any]]:
        """详情里的任务主体（后端返回 ``{job, executions}``）。"""
        if not self.detail:
            return None
        return self.detail.get("job")

    @property
    def executions(self) -> List[Dict[str, Any]]:
        """详情里的执行历史。"""
        return list((self.detail or {}).get("executions") or [])

    def is_executing(self, job_id: str) -> bool:
        """该任务是否正在「立即执行」中（按钮 loading 用）。"""
        return job_id in self.executing_job_ids

    # -- filters ------------------------------------------------------------

    def _reset_page(self) -> None:
        self.page = 1

    def set_keyword(self, value: str) -> None:
        self.keyword = value.strip()
        self._reset_page()

    def set_status_filter(self, value: str) -> None:
        self.status_filter = value
        self._reset_page()

    def set_job_type_filter(self, value: str) -> None:
        self.job_type_filter = value
        self._reset_page()

    def set_session_filter(self, value: str) -> None:
        self.session_filter = value
        self._reset_page()

    def set_page(self, page: int) -> None:
        self.page = max(1, min(page, self.page_count))

    def set_page_size(self, size: int) -> None:
        self.page_size = max(1, size)
        self._reset_page()

    # -- data loading -------------------------------------------------------

    async def load_jobs(self) -> None:
        """按当前筛选与页码拉一页定时任务。"""
        self._gen += 1
        generation = self._gen
        self.loading = True
        self._notify_change()
        try:
            result = await self._api.list_jobs(
                skip=self.skip,
                limit=self.page_size,
                status=self.status_filter or None,
                job_type=self.job_type_filter or None,
                session_id=self.session_filter or None,
                keyword=self.keyword or None,
            )
            if generation != self._gen:
                return
            self.jobs = list(result.get("jobs") or [])
            self.total = int(result.get("total") or len(self.jobs))
            if not self.jobs and self.page > 1:
                self.page -= 1
                self.loading = False
                self._notify_change()
                await self.load_jobs()
                return
            existing = {j.get("job_id") for j in self.jobs}
            self.selected_job_ids = [i for i in self.selected_job_ids if i in existing]
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            self._notify_error(f"加载定时任务列表失败: {exc}")
        finally:
            self.loading = False
            self._notify_change()

    async def refresh(self) -> None:
        """重新拉列表；详情打开时一并刷新详情。"""
        await self.load_jobs()
        if self.selected_job_id:
            await self.load_detail(self.selected_job_id)

    # -- detail -------------------------------------------------------------

    async def load_detail(self, job_id: str) -> None:
        """拉一个定时任务的详情（任务主体 + 执行历史）。"""
        self.selected_job_id = job_id
        self.detail_loading = True
        self._notify_change()
        try:
            self.detail = await self._api.get_job_detail(job_id)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            self.detail = None
            self._notify_error(f"加载定时任务详情失败: {exc}")
        finally:
            self.detail_loading = False
            self._notify_change()

    def close_detail(self) -> None:
        """关掉详情（回到列表）。"""
        self.selected_job_id = None
        self.detail = None
        self.detail_loading = False
        self._notify_change()

    # -- actions ------------------------------------------------------------

    async def _with_refresh(self, job_id: str, failure: str, action) -> bool:
        """跑一个动作 → 刷新列表（详情打开时同步刷新详情）。"""
        try:
            await action()
        except Exception as exc:  # noqa: BLE001
            self._notify_error(f"{failure}: {exc}")
            return False
        await self.load_jobs()
        if self.selected_job_id == job_id:
            await self.load_detail(job_id)
        return True

    async def execute_job(self, job_id: str) -> bool:
        """立即执行一次。"""
        self.executing_job_ids.add(job_id)
        self._notify_change()
        try:
            return await self._with_refresh(
                job_id, "触发执行失败", lambda: self._api.execute_job(job_id)
            )
        finally:
            self.executing_job_ids.discard(job_id)
            self._notify_change()

    async def pause_job(self, job_id: str) -> bool:
        """暂停任务。"""
        return await self._with_refresh(
            job_id, "暂停任务失败", lambda: self._api.pause_job(job_id)
        )

    async def resume_job(self, job_id: str) -> bool:
        """恢复任务。"""
        return await self._with_refresh(
            job_id, "恢复任务失败", lambda: self._api.resume_job(job_id)
        )

    async def delete_job(self, job_id: str) -> bool:
        """删除任务（确认由屏幕负责，同 ``TaskStore.delete_task``）。"""
        try:
            await self._api.delete_job(job_id)
        except Exception as exc:  # noqa: BLE001
            self._notify_error(f"删除定时任务失败: {exc}")
            return False
        self.selected_job_ids = [i for i in self.selected_job_ids if i != job_id]
        if self.selected_job_id == job_id:
            self.close_detail()
        await self.load_jobs()
        return True

    # -- selection ----------------------------------------------------------

    def select_job(self, job_id: str) -> None:
        if job_id and job_id not in self.selected_job_ids:
            self.selected_job_ids.append(job_id)
            self._notify_change()

    def deselect_job(self, job_id: str) -> None:
        if job_id in self.selected_job_ids:
            self.selected_job_ids = [i for i in self.selected_job_ids if i != job_id]
            self._notify_change()

    def toggle_select(self, job_id: str) -> None:
        if job_id in self.selected_job_ids:
            self.deselect_job(job_id)
        else:
            self.select_job(job_id)

    def select_all(self) -> None:
        for job in self.jobs:
            job_id = job.get("job_id")
            if job_id and job_id not in self.selected_job_ids:
                self.selected_job_ids.append(job_id)
        self._notify_change()

    def deselect_all(self) -> None:
        self.selected_job_ids = []
        self._notify_change()

    def get_job(self, job_id: str) -> Optional[Dict[str, Any]]:
        """List-cache lookup (no request)."""
        for job in self.jobs:
            if job.get("job_id") == job_id:
                return job
        return None

    async def close(self) -> None:
        """Close the underlying API client."""
        await self._api.close()
