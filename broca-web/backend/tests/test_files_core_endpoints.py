"""共享文件端点在「一个扩展都没装」时仍必须在 `/api` 下。

Phase 4 把 `/files/info`、`/files/preview`、`/files/edit` 搬进了 `file-preview` 扩展，
而 `/files`、`/files/complete`、`/files/home`、`/files/raw`、`/files/upload` 留在核心：
附件缩略图（`/files/raw`）、上传（`/files/upload`）、输入框 `#`/`@` 补全（`/files/complete`）
都不该依赖任何扩展 —— 用户把扩展全关掉之后，聊天页仍然要能用。

装配方式刻意与 `app/api/__init__.py` 一致（核心 router + `ExtensionHost.load()` 的路由），
但把扩展根目录指向空的 `tmp_path`，于是「加载 0 个扩展」是确定性的，不受仓库里
真有哪些扩展影响。
"""

from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient

from app.api import files as files_api
from app.extensions.host import ExtensionHost

#: 必须留在核心的共享端点（method, path）
SHARED_ENDPOINTS = [
    ("GET", "/api/files"),
    ("GET", "/api/files/complete"),
    ("GET", "/api/files/raw"),
    ("GET", "/api/files/home"),
    ("POST", "/api/files/upload"),
]

#: 搬进 file-preview 扩展的端点：没有扩展时不能存在
MIGRATED_ENDPOINTS = [
    ("GET", "/api/files/info"),
    ("GET", "/api/files/preview"),
    ("PUT", "/api/files/edit"),
]


def _assemble_app(extension_routers) -> FastAPI:
    """核心 files router + 给定的扩展路由，整体挂在 /api（与生产同一顺序）。"""
    app = FastAPI()
    api = APIRouter()
    api.include_router(files_api.router)
    for router, prefix in extension_routers:
        api.include_router(router, prefix=prefix)
    app.include_router(api, prefix="/api")
    return app


def _route_set(app: FastAPI) -> set[tuple[str, str]]:
    return {
        (method, route.path)
        for route in app.routes
        for method in getattr(route, "methods", set()) or set()
    }


def test_shared_endpoints_registered_without_any_extension(tmp_path):
    """扩展宿主加载 0 个扩展时，5 条共享路由都在 app.routes 里。"""
    host = ExtensionHost(root=tmp_path)  # 空目录 → 发现 0 个扩展
    loaded = host.load()
    assert loaded == []

    app = _assemble_app([(item.router, item.manifest.prefix) for item in loaded if item.router])
    routes = _route_set(app)

    for method, path in SHARED_ENDPOINTS:
        assert (method, path) in routes, f"共享端点 {method} {path} 不在核心路由里"
    for method, path in MIGRATED_ENDPOINTS:
        assert (method, path) not in routes, f"{method} {path} 应该只在扩展里注册"


def test_shared_endpoints_served_without_any_extension(tmp_path):
    """没有扩展时补全 / home / 列表仍然可用（输入框补全与工作区选择器依赖它们）。"""
    host = ExtensionHost(root=tmp_path)
    app = _assemble_app(
        [(item.router, item.manifest.prefix) for item in host.load() if item.router is not None]
    )
    client = TestClient(app)

    assert client.get("/api/files", params={"path": str(tmp_path)}).status_code == 200
    assert client.get("/api/files/home").status_code == 200

    (tmp_path / "alpha.txt").write_text("x", encoding="utf-8")
    complete = client.get("/api/files/complete", params={"base": str(tmp_path), "prefix": "al"})
    assert complete.status_code == 200
    names = [item["name"] for item in complete.json()["data"]["completions"]]
    assert "alpha.txt" in names
