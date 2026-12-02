"""让扩展测试对着**工作区源码**跑，而不是 `poetry install` 拷进 site-packages 的快照。

做法与 `broca-web/backend/tests/conftest.py`、`extensions/message-search/backend/tests/`
完全一致：pytest 会把本测试目录放进 `sys.path[0]`，于是 `from app...` 会解析到旧副本。

路径推算：本文件 → tests(0) → backend(1) → feishu-bridge(2) → extensions(3) → 仓库根(4)。
"""

import json
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient

_BACKEND_ROOT = str(Path(__file__).resolve().parents[4] / "broca-web" / "backend")
if sys.path and sys.path[0] != _BACKEND_ROOT:
    sys.path.insert(0, _BACKEND_ROOT)

from app.core.config import settings  # noqa: E402 - 必须在 sys.path 之后
from app.extensions import config as ext_config  # noqa: E402
from app.extensions.host import ExtensionHost  # noqa: E402

BRIDGE_ID = "feishu-bridge"
#: 统一布局：所有扩展的配置都叫 ``<extensions>/<id>/configs.json``
CONFIG_SUBPATH = f"{BRIDGE_ID}/configs.json"
STATUS_PATH = f"/api/{BRIDGE_ID}/status"
# tests(0) → backend(1) → feishu-bridge(2) → extensions(3)
EXTENSIONS_ROOT = Path(__file__).resolve().parents[3]


@pytest.fixture
def config_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """把扩展配置目录指到 tmp_path，绝不读写真实 ``~/.broca``。"""
    config_path = tmp_path / "configs.json"
    config_path.write_text("{}", encoding="utf-8")
    monkeypatch.setattr(settings, "broca_config", str(config_path))
    monkeypatch.setattr(ext_config, "_logged_paths", set())
    return config_path.parent / "extensions"


def load_bridge():
    """用**真实** `ExtensionHost` 加载仓库里的 feishu-bridge 扩展。"""
    host = ExtensionHost(
        root=EXTENSIONS_ROOT, enabled_resolver=lambda ext_id: ext_id == BRIDGE_ID
    )
    loaded = [ext for ext in host.load() if ext.manifest.id == BRIDGE_ID]
    assert len(loaded) == 1, [ext.manifest.id for ext in loaded]
    assert loaded[0].error is None, loaded[0].error
    assert loaded[0].router is not None
    return loaded[0]


@pytest.fixture
def bridge_ext():
    """已加载的 feishu-bridge 扩展（含 ``.module``，可读 ``_state``）。"""
    return load_bridge()


# --- 可复用的假组件与夹具 ---------------------------------------------------
#
# 放在 conftest 里是因为 test_wiring.py（装配/幂等）与 test_hot_reload.py（热加载）
# 都要用同一套假组件：真实组件会开线程、连 Socket.IO 端口、连飞书。


FULL_CONFIG: dict[str, Any] = {
    "app_id": "cli_test_app_id_0001",
    "app_secret": "secret_value_0123456789",
    "agent_id": "agent_test_001",
    "text_prefix": "[飞书消息] ",
    "dedup_max": 512,
    "queue_maxsize": 0,
    "client_id": "feishu_bridge",
    "socketio_url": "",
}


def bridge_config_path(config_dir: Path) -> Path:
    """返回测试配置目录下该扩展的配置文件路径（统一布局）。"""
    return config_dir / CONFIG_SUBPATH


def write_bridge_config_text(config_dir: Path, text: str) -> Path:
    """把**原文**写入该扩展的配置文件（可用来造坏 JSON）。"""
    path = bridge_config_path(config_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def write_bridge_config(config_dir: Path, **overrides: Any) -> Path:
    """在测试配置目录写一份合法的扩展配置（可被 overrides 覆盖）。"""
    values = dict(FULL_CONFIG)
    values.update(overrides)
    return write_bridge_config_text(
        config_dir, json.dumps(values, ensure_ascii=False)
    )


def build_bridge_app(bridge_ext) -> FastAPI:
    """代表「后端其它接口」：health + 扩展 router（真实 manifest 前缀）。"""
    app = FastAPI()
    app.get("/api/health")(lambda: {"status": "ok"})
    api = APIRouter()
    api.include_router(bridge_ext.router, prefix=bridge_ext.manifest.prefix or "")
    app.include_router(api, prefix="/api")
    return app


def bridge_status(bridge_ext) -> dict[str, Any]:
    return TestClient(build_bridge_app(bridge_ext)).get(STATUS_PATH).json()


class FakeWsWorker:
    """假飞书 WS worker（记录 start / stop 次数与构造参数）。"""

    instances: list["FakeWsWorker"] = []

    def __init__(self, **kwargs: Any) -> None:
        self.kwargs = kwargs
        self.started = 0
        self.stopped = 0
        self.dropped = 0
        FakeWsWorker.instances.append(self)

    def start(self) -> None:
        self.started += 1

    def stop(self, timeout: float = 5.0) -> None:
        self.stopped += 1


class FakeBridge:
    """假 Socket.IO 桥接（``drain_pending`` 供热重启接管消息）。"""

    instances: list["FakeBridge"] = []

    def __init__(self, **kwargs: Any) -> None:
        self.kwargs = kwargs
        self.started = 0
        self.stopped = 0
        self.pending: list[dict[str, Any]] = []
        FakeBridge.instances.append(self)

    async def start(self) -> bool:
        self.started += 1
        return False  # 冷启动：此刻还没连上

    async def stop(self) -> None:
        self.stopped += 1

    def drain_pending(self) -> list[dict[str, Any]]:
        items, self.pending = self.pending, []
        return list(items)


@pytest.fixture(autouse=True)
def _reset_fakes():
    FakeWsWorker.instances.clear()
    FakeBridge.instances.clear()
    yield


@pytest.fixture
def wired(bridge_ext, config_dir: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """把扩展的兄弟模块换成假组件，并把锁文件指到 tmp_path。"""
    module = bridge_ext.module
    assert module is not None
    monkeypatch.setattr(module.feishu_ws, "FeishuWsWorker", FakeWsWorker)
    monkeypatch.setattr(module.broca_socket, "BrocaSocketBridge", FakeBridge)
    monkeypatch.setattr(module, "lock_path", lambda: tmp_path / "home" / ".broca" / module.LOCK_FILENAME)
    reset_bridge_state(module)
    yield module
    # 别把热加载守护漏给下一个用例（每用例一个新 event loop）
    module._cancel_watcher()


def reset_bridge_state(module: Any) -> None:
    """把扩展的模块级状态恢复到「刚 import 完」的样子。"""
    module._cancel_watcher()
    module._state.update(
        running=False, connected=False, reason=None, client=None, queue=None,
        in_flight=False, dropped=0, last_error=None, ws_worker=None, bridge=None,
        config_error=None, applied_fingerprint=None, reason_fp=None, problems=[],
    )
    module._started = False
    module._last_start_attempt = 0.0
