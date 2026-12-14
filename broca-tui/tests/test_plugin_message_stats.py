"""message-stats 插件的验收用例（计划 Task 4.1 / Phase 4）。

五条判据，对应任务的 5 条 AC：

1. **挂载位置与数字**：真实宿主 + 真实 `InfoSidebar` → 卡片出现在 `#right-slot`，
   而 `#right-slot` 是右栏最后一个分区（在 Runner Status 之后），4 个数字与服务端一致；
2. **停用即消失、且不再产生统计请求**：`deactivate()` 后槽位归零、订阅归零，
   再触发刷新也不会多打一次 `/stats`（幽灵轮询的取证件是「订阅者数量」与「请求计数」）；
3. **轮询只在 runner 存活时跑；刷新立刻重拉一次**；
4. **切会话后不残留旧会话的数字**（把 A 的回包挂起到切到 B 之后再放行）；
5. 「Tool Call Errors > 0 危险色」见 `tests/test_stat_highlight.py`
   （高亮语义复用 `widgets/common/stat_row.py`，那一行必须是 `StatRow`）。

前两条走**真实插件代码 + 真实宿主**（`extensions/message-stats/tui/` 里的文件就是生产文件），
后两条走 `tests/_stats_card.py` 的可控上下文（时序要精确到毫秒，不能等 10 秒真实周期）。
"""

from __future__ import annotations

import asyncio

import pytest
from textual.app import ComposeResult

from broca_tui.api.client import APIClient
from broca_tui.plugins import TuiExtensionHost
from broca_tui.widgets.layout.info_sidebar import InfoSidebar
from tests._stats_card import (
    EXTENSIONS_ROOT,
    REPO_ROOT,
    FakePluginContext,
    StatsCardApp,
    make_card,
    settle,
    wait_until,
)
from tests._themed_app import ThemedApp

CSS_PATH = str(REPO_ROOT / "broca-tui" / "broca_tui" / "theme" / "app.tcss")


class HostSidebarApp(ThemedApp):
    """挂了插件宿主的「右栏」宿主：与生产一样由 `InfoSidebar` 自己上报槽位与作用域。"""

    CSS_PATH = CSS_PATH

    def __init__(self, **host_kwargs) -> None:
        super().__init__()
        self.extensions = TuiExtensionHost(self, **host_kwargs)

    def compose(self) -> ComposeResult:
        yield InfoSidebar(session_id="sess-alpha", id="info-sidebar")


def _disable_extensions(backend, *extension_ids: str) -> None:
    """把除被测扩展以外的扩展置为停用（避免真实仓库里的其它扩展被激活）。"""
    for row in backend.extensions:
        if row["id"] in extension_ids:
            row["enabled"] = False


# ---------------------------------------------------------------------------
# AC1：右栏 Runner Status 之后出现卡片，数字与服务端一致
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_card_mounted_after_runner_status_with_server_numbers(offline_backend):
    """`#right-slot` 是右栏最后一个分区，卡片挂在里面且 4 个数字来自服务端。"""
    _disable_extensions(offline_backend, "voice-input", "feishu-bridge")
    app = HostSidebarApp(extensions_root=EXTENSIONS_ROOT, http_factory=APIClient)
    async with app.run_test(size=(60, 40)) as pilot:
        await app.extensions.sync()
        app.extensions.activate_enabled()
        assert await wait_until(pilot, lambda: bool(app.query("#message-stats-card"))), (
            "启用 message-stats 后右侧栏没有出现统计卡片"
        )

        sidebar = app.query_one("#info-sidebar", InfoSidebar)
        content = sidebar.query_one("#info-sidebar-content")
        children = list(content.children)
        right_slot = sidebar.query_one("#right-slot")
        assert children.index(right_slot) == len(children) - 1, (
            "扩展 right 槽必须是右栏最后一个分区（Runner Status 之后）"
        )
        refresh_section = sidebar.query_one("#btn-refresh-runner").parent.parent
        assert children.index(refresh_section) < children.index(right_slot)

        card = right_slot.query_one("#message-stats-card")
        assert await wait_until(pilot, lambda: card.displayed_values()["stat-user-messages"] == "3")
        assert card.displayed_values() == {
            "stat-user-messages": "3",
            "stat-assistant-messages": "4",
            "stat-tool-calls": "5",
            "stat-tool-errors": "2",
        }, card.displayed_values()
        # 数字的来源是插件自己打的请求（核心侧已无 /stats 依赖）
        assert "sess-alpha" in offline_backend.stats_calls


# ---------------------------------------------------------------------------
# AC2：停用后卡片消失，且不再产生统计请求
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_disable_removes_card_and_stops_stats_requests(offline_backend):
    """`deactivate()` 之后：槽位归零、作用域订阅归零、刷新也不再触发请求。"""
    _disable_extensions(offline_backend, "voice-input", "feishu-bridge")
    app = HostSidebarApp(extensions_root=EXTENSIONS_ROOT, http_factory=APIClient)
    async with app.run_test(size=(60, 40)) as pilot:
        await app.extensions.sync()
        app.extensions.activate_enabled()
        assert await wait_until(pilot, lambda: app.extensions.slot_count("right") == 1)
        assert await wait_until(pilot, lambda: app.extensions.scope.subscriber_count == 1), (
            "卡片挂载后应恰好订阅一次作用域"
        )

        app.extensions.deactivate("message-stats")
        await settle(pilot, 4)
        assert app.extensions.slot_count("right") == 0, "停用后卡片必须从槽里消失"
        assert not app.query("#message-stats-card"), "停用后界面上仍有统计卡片"
        assert app.extensions.scope.subscriber_count == 0, (
            "停用后作用域订阅没有撤销 —— 这是幽灵轮询的根源（G3 / F2）"
        )

        before = len(offline_backend.stats_calls)
        app.extensions.scope.bump_refresh()
        await settle(pilot, 6)
        assert len(offline_backend.stats_calls) == before, (
            "卡片已停用，刷新仍然打了一次 /stats —— 轮询/订阅泄漏"
        )


# ---------------------------------------------------------------------------
# AC3：runner 停了不再轮询；刷新立刻重拉一次
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_polling_stops_when_runner_dead():
    """`runner_alive=False` 后定时器到点也不再取数。"""
    context = FakePluginContext()
    context.scope.update(session_id="sess-alpha", runner_alive=True)
    card = make_card(context, interval=0.02)
    app = StatsCardApp(card)
    async with app.run_test(size=(60, 30)) as pilot:
        assert await wait_until(pilot, lambda: context.requests_for("sess-alpha") >= 2), (
            "runner 存活时没有周期取数"
        )

        context.scope.update(runner_alive=False)
        await settle(pilot, 2)
        before = context.requests_for("sess-alpha")
        await pilot.pause(0.15)  # 7 个周期
        assert context.requests_for("sess-alpha") == before, "runner 已停止但仍在轮询"


@pytest.mark.asyncio
async def test_refresh_tick_triggers_immediate_refetch():
    """刷新计数 +1 → 立刻重拉一次，不必等一个完整周期。"""
    context = FakePluginContext()
    context.scope.update(session_id="sess-alpha", runner_alive=False)
    card = make_card(context, interval=30.0)  # 周期极长，排除定时器干扰
    app = StatsCardApp(card)
    async with app.run_test(size=(60, 30)) as pilot:
        assert await wait_until(pilot, lambda: context.requests_for("sess-alpha") == 1)

        context.scope.bump_refresh()
        assert await wait_until(pilot, lambda: context.requests_for("sess-alpha") == 2), (
            "点刷新后统计没有立即重拉"
        )


# ---------------------------------------------------------------------------
# AC4：切会话后不残留旧会话的数字
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_session_switch_discards_stale_response():
    """A 的回包晚于切到 B 时到达 → 界面只出现 B 的数字，一刻都不出现 A 的。"""
    gate = asyncio.Event()
    context = FakePluginContext(gates={"sess-alpha": gate})
    context.scope.update(session_id="sess-alpha", runner_alive=True)
    card = make_card(context, interval=30.0)
    app = StatsCardApp(card)
    async with app.run_test(size=(60, 30)) as pilot:
        assert await wait_until(pilot, lambda: context.requests_for("sess-alpha") == 1)

        # 切到 B：B 立刻回包并渲染
        context.scope.update(session_id="sess-beta")
        assert await wait_until(pilot, lambda: card.displayed_values()["stat-user-messages"] == "7"), (
            f"切到 B 后没有显示 B 的数字：{card.displayed_values()}"
        )

        # 现在放行 A 的旧回包
        gate.set()
        await settle(pilot, 6)
        values = card.displayed_values()
        assert values == {
            "stat-user-messages": "7",
            "stat-assistant-messages": "8",
            "stat-tool-calls": "9",
            "stat-tool-errors": "0",
        }, f"旧会话的回包覆盖了新会话的数字：{values}"

        # 再换回 A：这次应当拿到 A 的数字（不是「永远丢弃」）
        gate.clear()
        context.scope.update(session_id="sess-beta")
        context.scope.update(session_id="sess-alpha")
        gate.set()
        assert await wait_until(pilot, lambda: card.displayed_values()["stat-user-messages"] == "3")


# ---------------------------------------------------------------------------
# 静默降级：统计失败不清空、不抛
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_stats_failure_keeps_previous_values():
    """`/stats` 抛错时保留上一次的数字（迁移前 `catch {}` 的语义），界面不崩。"""
    context = FakePluginContext()
    context.scope.update(session_id="sess-alpha", runner_alive=False)
    card = make_card(context, interval=30.0)
    app = StatsCardApp(card)
    async with app.run_test(size=(60, 30)) as pilot:
        assert await wait_until(pilot, lambda: card.displayed_values()["stat-user-messages"] == "3")

        context.failing.add("sess-alpha")
        context.scope.bump_refresh()
        await settle(pilot, 6)
        assert card.displayed_values()["stat-user-messages"] == "3", (
            "统计失败把已有数字清空了 —— 迁移前的语义是「保留旧值」"
        )
