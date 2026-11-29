"""Tests for GET /files/preview: 文本预览 + 二进制 base64 预览（文件浏览器修复）。

背景：Web 文件浏览器点文件后弹窗取内容的唯一入口就是 `/files/preview`。
文本走默认 `encoding=text`，图片/音视频走 `encoding=base64`（`/files/raw` 只放行
白名单根目录里的媒体，浏览器浏览的是任意工作区路径，所以媒体必须走这里）。
"""

import base64

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import files as files_api


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(files_api.router, prefix="/api")
    return TestClient(app)


@pytest.fixture
def text_file(tmp_path):
    p = tmp_path / "notes.md"
    p.write_text("# 标题\nbody\n", encoding="utf-8")
    return p


@pytest.fixture
def png_file(tmp_path):
    p = tmp_path / "pic.png"
    p.write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 8)
    return p


def test_text_preview_returns_content_and_mime(client, text_file):
    resp = client.get("/api/files/preview", params={"path": str(text_file)})
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["preview"] == "# 标题\nbody\n"
    assert data["truncated"] is False
    assert data["mime_type"] == "text/markdown"
    assert data["size"] == text_file.stat().st_size


def test_text_encoding_is_the_default(client, png_file):
    """默认行为必须保持不变（老的调用方不传 encoding）。"""
    resp = client.get("/api/files/preview", params={"path": str(png_file)})
    data = resp.json()["data"]
    # PNG 是二进制 → 文本预览给 null + message，而不是抛错
    assert data["preview"] is None
    assert "Binary" in data["message"]
    assert "content_base64" not in data


def test_base64_preview_returns_bytes_and_mime(client, png_file):
    resp = client.get("/api/files/preview", params={"path": str(png_file), "encoding": "base64"})
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert base64.b64decode(data["content_base64"]) == png_file.read_bytes()
    assert data["mime_type"] == "image/png"
    assert data["size"] == png_file.stat().st_size


def test_preview_respects_the_size_cap(client, tmp_path, monkeypatch):
    """超过上限时既不给 preview 也不给 base64，只给 message（前端据此提示）。"""
    monkeypatch.setattr(files_api, "_PREVIEW_MAX_SIZE", 8)
    big = tmp_path / "big.png"
    big.write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 32)

    for encoding in ("text", "base64"):
        data = client.get(
            "/api/files/preview", params={"path": str(big), "encoding": encoding}
        ).json()["data"]
        assert data["preview"] is None
        assert "content_base64" not in data
        assert "too large" in data["message"]


def test_missing_file_404(client, tmp_path):
    resp = client.get("/api/files/preview", params={"path": str(tmp_path / "nope.md")})
    assert resp.status_code == 404


def test_directory_400(client, tmp_path):
    resp = client.get("/api/files/preview", params={"path": str(tmp_path)})
    assert resp.status_code == 400
