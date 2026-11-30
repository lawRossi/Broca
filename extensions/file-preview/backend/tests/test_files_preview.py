"""Tests for GET /files/preview —— 文本预览 + 二进制 base64 预览。

背景：Web 文件浏览器点文件后弹窗取内容的唯一入口就是 `/files/preview`。
文本走默认 `encoding=text`，图片/音视频走 `encoding=base64`（`/files/raw` 只放行
白名单根目录里的媒体，浏览器浏览的是任意工作区路径，所以媒体必须走这里）。

Phase 4 起这 3 个端点住在 `file-preview` 扩展里，所以装配方式改成「核心 router +
本扩展 router」（`app/api/__init__.py` 生产里做的就是这两行）。新增的两条用例把
「扩展不装配 → 404」与「装配后挂在 /api 之下」明确钉住：这是「停用扩展即路由消失」
唯一可观测的证据。
"""

import base64

import pytest
from conftest import load_extension
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient

from app.api import files as files_api


@pytest.fixture
def ext_module():
    """扩展模块对象 —— 装配与 patch(`_PREVIEW_MAX_SIZE`) 必须打在同一个实例上。"""
    return load_extension()


def _build_client(ext_module, *, with_extension: bool) -> TestClient:
    """按生产顺序装配：核心 files router + （可选）扩展 router，整体挂在 /api。"""
    app = FastAPI()
    api = APIRouter()
    api.include_router(files_api.router)  # 共享端点：/files、/files/raw、/files/upload…
    if with_extension:
        # /files/info、/files/preview、/files/edit
        api.include_router(ext_module.router)
    app.include_router(api, prefix="/api")
    return TestClient(app)


@pytest.fixture
def client(ext_module):
    return _build_client(ext_module, with_extension=True)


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


def test_preview_respects_the_size_cap(client, tmp_path, monkeypatch, ext_module):
    """超过上限时既不给 preview 也不给 base64，只给 message（前端据此提示）。"""
    monkeypatch.setattr(ext_module, "_PREVIEW_MAX_SIZE", 8)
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


# ── Phase 4 新增：路由归属 ──────────────────────────────────────────────────


def test_route_absent_when_extension_disabled(ext_module, tmp_path, text_file):
    """停用（= 不装配）本扩展时预览端点必须 404，而核心列表端点仍 200。"""
    client = _build_client(ext_module, with_extension=False)

    assert client.get("/api/files/preview", params={"path": str(text_file)}).status_code == 404
    assert client.get("/api/files/info", params={"path": str(text_file)}).status_code == 404
    # 同一信任域里的共享端点不受影响
    assert client.get("/api/files", params={"path": str(tmp_path)}).status_code == 200


def test_mounted_under_api_prefix(client, ext_module, text_file):
    """扩展 router 自带 /files 前缀、不带 /api —— /api 由装配端统一加。"""
    # 装配后对外路径是 /api/files/preview（前端协议表就是这么调用的）
    assert client.get("/api/files/preview", params={"path": str(text_file)}).status_code == 200

    # 只挂扩展 router（不加 /api）时，扩展自己的路径口径是 /files/preview
    plain_app = FastAPI()
    plain_app.include_router(ext_module.router)
    plain = TestClient(plain_app)
    params = {"path": str(text_file)}
    assert plain.get("/files/preview", params=params).status_code == 200
    assert plain.get("/api/files/preview", params=params).status_code == 404
