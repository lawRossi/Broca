"""插件状态真源与降级（G3 / F1）：后端不可达时按缓存 + 明确提示。

对应计划 Task 3.1 的 AC3。"失败方向"是本用例的重点：**不是**静默全开（那会让
未适配的扩展全被激活），也**不是**零扩展（用户会以为没装插件）。
"""

from __future__ import annotations

import json

import pytest

from broca_tui.api.client import APIClient
from broca_tui.plugins import SYNC_NOTICE, TuiExtensionHost
from tests.conftest import write_tui_extension


def _host(tmp_path, **kwargs) -> TuiExtensionHost:
    return TuiExtensionHost(
        extensions_root=tmp_path / "extensions",
        cache_path=tmp_path / "tui-extensions.json",
        http_factory=APIClient,
        **kwargs,
    )


@pytest.mark.asyncio
async def test_backend_unreachable_uses_cache_and_flags_unsynced(tmp_path, offline_backend):
    """AC3：上次成功结果被缓存；后端不可达时按缓存展示 + 明确提示「扩展状态未同步」。"""
    # 1) 第一次启动：后端可用 → 写入缓存
    online = _host(tmp_path)
    assert await online.sync() is True
    cache_file = tmp_path / "tui-extensions.json"
    assert cache_file.is_file(), "成功同步后没有写缓存"
    assert online.sync_notice == ""

    # 2) 第二次启动：后端不可达 → 用缓存，且**明确标记未同步**
    offline_backend.fail_paths.add("/extensions")
    offline = _host(tmp_path)
    assert await offline.sync() is False
    assert offline.synced is False
    assert offline.sync_notice == SYNC_NOTICE
    assert "RuntimeError" in offline.sync_error or offline.sync_error

    states = {state.id: state for state in offline.states()}
    assert "message-stats" in states, f"缓存没被用上，只列出 {sorted(states)}"
    assert states["message-stats"].enabled is True, "缓存里的启用状态丢了"
    # 缓存里 enabled=True 但没有 TUI 实现 → 明确标 missing_impl，而不是被激活
    assert states["message-stats"].status == "missing_impl"
    # 缓存里没有的 id 不会凭空出现（「不是静默全开」）
    assert "totally-unknown" not in states


@pytest.mark.asyncio
async def test_no_cache_means_explicit_unknown_not_silent_all_on(tmp_path, offline_backend):
    """无缓存 + 后端不可达 → 仍是明确提示；不得把任何扩展当作「已启用」激活。"""
    write_tui_extension(tmp_path / "extensions", "message-stats")
    offline_backend.fail_paths.add("/extensions")

    host = _host(tmp_path)
    assert await host.sync() is False
    assert host.sync_notice == SYNC_NOTICE

    states = host.states()
    assert [state.id for state in states] == ["message-stats"], states
    assert states[0].enabled is False, "无真源却把扩展当成启用（静默全开）"
    assert states[0].status == "disabled"
    assert host.activate_enabled() == [] or host.slot_count("right") == 0


@pytest.mark.asyncio
async def test_cache_is_separate_file_and_survives_corruption(tmp_path, offline_backend):
    """缓存文件独立且损坏时等同「没有缓存」（不抛、不影响其他设置）。"""
    host = _host(tmp_path)
    assert await host.sync() is True
    cache_file = tmp_path / "tui-extensions.json"

    cache_file.write_text("{ 坏掉的 json", encoding="utf-8")
    offline_backend.fail_paths.add("/extensions")
    broken = _host(tmp_path)
    assert await broken.sync() is False
    assert broken.sync_notice == SYNC_NOTICE
    # 缓存不可读 → 只剩清单里的扩展，且都不是 enabled
    assert all(not state.enabled for state in broken.states())


@pytest.mark.asyncio
async def test_sync_writes_only_readonly_summary_fields(tmp_path, offline_backend):
    """缓存只存后端返回的摘要字段（不夹带运行期状态，避免下次启动读到陈旧 status）。"""
    host = _host(tmp_path)
    assert await host.sync() is True
    payload = json.loads((tmp_path / "tui-extensions.json").read_text(encoding="utf-8"))
    assert payload["version"] == 1
    first = payload["extensions"][0]
    assert {"id", "enabled", "hosts"} <= set(first)
    assert "status" not in first
