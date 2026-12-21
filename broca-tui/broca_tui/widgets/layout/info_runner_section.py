"""右栏 Runner Status 分区（从 widgets/info_sidebar.py 抽出）。

包含状态药丸/耗时/CPU/内存渲染、轮询，以及启动进程 / 停止进程 / 重启进程三个
动作按钮的显隐与 loading 态。时间与进程控制这一层是 IO-heavy 的部分，独立成文件
便于与「纯渲染」分离。
"""

from __future__ import annotations

import asyncio
from typing import Optional

from textual.widgets import Button, Label

from broca_tui.widgets.common.formatting import format_elapsed
from broca_tui.widgets.common.slots import bump_slot_refresh, publish_slot_scope


class InfoRunnerMixin:
    """右栏 Runner Status 分区。"""

    #: runner 状态 → (文案, CSS 类)，与 Web `runnerStatusConfig` 一一对应。
    #: 文案**不带任何前缀符号** —— 药丸的观感由「文字色 + 同色淡底」承担，
    #: 和左侧 Agent 卡片的 `.agent-status` 完全一致（多一个 ●/◐ 只会挤爆窄侧栏）。
    RUNNER_STATUS_DISPLAY = {
        "alive": ("运行中", "alive"),
        "starting": ("启动中", "starting"),
        "shutting_down": ("停止中", "starting"),
        "error": ("进程异常", "error"),
        "dead": ("已停止", "dead"),
        "none": ("未运行", "dead"),
        "unknown": ("状态未知", "dead"),
    }

    #: 每个动作按钮的静态文案（loading 时统一改成「处理中」）。
    RUNNER_BUTTON_LABELS = {
        "#btn-start-runner": "启动进程",
        "#btn-stop-runner": "停止进程",
        "#btn-restart-runner": "重启进程",
    }

    def watch_runner_status(self, status: str):
        """Update runner status display and button visibility — 对齐 Web 多按钮模式。

        Args:
            status: 'alive', 'starting', 'shutting_down', 'error', 'dead', or 'unknown'
        """
        # 状态一变化就同步到 ChatStore（runner_alive）—— 输入框的可用态是
        # ``connected && runner_alive``（见 ``chat_connection._on_chat_change``），
        # 必须跟着侧栏药丸一起变，不能等下一次 10s 的 ``_poll_runner_status``。
        # 之前「启动进程」的轮询循环里直接写 ``self.runner_status``（见
        # ``_do_start_runner``），只更新了药丸、没同步 store，导致侧栏已显示
        # 「运行中」而输入框要等下一个轮询周期才解锁。
        if self._chat_store is not None:
            self._chat_store.runner_alive = status == "alive"
            self._chat_store._notify_change()

        try:
            status_label = self.query_one("#runner-status", Label)
        except Exception:
            return  # 尚未挂载（watcher 可能在 compose 之前触发）

        text, pill_class = self.RUNNER_STATUS_DISPLAY.get(status, ("状态未知", "dead"))
        status_label.update(text)
        # 药丸配色靠 class 切换（对齐 Agent 卡片的 `.agent-status {status}` 写法）
        status_label.classes = f"runner-pill {pill_class}"

        # 把 runner 存活态上报给插件作用域：统计卡片的轮询只在 runner 活着时才跑
        # （对齐 Web ``MessageStatsCard`` 的 ``runnerAlive`` prop）。
        publish_slot_scope(self, runner_alive=status == "alive")

        # 对齐 Web：同一时刻只出现一个动作按钮
        #   alive → 停止进程 / error → 重启进程 / 其余 → 启动进程
        # 过渡态（starting / shutting_down）保留「启动进程」但禁用，让用户看得见
        # 正在启动，而不是按钮整行消失。
        visible = {
            "#btn-start-runner": status not in ("alive", "error"),
            "#btn-stop-runner": status == "alive",
            "#btn-restart-runner": status == "error",
        }
        for btn_id, shown in visible.items():
            self.query_one(btn_id).display = shown

        # 所有按钮在 starting/shutting_down/loading 时禁用
        for btn_id in self.RUNNER_BUTTON_LABELS:
            self.query_one(btn_id).disabled = (
                status in ("starting", "shutting_down")
            ) or self.runner_action_loading

    def watch_runner_action_loading(self, loading: bool):
        """Sync loading state with button disabled states and show loading indicator."""
        for btn_id, label in self.RUNNER_BUTTON_LABELS.items():
            try:
                btn = self.query_one(btn_id, Button)
                btn.disabled = loading
                btn.label = "⏳ 处理中" if loading else label
            except Exception:
                pass

    def update_runner_stats(
        self,
        pid: Optional[int],
        uptime: Optional[str],
        cpu: Optional[float] = None,
        memory_mb: Optional[float] = None,
    ):
        """Update runner PID, uptime, CPU, and memory.

        Args:
            pid: Process ID
            uptime: Uptime string
            cpu: CPU usage percentage
            memory_mb: Memory usage in MB
        """
        self.query_one("#runner-pid", Label).update(str(pid) if pid else "-")
        uptime_str = uptime or "-"
        self.query_one("#runner-uptime", Label).update(uptime_str)

        # CPU（<10% 时保留一位小数：一律取整会把 0.4% 显示成 0%，
        # 看起来像「采样没生效」，与 Web 的 `cpuText` 输出精度也对不上）
        if cpu is None:
            cpu_str = "-"
        elif cpu >= 10:
            cpu_str = f"{int(cpu)}%"
        else:
            cpu_str = f"{cpu:.1f}%"
        self.query_one("#runner-cpu", Label).update(cpu_str)

        # Memory (>1024MB → GB)
        if memory_mb is not None:
            val = int(memory_mb)
            if val > 1024:
                memory_str = f"{val // 1024} GB"
            else:
                memory_str = f"{val} MB"
        else:
            memory_str = "-"
        self.query_one("#runner-memory", Label).update(memory_str)

    def _start_polling(self):
        """Start periodic runner status polling (10s interval)."""
        if self._polling:
            return
        self._polling = True
        self._poll_timer = self.set_interval(10, self._poll_runner_status)

    def _stop_polling(self):
        """Stop runner status polling."""
        self._polling = False
        if self._poll_timer:
            try:
                self._poll_timer.stop()
            except Exception:
                pass
            self._poll_timer = None

    def _get_runner_uptime(self, uptime_seconds: Optional[float]) -> str:
        """格式化运行时长（委托 `common/formatting.format_elapsed`，中文格式）。"""
        return format_elapsed(uptime_seconds)

    async def _poll_runner_status(self):
        """Poll runner status from API — 同时刷新 Session Info 的 Job/Task 计数。

        All sections are independent: a failure in one does not block the others.
        """
        if not self._session_id:
            return

        # 1. Runner status (独立 try/except，不影响其他统计)
        try:
            info = await self._api.get_runner_status(self._session_id)
            status = info.get("status", "unknown")
            self.runner_status = status
            self.runner_uptime = str(info.get("uptime_seconds", ""))
            resource = info.get("resource_usage", {}) or {}
            uptime_seconds = info.get("uptime_seconds") or 0
            self.update_runner_stats(
                pid=info.get("pid"),
                uptime=self._get_runner_uptime(uptime_seconds),
                cpu=resource.get("cpu_percent"),
                memory_mb=resource.get("memory_rss_mb"),
            )
            # 同步 runner 状态到 ChatStore，确保 chat_input 禁用状态及时更新
            if self._chat_store:
                self._chat_store.runner_alive = status == "alive"
                self._chat_store._notify_change()
        except Exception:
            self.runner_status = "unknown"

        # 2. Job & Task counts (并行获取，对齐 Web 版)
        # 注意：这里**不再**请求 /stats —— 消息统计已交给 message-stats 插件
        # （Task 2.2 删除内建统计，G4 / F1 要求「核心不再渲染统计、也不再请求统计」）。
        try:
            job_task = self._api.get_job_count(self._session_id)
            task_task = self._api.get_task_count(self._session_id)
            job_count, task_count = await asyncio.gather(job_task, task_task)
            self.query_one("#info-jobs", Label).update(str(job_count))
            self.query_one("#info-tasks", Label).update(str(task_count))
        except Exception:
            pass

    def on_button_pressed(self, event: Button.Pressed) -> None:
        """Handle button presses — 对齐 Web 多按钮模式。

        三个按钮分别对应：启动/停止/重启，不同状态显示不同按钮。
        """
        button_id = event.button.id or ""

        if button_id == "btn-refresh-runner":
            # 刷新是「一次用户动作」：计数 +1 让插件（统计卡片）立刻重拉，不必等下一个周期。
            bump_slot_refresh(self)
            self.run_worker(self._poll_runner_status())
            return

        if button_id not in (
            "btn-start-runner",
            "btn-stop-runner",
            "btn-restart-runner",
        ):
            return

        session_id = self._session_id
        if not session_id:
            return

        self.runner_action_loading = True

        if button_id == "btn-stop-runner":
            self.run_worker(self._do_stop_runner(session_id))
        else:
            self.run_worker(self._do_start_runner(session_id))

    async def _do_start_runner(self, session_id: str):
        """Start (or restart) the runner.

        Handles three failure scenarios:
        1. restart_runner() catches error internally → checks return value
        2. Polling detects "error" status → sets runner_status = "error"
        3. Polling times out (60s) → runner_status falls through to "error"
        """
        try:
            self.runner_status = "starting"

            # Attempt to start/restart the runner
            if self._chat_store:
                result = await self._chat_store.restart_runner()
                if result is None:
                    # restart_runner caught an error internally (network/API/etc.)
                    self.runner_status = "error"
                    return
            else:
                await self._api.restart_runner(session_id)

            # Poll until runner is alive (or timeout)
            alive = False
            for _ in range(12):  # 12 * 5 = 60 seconds max
                await self._sleep(5)
                try:
                    info = await self._api.get_runner_status(session_id)
                    s = info.get("status", "unknown")
                    self.runner_status = s
                    resource = info.get("resource_usage", {}) or {}
                    self.update_runner_stats(
                        pid=info.get("pid"),
                        uptime=self._get_runner_uptime(info.get("uptime_seconds")),
                        cpu=resource.get("cpu_percent"),
                        memory_mb=resource.get("memory_rss_mb"),
                    )
                    if s == "alive":
                        alive = True
                        break
                    if s == "error":
                        break
                except Exception:
                    pass

            # If polling ended without reaching alive or error, set to error
            if not alive and self.runner_status not in ("alive", "error"):
                self.runner_status = "error"
        except Exception:
            self.runner_status = "error"
        finally:
            self.runner_action_loading = False

    async def _do_stop_runner(self, session_id: str):
        """Stop the runner."""
        try:
            if self._chat_store:
                await self._chat_store.stop_runner()
            else:
                await self._api.stop_runner(session_id)
            self.runner_status = "dead"
            self.update_runner_stats(pid=None, uptime=None)
        finally:
            self.runner_action_loading = False

    async def _sleep(self, seconds: float):
        """Async sleep helper."""
        import asyncio

        await asyncio.sleep(seconds)
