"""Scheduled-job API client.

对齐 ``broca-web/backend/app/api/job.py``（前缀 ``/job``）：
列表 / 详情（含执行历史）/ 立即执行 / 暂停 / 恢复 / 删除 / 执行历史分页。

只做 HTTP 与参数拼装，不持有状态（状态在 ``stores/job_store.py``）。
"""

from __future__ import annotations

from typing import Any, Dict, Optional

from broca_tui.api.client import APIClient


class JobAPI:
    """Scheduled job REST API 客户端。"""

    def __init__(self, client: Optional[APIClient] = None):
        """Initialize job API.

        Args:
            client: APIClient instance. Creates a new one if not provided.
        """
        self._client = client or APIClient()

    async def list_jobs(
        self,
        skip: int = 0,
        limit: int = 20,
        status: Optional[str] = None,
        job_type: Optional[str] = None,
        session_id: Optional[str] = None,
        keyword: Optional[str] = None,
        order_by: str = "created_at desc",
    ) -> Dict[str, Any]:
        """Get job list.

        Returns:
            Dict with ``jobs`` list, ``total``, ``skip`` and ``limit``.
        """
        params: Dict[str, Any] = {"skip": skip, "limit": limit, "order_by": order_by}
        if status:
            params["status"] = status
        if job_type:
            params["job_type"] = job_type
        if session_id:
            params["session_id"] = session_id
        if keyword:
            params["keyword"] = keyword
        return await self._client.get("/job/jobs", params=params)

    async def get_job_detail(
        self, job_id: str, execution_limit: int = 50
    ) -> Dict[str, Any]:
        """Get one job with its most recent executions."""
        return await self._client.get(
            f"/job/{job_id}", params={"execution_limit": execution_limit}
        )

    async def get_executions(
        self,
        job_id: str,
        skip: int = 0,
        limit: int = 50,
        success: Optional[bool] = None,
    ) -> Dict[str, Any]:
        """Get one page of execution records for a job."""
        params: Dict[str, Any] = {"skip": skip, "limit": limit}
        if success is not None:
            # query 里不能放 bool（aiohttp 只收 str/int/float），统一成 "true"/"false"
            params["success"] = "true" if success else "false"
        return await self._client.get(f"/job/{job_id}/executions", params=params)

    async def execute_job(self, job_id: str) -> Any:
        """Trigger the job immediately."""
        return await self._client.post(f"/job/{job_id}/execute")

    async def pause_job(self, job_id: str) -> Any:
        """Pause the job."""
        return await self._client.post(f"/job/{job_id}/pause")

    async def resume_job(self, job_id: str) -> Any:
        """Resume the job."""
        return await self._client.post(f"/job/{job_id}/resume")

    async def delete_job(self, job_id: str) -> None:
        """Delete the job (and its scheduler entry)."""
        await self._client.delete(f"/job/{job_id}")

    async def close(self):
        """Close the underlying HTTP client."""
        await self._client.close()
