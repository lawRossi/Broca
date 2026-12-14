"""插件宿主生命周期（G3 / F2 / F8）：挂载、撤销、幂等、异常隔离。

对应计划 Task 3.1 的 AC1、AC2、AC4：
* AC1 激活 → widget 进槽 / 主题进列表；撤销 → 两者消失 + 轮询停止
* AC2 重新启用 → 只有一份
* AC4 ``activate()`` 抛异常 → TUI 不崩、标记失败 + 原因、已注册贡献回滚、其余扩展正常
"""

from __future__ import annotations

import asyncio

import pytest

from broca_tui.plugins import STATUS_ACTIVE, STATUS_FAILED, TuiExtensionHost
from broca_tui.plugins.paths import tui_entry_file
from tests._plugin_harness import PluginHarnessApp
from tests.conftest import FAILING_PLUGIN_BODY, plugin_counter, write_tui_extension


@pytest.mark.asyncio
async def test_activate_mounts_slot_and_theme_then_dispose_removes_all(tmp_path):
    """AC1：激活后 widget 进槽、主题进列表；停用后两者消失，且轮询不再运行。"""
    root = tmp_path / "extensions"
    ext_dir = write_tui_extension(root, "mini")

    app = PluginHarnessApp(extensions_root=root)
    async with app.run_test() as pilot:
        host = app.extensions
        state = host.activate("mini")
        assert state is not None and state.status == STATUS_ACTIVE

        await pilot.pause()
        slot_widgets = app.right_widgets()
        assert [w.classes for w in slot_widgets if "plugin-hi" in w.classes], (
            f"right 槽里没有插件 widget：{slot_widgets}"
        )
        theme_names = [option.id for option in app.theme_manager.list_themes()]
        assert "mini-theme" in theme_names, f"插件主题没进列表：{theme_names}"

        # 轮询确实在跑（否则 AC1 的「停掉」没有判别力）
        ticks_a = plugin_counter(ext_dir, "ticks.txt")
        await asyncio.sleep(0.12)
        ticks_b = plugin_counter(ext_dir, "ticks.txt")
        assert ticks_b > ticks_a, f"定时轮询没有运行：{ticks_a} → {ticks_b}"

        host.deactivate("mini")
        await pilot.pause()

        assert app.right_widgets() == [], "停用后槽位里仍有残留 widget"
        assert "mini-theme" not in [
            option.id for option in app.theme_manager.list_themes()
        ], "停用后插件主题仍在列表里"

        ticks_c = plugin_counter(ext_dir, "ticks.txt")
        await asyncio.sleep(0.12)
        assert plugin_counter(ext_dir, "ticks.txt") == ticks_c, "停用后定时轮询仍在跑"


@pytest.mark.asyncio
async def test_reenable_mounts_exactly_one_copy(tmp_path):
    """AC2：停用再启用 → 槽位里只有一份，状态表里也只有一条 active。"""
    root = tmp_path / "extensions"
    ext_dir = write_tui_extension(root, "mini")

    app = PluginHarnessApp(extensions_root=root)
    async with app.run_test() as pilot:
        host = app.extensions
        host.activate("mini")
        host.deactivate("mini")
        host.activate("mini")
        await pilot.pause()

        widgets = [w for w in app.right_widgets() if "plugin-hi" in w.classes]
        assert len(widgets) == 1, f"重复挂载：槽位里有 {len(widgets)} 份"
        assert host.slot_count("right", "mini") == 1

        active_rows = [s for s in host.states() if s.id == "mini"]
        assert len(active_rows) == 1, f"状态表里出现多条 mini：{active_rows}"
        assert active_rows[0].status == STATUS_ACTIVE
        assert plugin_counter(ext_dir, "activations.txt") == 2


@pytest.mark.asyncio
async def test_activate_raises_isolated_and_others_still_active(tmp_path):
    """AC4：必抛异常的扩展 → 宿主不崩、标记失败 + 原因、贡献回滚、其余扩展照常。"""
    root = tmp_path / "extensions"
    failing_dir = write_tui_extension(root, "boom", body=FAILING_PLUGIN_BODY)
    write_tui_extension(root, "mini")

    app = PluginHarnessApp(extensions_root=root)
    async with app.run_test() as pilot:
        host = app.extensions
        failed = host.activate("boom")  # 不抛异常是本用例的核心断言
        good = host.activate("mini")
        await pilot.pause()

        assert failed is not None
        assert failed.status == STATUS_FAILED
        assert "boom" in failed.reason, f"失败原因不含异常信息：{failed.reason!r}"
        assert plugin_counter(failing_dir, "activations.txt") == 1

        # 异常前已注册的槽位贡献必须整体回滚，不留半个 widget
        mounted = [w for w in app.right_widgets() if "half" in w.classes]
        assert mounted == [], f"隔离失败：残留了半分贡献 {mounted}"
        assert host.slot_count("right", "boom") == 0

        # 其余扩展与界面照常
        assert good is not None and good.status == STATUS_ACTIVE
        assert any("plugin-hi" in w.classes for w in app.right_widgets())

        # 界面本身仍在正常渲染（TUI 不崩）
        await pilot.pause()
        assert app.screen is not None


@pytest.mark.parametrize("slot", ["header", "banner", "message-actions", "turn-footer", "diff-viewer"])
@pytest.mark.asyncio
async def test_unsupported_slots_are_accepted_without_error(tmp_path, slot):
    """不支持的槽位 / 贡献点必须「接受但无操作」，不能把扩展搞成 failed。"""
    root = tmp_path / "extensions"
    body = f'''
def activate(context):
    context.contributions.slot({slot!r}, lambda: None)
    context.contributions.root(lambda: None)
    context.contributions.chat_action("search", lambda message: None)
    context.contributions.screen("panel", object())
'''
    write_tui_extension(root, "unsupported-user", body=body)

    app = PluginHarnessApp(extensions_root=root)
    async with app.run_test() as pilot:
        state = app.extensions.activate("unsupported-user")
        await pilot.pause()
        assert state is not None and state.status == STATUS_ACTIVE, state
        assert app.extensions.slot_count(slot) == 0


@pytest.mark.asyncio
async def test_activation_entry_missing_is_not_a_failure(tmp_path, offline_backend):
    """后端启用但 TUI 没有 ``tui/extension.py`` → 不报错、不激活（missing_impl）。"""
    from broca_tui.api.client import APIClient

    root = tmp_path / "extensions"
    write_tui_extension(root, "no-tui-impl")
    tui_entry_file(root, "no-tui-impl").unlink()
    offline_backend.extensions.append(
        {
            "id": "no-tui-impl",
            "name": "只有后端",
            "version": "1.0.0",
            "loading": "builtin",
            "hosts": ["web", "tui"],
            "description": "",
            "enabled": True,
            "error": None,
            "has_backend": True,
            "has_config": False,
        }
    )

    host = TuiExtensionHost(extensions_root=root, http_factory=APIClient)
    assert await host.sync() is True
    state = host.activate("no-tui-impl")
    assert state is not None
    assert state.status == "missing_impl"
    assert "TUI 无实现" in state.reason
