"""装配 / 单实例 / 生命周期。

三条主张：

1. 缺配置、缺可选依赖、锁被占用 → ``startup()`` 不抛、不启动任何组件、``status`` 说明原因；
2. 配置合法 → 两个组件各启动一次，``connected`` 初值 False（异步连上），``shutdown()``
   各自 stop 一次；
3. ``startup()`` 幂等 —— 重复调用只启动一次（``dev --reload`` / 多 worker 下不产生第二条
   飞书 WS）。

组件全部替换成假的（``module.feishu_ws.FeishuWsWorker`` / ``module.broca_socket.BrocaSocketBridge``）：
真实那两条会在测试里开线程、连端口。
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from conftest import (
    STATUS_PATH,
    FakeBridge,
    FakeWsWorker,
    bridge_status,
    build_bridge_app,
    load_bridge,
    write_bridge_config,
)


# --- AC1: 缺 app_secret ---------------------------------------------------


@pytest.mark.asyncio
async def test_missing_secret_keeps_app_alive(wired, bridge_ext, config_dir: Path):
    write_bridge_config(config_dir, app_secret="")
    wired._started = False

    await wired.startup()  # 不抛

    assert wired._state["running"] is False
    assert FakeWsWorker.instances == []
    assert FakeBridge.instances == []

    data = bridge_status(bridge_ext)
    assert data["configured"] is False
    assert "app_secret" in data["reason"]


# --- AC2: 合法配置 → 生命周期 ---------------------------------------------


@pytest.mark.asyncio
async def test_startup_and_shutdown_lifecycle(wired, bridge_ext, config_dir: Path):
    write_bridge_config(config_dir)

    await wired.startup()
    await asyncio.sleep(0)  # 让 create_task 里的 bridge.start() 真的跑起来

    assert wired._state["running"] is True
    assert wired._state["connected"] is False  # 冷启动：还没连上
    assert len(FakeWsWorker.instances) == 1
    assert len(FakeBridge.instances) == 1
    assert FakeWsWorker.instances[0].started == 1
    assert FakeBridge.instances[0].started == 1

    assert bridge_status(bridge_ext)["running"] is True
    assert bridge_status(bridge_ext)["connected"] is False

    await wired.shutdown()
    await wired.shutdown()  # 幂等

    assert FakeBridge.instances[0].stopped == 1
    assert FakeWsWorker.instances[0].stopped == 1
    assert wired._state["running"] is False
    assert wired._state["connected"] is False
    assert bridge_status(bridge_ext)["running"] is False


# --- AC3: startup() 幂等 --------------------------------------------------


@pytest.mark.asyncio
async def test_startup_is_idempotent(wired, config_dir: Path):
    from loguru import logger

    messages: list[str] = []
    handler_id = logger.add(lambda m: messages.append(m.record["message"]), level="INFO")
    write_bridge_config(config_dir)

    try:
        await wired.startup()
        await wired.startup()
        await asyncio.sleep(0)  # 让 create_task 里的 bridge.start() 真的跑起来
    finally:
        logger.remove(handler_id)

    # 端到端验收依赖这条日志，且它只能出现一次
    started_logs = [m for m in messages if "Feishu bridge started" in m]
    assert len(started_logs) == 1, started_logs

    assert len(FakeWsWorker.instances) == 1
    assert len(FakeBridge.instances) == 1
    assert FakeWsWorker.instances[0].started == 1
    assert FakeBridge.instances[0].started == 1

    await wired.shutdown()


@pytest.mark.asyncio
async def test_started_flag_reset_on_shutdown(wired, config_dir: Path):
    write_bridge_config(config_dir)
    await wired.startup()
    await wired.shutdown()

    assert wired._started is False
    await wired.startup()  # 允许再次装配（等同于后端重启）
    assert len(FakeWsWorker.instances) == 2

    await wired.shutdown()


# --- AC4: 锁被另一个"进程"占用 -------------------------------------------


@pytest.mark.asyncio
async def test_second_instance_is_refused(wired, bridge_ext, config_dir: Path, tmp_path: Path):
    fcntl = pytest.importorskip("fcntl")
    write_bridge_config(config_dir)

    lock_file = tmp_path / "held.lock"
    lock_file.parent.mkdir(parents=True, exist_ok=True)
    holder = open(lock_file, "w", encoding="utf-8")  # noqa: SIM115 - 模拟另一个进程持有
    fcntl.flock(holder, fcntl.LOCK_EX | fcntl.LOCK_NB)
    wired.lock_path = lambda: lock_file

    try:
        await wired.startup()
    finally:
        holder.close()

    assert wired._state["running"] is False
    assert "lock" in (wired._state["reason"] or "")
    assert FakeWsWorker.instances == []
    assert FakeBridge.instances == []

    # 后端其它接口照常
    client = TestClient(build_bridge_app(bridge_ext))
    assert client.get("/api/health").status_code == 200
    assert client.get(STATUS_PATH).status_code == 200


# --- AC5: 可选依赖缺失被隔离 ---------------------------------------------


@pytest.mark.asyncio
async def test_missing_dependency_is_isolated(
    wired, bridge_ext, config_dir: Path, monkeypatch: pytest.MonkeyPatch
):
    write_bridge_config(config_dir)
    monkeypatch.setitem(sys.modules, "lark_oapi", None)

    await wired.startup()  # 不抛

    assert wired._state["running"] is False
    assert "lark" in (wired._state["reason"] or "")
    assert FakeWsWorker.instances == []
    assert FakeBridge.instances == []

    client = TestClient(build_bridge_app(bridge_ext))
    assert client.get("/api/health").status_code == 200
    response = client.get(STATUS_PATH)
    assert response.status_code == 200
    assert "lark" in (response.json()["reason"] or "")


# --- 附属：status 的 pending 计入在途那一条 --------------------------------


@pytest.mark.asyncio
async def test_pending_counts_in_flight(wired, bridge_ext, config_dir: Path):
    write_bridge_config(config_dir)
    await wired.startup()
    await asyncio.sleep(0)

    queue_obj = wired._state["queue"]
    queue_obj.put_nowait({"chat_id": "oc_x", "text": "a"})
    assert bridge_status(bridge_ext)["pending"] == 1

    wired._state["in_flight"] = True
    assert bridge_status(bridge_ext)["pending"] == 2

    await wired.shutdown()


def test_lock_path_is_under_user_config_dir():
    """锁文件必须在 ``~/.broca`` 下（不能写 ``/tmp``：重启后可能被别人接管）。"""
    module = load_bridge().module
    assert module is not None
    path = str(module.lock_path())
    assert path.endswith(".broca/feishu-bridge.lock")
    assert not path.startswith("/tmp")
