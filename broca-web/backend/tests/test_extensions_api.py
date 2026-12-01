"""Task 2.2 — 扩展管理 REST（`GET /api/extensions`、`PUT /api/extensions/{id}`）。

隔离要求（仓库 AGENTS.md）：绝不读写真实的 `~/.broca` 或 `broca-web/backend/extensions.json`。
- 状态文件：把 `app.extensions.state.extensions_state_path` monkeypatch 到 `tmp_path`；
  另有一条 autouse 兜底断言，任何用例跑完真实状态文件都必须原封不动。
- 扩展根目录：`ExtensionHost(root=tests/fixtures)`，并通过 monkeypatch 把
  `get_extension_host()` 指向它（管理面本身是核心路由，不经过扩展装配）。
"""

from __future__ import annotations

import json
import shutil
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import extensions as extensions_api
from app.extensions import host as extension_host
from app.extensions import state as extension_state
from app.extensions.host import ExtensionHost

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"
DEMO_ID = "ext-demo"

SUMMARY_KEYS = {
    "id",
    "name",
    "version",
    "loading",
    "hosts",
    "description",
    "enabled",
    "error",
    "has_backend",
}


@pytest.fixture(autouse=True)
def guard_real_state_file() -> Iterator[Path]:
    """兜底：任何用例都不得改动真实的 extensions.json。"""
    real_path = extension_state.extensions_state_path()
    before = (real_path.exists(), real_path.read_bytes() if real_path.exists() else b"")
    yield real_path
    after = (real_path.exists(), real_path.read_bytes() if real_path.exists() else b"")
    assert after == before, f"测试污染了真实状态文件: {real_path}"


@pytest.fixture
def state_path(tmp_path, monkeypatch) -> Path:
    """把状态文件重定向到 tmp_path（不存在，由 PUT 创建）。"""
    target = tmp_path / "extensions.json"
    monkeypatch.setattr(extension_state, "extensions_state_path", lambda: target)
    return target


def _client(monkeypatch, root: Path) -> TestClient:
    host = ExtensionHost(root=root, enabled_resolver=lambda _extension_id: True)
    monkeypatch.setattr(extension_host, "get_extension_host", lambda: host)
    app = FastAPI()
    app.include_router(extensions_api.router, prefix="/api")
    return TestClient(app)


@pytest.fixture
def client(state_path, monkeypatch) -> TestClient:
    return _client(monkeypatch, FIXTURES_DIR)


def test_list_extensions_includes_fixture_extension(client):
    resp = client.get("/api/extensions")
    assert resp.status_code == 200
    body = resp.json()
    assert body["code"] == 200

    extensions = body["data"]["extensions"]
    # fixtures 根目录里还有 ext-capabilities（Phase 1 平台能力集成 fixture）；
    # 列表顺序 = 目录名排序，两者都必须被列出（不是"只列 ext-demo"）。
    assert [item["id"] for item in extensions] == ["ext-capabilities", DEMO_ID]

    item = next(entry for entry in extensions if entry["id"] == DEMO_ID)
    assert set(item) == SUMMARY_KEYS
    assert item["name"] == "扩展示例"
    assert item["version"] == "0.1.0"
    assert item["loading"] == "builtin"
    assert item["hosts"] == ["web", "vscode"]
    assert item["description"]
    # 从未写过 override → 默认启用
    assert item["enabled"] is True
    assert item["error"] is None
    assert item["has_backend"] is True


def test_put_extension_writes_state_file(client, state_path):
    assert not state_path.exists()

    resp = client.put(f"/api/extensions/{DEMO_ID}", json={"enabled": False})
    assert resp.status_code == 200
    assert resp.json()["data"] == {"id": DEMO_ID, "enabled": False, "restartRequired": True}

    stored = json.loads(state_path.read_text(encoding="utf-8"))
    assert stored == {"extensions": {DEMO_ID: {"enabled": False}}}

    # 管理面不受扩展启停影响：停用后列表仍可读，且如实反映 enabled=false
    listed = client.get("/api/extensions").json()["data"]["extensions"]
    by_id = {item["id"]: item for item in listed}
    assert by_id[DEMO_ID]["enabled"] is False
    assert by_id["ext-capabilities"]["enabled"] is True  # 别的扩展不受影响


def test_put_unknown_extension_returns_404_and_does_not_write(client, state_path):
    resp = client.put("/api/extensions/no-such-ext", json={"enabled": False})
    assert resp.status_code == 404
    assert not state_path.exists()


def test_put_is_idempotent(client, state_path):
    for _ in range(2):
        resp = client.put(f"/api/extensions/{DEMO_ID}", json={"enabled": False})
        assert resp.status_code == 200
        assert resp.json()["data"]["enabled"] is False

    stored = json.loads(state_path.read_text(encoding="utf-8"))
    assert stored == {"extensions": {DEMO_ID: {"enabled": False}}}


def test_put_rejects_non_boolean_enabled(client, state_path):
    resp = client.put(f"/api/extensions/{DEMO_ID}", json={"enabled": "maybe"})
    assert resp.status_code == 422
    assert not state_path.exists()


def test_list_reports_load_error_without_500(tmp_path, state_path, monkeypatch):
    """单个扩展 import 失败 → 只体现在 error 字段，列表仍 200。"""
    root = tmp_path / "extensions"
    broken = root / "ext-broken"
    (broken / "backend").mkdir(parents=True)
    broken.joinpath("extension.json").write_text(
        json.dumps(
            {
                "id": "ext-broken",
                "name": "坏的扩展",
                "version": "0.0.1",
                "apiVersion": 1,
                "loading": "builtin",
                "backend": {"entry": "backend/extension.py"},
            }
        ),
        encoding="utf-8",
    )
    broken.joinpath("backend", "extension.py").write_text("import module_that_does_not_exist\n", encoding="utf-8")

    resp = _client(monkeypatch, root).get("/api/extensions")
    assert resp.status_code == 200
    items = resp.json()["data"]["extensions"]
    assert [item["id"] for item in items] == ["ext-broken"]
    assert items[0]["error"] is not None
    assert "import failed" in items[0]["error"]


def _write_front_only(root: Path) -> Path:
    """写一个纯前端扩展目录（没有 backend.entry，形状与 extensions/screenshot 一致）。"""
    directory = root / "ext-front-only"
    directory.mkdir(parents=True)
    directory.joinpath("extension.json").write_text(
        json.dumps(
            {
                "id": "ext-front-only",
                "name": "纯前端扩展",
                "version": "1.0.0",
                "apiVersion": 1,
                "loading": "builtin",
                "hosts": ["web", "vscode"],
                "description": "只有前端贡献，没有后端路由",
            }
        ),
        encoding="utf-8",
    )
    return directory


def test_list_includes_pure_frontend_extension(tmp_path, state_path, monkeypatch):
    """纯前端扩展必须出现在列表里（`has_backend:false`）。

    计划 Task 2.2-AC1 的口径是「列表长度 = 扩展目录数量」；把纯前端扩展丢掉会让
    设置页的截图开关点了没反应（Phase 6 端到端第 12 步）。
    """
    root = tmp_path / "extensions"
    root.mkdir()
    _write_front_only(root)
    shutil.copytree(FIXTURES_DIR / DEMO_ID, root / DEMO_ID)

    client = _client(monkeypatch, root)
    items = client.get("/api/extensions").json()["data"]["extensions"]

    assert [item["id"] for item in items] == ["ext-demo", "ext-front-only"]
    front_only = items[1]
    assert set(front_only) == SUMMARY_KEYS
    assert front_only["has_backend"] is False
    assert front_only["enabled"] is True
    assert items[0]["has_backend"] is True


def test_put_pure_frontend_extension_persists_state(tmp_path, state_path, monkeypatch):
    """纯前端扩展的启停也必须落到后端（真源），否则「跨重启保持」不成立。"""
    root = tmp_path / "extensions"
    root.mkdir()
    _write_front_only(root)

    client = _client(monkeypatch, root)
    resp = client.put("/api/extensions/ext-front-only", json={"enabled": False})
    assert resp.status_code == 200
    assert resp.json()["data"] == {
        "id": "ext-front-only",
        "enabled": False,
        "restartRequired": True,
    }

    stored = json.loads(state_path.read_text(encoding="utf-8"))
    assert stored == {"extensions": {"ext-front-only": {"enabled": False}}}

    listed = client.get("/api/extensions").json()["data"]["extensions"]
    assert listed[0]["enabled"] is False
