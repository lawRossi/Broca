"""扩展后端路由「热装卸」—— 运行期挂载/摘除，不需要重启后端。

对应计划 ``plans/extension-hot-toggle-plan.md`` 的 Phase 1（Task 1.1 / 1.2 / 1.3）。

核心主张：**装配是可重复、可精确撤销的动作**。同一个 ``FastAPI`` 实例、同一个进程里
反复 enable/disable，路由该出现就出现、该消失就消失，且**只影响被点的那一个扩展**
（兄弟扩展的端点与生命周期钩子都不许被牵连）。

装配 harness **刻意与生产同形**（``app/main.py``）：核心路由先注册 → 扩展管理面
``extensions_api.router`` 挂 ``/api`` 并带 ``verify_token`` → 最后
``host.mount_app_routes(app, dependencies=[Depends(verify_token)])``。手写一份「看起来
差不多」的装配会让「测试绿、生产没装」这种事故完全隐形。
"""

from __future__ import annotations

import json
import shutil
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from loguru import logger

from app.extensions import host as extension_host
from app.extensions.host import ExtensionHost

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"
DEMO_ID = "ext-demo"
TWIN_ID = "ext-demo-twin"

#: 回环来源：``verify_token`` 对本机请求免鉴权
LOOPBACK = {"X-Real-IP": "127.0.0.1"}
#: 非回环来源：才能断言「动态挂上的路由仍然要 token」
REMOTE = {"X-Real-IP": "8.8.8.8"}


class ToggleState:
    """可变的启停状态 —— 模拟 ``PUT /api/extensions/{id}`` 改写 ``extensions.json``。

    ``ExtensionHost`` 每次都要重新问一次状态（而不是 import 时定死），这正是热装卸
    成立的前提。测试把它做成一个可变 dict，就能在同一个 host 上「改状态 → apply」。
    """

    def __init__(self, enabled: dict[str, bool] | None = None) -> None:
        self.enabled: dict[str, bool] = dict(enabled or {})

    def is_enabled(self, extension_id: str) -> bool:
        return self.enabled.get(extension_id, True)

    def set(self, extension_id: str, value: bool) -> None:
        self.enabled[extension_id] = value


@pytest.fixture(autouse=True)
def guard_real_state_file() -> Iterator[Path]:
    """兜底：任何用例都不得改动真实的 extensions.json。"""
    from app.extensions import state as extension_state

    real_path = extension_state.extensions_state_path()
    before = (real_path.exists(), real_path.read_bytes() if real_path.exists() else b"")
    yield real_path
    after = (real_path.exists(), real_path.read_bytes() if real_path.exists() else b"")
    assert after == before, f"测试污染了真实状态文件: {real_path}"


@pytest.fixture
def warning_logs() -> Iterator[list[str]]:
    """捕获 loguru 的 warning 及以上（caplog 抓不到 loguru）。"""
    messages: list[str] = []

    def sink(message: Any) -> None:
        messages.append(message.record["message"])

    handler_id = logger.add(sink, level="WARNING")
    try:
        yield messages
    finally:
        logger.remove(handler_id)


def _build_app(host: ExtensionHost) -> FastAPI:
    """按 ``app/main.py`` 同形装配：核心路由 → 扩展路由（带 ``verify_token``）。"""
    from app.main import health_check, verify_token

    app = FastAPI()
    app.get("/api/health")(health_check)
    host.mount_app_routes(app, dependencies=[Depends(verify_token)])
    return app


def _routes_for(app: FastAPI, path: str) -> list[Any]:
    return [route for route in app.router.routes if getattr(route, "path", None) == path]


def _make_host(root: Path, state: ToggleState | None = None) -> ExtensionHost:
    state = state or ToggleState()
    return ExtensionHost(root=root, enabled_resolver=state.is_enabled)


# === Task 1.1: 统一装配入口 + 路由身份注册表 =================================


def test_boot_mount_makes_enabled_extension_reachable():
    """启用态扩展在启动装配后 200。"""
    host = _make_host(FIXTURES_DIR)
    client = TestClient(_build_app(host))

    response = client.get("/api/demo/ping", headers=LOOPBACK)
    assert response.status_code == 200
    assert response.json()["data"] == {"pong": True}
    assert client.get("/api/health").status_code == 200


def test_boot_mount_skips_disabled_extension():
    """禁用态扩展在启动装配后不挂载（未 import、无路由）→ 404，核心照常。"""
    host = _make_host(FIXTURES_DIR, ToggleState({DEMO_ID: False, TWIN_ID: False}))
    app = _build_app(host)
    client = TestClient(app)

    assert client.get("/api/demo/ping", headers=LOOPBACK).status_code == 404
    assert client.get("/api/health").status_code == 200
    # 没被 import = 不会为停用扩展白付重依赖（voice-input 的 sherpa-onnx 就是这个场景）
    assert DEMO_ID not in {entry.id for entry in host.extensions}


def test_mount_is_idempotent():
    """重复调用 mount_app_routes 不得产生第二条同路径路由。"""
    host = _make_host(FIXTURES_DIR)
    app = _build_app(host)
    before = _routes_for(app, "/api/demo/ping")
    assert len(before) == 1

    assert host.mount_app_routes(app) >= 0  # 第二次调用
    after = _routes_for(app, "/api/demo/ping")

    assert len(after) == 1
    assert after[0] is before[0]  # 复用同一个 route 对象，没有新建
    assert TestClient(app).get("/api/demo/ping", headers=LOOPBACK).status_code == 200


def test_shared_prefix_extensions_coexist():
    """ext-demo 与 ext-demo-twin 共用 /demo 前缀，两个端点都通、互不遮盖。"""
    host = _make_host(FIXTURES_DIR)
    client = TestClient(_build_app(host))

    ping = client.get("/api/demo/ping", headers=LOOPBACK)
    twin = client.get("/api/demo/twin", headers=LOOPBACK)

    assert ping.status_code == 200
    assert ping.json()["data"] == {"pong": True}
    assert twin.status_code == 200
    assert twin.json()["data"] == {"twin": True}


def test_extension_does_not_shadow_core_route(tmp_path):
    """扩展路由追加在表尾：与核心路径同名时核心仍优先命中。"""
    from app.main import health_check

    root = tmp_path / "extensions"
    shadow = root / "ext-shadow"
    (shadow / "backend").mkdir(parents=True)
    shadow.joinpath("extension.json").write_text(
        json.dumps(
            {
                "id": "ext-shadow",
                "name": "抢核心路径的扩展",
                "version": "0.1.0",
                "apiVersion": 1,
                # 空 prefix + "/health" → 最终路径正好是 /api/health
                "backend": {"entry": "backend/extension.py"},
            }
        ),
        encoding="utf-8",
    )
    shadow.joinpath("backend", "extension.py").write_text(
        "from fastapi import APIRouter\n"
        "\n"
        "router = APIRouter()\n"
        "\n"
        "\n"
        "@router.get('/health')\n"
        "async def fake_health() -> dict:\n"
        "    return {'status': 'shadowed'}\n",
        encoding="utf-8",
    )

    host = _make_host(root)
    app = FastAPI()
    app.get("/api/health")(health_check)  # 核心先注册
    host.mount_app_routes(app, dependencies=[])

    body = TestClient(app).get("/api/health").json()
    assert body["status"] == "healthy"  # 核心优先，扩展抢不走
    assert len(_routes_for(app, "/api/health")) == 2  # 扩展路由确实在表里，只是排在后面


def test_mount_app_routes_attaches_verify_token():
    """动态/启动装配出的 route 必须携带 verify_token，标签也要对。"""
    from app.main import verify_token

    host = _make_host(FIXTURES_DIR)
    app = _build_app(host)
    routes = _routes_for(app, "/api/demo/ping")
    assert len(routes) == 1

    route = routes[0]
    assert route.tags == [f"ext:{DEMO_ID}"]
    assert route.dependant.dependencies[0].call is verify_token


def test_openapi_tracks_mounted_routes():
    """挂上 → openapi 出现该路径；摘下 → 消失（openapi_schema 必须被重置）。"""
    host = _make_host(FIXTURES_DIR)
    app = _build_app(host)
    client = TestClient(app)

    assert "/api/demo/ping" in client.get("/openapi.json").json()["paths"]

    host._unmount_one(DEMO_ID)

    paths = client.get("/openapi.json").json()["paths"]
    assert "/api/demo/ping" not in paths
    assert "/api/demo/twin" in paths  # 兄弟扩展不受影响


# === Task 1.2: 运行期 enable / disable / apply_state（按 entry 的生命周期）=====


def _entry_of(host: ExtensionHost, extension_id: str) -> Any:
    return next(entry for entry in host.extensions if entry.id == extension_id)


def _boot(host: ExtensionHost, *, run_lifecycle: bool = True) -> TestClient:
    """模拟生产启动：装配路由 + 调一次全局 startup（``app/main.py`` 的启动事件）。"""
    import asyncio

    app = _build_app(host)
    if run_lifecycle:
        asyncio.run(host.startup())
    return TestClient(app)


def test_apply_state_enable_makes_route_live_without_rebuild():
    """停用 → 启用：同一个 app 实例上端点从 404 变 200（未重建 app、未重跑装配）。"""
    import asyncio

    state = ToggleState({DEMO_ID: False})
    host = _make_host(FIXTURES_DIR, state)
    client = _boot(host)

    assert client.get("/api/demo/ping", headers=LOOPBACK).status_code == 404

    state.set(DEMO_ID, True)
    asyncio.run(host.apply_state(DEMO_ID))

    response = client.get("/api/demo/ping", headers=LOOPBACK)  # 第一次请求就必须生效
    assert response.status_code == 200
    assert response.json()["data"] == {"pong": True}


def test_apply_state_disable_removes_route():
    """启用 → 停用：同一 app 上端点立即 404，核心 API 照常。"""
    import asyncio

    state = ToggleState()
    host = _make_host(FIXTURES_DIR, state)
    client = _boot(host)
    assert client.get("/api/demo/ping", headers=LOOPBACK).status_code == 200

    state.set(DEMO_ID, False)
    asyncio.run(host.apply_state(DEMO_ID))

    assert client.get("/api/demo/ping", headers=LOOPBACK).status_code == 404
    assert client.get("/api/health").status_code == 200


def test_shared_prefix_disable_leaves_sibling_alive():
    """两个扩展共用 /demo 前缀：停用其中一个，另一个端点仍 200。"""
    import asyncio

    state = ToggleState()
    host = _make_host(FIXTURES_DIR, state)
    client = _boot(host)

    state.set(DEMO_ID, False)
    asyncio.run(host.apply_state(DEMO_ID))

    assert client.get("/api/demo/ping", headers=LOOPBACK).status_code == 404
    twin = client.get("/api/demo/twin", headers=LOOPBACK)
    assert twin.status_code == 200
    assert twin.json()["data"] == {"twin": True}


def test_disable_one_extension_does_not_touch_siblings():
    """本计划核心 AC：停用 A 不得触碰 B 的端点**与生命周期钩子**。

    旧实现的 ``startup()`` / ``shutdown()`` 遍历 ``self._loaded`` 全部扩展，真机上表现为
    「关掉语音输入，飞书桥接的 WS 监听一起断」且不报任何错 —— 所有「路由仍 200」型的
    断言都会是绿的，所以这里必须直接盯 B 的计数。
    """
    import asyncio

    state = ToggleState()
    host = _make_host(FIXTURES_DIR, state)
    client = _boot(host)

    demo_entry = _entry_of(host, DEMO_ID)
    twin_entry = _entry_of(host, TWIN_ID)
    assert demo_entry.module.STARTUP_CALLS == [DEMO_ID]
    assert twin_entry.module.STARTUP_CALLS == [TWIN_ID]
    twin_startup_before = len(twin_entry.module.STARTUP_CALLS)

    # --- 停用 A ---
    state.set(DEMO_ID, False)
    asyncio.run(host.apply_state(DEMO_ID))

    assert demo_entry.module.SHUTDOWN_CALLS == [DEMO_ID]
    assert twin_entry.module.SHUTDOWN_CALLS == []
    assert client.get("/api/demo/twin", headers=LOOPBACK).status_code == 200

    # --- 再启用 A ---
    state.set(DEMO_ID, True)
    asyncio.run(host.apply_state(DEMO_ID))

    assert len(twin_entry.module.STARTUP_CALLS) == twin_startup_before  # B 没被重复启动
    assert twin_entry.module.SHUTDOWN_CALLS == []
    assert client.get("/api/demo/twin", headers=LOOPBACK).status_code == 200
    assert client.get("/api/demo/ping", headers=LOOPBACK).status_code == 200


def test_lifecycle_hooks_follow_single_entry():
    """钩子按 entry 调用；断言**绝对值**（每次 import 都重新 exec，模块级 list 归零）。"""
    import asyncio

    state = ToggleState()
    host = _make_host(FIXTURES_DIR, state)
    _boot(host)

    entry = _entry_of(host, DEMO_ID)
    assert entry.module.STARTUP_CALLS == [DEMO_ID]

    state.set(DEMO_ID, False)
    asyncio.run(host.apply_state(DEMO_ID))
    assert entry.module.SHUTDOWN_CALLS == [DEMO_ID]

    # 重新启用：模块被重新 exec → 新对象、计数从零开始（所以不能用「+1」断言）
    state.set(DEMO_ID, True)
    asyncio.run(host.apply_state(DEMO_ID))
    reloaded = _entry_of(host, DEMO_ID)
    assert reloaded is not entry
    assert reloaded.module.STARTUP_CALLS == [DEMO_ID]
    assert reloaded.module.SHUTDOWN_CALLS == []


def test_apply_state_is_idempotent():
    """同一状态连点两次：路由条数、STARTUP_CALLS 长度都不变。"""
    import asyncio

    state = ToggleState()
    host = _make_host(FIXTURES_DIR, state)
    app = _build_app(host)
    asyncio.run(host.startup())

    routes_before = len(_routes_for(app, "/api/demo/ping"))
    entry = _entry_of(host, DEMO_ID)
    startup_before = len(entry.module.STARTUP_CALLS)

    asyncio.run(host.apply_state(DEMO_ID))
    asyncio.run(host.apply_state(DEMO_ID))

    assert len(_routes_for(app, "/api/demo/ping")) == routes_before == 1
    assert len(_entry_of(host, DEMO_ID).module.STARTUP_CALLS) == startup_before == 1
    assert TestClient(app).get("/api/demo/ping", headers=LOOPBACK).status_code == 200


def test_startup_failure_is_isolated(tmp_path):
    """运行期启用一个 startup() 抛异常的扩展：仍被挂载、error 非空、核心/兄弟照常。"""
    import asyncio

    root = tmp_path / "extensions"
    root.mkdir()
    shutil.copytree(FIXTURES_DIR / DEMO_ID, root / DEMO_ID)
    boom = root / "ext-boom"
    (boom / "backend").mkdir(parents=True)
    boom.joinpath("extension.json").write_text(
        json.dumps(
            {
                "id": "ext-boom",
                "name": "startup 会炸",
                "version": "0.1.0",
                "apiVersion": 1,
                "backend": {"entry": "backend/extension.py", "prefix": "/boom"},
            }
        ),
        encoding="utf-8",
    )
    boom.joinpath("backend", "extension.py").write_text(
        "from fastapi import APIRouter\n"
        "\n"
        "router = APIRouter()\n"
        "\n"
        "\n"
        "@router.get('/ping')\n"
        "async def ping() -> dict:\n"
        "    return {'ok': True}\n"
        "\n"
        "\n"
        "async def startup() -> None:\n"
        "    raise RuntimeError('boom')\n",
        encoding="utf-8",
    )

    state = ToggleState({"ext-boom": False})
    host = _make_host(root, state)
    client = _boot(host)
    assert client.get("/api/boom/ping", headers=LOOPBACK).status_code == 404

    state.set("ext-boom", True)
    asyncio.run(host.apply_state("ext-boom"))  # 不得抛

    entry = _entry_of(host, "ext-boom")
    assert entry.error is not None
    assert "boom" in entry.error
    assert client.get("/api/boom/ping", headers=LOOPBACK).status_code == 200  # 仍然挂上
    assert client.get("/api/demo/ping", headers=LOOPBACK).status_code == 200  # 兄弟不受影响
    assert client.get("/api/health").status_code == 200


def test_apply_state_without_bound_app_degrades_without_500(warning_logs):
    """未绑定 app 的 harness：apply_state 不抛、不 500，只记 warning 并完成生命周期。"""
    import asyncio

    state = ToggleState({DEMO_ID: False})
    host = _make_host(FIXTURES_DIR, state)  # 刻意不调 mount_app_routes

    state.set(DEMO_ID, True)
    entry = asyncio.run(host.apply_state(DEMO_ID))  # 不得抛

    assert entry is not None
    assert entry.error is None
    assert entry.module.STARTUP_CALLS == [DEMO_ID]  # 生命周期照常执行
    assert any("尚未绑定" in message for message in warning_logs)


# === Task 1.3: PUT /api/extensions/{id} 接上装卸 ==============================


@pytest.fixture
def isolated_state(tmp_path, monkeypatch) -> Path:
    """把状态文件与扩展配置目录都指到 tmp_path（绝不读写真实 ~/.broca）。"""
    from app.core.config import settings
    from app.extensions import state as extension_state

    target = tmp_path / "extensions.json"
    monkeypatch.setattr(extension_state, "extensions_state_path", lambda: target)
    monkeypatch.setattr(settings, "broca_config", str(tmp_path / "configs.json"))
    return target


def _state_file_host(root: Path) -> ExtensionHost:
    """把**被重定向到 tmp 的状态文件**当真源（与生产一致：host 每次自己问 extensions.json）。

    这类用例必须用「真源」而不是内存里的 ToggleState：``PUT`` 写的是状态文件，
    装载判定却读内存的话，两边永不合拍 —— 那种 harness 会让「PUT 没生效」被
    「resolver 恰好也说启用」掩盖掉。
    """
    from app.extensions.state import is_enabled

    return ExtensionHost(root=root, enabled_resolver=is_enabled)


def _production_client(monkeypatch, host: ExtensionHost) -> TestClient:
    """与 ``app/main.py`` 同形装配：核心 → 管理面（/api + verify_token）→ 扩展路由。"""
    from app.api import extensions as extensions_api
    from app.main import health_check, verify_token

    monkeypatch.setattr(extension_host, "get_extension_host", lambda: host)

    app = FastAPI()
    app.get("/api/health")(health_check)
    app.include_router(
        extensions_api.router, prefix="/api", dependencies=[Depends(verify_token)]
    )
    host.mount_app_routes(app, dependencies=[Depends(verify_token)])
    return TestClient(app)


def test_put_enable_takes_effect_immediately(isolated_state, monkeypatch):
    """PUT enable 之后，**同一个 TestClient** 上下一次请求就该通（没有重启、没有重建 app）。"""
    from app.extensions.state import set_enabled

    set_enabled(DEMO_ID, False)  # 初始停用（写进被重定向到 tmp 的状态文件）
    client = _production_client(monkeypatch, _state_file_host(FIXTURES_DIR))

    assert client.get("/api/demo/ping", headers=LOOPBACK).status_code == 404

    resp = client.put(f"/api/extensions/{DEMO_ID}", json={"enabled": True}, headers=LOOPBACK)
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["applied"] is True
    assert data["error"] is None
    assert data["restartRequired"] is False

    assert client.get("/api/demo/ping", headers=LOOPBACK).status_code == 200


def test_put_disable_takes_effect_immediately(isolated_state, monkeypatch):
    client = _production_client(monkeypatch, _state_file_host(FIXTURES_DIR))
    assert client.get("/api/demo/ping", headers=LOOPBACK).status_code == 200

    resp = client.put(f"/api/extensions/{DEMO_ID}", json={"enabled": False}, headers=LOOPBACK)
    assert resp.status_code == 200
    assert resp.json()["data"]["restartRequired"] is False

    assert client.get("/api/demo/ping", headers=LOOPBACK).status_code == 404
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/demo/twin", headers=LOOPBACK).status_code == 200  # 兄弟照常


def test_dynamically_mounted_route_requires_token(isolated_state, monkeypatch):
    """动态挂上的路由鉴权语义必须与启动期装配完全一致。"""
    from app.extensions.state import set_enabled
    from app.services.auth_service import AuthService

    set_enabled(DEMO_ID, False)
    client = _production_client(monkeypatch, _state_file_host(FIXTURES_DIR))

    assert client.put(f"/api/extensions/{DEMO_ID}", json={"enabled": True}, headers=LOOPBACK).status_code == 200

    token = AuthService.create_access_token("user-1", "tester")
    authorized = {"X-Real-IP": "8.8.8.8", "Authorization": f"Bearer {token}"}

    no_token = client.get("/api/demo/ping", headers=REMOTE)
    assert no_token.status_code == 401
    garbage = client.get("/api/demo/ping", headers={**REMOTE, "Authorization": "Bearer garbage"})
    assert garbage.status_code == 401
    assert client.get("/api/demo/ping", headers=authorized).status_code == 200
    assert client.get("/api/demo/ping", headers=LOOPBACK).status_code == 200  # 本机免鉴权


def _write_broken_extension(root: Path, *, prefix: str = "/broken") -> None:
    """Import 会抛错的扩展（G4 子案①）。"""
    broken = root / "ext-broken"
    (broken / "backend").mkdir(parents=True)
    broken.joinpath("extension.json").write_text(
        json.dumps(
            {
                "id": "ext-broken",
                "name": "坏的扩展",
                "version": "0.0.1",
                "apiVersion": 1,
                "backend": {"entry": "backend/extension.py", "prefix": prefix},
            }
        ),
        encoding="utf-8",
    )
    broken.joinpath("backend", "extension.py").write_text(
        "import module_that_does_not_exist\n", encoding="utf-8"
    )


def test_enable_broken_extension_reports_error_without_500(
    tmp_path, isolated_state, monkeypatch
):
    """启用 import 会抛错的扩展：PUT 200 + applied=false + error 非空，列表也带 error。"""
    root = tmp_path / "extensions"
    root.mkdir()
    _write_broken_extension(root)
    shutil.copytree(FIXTURES_DIR / DEMO_ID, root / DEMO_ID)

    from app.extensions.state import set_enabled

    set_enabled("ext-broken", False)
    client = _production_client(monkeypatch, _state_file_host(root))

    resp = client.put("/api/extensions/ext-broken", json={"enabled": True}, headers=LOOPBACK)
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["applied"] is False
    assert data["error"] is not None
    assert "import failed" in data["error"]

    listed = {item["id"]: item for item in client.get("/api/extensions", headers=LOOPBACK).json()["data"]["extensions"]}
    assert listed["ext-broken"]["error"] is not None
    assert listed["ext-broken"]["enabled"] is True  # 状态照落盘（不回滚，与启动期语义一致）
    assert json.loads(isolated_state.read_text(encoding="utf-8")) == {
        "extensions": {"ext-broken": {"enabled": True}}
    }


def test_enable_broken_extension_keeps_core_alive(tmp_path, isolated_state, monkeypatch):
    root = tmp_path / "extensions"
    root.mkdir()
    _write_broken_extension(root)
    shutil.copytree(FIXTURES_DIR / DEMO_ID, root / DEMO_ID)

    from app.extensions.state import set_enabled

    set_enabled("ext-broken", False)
    client = _production_client(monkeypatch, _state_file_host(root))

    assert client.put("/api/extensions/ext-broken", json={"enabled": True}, headers=LOOPBACK).status_code == 200

    assert client.get("/api/health").status_code == 200
    assert client.get("/api/demo/ping", headers=LOOPBACK).status_code == 200


def test_put_bad_manifest_extension_is_unknown_and_not_persisted(
    tmp_path, isolated_state, monkeypatch
):
    """坏 manifest 的扩展不存在「启用成功」这条路：PUT 404 + 不落盘 + 不列出。"""
    root = tmp_path / "extensions"
    root.mkdir()
    shutil.copytree(FIXTURES_DIR / DEMO_ID, root / DEMO_ID)
    bad = root / "ext-bad-manifest"
    bad.mkdir()
    bad.joinpath("extension.json").write_text("{ this is not json", encoding="utf-8")

    client = _production_client(monkeypatch, _state_file_host(root))

    resp = client.put("/api/extensions/ext-bad-manifest", json={"enabled": True}, headers=LOOPBACK)
    assert resp.status_code == 404
    assert not isolated_state.exists()  # 一个字节都不写

    listed = [item["id"] for item in client.get("/api/extensions", headers=LOOPBACK).json()["data"]["extensions"]]
    assert "ext-bad-manifest" not in listed


def test_put_response_reports_no_restart(isolated_state, monkeypatch):
    """RestartRequired 恒为 false（启用与停用都一样）。"""
    client = _production_client(monkeypatch, _state_file_host(FIXTURES_DIR))

    for enabled in (False, True):
        resp = client.put(f"/api/extensions/{DEMO_ID}", json={"enabled": enabled}, headers=LOOPBACK)
        assert resp.status_code == 200
        assert resp.json()["data"]["restartRequired"] is False


def test_put_pure_frontend_reports_applied(tmp_path, isolated_state, monkeypatch):
    """纯前端扩展：没有后端可装 → applied=true、error=null。"""
    root = tmp_path / "extensions"
    root.mkdir()
    front_only = root / "ext-front-only"
    front_only.mkdir()
    front_only.joinpath("extension.json").write_text(
        json.dumps(
            {
                "id": "ext-front-only",
                "name": "纯前端扩展",
                "version": "1.0.0",
                "apiVersion": 1,
                "hosts": ["web"],
            }
        ),
        encoding="utf-8",
    )

    client = _production_client(monkeypatch, _state_file_host(root))

    resp = client.put("/api/extensions/ext-front-only", json={"enabled": False}, headers=LOOPBACK)
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["applied"] is True
    assert data["error"] is None
    assert data["restartRequired"] is False


# === Phase 1 阶段 AC：同一 app 上的完整往返 ====================================


def test_enable_disable_enable_round_trip_keeps_siblings_alive():
    """Phase 1 阶段 AC：启用 A → 200 → 停用 A → 404 → 再启用 A → 200。

    全程同一个 ``FastAPI`` 实例、同一个进程，不重建 app、不重启进程；同期已启用的 B
    （``ext-demo-twin``）端点始终 200，且它的 ``startup()`` / ``shutdown()`` 计数不变。
    """
    import asyncio

    state = ToggleState()
    host = _make_host(FIXTURES_DIR, state)
    app = _build_app(host)
    asyncio.run(host.startup())
    client = TestClient(app)

    twin_entry = _entry_of(host, TWIN_ID)
    twin_startup_before = len(twin_entry.module.STARTUP_CALLS)

    def ping_status() -> int:
        return client.get("/api/demo/ping", headers=LOOPBACK).status_code

    def twin_status() -> int:
        return client.get("/api/demo/twin", headers=LOOPBACK).status_code

    assert ping_status() == 200

    state.set(DEMO_ID, False)
    asyncio.run(host.apply_state(DEMO_ID))
    assert ping_status() == 404
    assert twin_status() == 200

    state.set(DEMO_ID, True)
    asyncio.run(host.apply_state(DEMO_ID))
    assert ping_status() == 200
    assert twin_status() == 200

    assert client.get("/api/health").status_code == 200
    assert len(twin_entry.module.STARTUP_CALLS) == twin_startup_before  # B 没被牵连重启
    assert twin_entry.module.SHUTDOWN_CALLS == []  # B 没被牵连关停
    assert len(_routes_for(app, "/api/demo/ping")) == 1  # 没有重复挂载


# === Phase 3 (G1): 真实 message-stats 扩展的运行期启用 =========================
#
# 上面所有用例用的都是 `tests/fixtures/` 里的一次性夹具；这一条刻意换成**仓库里真实的**
# `extensions/message-stats`，因为它才是用户抱怨的那张卡片背后的端点。G1 的原始表述是
# 「启用消息统计不需要重启后端，卡片数字立刻是真实值」—— 所以断言不只看 200，还要看到
# `messages_by_type["MessageType.USER_MESSAGE"] >= 1`：端点通了但数字是 0 的「假通」不算过。

MESSAGE_STATS_ID = "message-stats"
#: 仓库扩展根目录（`broca-web/backend/tests/` → 仓库根 → `extensions/`）
REPO_EXTENSIONS_ROOT = Path(__file__).resolve().parents[3] / "extensions"


class _FakeSessionService:
    """`get_session_service()` 的最小替身：会话存在即可（不连真实 DB）。"""

    async def get(self, session_id: str) -> dict[str, Any]:
        return {"session_id": session_id}


class _FakeMessageService:
    """按 `broca/session/service.py::get_message_stats_by_session` 的**真实形状**返回统计。

    `messages_by_type` 的键是 `str(MessageType)` —— `MessageType` 是 `str, Enum`，
    `str(MessageType.USER_MESSAGE)` 就是 `"MessageType.USER_MESSAGE"`，与卡片读取的键一致。
    """

    async def get_message_stats_by_session(self, session_id: str) -> dict[str, Any]:
        return {
            "total_messages": 13,
            "messages_by_type": {
                "MessageType.USER_MESSAGE": 7,
                "MessageType.AGENT_RESPONSE": 4,
                "MessageType.TOOL_CALL": 2,
            },
            "tool_call_errors": 0,
        }


class _FakeRunnerManager:
    """`RunnerManager()` 的替身：`get_status()` 返回 None → 响应里不出现 `runner` 键。"""

    def get_status(self, session_id: str) -> None:
        return None


def test_enable_message_stats_serves_nonzero_stats(isolated_state, monkeypatch):
    """G1（用户症状自动化）：不重启进程启用 message-stats，卡片端点的数字立刻非 0。

    `extensions/message-stats` 初始停用 → `/api/session/{id}/stats` 不存在（404）；
    一次 `PUT` 启用后，**同一个 TestClient** 下一次请求就返回真实的
    `messages_by_type`（这里用 fake 提供数据，路由本身是仓库里的真实现）；
    再停用一次 → 立刻回到 404（卡片消失）。
    """
    from app.extensions.state import set_enabled

    assert (REPO_EXTENSIONS_ROOT / MESSAGE_STATS_ID / "extension.json").is_file(), (
        f"仓库里找不到 message-stats 扩展: {REPO_EXTENSIONS_ROOT}"
    )

    set_enabled(MESSAGE_STATS_ID, False)  # 初始停用（写进被重定向到 tmp 的状态文件）
    host = _state_file_host(REPO_EXTENSIONS_ROOT)
    client = _production_client(monkeypatch, host)

    assert client.get("/api/session/s1/stats", headers=LOOPBACK).status_code == 404

    resp = client.put(
        f"/api/extensions/{MESSAGE_STATS_ID}", json={"enabled": True}, headers=LOOPBACK
    )
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["applied"] is True
    assert data["error"] is None
    assert data["restartRequired"] is False

    # 扩展在 PUT 里才被 import，所以 fake 必须打在**扩展模块**的命名空间上
    # （扩展自己 `from broca.session.service import ...`，patch `app.api.session` 无效）
    entry = next(item for item in host.extensions if item.id == MESSAGE_STATS_ID)
    assert entry.module is not None, entry.error
    monkeypatch.setattr(entry.module, "get_session_service", _FakeSessionService)
    monkeypatch.setattr(entry.module, "get_message_service", _FakeMessageService)
    monkeypatch.setattr(entry.module, "RunnerManager", _FakeRunnerManager)

    stats = client.get("/api/session/s1/stats", headers=LOOPBACK)
    assert stats.status_code == 200, stats.text
    body = stats.json()["data"]
    assert body["messages_by_type"]["MessageType.USER_MESSAGE"] >= 1
    assert body["total_messages"] >= 1
    assert client.get("/api/health").status_code == 200

    # 反向：同一个进程里停用 → 端点立即 404（用户的「卡片消失」）
    assert (
        client.put(
            f"/api/extensions/{MESSAGE_STATS_ID}", json={"enabled": False}, headers=LOOPBACK
        ).status_code
        == 200
    )
    assert client.get("/api/session/s1/stats", headers=LOOPBACK).status_code == 404
    assert client.get("/api/health").status_code == 200
