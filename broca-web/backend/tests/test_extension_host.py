"""Phase 2 / Task 2.1 — 后端扩展宿主：发现 → 校验 → 装配 → 释放。

7 条用例对应计划里 Task 2.1 的验收标准；核心主张是「坏扩展只被跳过，服务照常起」。
装配路径用 ``FastAPI()`` + 手工 ``include_router`` 搬演（``app/api/__init__.py`` 里做的事
就是这一行），因此这里可以确定性地断言「装配 → 200 / 不装配 → 404」，而不用把 fixture
真的写进仓库的 ``extensions/`` 目录。
"""

import asyncio
import json
import shutil
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from loguru import logger

from app.core.config import BACKEND_DIR, Settings, settings
from app.extensions.host import ExtensionHost, LoadedExtension
from app.extensions.manifest import ExtensionManifestError, parse_extension_manifest
from app.extensions.paths import resolve_extensions_root

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"
DEMO_DIR = FIXTURES_DIR / "ext-demo"


def _manifest_dict(extension_id: str, *, prefix: str = "/demo") -> dict:
    return {
        "id": extension_id,
        "name": extension_id,
        "version": "0.1.0",
        "apiVersion": 1,
        "loading": "builtin",
        "backend": {"entry": "backend/extension.py", "prefix": prefix},
    }


def _build_client(loaded: list[LoadedExtension], *, mount: bool) -> TestClient:
    """按 ``app/api/__init__.py`` 的方式装配：核心路由 + （可选）扩展路由。

    扩展 router 只挂到 ``/api`` 之下的 ``api_router`` 上（与生产一致）—— 扩展自己不
    带 ``/api`` 前缀，``manifest.prefix`` 提供 ``/demo`` 这类公共前缀。
    """
    from fastapi import APIRouter

    from app.main import health_check

    app = FastAPI()
    app.get("/api/health")(health_check)

    api = APIRouter()
    if mount:
        for ext in loaded:
            if ext.router is not None:
                api.include_router(
                    ext.router,
                    prefix=ext.manifest.prefix or "",
                    tags=[f"ext:{ext.manifest.id}"],
                )
    app.include_router(api, prefix="/api")
    return TestClient(app)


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


# --- AC2: 坏 manifest 只被跳过 -------------------------------------------------


def test_manifest_id_must_match_directory(tmp_path, warning_logs):
    root = tmp_path / "extensions"
    wrong = root / "wrong-name"
    wrong.mkdir(parents=True)
    wrong.joinpath("extension.json").write_text(
        json.dumps(_manifest_dict("ext-demo")), encoding="utf-8"
    )

    with pytest.raises(ExtensionManifestError, match="wrong-name"):
        parse_extension_manifest(wrong)

    host = ExtensionHost(root=root, enabled_resolver=lambda _id: True)
    assert host.discover() == []  # 不抛
    assert host.load() == []
    assert any("wrong-name" in message for message in warning_logs)


def test_invalid_manifest_is_skipped_without_raising(tmp_path, warning_logs):
    root = tmp_path / "extensions"
    broken = root / "ext-broken"
    broken.mkdir(parents=True)
    broken.joinpath("extension.json").write_text("{ this is not json", encoding="utf-8")
    shutil.copytree(DEMO_DIR, root / "ext-demo")

    host = ExtensionHost(root=root, enabled_resolver=lambda _id: True)
    assert [m.id for m in host.discover()] == ["ext-demo"]  # 不抛，坏扩展被跳过
    assert any("ext-broken" in message for message in warning_logs)
    assert [ext.manifest.id for ext in host.load()] == ["ext-demo"]

    # 扩展根目录整体缺失同样不得抛（生产首次安装就是这个状态）
    missing = ExtensionHost(root=tmp_path / "does-not-exist", enabled_resolver=lambda _id: True)
    assert missing.discover() == []
    assert missing.load() == []


# --- 回归: 纯前端扩展被「发现」但不「装配路由」 ---------------------------------
#
# 回归来源（Phase 6 端到端验收第 13 步 / 第 23 步）：`extensions/screenshot` 没有
# `backend.entry`，早先被 discover() 直接丢掉 → `GET /api/extensions` 只列 2 个扩展，
# 设置页无法关闭截图（`PUT /api/extensions/screenshot` 404）。设计意图是「发现 = 所有
# 扩展，装配 = 只有带后端的」，两者必须分开。


def test_pure_frontend_extension_is_discovered_but_not_loaded(tmp_path):
    root = tmp_path / "extensions"
    front_only = root / "ext-front-only"
    front_only.mkdir(parents=True)
    front_only.joinpath("extension.json").write_text(
        json.dumps(
            {
                "id": "ext-front-only",
                "name": "纯前端扩展",
                "version": "1.0.0",
                "apiVersion": 1,
                "loading": "builtin",
                "hosts": ["web"],
            }
        ),
        encoding="utf-8",
    )
    shutil.copytree(DEMO_DIR, root / "ext-demo")

    host = ExtensionHost(root=root, enabled_resolver=lambda _id: True)

    discovered = {m.id: m for m in host.discover()}
    assert set(discovered) == {"ext-demo", "ext-front-only"}
    assert discovered["ext-front-only"].has_backend is False
    assert discovered["ext-front-only"].entry == ""
    assert discovered["ext-demo"].has_backend is True

    # 装配只覆盖真的带后端的扩展：纯前端扩展不得被 import，也不得占位
    assert [ext.manifest.id for ext in host.load()] == ["ext-demo"]


# --- AC1: 启用 → 200 / 停用 → 404，核心路由两种情况都 200 -------------------------


def test_router_registered_and_absent_when_disabled():
    enabled_host = ExtensionHost(root=FIXTURES_DIR, enabled_resolver=lambda _id: True)
    # fixtures 根目录里还有 ext-capabilities（Phase 1 平台能力集成 fixture）：本用例只
    # 关心 ext-demo，所以按 id 取而不是按下标。
    loaded = [ext for ext in enabled_host.load() if ext.manifest.id == "ext-demo"]
    assert len(loaded) == 1
    assert loaded[0].router is not None

    with_extension = _build_client(loaded, mount=True)
    ping = with_extension.get("/api/demo/ping")
    assert ping.status_code == 200
    assert ping.json()["data"] == {"pong": True}
    assert with_extension.get("/api/health").status_code == 200

    # 停用态：状态文件里 enabled=false → load() 不返回 → 装配端拿不到 router
    disabled_host = ExtensionHost(root=FIXTURES_DIR, enabled_resolver=lambda _id: False)
    assert disabled_host.load() == []

    without_extension = _build_client(disabled_host.load(), mount=False)
    assert without_extension.get("/api/demo/ping").status_code == 404
    assert without_extension.get("/api/health").status_code == 200


# --- AC3: startup() 异常隔离 ---------------------------------------------------


def test_extension_startup_exception_is_isolated(tmp_path):
    root = tmp_path / "extensions"
    root.mkdir()
    shutil.copytree(DEMO_DIR, root / "ext-demo")

    boom = root / "ext-boom"
    (boom / "backend").mkdir(parents=True)
    boom.joinpath("extension.json").write_text(json.dumps(_manifest_dict("ext-boom")), encoding="utf-8")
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

    host = ExtensionHost(root=root, enabled_resolver=lambda _id: True)
    loaded = host.load()
    assert [ext.manifest.id for ext in loaded] == ["ext-boom", "ext-demo"]

    asyncio.run(host.startup())  # 不得抛

    by_id = {ext.manifest.id: ext for ext in loaded}
    assert by_id["ext-boom"].error is not None
    assert "boom" in by_id["ext-boom"].error
    assert by_id["ext-demo"].error is None
    assert by_id["ext-demo"].module is not None
    assert by_id["ext-demo"].module.STARTUP_CALLS == ["ext-demo"]

    client = _build_client(loaded, mount=True)
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/demo/ping").status_code == 200

    asyncio.run(host.shutdown())  # 对称，同样不得抛
    assert by_id["ext-demo"].module.SHUTDOWN_CALLS == ["ext-demo"]


# --- AC4: 三种布局 -------------------------------------------------------------


def test_extensions_root_resolves_to_repo_extensions_in_dev(tmp_path):
    repo = tmp_path / "repo"
    backend = repo / "broca-web" / "backend"
    backend.mkdir(parents=True)
    (repo / "pnpm-workspace.yaml").write_text("packages: []\n", encoding="utf-8")

    assert resolve_extensions_root(backend) == (repo / "extensions").resolve()

    # 本仓库（dev 布局）也必须解析到 <repo>/extensions，而不是 <broca-web>/extensions
    assert (BACKEND_DIR.parents[1] / "pnpm-workspace.yaml").exists()
    assert settings.extensions_root == resolve_extensions_root(BACKEND_DIR)
    if not settings.extensions_dir:
        assert settings.extensions_root == BACKEND_DIR.parents[1] / "extensions"


def test_extensions_root_resolves_to_web_dir_in_prod_layout(tmp_path):
    web = tmp_path / "broca_home" / "web"
    backend = web / "backend"
    backend.mkdir(parents=True)
    # 安装布局没有 repo 标记 → 必须落到 <broca_home>/web/extensions，
    # 而不是错误的 <broca_home>/extensions（那会让所有后端扩展静默不发现）。
    assert not (tmp_path / "broca_home" / "pnpm-workspace.yaml").exists()

    assert resolve_extensions_root(backend) == (web / "extensions").resolve()


def test_extensions_dir_env_overrides_default(tmp_path):
    repo = tmp_path / "repo"
    backend = repo / "broca-web" / "backend"
    backend.mkdir(parents=True)
    (repo / "pnpm-workspace.yaml").write_text("packages: []\n", encoding="utf-8")
    custom = tmp_path / "custom-extensions"

    # 显式值（.env 里的 BROCA_EXTENSIONS_DIR）覆盖一切布局推导
    assert resolve_extensions_root(backend, explicit=str(custom)) == custom.resolve()
    assert resolve_extensions_root(backend, explicit=custom) == custom.resolve()
    # 空字符串 = 未设置 → 回到布局推导
    assert resolve_extensions_root(backend, explicit="") == (repo / "extensions").resolve()
    # 支持 ~ 展开
    assert resolve_extensions_root(backend, explicit="~/broca-ext").name == "broca-ext"

    # Settings.extensions_dir 只是把值传给同一个纯函数
    assert Settings(extensions_dir=str(custom)).extensions_root == custom.resolve()


# --- Task 1.2: 多文件后端扩展（load_sibling_module）-----------------------------


def _write_sibling_extension(root: Path, extension_id: str, *, helper_source: str, entry_source: str) -> None:
    """在 ``root`` 下造一个「入口 + 兄弟模块」的两文件后端扩展。"""
    backend = root / extension_id / "backend"
    backend.mkdir(parents=True)
    (root / extension_id / "extension.json").write_text(
        json.dumps(_manifest_dict(extension_id, prefix=f"/{extension_id}")), encoding="utf-8"
    )
    (backend / "helper.py").write_text(helper_source, encoding="utf-8")
    (backend / "extension.py").write_text(entry_source, encoding="utf-8")


def test_sibling_module_loads_relative_to_entry(tmp_path):
    root = tmp_path / "extensions"
    _write_sibling_extension(
        root,
        "ext-sibling",
        helper_source='PING_VALUE = {"from": "sibling"}\n',
        entry_source=(
            "from fastapi import APIRouter\n"
            "\n"
            "from app.extensions.host import load_sibling_module\n"
            "\n"
            "helper = load_sibling_module(__file__, 'helper')\n"
            "\n"
            "router = APIRouter()\n"
            "\n"
            "\n"
            "@router.get('/ping')\n"
            "async def ping() -> dict:\n"
            "    return helper.PING_VALUE\n"
        ),
    )

    host = ExtensionHost(root=root, enabled_resolver=lambda _id: True)
    loaded = host.load()
    assert [ext.manifest.id for ext in loaded] == ["ext-sibling"]
    assert loaded[0].error is None

    client = _build_client(loaded, mount=True)
    response = client.get("/api/ext-sibling/ping")
    assert response.status_code == 200
    assert response.json() == {"from": "sibling"}


def test_sibling_modules_can_load_each_other(tmp_path):
    """同一目录两个兄弟模块互相 ``load_sibling_module`` 能跑通（不靠 sys.path）。"""
    root = tmp_path / "extensions"
    _write_sibling_extension(
        root,
        "ext-chain",
        helper_source=(
            "from app.extensions.host import load_sibling_module\n"
            "\n"
            "inner = load_sibling_module(__file__, 'helper_inner')\n"
            "COMBINED = inner.VALUE * 2\n"
        ),
        entry_source=(
            "from fastapi import APIRouter\n"
            "\n"
            "from app.extensions.host import load_sibling_module\n"
            "\n"
            "helper = load_sibling_module(__file__, 'helper')\n"
            "\n"
            "router = APIRouter()\n"
            "\n"
            "\n"
            "@router.get('/ping')\n"
            "async def ping() -> dict:\n"
            "    return {'combined': helper.COMBINED}\n"
        ),
    )
    (root / "ext-chain" / "backend" / "helper_inner.py").write_text("VALUE = 21\n", encoding="utf-8")

    loaded = ExtensionHost(root=root, enabled_resolver=lambda _id: True).load()
    assert loaded[0].error is None, loaded[0].error
    assert _build_client(loaded, mount=True).get("/api/ext-chain/ping").json() == {"combined": 42}


def test_sibling_module_reloads_on_each_call(tmp_path):
    backend = tmp_path / "backend"
    backend.mkdir()
    helper = backend / "helper.py"
    entry = backend / "extension.py"
    entry.write_text("", encoding="utf-8")

    from app.extensions.host import load_sibling_module

    helper.write_text("VALUE = 1\n", encoding="utf-8")
    first = load_sibling_module(entry, "helper")
    assert first.VALUE == 1

    helper.write_text("VALUE = 2\n", encoding="utf-8")
    second = load_sibling_module(entry, "helper")
    assert second.VALUE == 2
    assert second is not first  # 不复用 sys.modules 里的旧对象


def test_missing_sibling_module_is_isolated(tmp_path, warning_logs):
    root = tmp_path / "extensions"
    _write_sibling_extension(
        root,
        "ext-bad-sibling",
        helper_source="VALUE = 1\n",
        entry_source=(
            "from fastapi import APIRouter\n"
            "\n"
            "from app.extensions.host import load_sibling_module\n"
            "\n"
            "missing = load_sibling_module(__file__, 'nope')\n"
            "\n"
            "router = APIRouter()\n"
        ),
    )
    shutil.copytree(DEMO_DIR, root / "ext-demo")

    host = ExtensionHost(root=root, enabled_resolver=lambda _id: True)
    loaded = host.load()  # 不得抛
    by_id = {ext.manifest.id: ext for ext in loaded}

    assert "ext-bad-sibling" in by_id
    assert by_id["ext-bad-sibling"].error is not None
    assert "nope" in by_id["ext-bad-sibling"].error
    assert by_id["ext-demo"].error is None
    assert any("ext-bad-sibling" in message for message in warning_logs)
    assert not any("nope" in message and "ext-demo" in message for message in warning_logs)
