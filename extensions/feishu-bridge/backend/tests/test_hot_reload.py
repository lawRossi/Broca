"""配置热加载 + 两个把排查带偏的诊断 bug。

现场事故（2026-12-01）复现：配置文件里 ``"app_id": "cli_xxx""`` 多了一个引号 →
``load_extension_config`` 静默退回默认值 → status 只报「缺少必填字段 app_id/app_secret/
agent_id」→ 用户去翻凭据，而真错因是 JSON 语法。修好文件后又必须重启后端才生效。

本文件的四条主张：

1. **损坏要说根因**：``config_error`` 点名 JSON 语法错误，``reason`` 不再把责任推给字段；
2. **旧原因不许当新结论**：配置已经改好、还没应用时，不能再显示上一次启动失败的 reason；
3. **改配置不用重启后端**：合法 → 自动启动；变了 → 热重启；变不合法 → 停机；
4. **热重启不静默丢消息**：在途 + 排队的那几条要接到新队列。

组件全部是假的（见 ``conftest.FakeWsWorker`` / ``FakeBridge``）；文件选择器（``WATCH_INTERVAL``）
在需要"自动生效"的用例里被压到 50ms。
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from conftest import (
    BRIDGE_ID,
    FakeBridge,
    FakeWsWorker,
    bridge_status,
    build_bridge_app,
    load_bridge,
    write_bridge_config,
    write_bridge_config_text,
)

CORRUPT = '{\n  "app_id": "cli_aa45cd1315b89bf4"",\n  "app_secret": "s"\n}'


def _app(bridge_ext):
    return build_bridge_app(bridge_ext)


def _post_reload(bridge_ext) -> dict[str, Any]:
    return TestClient(_app(bridge_ext)).post(f"/api/{BRIDGE_ID}/reload").json()


# --- AC1: JSON 语法错误必须说成「配置文件损坏」，不能甩锅给字段 -----------------


@pytest.mark.asyncio
async def test_corrupt_config_reports_root_cause(wired, bridge_ext, config_dir: Path):
    write_bridge_config_text(config_dir, CORRUPT)

    await wired.startup()  # 不抛

    assert wired._state["running"] is False
    data = bridge_status(bridge_ext)

    assert data["configured"] is False
    assert data["config_error"] is not None and "JSON" in data["config_error"]
    assert "配置文件损坏" in data["reason"], data["reason"]
    # 现场之所以排查跑偏：旧实现这里只出现字段名，没有一个字提到 JSON
    assert "缺少必填字段" not in data["reason"]
    # 但缺字段这一后果仍然体现在 configured 上（字段级真源不变）
    assert FakeWsWorker.instances == []


@pytest.mark.asyncio
async def test_corrupt_config_keeps_running_bridge(wired, bridge_ext, config_dir: Path):
    """改配置手一抖（多一个引号）不能把正在用的桥停掉。"""
    write_bridge_config(config_dir)
    await wired.startup()
    await asyncio.sleep(0)
    assert wired._state["running"] is True

    write_bridge_config_text(config_dir, CORRUPT)
    assert await wired.apply_config("watch") == "config_error"

    assert wired._state["running"] is True  # 老桥还在跑
    assert FakeWsWorker.instances[0].stopped == 0
    data = bridge_status(bridge_ext)
    assert data["running"] is True
    assert data["config_error"] is not None

    await wired.shutdown()


# --- AC2: 修好配置后，旧 reason 不能当新结论 ----------------------------------


@pytest.mark.asyncio
async def test_stale_reason_is_not_reported_after_config_fixed(
    wired, bridge_ext, config_dir: Path
):
    write_bridge_config(config_dir, app_secret="")
    await wired.startup()
    assert "app_secret" in (wired._state["reason"] or "")

    # 用户把 app_secret 补上，但热加载还没来得及跑（模拟 status 先到）
    write_bridge_config(config_dir)
    data = bridge_status(bridge_ext)

    assert data["configured"] is True
    assert data["running"] is False
    assert "缺少必填字段" not in (data["reason"] or ""), data["reason"]
    assert "尚未应用" in (data["reason"] or "") or data["reason"] is None
    # 提示里必须报**真实**的轮询间隔（从常量插值）。写死成旧值就是在骗用户等错时间
    if data["reason"]:
        assert f"≤{wired.WATCH_INTERVAL:g}s" in data["reason"], data["reason"]


# --- AC3: 改配置 → 自动启动 / 热重启 / 停机（不重启后端） ----------------------


@pytest.mark.asyncio
async def test_hot_start_when_config_becomes_valid(wired, bridge_ext, config_dir: Path):
    """先缺字段（不启动）→ 补齐 → 热启动。"""
    write_bridge_config(config_dir, agent_id="")
    await wired.startup()
    assert wired._state["running"] is False
    assert FakeWsWorker.instances == []

    write_bridge_config(config_dir)  # 用户补上 agent_id
    assert await wired.apply_config("api") == "started"
    await asyncio.sleep(0)

    assert wired._state["running"] is True
    assert len(FakeWsWorker.instances) == 1
    assert FakeWsWorker.instances[0].kwargs["app_id"] == "cli_test_app_id_0001"
    await wired.shutdown()


@pytest.mark.asyncio
async def test_hot_restart_applies_new_credential(wired, config_dir: Path):
    write_bridge_config(config_dir)
    await wired.startup()
    await asyncio.sleep(0)

    write_bridge_config(config_dir, app_secret="rotated_secret", agent_id="agent_new_002")
    assert await wired.apply_config("api") == "restarted"
    await asyncio.sleep(0)

    assert len(FakeWsWorker.instances) == 2
    assert FakeWsWorker.instances[0].stopped == 1  # 旧组件被停掉
    assert FakeWsWorker.instances[1].kwargs["app_secret"] == "rotated_secret"
    assert FakeBridge.instances[1].kwargs["cfg"]["agent_id"] == "agent_new_002"
    assert FakeWsWorker.instances[1].started == 1
    assert wired._state["running"] is True
    await wired.shutdown()


@pytest.mark.asyncio
async def test_unchanged_config_is_a_noop(wired, config_dir: Path):
    """热加载守护每 5s 都会问一次 —— 没变就不能重建组件（否则等于每 5s 断一次线）。"""
    write_bridge_config(config_dir)
    await wired.startup()
    await asyncio.sleep(0)

    assert await wired.apply_config("watch") == "unchanged"
    assert await wired.apply_config("watch") == "unchanged"

    assert len(FakeWsWorker.instances) == 1
    assert len(FakeBridge.instances) == 1
    await wired.shutdown()


@pytest.mark.asyncio
async def test_invalid_config_stops_running_bridge(wired, config_dir: Path):
    """配置被清空凭据 → 停机（不能继续用旧凭据假装正常）。"""
    write_bridge_config(config_dir)
    await wired.startup()
    await asyncio.sleep(0)

    write_bridge_config(config_dir, app_secret="   ")
    assert await wired.apply_config("api") == "stopped"

    assert wired._state["running"] is False
    assert FakeWsWorker.instances[0].stopped == 1
    assert "app_secret" in (wired._state["reason"] or "")


# --- AC4: 热重启不静默丢消息 -------------------------------------------------


@pytest.mark.asyncio
async def test_hot_restart_carries_pending_messages(wired, config_dir: Path):
    write_bridge_config(config_dir)
    await wired.startup()
    await asyncio.sleep(0)

    # 旧桥上有 1 条在途 + 2 条排队
    old_bridge = FakeBridge.instances[0]
    old_bridge.pending = [
        {"chat_id": "oc_x", "text": "[飞书消息] 在途"},
        {"chat_id": "oc_x", "text": "[飞书消息] 排队1"},
        {"chat_id": "oc_x", "text": "[飞书消息] 排队2"},
    ]

    write_bridge_config(config_dir, agent_id="agent_new_002")
    assert await wired.apply_config("api") == "restarted"

    new_queue = wired._state["queue"]
    texts = [new_queue.get_nowait()["text"] for _ in range(3)]
    assert texts == [
        "[飞书消息] 在途",
        "[飞书消息] 排队1",
        "[飞书消息] 排队2",
    ]  # 顺序不变
    assert wired._state["dropped"] == 0
    await wired.shutdown()


# --- AC5: 热加载守护真的会自己动（不用调 /reload） ---------------------------


@pytest.mark.asyncio
async def test_watcher_applies_config_change_automatically(
    wired, bridge_ext, config_dir: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(wired, "WATCH_INTERVAL", 0.05)

    write_bridge_config(config_dir, app_secret="")
    await wired.startup()
    assert wired._state["running"] is False

    write_bridge_config(config_dir)  # 用户只改文件，不碰接口

    for _ in range(40):  # 最多等 2s
        await asyncio.sleep(0.05)
        if wired._state["running"]:
            break

    assert wired._state["running"] is True
    assert bridge_status(bridge_ext)["hot_reload"] is True
    await wired.shutdown()


@pytest.mark.asyncio
async def test_watcher_stops_after_shutdown(wired, config_dir: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(wired, "WATCH_INTERVAL", 0.05)
    write_bridge_config(config_dir)
    await wired.startup()
    await wired.shutdown()

    assert wired._watch_task is None


# --- AC6: POST /reload 立即生效（脚本化改配置的入口） ------------------------


@pytest.mark.asyncio
async def test_reload_endpoint_applies_immediately(wired, bridge_ext, config_dir: Path):
    write_bridge_config(config_dir, agent_id="")
    await wired.startup()

    assert _post_reload(bridge_ext)["action"] == "invalid"

    write_bridge_config(config_dir)
    data = _post_reload(bridge_ext)
    await asyncio.sleep(0)

    assert data["action"] == "started"
    assert data["running"] is True
    assert data["configured"] is True
    assert data["pending"] == 0
    await wired.shutdown()


# --- 附属：config.file_signature 只 stat 不解析 ------------------------------


def test_file_signature_tracks_content_change(config_dir: Path):
    module = load_bridge().module
    assert module is not None
    cfg = module.config

    assert cfg.file_signature() is None  # 还没生成

    path = write_bridge_config(config_dir)
    first = cfg.file_signature()
    assert first is not None
    assert first[0] == int(path.stat().st_mtime_ns)

    path.write_text(path.read_text(encoding="utf-8") + "\n", encoding="utf-8")
    second = cfg.file_signature()
    assert second != first
