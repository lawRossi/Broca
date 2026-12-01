"""`GET /api/files?session_id=…` 的默认目录 = 会话 workspace，**且浏览被限制在它内部**。

回归背景（用户可见）：从聊天页 📂 进文件预览，默认目录是 **uvicorn 进程 cwd**，不是当前
会话的项目目录 —— 因为前端只发 `listFiles({ path: '.' })`，而 `/files` 把 `'.'` 直接当成
`Path.cwd()`。workspace 是服务端字段（`Session.workspace`），所以换算必须发生在这里。

锁死的语义：
1. `path` 缺省 / `'.'` + `session_id` → 会话 workspace；
2. 显式 `path` 永远优先（浏览子目录、面包屑、返回上级都不该被 workspace 改写）；
3. **边界**：带 `session_id` 时目标必须在 workspace 内（`..`、软链接、绝对路径越界都 403），
   workspace 根本身允许；根目录的 `parent_path` 为 null（前端据此禁用「‹ 返回」）；
4. 带了 `session_id` 却解析不出 workspace（会话不存在 / workspace 已删 / DB 抖动）→ 403，
   **绝不退回 cwd**（退回 cwd 正是这次要修的老 bug）；
5. 不带 `session_id` 时行为与改造前逐字一致（浏览后端 cwd，无边界）。

测试只接 `files` 的 router（不装任何扩展、不连真 DB）：会话查询被 monkeypatch 成假服务，
**不碰真实 `~/.broca/` 的 SQLite**。
"""

from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient

from app.api import files as files_api


class _FakeSessionService:
    """只实现 `list_files` 用到的那一个方法（`get`）。"""

    def __init__(self, workspace: str | None, *, boom: bool = False) -> None:
        self._workspace = workspace
        self._boom = boom
        self.calls: list[str] = []

    async def get(self, session_id: str):
        self.calls.append(session_id)
        if self._boom:
            raise RuntimeError("database is locked")
        return SimpleNamespace(workspace=self._workspace)


def _client() -> TestClient:
    app = FastAPI()
    api = APIRouter()
    api.include_router(files_api.router)
    app.include_router(api, prefix="/api")
    return TestClient(app)


@pytest.fixture
def project(tmp_path: Path) -> Path:
    """一个可浏览的「会话 workspace」目录。"""
    workspace = tmp_path / "project"
    workspace.mkdir()
    (workspace / "a.txt").write_text("hi", encoding="utf-8")
    (workspace / "src").mkdir()
    return workspace


@pytest.fixture
def outside(tmp_path: Path) -> Path:
    """边界外的邻居目录：名字必须能「拼接命中」的那个坑也要覆盖（project2）。"""
    neighbour = tmp_path / "project2"
    neighbour.mkdir()
    (neighbour / "secret.txt").write_text("nope", encoding="utf-8")
    return neighbour


def _patch_service(monkeypatch: pytest.MonkeyPatch, service: _FakeSessionService) -> _FakeSessionService:
    import broca.session.service as session_service

    monkeypatch.setattr(session_service, "get_session_service", lambda: service)
    return service


def _names(payload: dict) -> list[str]:
    return [item["name"] for item in payload["data"]["files"]]


def test_session_workspace_is_the_default_dir(monkeypatch: pytest.MonkeyPatch, project: Path):
    """`session_id` 一给，`'.'` 就等价于「这个会话的 workspace」。"""
    service = _patch_service(monkeypatch, _FakeSessionService(str(project)))

    for params in ({"session_id": "s-1"}, {"session_id": "s-1", "path": "."}):
        body = _client().get("/api/files", params=params).json()
        assert body["code"] == 200
        assert body["data"]["current_path"] == str(project.resolve())
        assert "a.txt" in _names(body)

    assert service.calls == ["s-1", "s-1"]


def test_explicit_path_still_wins(monkeypatch: pytest.MonkeyPatch, project: Path):
    """显式目录优先：进子目录 / 点面包屑不能被 workspace 覆盖。"""
    _patch_service(monkeypatch, _FakeSessionService(str(project)))

    body = _client().get("/api/files", params={"session_id": "s-1", "path": str(project / "src")}).json()

    assert body["data"]["current_path"] == str((project / "src").resolve())


def test_without_session_id_the_cwd_behavior_is_unchanged(monkeypatch: pytest.MonkeyPatch, project: Path):
    """老行为逐字保留：没有 `session_id` 时 `'.'` 仍是后端 cwd（会话服务一次都不查）。"""
    service = _patch_service(monkeypatch, _FakeSessionService(str(project)))

    body = _client().get("/api/files").json()

    assert body["data"]["current_path"] == str(Path.cwd())
    assert service.calls == []


def test_workspace_root_has_no_parent(monkeypatch: pytest.MonkeyPatch, project: Path):
    """workspace 根目录不给父目录：前端「‹ 返回」直接禁用，一步都爬不出去。"""
    _patch_service(monkeypatch, _FakeSessionService(str(project)))

    body = _client().get("/api/files", params={"session_id": "s-1"}).json()

    assert body["data"]["parent_path"] is None


def test_root_path_is_reported_as_the_boundary(monkeypatch: pytest.MonkeyPatch, project: Path):
    """`root_path` = 浏览边界（面包屑据此裁掉越界祖先）；没有会话时为空。"""
    _patch_service(monkeypatch, _FakeSessionService(str(project)))

    bounded = _client().get("/api/files", params={"session_id": "s-1", "path": str(project / "src")}).json()
    assert bounded["data"]["root_path"] == str(project.resolve())

    unbounded = _client().get("/api/files").json()
    assert unbounded["data"]["root_path"] is None


def test_parent_is_reported_inside_the_workspace(monkeypatch: pytest.MonkeyPatch, project: Path):
    """子目录仍能返回上一级（父目录还在边界内时照常给）。"""
    _patch_service(monkeypatch, _FakeSessionService(str(project)))

    body = _client().get("/api/files", params={"session_id": "s-1", "path": str(project / "src")}).json()

    assert body["data"]["parent_path"] == str(project.resolve())


def test_path_outside_the_workspace_is_rejected(
    monkeypatch: pytest.MonkeyPatch, project: Path, outside: Path, tmp_path: Path
):
    """边界：邻居目录 / 上一级 / `..` 绕行一律 403（`project2` 覆盖裸 startswith 的坑）。"""
    _patch_service(monkeypatch, _FakeSessionService(str(project)))

    for target in (outside, tmp_path, project / ".." / "project2", Path("/")):
        response = _client().get("/api/files", params={"session_id": "s-1", "path": str(target)})
        assert response.status_code == 403, target
        assert "会话工作区" in response.json()["detail"]


def test_symlink_escaping_the_workspace_is_rejected(monkeypatch: pytest.MonkeyPatch, project: Path, outside: Path):
    """软链接按**真实路径**判定：workspace 里指到外面的链接不能当后门。"""
    link = project / "escape"
    try:
        link.symlink_to(outside, target_is_directory=True)
    except (OSError, NotImplementedError):  # 某些平台/CI 不允许建软链
        pytest.skip("symlinks unavailable")
    _patch_service(monkeypatch, _FakeSessionService(str(project)))

    response = _client().get("/api/files", params={"session_id": "s-1", "path": str(link)})

    assert response.status_code == 403


def test_unknown_session_is_rejected_not_silently_cwd(monkeypatch: pytest.MonkeyPatch):
    """会话不存在（或没 workspace）→ 403，而不是悄悄退回 cwd。"""
    _patch_service(monkeypatch, _FakeSessionService(None))

    response = _client().get("/api/files", params={"session_id": "ghost"})

    assert response.status_code == 403
    assert "会话工作区" in response.json()["detail"]


def test_missing_workspace_dir_is_rejected(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    """workspace 记录还在但目录已被删 → 403（退回 cwd 会把用户带进服务器目录）。"""
    _patch_service(monkeypatch, _FakeSessionService(str(tmp_path / "gone")))

    response = _client().get("/api/files", params={"session_id": "s-1"})

    assert response.status_code == 403


def test_session_lookup_errors_are_rejected_but_do_not_500(monkeypatch: pytest.MonkeyPatch):
    """DB 抖动 → 403（受控错误），既不是 500 也不是「什么都允许」的 cwd。"""
    _patch_service(monkeypatch, _FakeSessionService("/nope", boom=True))

    response = _client().get("/api/files", params={"session_id": "s-1"})

    assert response.status_code == 403
