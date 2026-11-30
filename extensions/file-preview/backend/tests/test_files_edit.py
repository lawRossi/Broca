"""Tests for PUT /files/edit —— 文件浏览器「编辑」能力的后端契约。

重构后前端一度丢掉了编辑入口，`editFile` op 也从未被调用过，于是没人发现
「path 必须作为 query 参数」这件事：`PUT /files/edit?path=…` + body `{content}`。
本文件把这个契约钉住（前端协议表据此把 path 编码进 URL）。

Phase 4 起 `/files/edit` 与 `/files/preview` 一起住在 `file-preview` 扩展里，
所以装配 fixture 同时挂核心 router 与扩展 router（与生产一致）。
"""

import pytest
from conftest import load_extension
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient

from app.api import files as files_api


@pytest.fixture
def client():
    app = FastAPI()
    api = APIRouter()
    api.include_router(files_api.router)
    api.include_router(load_extension().router)
    app.include_router(api, prefix="/api")
    return TestClient(app)


@pytest.fixture
def target(tmp_path):
    p = tmp_path / "notes.md"
    p.write_text("old\n", encoding="utf-8")
    return p


def test_edit_writes_content_and_reports_new_size(client, target):
    resp = client.put(
        "/api/files/edit",
        params={"path": str(target)},
        json={"content": "new content\n"},
    )
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["size"] == len("new content\n".encode())
    assert data["modified_time"] > 0
    assert target.read_text(encoding="utf-8") == "new content\n"


def test_edit_round_trips_through_preview(client, target):
    client.put("/api/files/edit", params={"path": str(target)}, json={"content": "saved\n"})
    preview = client.get("/api/files/preview", params={"path": str(target)}).json()["data"]
    assert preview["preview"] == "saved\n"


def test_path_must_be_a_query_param(client, target):
    """点击证据：path 只放 body 会 422 —— 前端协议表必须把 path 编码进 URL。"""
    resp = client.put("/api/files/edit", json={"path": str(target), "content": "x"})
    assert resp.status_code == 422


def test_missing_file_404(client, tmp_path):
    resp = client.put(
        "/api/files/edit",
        params={"path": str(tmp_path / "nope.md")},
        json={"content": "x"},
    )
    assert resp.status_code == 404


def test_directory_400(client, tmp_path):
    resp = client.put("/api/files/edit", params={"path": str(tmp_path)}, json={"content": "x"})
    assert resp.status_code == 400


def test_oversized_content_400(client, target):
    payload = "a" * (10 * 1024 * 1024 + 1)
    resp = client.put("/api/files/edit", params={"path": str(target)}, json={"content": payload})
    assert resp.status_code == 400
    assert "too large" in resp.json()["detail"]
