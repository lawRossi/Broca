"""Task management API client.

对齐 ``broca-web/backend/app/api/task.py``（前缀 ``/task``）：
列表 / 详情（含评论与子任务）/ 创建 / 更新 / 删除 / 评论。

只做 HTTP 与参数拼装，不持有状态（状态在 ``stores/task_store.py``）。
"""

from __future__ import annotations

from typing import Any, Dict, Optional

from broca_tui.api.client import APIClient


class TaskAPI:
    """Task REST API 客户端。"""

    def __init__(self, client: Optional[APIClient] = None):
        """Initialize task API.

        Args:
            client: APIClient instance. Creates a new one if not provided.
        """
        self._client = client or APIClient()

    async def list_tasks(
        self,
        skip: int = 0,
        limit: int = 20,
        status: Optional[str] = None,
        priority: Optional[str] = None,
        assignee: Optional[str] = None,
        session_id: Optional[str] = None,
        parent_id: Optional[str] = None,
        keyword: Optional[str] = None,
        order_by: str = "created_at desc",
    ) -> Dict[str, Any]:
        """Get task list.

        Returns:
            Dict with ``tasks`` list, ``total``, ``skip`` and ``limit``.
        """
        params: Dict[str, Any] = {"skip": skip, "limit": limit, "order_by": order_by}
        if status:
            params["status"] = status
        if priority:
            params["priority"] = priority
        if assignee:
            params["assignee"] = assignee
        if session_id:
            params["session_id"] = session_id
        if parent_id:
            params["parent_id"] = parent_id
        if keyword:
            params["keyword"] = keyword
        return await self._client.get("/task/tasks", params=params)

    async def get_task_detail(
        self, task_id: str, include_comments: bool = True
    ) -> Dict[str, Any]:
        """Get one task with its comments and child tasks.

        ``include_comments`` 必须序列化成 ``"true"/"false"``：aiohttp 的 query
        params 只接受 ``str`` / ``int`` / ``float``，直接塞 ``bool`` 会在发请求前
        抛 ``Invalid variable type: value should be str, int or float, got True``
        ——详情页因此永远打不开（列表页不带 query 布尔值，所以只有点进详情才炸）。
        """
        return await self._client.get(
            f"/task/{task_id}",
            params={"include_comments": "true" if include_comments else "false"},
        )

    async def search_tasks(
        self,
        query: str,
        session_id: Optional[str] = None,
        skip: int = 0,
        limit: int = 20,
    ) -> Dict[str, Any]:
        """Full-text-ish search (``GET /task/search``)."""
        params: Dict[str, Any] = {"query": query, "skip": skip, "limit": limit}
        if session_id:
            params["session_id"] = session_id
        return await self._client.get("/task/search", params=params)

    async def create_task(
        self,
        name: str,
        description: str,
        **fields: Any,
    ) -> Dict[str, Any]:
        """Create a task (``name`` / ``description`` are required by the backend)."""
        data: Dict[str, Any] = {"name": name, "description": description}
        data.update({key: value for key, value in fields.items() if value is not None})
        return await self._client.post("/task/", data=data)

    async def update_task(self, task_id: str, **fields: Any) -> None:
        """Patch the writable fields of a task."""
        await self._client.put(f"/task/{task_id}", data=dict(fields))

    async def delete_task(self, task_id: str) -> None:
        """Delete a task."""
        await self._client.delete(f"/task/{task_id}")

    async def add_comment(
        self, task_id: str, author: str, content: str
    ) -> Dict[str, Any]:
        """Append a comment to a task."""
        return await self._client.post(
            f"/task/{task_id}/comments",
            data={"author": author, "content": content},
        )

    async def close(self):
        """Close the underlying HTTP client."""
        await self._client.close()
