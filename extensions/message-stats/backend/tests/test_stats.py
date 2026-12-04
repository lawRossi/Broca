"""message-stats 扩展后端路由的回归测试。

迁移背景：`GET /{session_id}/stats` 原本在 `broca-web/backend/app/api/session.py`
里，现已搬到 `extensions/message-stats/backend/extension.py`，由 `ExtensionHost`
按文件路径加载，装配时加 `extension.json` 里的 `backend.prefix`（`/session`），
再整体挂到 `/api` —— 所以**最终 URL 与迁移前逐字一致**
（`/api/session/{session_id}/stats`），三端（Web / VS Code / TUI）零改动。

这里的装配方式是**生产装配的逐行搬演**（`app/api/__init__.py`）：核心 session router
先注册、扩展 router 后注册，两者都在 `/api` 之下 —— 顺序反过来才可能「扩展抢占核心
路径」，所以要用例显式锁定。

注意：mock 必须打**扩展模块**的属性（`ext_module.get_session_service`）——扩展在 import
时 `from broca.session.service import get_session_service` 绑定到自己的模块命名空间，
patch `app.api.session` 的同名 factory 对扩展毫无影响（那样测试会去连真实 DB/真实 Runner）。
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

EXT_DIR = Path(__file__).resolve().parents[2]  # extensions/message-stats
EXT_ENTRY = EXT_DIR / "backend" / "extension.py"
REPO_EXTENSIONS_ROOT = EXT_DIR.parent


# --------------------------------------------------------------------------- #
# 装配
# --------------------------------------------------------------------------- #


def _load_extension_module():
    """按文件路径加载扩展模块（目录名含连字符，不能当包名）。"""
    module_name = "broca_ext_message_stats_under_test"
    sys.modules.pop(module_name, None)
    spec = importlib.util.spec_from_file_location(module_name, EXT_ENTRY)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def ext_module():
    return _load_extension_module()


def _manifest() -> dict:
    return json.loads((EXT_DIR / "extension.json").read_text(encoding="utf-8"))


def _manifest_prefix() -> str:
    """扩展声明的公共前缀 —— 顺带锁定 `extension.json` 的 `backend.prefix`。"""
    return _manifest()["backend"]["prefix"]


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
# fakes（不连真实 DB / 真实 Runner）
# --------------------------------------------------------------------------- #


class _FakeSessionService:
    def __init__(self, exists: bool = True):
        self.exists = exists
        self.requested: list[str] = []

    async def get(self, session_id):
        self.requested.append(session_id)
        return {"session_id": session_id} if self.exists else None


class _FakeMessageService:
    def __init__(self, stats=None, *, error: Exception | None = None, total: int = 0):
        self.stats = dict(stats or {})
        self.error = error
        self.total = total
        self.stats_session = None
        self.count_filters = None

    async def get_message_stats_by_session(self, session_id):
        self.stats_session = session_id
        if self.error is not None:
            raise self.error
        return dict(self.stats)

    # --- 核心 `GET /{session_id}/messages` 用到的方法（供「核心路径仍 200」用例） ---

    async def count(self, filters=None):
        self.count_filters = filters
        return self.total

    async def get_messages_by_session(
        self, session_id, order_by=None, skip=None, limit=None, execution_id=None
    ):
        return []


class _FakeRunnerManager:
    """`RunnerManager.get_status()` 的最小替身：返回 None 表示「没有 Runner」。"""

    def __init__(self, status):
        self.status = status
        self.requested: list[str] = []

    def get_status(self, session_id):
        self.requested.append(session_id)
        return self.status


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


DEFAULT_STATS = {
    "total_messages": 10,
    "user_messages": 5,
    "agent_messages": 4,
    "tool_calls": 2,
    "tool_call_errors": 1,
}


def _patch_extension(
    monkeypatch, ext_module, *, session_exists=True, stats=None, runner_status=None, error=None
):
    """把 fake 装到扩展模块的命名空间上（扩展 import 时已绑定自己的副本）。"""
    messages = _FakeMessageService(stats=DEFAULT_STATS if stats is None else stats, error=error)
    runner = _FakeRunnerManager(runner_status)
    monkeypatch.setattr(ext_module, "get_session_service", lambda: _FakeSessionService(session_exists))
    monkeypatch.setattr(ext_module, "get_message_service", lambda: messages)
    monkeypatch.setattr(ext_module, "RunnerManager", lambda: runner)
    return messages, runner


def _patch_core(monkeypatch, *, session_exists=True):
    """把 fake 装到核心 `app.api.session` 命名空间上（供未被迁移的核心端点使用）。"""
    monkeypatch.setattr(session_api, "get_session_service", lambda: _FakeSessionService(session_exists))
    monkeypatch.setattr(session_api, "get_message_service", lambda: _FakeMessageService())
    monkeypatch.setattr(session_api, "get_turn_service", lambda: _FakeTurnService())
    monkeypatch.setattr(session_api, "get_agent_service", lambda: _FakeAgentService())


# --------------------------------------------------------------------------- #
# 用例：响应形状与迁移前逐字一致
# --------------------------------------------------------------------------- #


def test_stats_returns_message_stats_and_runner_block(monkeypatch, ext_module):
    """`GET /api/session/{id}/stats` 返回原始 stats + `runner`，msg 与迁移前一致。"""
    messages, runner = _patch_extension(
        monkeypatch, ext_module, runner_status={"status": "running", "pid": 4321}
    )
    client = _build_client(ext_module, mount_extension=True)

    resp = client.get("/api/session/s-1/stats")

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["code"] == 200
    assert body["msg"] == "Session stats retrieved successfully"
    assert body["data"] == {**DEFAULT_STATS, "runner": {"status": "running", "pid": 4321}}
    assert messages.stats_session == "s-1"
    assert runner.requested == ["s-1"]


def test_runner_key_is_absent_when_no_runner(monkeypatch, ext_module):
    """`runner` 键只在 `get_status()` 为真值时出现（迁移前就是 `if runner_status:`）。"""
    _patch_extension(monkeypatch, ext_module, runner_status=None)
    client = _build_client(ext_module, mount_extension=True)

    resp = client.get("/api/session/s-1/stats")

    assert resp.status_code == 200, resp.text
    data = resp.json()["data"]
    assert "runner" not in data
    assert data == DEFAULT_STATS


def test_stats_404_when_session_missing(monkeypatch, ext_module):
    """会话不存在 → 404 `Session not found`（先查会话，再取统计）。"""
    messages, _ = _patch_extension(monkeypatch, ext_module, session_exists=False)
    client = _build_client(ext_module, mount_extension=True)

    resp = client.get("/api/session/nope/stats")

    assert resp.status_code == 404
    assert resp.json()["detail"] == "Session not found"
    assert messages.stats_session is None  # 会话不存在时不去查统计


def test_stats_500_wraps_service_failure(monkeypatch, ext_module):
    """`get_message_stats_by_session` 抛错 → 500 `Internal server error: <原因>`。"""
    _patch_extension(monkeypatch, ext_module, error=RuntimeError("boom"))
    client = _build_client(ext_module, mount_extension=True)

    resp = client.get("/api/session/s-1/stats")

    assert resp.status_code == 500
    assert resp.json()["detail"] == "Internal server error: boom"


# --------------------------------------------------------------------------- #
# 用例：归属（路由真的只在扩展里）
# --------------------------------------------------------------------------- #


def test_stats_route_lives_in_extension(monkeypatch, ext_module):
    """不装配扩展时 `/stats` 404，而核心 `/messages`、`/turns` 仍 200。"""
    _patch_extension(monkeypatch, ext_module)
    _patch_core(monkeypatch)
    client = _build_client(ext_module, mount_extension=False)

    assert client.get("/api/session/s-1/stats").status_code == 404
    assert client.get("/api/session/s-1/messages").status_code == 200
    assert client.get("/api/session/s-1/turns").status_code == 200


def test_core_session_router_no_longer_owns_stats(monkeypatch, ext_module):
    """源码级归属断言：核心 session router 的路径表里没有 `/stats`。

    行为用例（上面那条）只能证明「不装扩展时 404」，如果哪天有人把处理器又抄回核心，
    那条用例依然会绿 —— 这条直接读 router 的路径表，抄回来立刻红。
    """
    paths = {getattr(route, "path", "") for route in session_api.router.routes}

    assert not [path for path in paths if path.endswith("/stats")], paths
    # 反向自检：扩展 router 里必须真有这条路径（否则这条守卫是空转）
    ext_paths = {getattr(route, "path", "") for route in ext_module.router.routes}
    assert "/{session_id}/stats" in ext_paths


def test_manifest_declares_backend_entry_and_session_prefix():
    """`extension.json` 的 `backend` 块指向真实文件，且前缀是 `/session`（URL 不变的前提）。"""
    backend = _manifest()["backend"]

    assert backend["prefix"] == "/session"
    assert (EXT_DIR / backend["entry"]).is_file()


def test_extension_host_discovers_the_stats_router():
    """生产发现流程：`ExtensionHost` 扫仓库 `extensions/` 真的能加载出本扩展的 router。"""
    from app.extensions.host import ExtensionHost

    # 只启用本扩展：`load()` 会 import 每个带后端的扩展，把别的扩展也放进来会让用例
    # 顺带吃它们的 import 副作用（feishu-bridge / voice-input 都有自己的配置读取）。
    host = ExtensionHost(
        root=REPO_EXTENSIONS_ROOT, enabled_resolver=lambda ext_id: ext_id == "message-stats"
    )
    loaded = {entry.id: entry for entry in host.load()}

    entry = loaded["message-stats"]
    assert entry.error is None, entry.error
    assert entry.manifest.has_backend is True
    assert entry.manifest.prefix == "/session"
    assert entry.router is not None
    paths = {getattr(route, "path", "") for route in entry.router.routes}
    assert "/{session_id}/stats" in paths
