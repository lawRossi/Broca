"""`GET /session/sessions` 的 `workspace` 范围筛选（VS Code「只看当前项目」开关）。

回归背景：抽屉以前是**前端**过滤已经拉到的那一页，于是「第 1 页被别的项目占满、
当前项目在第 2 页」时列表看起来是空的（total 还是全量）。改成服务端筛选后，
过滤必须发生在**分页之前**，total 也必须按筛选后的集合算 —— 这两条是这里的核心断言。
"""

import pytest

from app.api import session as session_api
from app.utils.workspace_scope import in_workspace_scope, normalize_path


class _Session:
    def __init__(self, session_id: str, workspace: str | None, description: str = ""):
        self.session_id = session_id
        self.workspace = workspace
        self.description = description

    def model_dump(self):
        return {"session_id": self.session_id, "workspace": self.workspace, "description": self.description}


class _FakeSessionService:
    def __init__(self, rows):
        self.rows = rows
        self.order_by = None

    async def get_batch(self, order_by=None, skip=None, limit=None):
        self.order_by = order_by
        return list(self.rows)


class _FakeRunnerManager:
    def get_status(self, session_id):
        return {"status": "none"}


ROWS = [
    _Session("s-root", "/ws/project", "root session"),
    _Session("s-inside", "/ws/project/packages/ui", "inside session"),
    _Session("s-sibling", "/ws/project2", "sibling session"),
    _Session("s-other", "/ws/other", "other session"),
    _Session("s-temp", "/srv/broca_session_abc", "temp workspace"),
]


def _patch(monkeypatch, rows=None):
    service = _FakeSessionService(rows if rows is not None else ROWS)
    monkeypatch.setattr(session_api, "get_session_service", lambda: service)
    monkeypatch.setattr(session_api, "RunnerManager", _FakeRunnerManager)
    return service


def _ids(response) -> list[str]:
    return [item["session_id"] for item in response.data["sessions"]]


@pytest.mark.asyncio
async def test_keeps_only_same_or_inside(monkeypatch):
    _patch(monkeypatch)
    response = await session_api.get_sessions(skip=0, limit=20, keyword=None, workspace="/ws/project")

    # 「相同或在其下」，且 /ws/project2 不能被前缀误判成 /ws/project
    assert _ids(response) == ["s-root", "s-inside"]
    assert response.data["total"] == 2


@pytest.mark.asyncio
async def test_filters_before_pagination(monkeypatch):
    """关键回归：第 1 页被别的项目占满时，「只看当前项目」不能是空的。"""
    rows = [_Session("s-other", "/ws/other"), _Session("s-other-2", "/ws/other"), _Session("s-mine", "/ws/project")]
    _patch(monkeypatch, rows)

    response = await session_api.get_sessions(skip=0, limit=1, keyword=None, workspace="/ws/project")

    assert _ids(response) == ["s-mine"]
    # total 是筛选后的总数（不是全量 3），前端分页才不会多出一页空页
    assert response.data["total"] == 1


@pytest.mark.asyncio
async def test_without_workspace_lists_everything(monkeypatch):
    _patch(monkeypatch)
    response = await session_api.get_sessions(skip=0, limit=20, keyword=None, workspace=None)

    assert response.data["total"] == len(ROWS)


@pytest.mark.asyncio
async def test_empty_workspace_param_is_not_a_filter(monkeypatch):
    """空串等于「没传」：前端关掉开关时不要莫名其妙筛成空列表。"""
    _patch(monkeypatch)
    response = await session_api.get_sessions(skip=0, limit=20, keyword=None, workspace="")

    assert response.data["total"] == len(ROWS)


@pytest.mark.asyncio
async def test_combines_with_keyword(monkeypatch):
    _patch(monkeypatch)
    response = await session_api.get_sessions(skip=0, limit=20, keyword="inside", workspace="/ws/project")

    assert _ids(response) == ["s-inside"]
    assert response.data["total"] == 1

    # 关键词命中但不在当前项目 → 不返回（两个筛选是「与」的关系）
    response = await session_api.get_sessions(skip=0, limit=20, keyword="other", workspace="/ws/project")
    assert _ids(response) == []


def test_scope_matching_edges():
    assert in_workspace_scope("/ws/project", "/ws/project") is True
    assert in_workspace_scope("/ws/project/a/b", "/ws/project") is True
    assert in_workspace_scope("/ws/project/", "/ws/project") is True
    assert in_workspace_scope("/ws/project2", "/ws/project") is False
    assert in_workspace_scope("/ws/project2/a", "/ws/project") is False
    assert in_workspace_scope("/ws/other", "/ws/project") is False
    assert in_workspace_scope(None, "/ws/project") is False
    assert in_workspace_scope("", "/ws/project") is False

    # Windows 风格分隔符与 POSIX 等价
    assert in_workspace_scope("C:\\ws\\project\\src", "C:/ws/project") is True
    assert normalize_path("C:\\ws\\project\\") == "C:/ws/project"
    assert normalize_path("/") == "/"
    assert normalize_path("   ") == ""
