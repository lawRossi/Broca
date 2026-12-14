"""``FilesAPI``（附件上传门面）的回归测试。

三件事必须钉住：

1. 走的是 **multipart** 通道（``APIClient._request_multipart``），不是 JSON 的
   ``_request`` —— 后者会把附件塞进请求体的 JSON 里，后端只会回 422；
2. 后端返回的 ``local_path`` / ``sha256`` 原样透传（消息里的 ``ref://`` 靠它取数，
   丢一个字段就会在物化阶段才报「本地媒体文件不存在」）；
3. 本地就拦的错误（超限 / 文件不存在 / 响应缺字段）以明确异常抛出，而不是返回一个
   半成品字典让消息带着坏附件发出去。

一律不联网：``_request_multipart`` 被打成替身。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from broca_tui.api.client import APIClient
from broca_tui.api.files import AttachmentTooLargeError, FilesAPI

pytestmark = pytest.mark.asyncio


def _response(name: str, path: str) -> dict[str, Any]:
    return {
        "name": name,
        "url": f"/api/files/raw?path={path}",
        "path": path,
        "local_path": path,
        "size": 42,
        "type": "image/png",
        "sha256": "abc123",
    }


@pytest.fixture
def upload_calls() -> list[dict[str, Any]]:
    return []


@pytest.fixture(autouse=True)
def patched_upload(upload_calls, monkeypatch):
    """把 multipart 请求换成记录调用 + 返回后端形状。"""

    async def _fake(self, path: str, *, filename: str, content: bytes, content_type: str):
        upload_calls.append(
            {
                "path": path,
                "filename": filename,
                "content": content,
                "content_type": content_type,
            }
        )
        return _response(filename, f"/uploads/{filename}")

    monkeypatch.setattr(APIClient, "_request_multipart", _fake)


async def test_upload_path_uses_multipart_and_returns_backend_meta(
    tmp_path: Path, upload_calls
):
    target = tmp_path / "shot.png"
    target.write_bytes(b"png-bytes")

    async with FilesAPI() as api:
        data = await api.upload_path(target)

    assert len(upload_calls) == 1
    call = upload_calls[0]
    assert call["path"] == "/files/upload"
    assert call["filename"] == "shot.png"
    assert call["content"] == b"png-bytes"
    assert call["content_type"] == "image/png"
    # ref 取数依赖这两个字段，必须原样透传
    assert data["local_path"] == "/uploads/shot.png"
    assert data["sha256"] == "abc123"


async def test_upload_bytes_names_the_pasted_image(upload_calls):
    """剪贴板截图没有落盘，直接从内存上传（名字决定后端白名单判定）。"""
    async with FilesAPI() as api:
        data = await api.upload_bytes("pasted-1700000000000.png", b"img")

    assert upload_calls[0]["filename"] == "pasted-1700000000000.png"
    assert upload_calls[0]["content_type"] == "image/png"
    assert data["type"] == "image/png"


async def test_missing_file_raises_without_request(tmp_path: Path, upload_calls):
    async with FilesAPI() as api:
        with pytest.raises(FileNotFoundError):
            await api.upload_path(tmp_path / "nope.png")
    assert upload_calls == []


async def test_oversize_is_rejected_locally(tmp_path: Path, upload_calls, monkeypatch):
    """本地先量一次大小，不让 50 MB 白传一遍再吃 413。"""
    import broca_tui.api.files as files_module

    monkeypatch.setattr(files_module, "MAX_UPLOAD_BYTES", 4)
    target = tmp_path / "big.png"
    target.write_bytes(b"12345")

    async with FilesAPI() as api:
        with pytest.raises(AttachmentTooLargeError):
            await api.upload_path(target)
    assert upload_calls == []


async def test_response_without_path_is_an_error(monkeypatch, upload_calls):
    """后端契约变化（响应缺 ``path``）不能被当成成功悄悄塞进消息。"""

    async def _broken(self, path: str, *, filename: str, content: bytes, content_type: str):
        return {"name": filename}

    monkeypatch.setattr(APIClient, "_request_multipart", _broken)

    async with FilesAPI() as api:
        with pytest.raises(ValueError):
            await api.upload_bytes("a.png", b"x")


async def test_close_closes_injected_client():
    """自建/注入的 session 都要能被关掉（否则 aiohttp 报 Unclosed client session）。"""
    client = APIClient()
    api = FilesAPI(client)
    await api.close()
    assert client._session is None or client._session.closed
