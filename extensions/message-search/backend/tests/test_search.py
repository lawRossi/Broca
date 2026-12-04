"""message-search 扩展后端路由的回归测试（Task 4.2）。

迁移背景：这两个端点原本在 `broca-web/backend/app/api/session.py` 里，现已搬到
`extensions/message-search/backend/extension.py`，由 `ExtensionHost` 按文件路径加载，
装配时加 `extension.json` 里的 `backend.prefix`（`/session`），再整体挂到 `/api`。

这里的装配方式是**生产装配的逐行搬演**（`app/api/__init__.py`）：核心 session router
先注册、扩展 router 后注册，两者都在 `/api` 之下 —— 顺序反过来才可能「扩扩展抢占核心
路径」，所以要用例显式锁定。

注意：mock 必须打**扩展模块**的属性（`ext_module.get_session_service`）——扩展在 import
时 `from broca.session.service import get_session_service` 绑定到自己的模块命名空间，
patch `app.api.session` 的同名 factory 对扩展毫无影响（那样测试会去连真实 DB）。
核心路由的 fake 则相反，patch `app.api.session` 上的同名 factory。
"""

import importlib.util
import json
import sys
from pathlib import Path

import pytest
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient

from app.api import session as session_api

EXT_DIR = Path(__file__).resolve().parents[2]  # extensions/message-search
EXT_ENTRY = EXT_DIR / "backend" / "extension.py"


# --------------------------------------------------------------------------- #
# 装配
# --------------------------------------------------------------------------- #


def _load_extension_module():
    """按文件路径加载扩展模块（目录名含连字符，不能当包名）。"""
    module_name = "broca_ext_message_search_under_test"
    sys.modules.pop(module_name, None)
    spec = importlib.util.spec_from_file_location(module_name, EXT_ENTRY)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def ext_module():
    return _load_extension_module()


def _manifest_prefix() -> str:
    """扩展声明的公共前缀 —— 顺带锁定 extension.json 的 `backend.prefix`。"""
    manifest = json.loads((EXT_DIR / "extension.json").read_text(encoding="utf-8"))
    return manifest["backend"]["prefix"]


def _build_client(ext_module, *, mount_extension: bool) -> TestClient:
    """与 `app/api/__init__.py` 一致：核心 router 先、扩展 router 后，整体挂 `/api`。"""
    app = FastAPI()
    api = APIRouter()
    api.include_router(session_api.router, prefix="/session", tags=["sessions"])
    if mount_extension:
        api.include_router(
            ext_module.router,
            prefix=_manifest_prefix(),
            tags=[f"ext:{ext_module.__name__}"],
        )
    app.include_router(api, prefix="/api")
    return TestClient(app)


# --------------------------------------------------------------------------- #
# fakes（不连真实 DB）
# --------------------------------------------------------------------------- #


class _FakeSessionService:
    def __init__(self, exists: bool = True):
        self.exists = exists
        self.requested: list[str] = []

    async def get(self, session_id):
        self.requested.append(session_id)
        return {"session_id": session_id} if self.exists else None


class _FakeMessageService:
    def __init__(self, rows=None, total=0, tool_names=None):
        self.rows = list(rows or [])
        self.total = total
        self.tool_names = list(tool_names or [])
        self.search_kwargs = None
        self.tool_names_session = None
        self.count_filters = None
        self.list_kwargs = None

    async def search_messages(self, **kwargs):
        self.search_kwargs = kwargs
        return list(self.rows), self.total

    async def get_distinct_tool_names(self, session_id):
        self.tool_names_session = session_id
        return list(self.tool_names)

    # --- 核心 `GET /{session_id}/messages` 用到的方法 ---

    async def count(self, filters=None):
        self.count_filters = filters
        return self.total

    async def get_messages_by_session(
        self, session_id, order_by=None, skip=None, limit=None, execution_id=None
    ):
        self.list_kwargs = {
            "session_id": session_id,
            "order_by": order_by,
            "skip": skip,
            "limit": limit,
            "execution_id": execution_id,
        }
        return list(self.rows)


class _FakeTurnService:
    """核心 `/turns` 端点的当前契约：一次 `get_turn_page`（含翻页游标）+ 一次批量摘要。

    回归点：这里曾只实现 `count_turns_by_session` / `get_turns_by_session`。端点切到
    `get_turn_page` 之后（turns 分页改造），fake 缺方法 → `/turns` 500 →
    「核心端点仍 200」这条存活断言变红，而它本该是接口迁移的安全网。
    """

    async def get_turn_page(self, session_id, order_by=None, skip=None, limit=None,
                            execution_id=None, include_internal_agents=False):
        from broca.session.service import TurnPage

        return TurnPage(turns=[], total=0, consumed=0, next_skip=0)

    async def get_turn_page_summaries(self, turn_ids):
        return {}


class _FakeAgentService:
    async def get_batch(self, filters=None):  # pragma: no cover - 空 turn 页不会走到
        return []


def _patch_extension(monkeypatch, ext_module, *, session_exists=True,
                     rows=None, total=0, tool_names=None):
    """把 fake 装到扩展模块的命名空间上（扩展 import 时已绑定自己的副本）。"""
    messages = _FakeMessageService(rows=rows, total=total, tool_names=tool_names)
    monkeypatch.setattr(ext_module, "get_session_service", lambda: _FakeSessionService(session_exists))
    monkeypatch.setattr(ext_module, "get_message_service", lambda: messages)
    return messages


def _patch_core(monkeypatch, *, session_exists=True, rows=None, total=0):
    """把 fake 装到核心 `app.api.session` 命名空间上（供未被迁移的核心端点使用）。"""
    messages = _FakeMessageService(rows=rows, total=total)
    monkeypatch.setattr(session_api, "get_session_service", lambda: _FakeSessionService(session_exists))
    monkeypatch.setattr(session_api, "get_message_service", lambda: messages)
    monkeypatch.setattr(session_api, "get_turn_service", lambda: _FakeTurnService())
    monkeypatch.setattr(session_api, "get_agent_service", lambda: _FakeAgentService())
    return messages


# --------------------------------------------------------------------------- #
# 用例
# --------------------------------------------------------------------------- #


def test_search_returns_matching_messages(monkeypatch, ext_module):
    """`GET /api/session/{id}/messages/search` 结构/参数与迁移前逐字一致。"""
    rows = [{"message_id": "m-1", "message_type": "user_message", "data": {"text": "hello"}}]
    messages = _patch_extension(
        monkeypatch, ext_module, rows=rows, total=1, tool_names=["search_files"]
    )
    client = _build_client(ext_module, mount_extension=True)

    resp = client.get(
        "/api/session/s-1/messages/search",
        params={
            "keyword": "hello",
            "message_type": "user_message",
            "sender_id": "u-1",
            "tool_name": "search_files",
            "order": "asc",
            "skip": 5,
            "limit": 10,
        },
    )

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["code"] == 200
    assert body["data"] == {"messages": rows, "total": 1, "skip": 5, "limit": 10}
    # 参数逐个透传给 message_service.search_messages
    assert messages.search_kwargs == {
        "session_id": "s-1",
        "keyword": "hello",
        "message_type": "user_message",
        "sender_id": "u-1",
        "tool_name": "search_files",
        "order": "asc",
        "skip": 5,
        "limit": 10,
    }


def test_filters_returns_tool_names(monkeypatch, ext_module):
    """`GET .../messages/search/filters` 返回 `tool_names`（迁移前形状）。"""
    messages = _patch_extension(
        monkeypatch, ext_module, tool_names=["bash", "search_files"]
    )
    client = _build_client(ext_module, mount_extension=True)

    resp = client.get("/api/session/s-1/messages/search/filters")

    assert resp.status_code == 200, resp.text
    assert resp.json()["data"] == {"tool_names": ["bash", "search_files"]}
    assert messages.tool_names_session == "s-1"


def test_limit_is_capped_at_200(monkeypatch, ext_module):
    """`limit=500` 被截到 200（与迁移前的 `min(limit, 200)` 一致）。"""
    messages = _patch_extension(monkeypatch, ext_module, rows=[], total=0)
    client = _build_client(ext_module, mount_extension=True)

    resp = client.get("/api/session/s-1/messages/search", params={"limit": 500})

    assert resp.status_code == 200, resp.text
    assert resp.json()["data"]["limit"] == 200
    assert messages.search_kwargs["limit"] == 200


def test_search_route_lives_in_extension(monkeypatch, ext_module):
    """不装配扩展时两个 search 端点 404，而核心 `/messages`、`/turns` 仍 200。

    这条同时证明扩展模块本身没有被核心 session router 意外引入（router 是独立对象）。
    """
    _patch_extension(monkeypatch, ext_module, rows=[], total=0)
    _patch_core(monkeypatch, rows=[], total=0)
    client = _build_client(ext_module, mount_extension=False)

    assert client.get("/api/session/s-1/messages/search").status_code == 404
    assert client.get("/api/session/s-1/messages/search/filters").status_code == 404
    assert client.get("/api/session/s-1/messages").status_code == 200
    assert client.get("/api/session/s-1/turns").status_code == 200


def test_core_messages_route_not_shadowed_by_extension_route(monkeypatch, ext_module):
    """装配扩展后 `GET /session/{id}/messages` 仍命中原核心处理器。

    核心 router 先注册，且 `/{session_id}/messages` 与
    `/{session_id}/messages/search` 段数不同 —— 这里锁住「核心列表不被 search 截获」：
    响应是核心的 `count(reverted=False)` 语义，且 search_messages 一次都没被调用。
    """
    ext_messages = _patch_extension(monkeypatch, ext_module, rows=[], total=0)
    core_messages = _patch_core(monkeypatch, rows=[{"message_id": "m-1"}], total=7)
    client = _build_client(ext_module, mount_extension=True)

    resp = client.get("/api/session/s-1/messages", params={"skip": 0, "limit": 50})

    assert resp.status_code == 200, resp.text
    assert resp.json()["data"] == {
        "messages": [{"message_id": "m-1"}], "total": 7, "skip": 0, "limit": 50,
    }
    assert core_messages.count_filters == {"session_id": "s-1", "reverted": False}
    assert ext_messages.search_kwargs is None  # 扩展端点没有被误命中

    # 反方向：search 路径仍然由扩展处理（两者互不吞）
    search_resp = client.get("/api/session/s-1/messages/search", params={"keyword": "x"})
    assert search_resp.status_code == 200
    assert ext_messages.search_kwargs["keyword"] == "x"
