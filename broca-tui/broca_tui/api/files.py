"""附件上传门面（``POST /api/files/upload``）。

与 Web 端同一条链路：浏览器里 ``attachmentAdapter.upload(file)`` →
``POST /api/files/upload`` → 后端落盘 ``<broca_home>/uploads/YYYYMMDD/`` →
返回 ``{name, url, path, local_path, size, type, sha256}``。TUI 复刻这一步，
**不是**因为 TUI 拿不到本地路径（它当然拿得到），而是为了让三端产生完全一致的
``data.files`` 形状：后端据此编出 ``ref://`` 媒体引用，远端 TUI（连的是另一台机器
上的 backend）也能用。

上传完的文件由后端按日期目录保留 2 天（``_UPLOAD_RETENTION_DAYS``），与 Web 一致。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, Optional

from broca_tui.api.client import APIClient
from broca_tui.core.attachments import (
    MAX_UPLOAD_BYTES,
    AttachmentTooLargeError,
    guess_mime,
)

__all__ = ["FilesAPI", "AttachmentTooLargeError"]


class FilesAPI:
    """附件上传（只做 upload，没有列表/删除）。"""

    def __init__(self, client: Optional[APIClient] = None):
        """Initialize.

        Args:
            client: 注入的 ``APIClient``（测试用）；``None`` 时自建一个，
                由 :meth:`close`（或调用方的 ``finally``）负责关闭。
        """
        self._client = client or APIClient()

    async def upload_path(self, path: str | Path) -> Dict[str, Any]:
        """上传磁盘上的一个文件。

        Args:
            path: 本地文件路径。

        Returns:
            后端返回的上传元数据（直接就是消息 ``files`` 里要的那一项）。

        Raises:
            AttachmentTooLargeError: 超过后端 50 MB 上限（本地先拦，省一次白跑）。
            FileNotFoundError: 文件已不存在。
            aiohttp.ClientError: 后端拒绝（类型不在白名单 / 413 / 5xx）。
        """
        file_path = Path(path).expanduser()
        if not file_path.is_file():
            raise FileNotFoundError(f"文件不存在：{file_path}")
        size = file_path.stat().st_size
        if size > MAX_UPLOAD_BYTES:
            raise AttachmentTooLargeError(
                f"文件超过 {MAX_UPLOAD_BYTES // (1024 * 1024)} MB 上限：{file_path.name}"
            )
        return await self._upload(file_path.name, file_path.read_bytes(), guess_mime(file_path))

    async def upload_bytes(
        self, name: str, content: bytes, mime: Optional[str] = None
    ) -> Dict[str, Any]:
        """上传内存里的字节（剪贴板截图走这条：没有落盘的必要）。

        Args:
            name: 文件名（后缀决定后端白名单判定，截图用 ``pasted-<ts>.png``）。
            content: 文件内容。
            mime: MIME 类型；缺省按文件名推断。
        """
        if len(content) > MAX_UPLOAD_BYTES:
            raise AttachmentTooLargeError(
                f"内容超过 {MAX_UPLOAD_BYTES // (1024 * 1024)} MB 上限：{name}"
            )
        return await self._upload(name, content, mime or guess_mime(name))

    async def _upload(
        self, filename: str, content: bytes, content_type: str
    ) -> Dict[str, Any]:
        data = await self._client._request_multipart(
            "/files/upload",
            filename=filename,
            content=content,
            content_type=content_type,
        )
        if not isinstance(data, dict) or not data.get("path"):
            # 后端契约变了（例如以后改成返回任务 id）：别把半成品塞进消息，
            # 否则 ``ref://`` 编码会在物化阶段才失败，用户只看到「模型没回应」。
            raise ValueError(f"上传响应缺少必要字段：{data!r}")
        return data

    async def close(self) -> None:
        """关闭底层 HTTP session。"""
        await self._client.close()

    async def __aenter__(self) -> "FilesAPI":
        return self

    async def __aexit__(self, *args) -> None:
        await self.close()
