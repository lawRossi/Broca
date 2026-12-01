"""会话工作区边界：`/files/{info,preview,edit}` 的 `session_id` 参数。

文件浏览页从聊天页 📂 进来时一直带着会话，于是**读取和保存都收敛在会话 workspace 内**：
不传 `session_id` 的调用（聊天页的消息附件预览走这条，附件常在 `~/.broca/uploads`）行为
与改造前逐字一致。

这里钉四件事（三个端点同一条口径，实现在 `app/utils/workspace_scope.py`）：
1. workspace 内的文件照常读写；
2. workspace 外的路径 → 403（含 `..` 绕行与软链接逃逸）；
3. 给了会话但解析不出 workspace（会话被删 / 目录被删 / DB 抖动）→ 403，而不是「什么都允许」；
4. 不带 `session_id` → 完全不受影响（老行为）；
"""

from pathlib import Path
from types import SimpleNamespace

import pytest
from conftest import load_extension
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient

from app.api import files as files_api


class _FakeSessionService:
    def __init__(self, workspace: str | None, *, boom: bool = False) -> None:
        self._workspace = workspace
        self._boom = boom

    async def get(self, session_id: str):
        if self._boom:
            raise RuntimeError("database is locked")
        return SimpleNamespace(workspace=self._workspace)


@pytest.fixture
def client(monkeypatch):
    """核心 router + 本扩展 router（与生产 `/api` 装配一致）。"""
    module = load_extension()
    app = FastAPI()
    api = APIRouter()
    api.include_router(files_api.router)
    api.include_router(module.router)
    app.include_router(api, prefix="/api")
    return TestClient(app)


@pytest.fixture
def workspace(tmp_path: Path) -> Path:
    ws = tmp_path / "project"
    ws.mkdir()
    (ws / "a.txt").write_text("inside", encoding="utf-8")
    return ws


@pytest.fixture
def outside(tmp_path: Path) -> Path:
    other = tmp_path / "project2"
    other.mkdir()
    (other / "secret.txt").write_text("nope", encoding="utf-8")
    return other


def _patch(monkeypatch: pytest.MonkeyPatch, service: _FakeSessionService) -> None:
    import broca.session.service as session_service

    monkeypatch.setattr(session_service, "get_session_service", lambda: service)


def _as_session(monkeypatch: pytest.MonkeyPatch, workspace: Path) -> None:
    _patch(monkeypatch, _FakeSessionService(str(workspace)))


def _calls(client: TestClient, path: Path, session_id: str | None):
    """三个端点各打一次（同一份边界逻辑三条路径都要覆盖）。"""
    params = {"session_id": session_id} if session_id else {}
    return {
        "info": client.get("/api/files/info", params={"path": str(path), **params}),
        "preview": client.get("/api/files/preview", params={"path": str(path), **params}),
        "edit": client.put("/api/files/edit", params={"path": str(path), **params}, json={"content": "x"}),
    }


def test_inside_the_workspace_still_works(client, monkeypatch, workspace: Path):
    _as_session(monkeypatch, workspace)

    responses = _calls(client, workspace / "a.txt", "s-1")

    assert responses["info"].status_code == 200
    assert responses["preview"].json()["data"]["preview"] == "inside"
    assert responses["edit"].status_code == 200
    assert (workspace / "a.txt").read_text(encoding="utf-8") == "x"


def test_outside_the_workspace_is_forbidden(client, monkeypatch, workspace: Path, outside: Path):
    _as_session(monkeypatch, workspace)

    for target in (outside / "secret.txt", workspace / ".." / "project2" / "secret.txt"):
        responses = _calls(client, Path(target), "s-1")
        for name, response in responses.items():
            assert response.status_code == 403, name
            assert "会话工作区" in response.json()["detail"]
    # 403 必须发生在写盘之前
    assert (outside / "secret.txt").read_text(encoding="utf-8") == "nope"


def test_symlink_escaping_the_workspace_is_forbidden(client, monkeypatch, workspace: Path, outside: Path):
    link = workspace / "escape.txt"
    try:
        link.symlink_to(outside / "secret.txt")
    except (OSError, NotImplementedError):
        pytest.skip("symlinks unavailable")
    _as_session(monkeypatch, workspace)

    responses = _calls(client, link, "s-1")

    for name, response in responses.items():
        assert response.status_code == 403, name


def test_session_without_a_usable_workspace_is_forbidden(client, monkeypatch, tmp_path: Path):
    """会话被删 / workspace 目录已删 / DB 抖动：一律 403，绝不退回「什么都允许」。"""
    for service in (
        _FakeSessionService(None),
        _FakeSessionService(str(tmp_path / "gone")),
        _FakeSessionService(str(tmp_path), boom=True),
    ):
        _patch(monkeypatch, service)
        responses = _calls(client, tmp_path / "a.txt", "s-1")
        for name, response in responses.items():
            assert response.status_code == 403, name


def test_without_session_id_nothing_is_bounded(client, monkeypatch, workspace: Path, outside: Path):
    """不带会话的调用（消息附件预览等）行为不变：workspace 外的文件照常可读。"""
    _as_session(monkeypatch, workspace)

    responses = _calls(client, outside / "secret.txt", None)

    assert responses["info"].status_code == 200
    assert responses["preview"].json()["data"]["preview"] == "nope"
    assert responses["edit"].status_code == 200
