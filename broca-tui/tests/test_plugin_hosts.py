"""hosts 闸门（G3 / F3）：TUI 只激活声明了 ``tui`` 的扩展。

对应计划 Task 3.2.2 的 AC。三条语义必须同时成立，缺一条就会出现「三端语义分叉」：

1. ``hosts`` 不含 ``tui`` → 状态 ``unsupported``（「不适用」），**且**
   ``activate()`` 从未被调用（计数文件是外部证据，不信扩展自述）；
2. 声明了 ``tui`` → 正常激活、槽位出现它贡献的 widget；
3. ``hosts`` 缺省 = 契约默认值 ``['web','vscode']``，即**不含 tui**（不是「缺省即全部」）。
"""

from __future__ import annotations

import json

import pytest

from broca_tui.api.client import APIClient
from broca_tui.plugins import (
    EXTENSION_STATUS_LABELS,
    STATUS_ACTIVE,
    STATUS_UNSUPPORTED,
    TuiExtensionHost,
)
from tests._plugin_harness import PluginHarnessApp
from tests.conftest import plugin_counter, write_tui_extension


def _backend_row(ext_id: str, hosts: list[str]) -> dict:
    return {
        "id": ext_id,
        "name": ext_id,
        "version": "1.0.0",
        "loading": "builtin",
        "hosts": hosts,
        "description": "",
        "enabled": True,
        "error": None,
        "has_backend": False,
        "has_config": False,
    }


@pytest.mark.asyncio
async def test_unsupported_host_is_inactive_and_labelled(tmp_path, offline_backend):
    """AC：未声明 tui 的扩展 = 不适用 + 不激活；声明了 tui 的正常激活并挂 widget。"""
    root = tmp_path / "extensions"
    no_tui_dir = write_tui_extension(root, "no-tui", hosts=["web"])
    with_tui_dir = write_tui_extension(root, "with-tui", hosts=["web", "tui"])
    # 后端「都是启用状态」：这样才能证明 no-tui 的「不适用」不是被 enabled=False 掩盖
    offline_backend.extensions.extend(
        [_backend_row("no-tui", ["web"]), _backend_row("with-tui", ["web", "tui"])]
    )

    app = PluginHarnessApp(extensions_root=root, http_factory=APIClient)
    async with app.run_test() as pilot:
        host = app.extensions
        assert await host.sync() is True
        host.activate_enabled()
        await pilot.pause()

        no_tui = host.state("no-tui")
        assert no_tui is not None
        assert no_tui.status == STATUS_UNSUPPORTED, f"未声明 tui 的扩展状态为 {no_tui.status}"
        assert EXTENSION_STATUS_LABELS[no_tui.status] == "不适用"
        assert no_tui.enabled is True, "后端说启用，这个事实不能被 hosts 闸门改写"
        assert plugin_counter(no_tui_dir, "activations.txt") == 0, (
            "hosts 不含 tui 的扩展仍被 activate() 调用了"
        )
        assert host.slot_count("right", "no-tui") == 0, "不适用扩展不该挂在任何槽位上"

        with_tui = host.state("with-tui")
        assert with_tui is not None and with_tui.status == STATUS_ACTIVE
        assert plugin_counter(with_tui_dir, "activations.txt") == 1
        assert any("plugin-hi" in w.classes for w in app.right_widgets()) or (
            host.slot_count("right", "with-tui") or 0
        ) > 0, "声明了 tui 的扩展没有进入槽位"


@pytest.mark.asyncio
async def test_missing_hosts_means_not_tui(tmp_path):
    """``hosts`` 缺省不等于「全部」：契约默认值是 ``['web','vscode']``，即不含 tui。"""
    root = tmp_path / "extensions"
    ext_dir = write_tui_extension(root, "legacy")
    manifest_path = ext_dir / "extension.json"
    payload = json.loads(manifest_path.read_text(encoding="utf-8"))
    payload.pop("hosts")  # 老清单：完全没有 hosts 字段
    manifest_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")

    host = TuiExtensionHost(extensions_root=root)
    host.discover()

    assert host.supports_host("legacy") is False, "缺省 hosts 被当成了「全部宿主」"
    state = host.state("legacy")
    assert state is not None and state.status == STATUS_UNSUPPORTED
    assert host.activate("legacy") is not None
    assert plugin_counter(ext_dir, "activations.txt") == 0
