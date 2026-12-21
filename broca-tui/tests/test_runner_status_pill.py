"""右栏 Runner Status 的形态回归（状态药丸 + 三态动作按钮 + CPU 精度）。

背景（用户反馈）：

1. Runner Status 的状态原来是一行右对齐的灰字（``info-value``），和左侧 Agent 卡片
   的状态药丸完全不是一个观感 —— 要求「改成和 agent 卡片状态一样的样式」；
2. 动作按钮原来写着「启动 / 停止 / 重启」，要求改成「启动进程 / 停止进程」（并对齐
   Web ``ChatInfoSidebar.vue`` 的「重启进程」）；
3. CPU 一直显示 0%（采集侧的根因在 ``broca/session_runner/runner.py``，本文件只管
   显示精度：一律取整会把 0.4% 也显示成 0%）。

这里守住的三件事：

* AC1 状态是**药丸**：文案与 Web ``runnerStatusConfig`` 一一对应、淡底只覆盖
  「padding + 文案」的宽度（不是整行色带），且形态（padding/height/bold）与
  Agent 卡片的 ``.agent-status`` **逐字段相同**；
* AC2 动作按钮同一时刻只出现一个，文案为「启动进程 / 停止进程 / 重启进程」；
* AC3 CPU 显示保留一位小数（<10%）且 None 显示 ``-``。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict

import pytest
from textual.app import ComposeResult
from textual.widgets import Label

from broca_tui.widgets.layout.agent_card import AgentCard
from broca_tui.widgets.layout.info_sidebar import InfoSidebar
from tests._themed_app import ThemedApp

CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")

#: runner 状态 → (药丸文案, 配色类)，与 Web `runnerStatusConfig` 一致。
STATUS_CASES = [
    ("alive", "运行中", "alive"),
    ("starting", "启动中", "starting"),
    ("shutting_down", "停止中", "starting"),
    ("error", "进程异常", "error"),
    ("dead", "已停止", "dead"),
    ("none", "未运行", "dead"),
    ("unknown", "状态未知", "dead"),
]

#: runner 状态 → 唯一可见的动作按钮 id（对齐 Web：alive 停止 / error 重启 / 其余启动）。
VISIBLE_BUTTON = {
    "alive": "#btn-stop-runner",
    "error": "#btn-restart-runner",
    "dead": "#btn-start-runner",
    "none": "#btn-start-runner",
    "unknown": "#btn-start-runner",
    "starting": "#btn-start-runner",
    "shutting_down": "#btn-start-runner",
}

ALL_BUTTONS = ("#btn-start-runner", "#btn-stop-runner", "#btn-restart-runner")

AGENT: Dict[str, Any] = {
    "agent_id": "agent-main",
    "name": "Broca",
    "role": "main",
    "agent_status": "running",
    "description": "主 Agent。",
    "total_llm_calls": 1,
    "last_context_length": 2,
    "total_input_tokens": 3,
    "total_output_tokens": 4,
}


class RunnerSidebarApp(ThemedApp):
    """只挂右栏 + 一张 Agent 卡片（用于对比两处药丸的形态）。"""

    CSS_PATH = CSS_PATH

    def compose(self) -> ComposeResult:
        yield InfoSidebar()
        yield AgentCard(dict(AGENT))


def _pill_row_span(app: RunnerSidebarApp, label: Label) -> tuple[int, int]:
    """药丸的淡底在屏幕上覆盖的列区间 ``[start, end]``。

    参照色取药丸**左侧两列**（还在药丸的 holder 里、但已经在胶囊外），
    这样拿到的是「这一行的底色」，与主题/分区底色无关。
    """
    y = label.region.y
    row_bg = str(app.screen.get_style_at(label.region.x - 2, y).bgcolor)
    pill_bg = str(app.screen.get_style_at(label.region.x, y).bgcolor)
    assert pill_bg != row_bg, "状态没有淡底 —— 药丸样式没生效"

    xs = [
        x
        for x in range(label.region.x - 2, label.region.x + label.region.width + 2)
        if str(app.screen.get_style_at(x, y).bgcolor) == pill_bg
    ]
    return min(xs), max(xs)


@pytest.mark.asyncio
async def test_runner_status_is_a_pill_with_web_copy():
    """AC1：状态渲染成药丸（配色类 + 淡底限定在胶囊宽度内），文案对齐 Web。"""
    app = RunnerSidebarApp()
    async with app.run_test(size=(48, 40)) as pilot:
        await pilot.pause()
        sidebar = app.query_one(InfoSidebar)
        label = sidebar.query_one("#runner-status", Label)

        for status, text, pill_class in STATUS_CASES:
            sidebar.runner_status = status
            await pilot.pause()

            assert str(label.render()) == text, f"{status} 的文案不对（应不带 ●/◐ 前缀）"
            assert pill_class in label.classes, f"{status} 没有挂配色类 {pill_class}"
            assert "runner-pill" in label.classes

            start, end = _pill_row_span(app, label)
            # 药丸宽度 = 左右各 1 列 padding + 文案宽度（CJK 每字 2 列），
            # 而不是被拉伸成整行色带。
            assert end - start + 1 == len(text) * 2 + 2, (
                f"{status} 的淡底宽度不是「padding + 文案」：{start}-{end}"
            )


@pytest.mark.asyncio
async def test_runner_pill_matches_agent_status_style():
    """AC1：药丸形态与 Agent 卡片的 `.agent-status` 逐字段一致（同一个观感）。"""
    app = RunnerSidebarApp()
    async with app.run_test(size=(48, 40)) as pilot:
        await pilot.pause()
        sidebar = app.query_one(InfoSidebar)
        sidebar.runner_status = "alive"
        await pilot.pause()

        runner_pill = sidebar.query_one("#runner-status", Label)
        agent_pill = app.query_one(".agent-status", Label)

        assert runner_pill.styles.padding == agent_pill.styles.padding
        assert runner_pill.styles.height == agent_pill.styles.height
        assert runner_pill.styles.text_style.bold == agent_pill.styles.text_style.bold
        # 宽度都随文案自适应（不是 1fr 的整行色带）
        assert runner_pill.styles.width is not None
        assert str(runner_pill.styles.width) == str(agent_pill.styles.width)


@pytest.mark.asyncio
async def test_runner_action_buttons_copy_and_visibility():
    """AC2：三个按钮文案为「*进程」，且同一时刻只出现一个。"""
    app = RunnerSidebarApp()
    async with app.run_test(size=(48, 40)) as pilot:
        await pilot.pause()
        sidebar = app.query_one(InfoSidebar)

        for status, expected_id in VISIBLE_BUTTON.items():
            sidebar.runner_status = status
            await pilot.pause()

            visible = [bid for bid in ALL_BUTTONS if sidebar.query_one(bid).display]
            assert visible == [expected_id], f"{status} 可见的按钮是 {visible}"

        labels = {
            bid: str(sidebar.query_one(bid).label) for bid in ALL_BUTTONS
        }
        assert labels == {
            "#btn-start-runner": "启动进程",
            "#btn-stop-runner": "停止进程",
            "#btn-restart-runner": "重启进程",
        }


@pytest.mark.asyncio
async def test_runner_action_buttons_loading_and_transitional_states():
    """AC2：过渡态 / loading 时按钮禁用且文案变成「处理中」。"""
    app = RunnerSidebarApp()
    async with app.run_test(size=(48, 40)) as pilot:
        await pilot.pause()
        sidebar = app.query_one(InfoSidebar)

        for status in ("starting", "shutting_down"):
            sidebar.runner_status = status
            await pilot.pause()
            assert sidebar.query_one("#btn-start-runner").disabled is True, status

        sidebar.runner_status = "alive"
        sidebar.runner_action_loading = True
        await pilot.pause()
        btn = sidebar.query_one("#btn-stop-runner")
        assert btn.disabled is True
        assert str(btn.label) == "⏳ 处理中"

        sidebar.runner_action_loading = False
        await pilot.pause()
        assert str(btn.label) == "停止进程"
        assert btn.disabled is False


@pytest.mark.asyncio
async def test_runner_cpu_keeps_small_values():
    """AC3：CPU 显示保留小数 —— 取整会把 0.4% 显示成 0%（看起来像没采到值）。"""
    app = RunnerSidebarApp()
    async with app.run_test(size=(48, 40)) as pilot:
        await pilot.pause()
        sidebar = app.query_one(InfoSidebar)
        cpu = sidebar.query_one("#runner-cpu", Label)

        for value, expected in ((0.4, "0.4%"), (0.0, "0.0%"), (9.94, "9.9%"), (12.6, "12%"), (137.2, "137%"), (None, "-")):
            sidebar.update_runner_stats(pid=1, uptime="1分钟", cpu=value)
            assert str(cpu.render()) == expected, value


# ---------------------------------------------------------------------------
# 回归：通过侧栏启动 runner 后，输入框状态必须立即同步（不能等 10s 轮询）
#
# 用户反馈：TUI 从侧栏点「启动进程」，侧栏已经显示「运行中」，但输入框有时
# 要过挺久才从「Runner 未运行」的禁用态解锁。
#
# 根因：输入框可用态 = ``connected && runner_alive``（``chat_connection.py``）。
# ``runner_alive`` 之前只在 ``_poll_runner_status``（10s 定时器）里同步到
# ChatStore；而「启动进程」按钮走的是 ``_do_start_runner`` 的 5s 轮询循环，
# 它只写 ``self.runner_status``（立刻更新药丸）却**没**同步 ChatStore，于是
# 输入框要等下一次 10s 轮询才解锁。
#
# 修法：在 ``watch_runner_status`` 里统一把 runner 存活态同步到 ChatStore，
# 让药丸与输入框走同一个触发点。以下两条测试守住这个契约。
# ---------------------------------------------------------------------------


class _FakeChatStore:
    """最小 ChatStore 替身：只提供 runner 状态同步所需的接口。"""

    def __init__(self) -> None:
        self.runner_alive = False
        self.notify_count = 0

    def _notify_change(self, force: bool = False) -> None:
        self.notify_count += 1


class RunnerSidebarWithStoreApp(ThemedApp):
    """右栏 + 一个 ChatStore 替身（用于断言 runner 状态会同步进 store）。"""

    CSS_PATH = CSS_PATH

    def __init__(self) -> None:
        super().__init__()
        self.chat_store = _FakeChatStore()

    def compose(self) -> ComposeResult:
        yield InfoSidebar(chat_store=self.chat_store)


@pytest.mark.asyncio
async def test_runner_status_change_syncs_chat_store_immediately():
    """状态药丸一变，ChatStore.runner_alive 必须立刻跟着变（无需等轮询）。"""
    app = RunnerSidebarWithStoreApp()
    async with app.run_test(size=(48, 40)) as pilot:
        await pilot.pause()
        sidebar = app.query_one(InfoSidebar)
        store = app.chat_store

        store.runner_alive = False
        store.notify_count = 0

        sidebar.runner_status = "alive"
        await pilot.pause()
        assert store.runner_alive is True, "runner 存活态没同步到 ChatStore"
        assert store.notify_count >= 1, "没有触发 ChatStore 变更通知"

        sidebar.runner_status = "dead"
        await pilot.pause()
        assert store.runner_alive is False


@pytest.mark.asyncio
async def test_start_runner_polling_unlocks_input_without_waiting_for_next_poll():
    """回归：点「启动进程」→ 轮询到 alive 时，输入框解锁条件（runner_alive）立刻满足。

    模拟 ``_do_start_runner`` 的真实路径：restart 后轮询一次就返回 alive。旧实现
    只写 ``self.runner_status``（药丸变「运行中」），``store.runner_alive`` 仍是
    False，输入框保持禁用直到下一个 10s 轮询。
    """
    app = RunnerSidebarWithStoreApp()
    async with app.run_test(size=(48, 40)) as pilot:
        await pilot.pause()
        sidebar = app.query_one(InfoSidebar)
        store = app.chat_store
        sidebar._session_id = "sess-1"
        store.runner_alive = False

        async def _restart():
            return {"ok": True}

        async def _noop_sleep(_seconds: float):
            return None

        async def _get_status(_sid: str):
            return {
                "status": "alive",
                "pid": 4242,
                "uptime_seconds": 1,
                "resource_usage": {"cpu_percent": 0.4, "memory_rss_mb": 12},
            }

        store.restart_runner = _restart  # type: ignore[attr-defined]
        sidebar._sleep = _noop_sleep  # type: ignore[method-assign]
        sidebar._api.get_runner_status = _get_status  # type: ignore[method-assign]

        await sidebar._do_start_runner("sess-1")

        assert sidebar.runner_status == "alive"
        assert store.runner_alive is True, (
            "侧栏已显示「运行中」，但输入框的解锁条件 runner_alive 还是 False —— "
            "要等下一个 10s 轮询才解锁（用户反馈的「输入框过挺久才同步」）"
        )
