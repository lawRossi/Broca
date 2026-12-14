"""消息统计卡片 widget —— ``extensions/message-stats/src/frontend/MessageStatsCard.vue`` 的 TUI 等价物。

三条与 Web 逐条对齐的语义（换实现不得丢失）：

1. **数据来源是插件自己的 HTTP 调用**：``GET /session/{id}/stats``，走 ``context.http_request``
   （宿主代为执行，插件不 new 客户端）。核心不认识这个端点（``grep -rn "stats" broca_tui/api/``
   = 0 命中），停用插件后这条请求自然消失。
2. **轮询只在 runner 存活时进行**（Web 的 ``if (props.runnerAlive) fetchStats()``）；「刷新」
   由作用域里的 ``refresh_tick`` 递增触发，立刻重拉一次。
3. **作用域竞态**：回包回来时若会话已切换（或已发起更新的请求），一律丢弃 —— 否则切会话后
   卡片会残留上一个会话的数字（计划 G4 / F8）。

样式口径：「Tool Call Errors > 0 用危险色、= 0 用常规色」不再自己实现，而是复用
``broca_tui.widgets.common.stat_row.StatRow(positive_is_error=True)``（计划 G4 / F9 —— 该语义
的两条渲染回归在 ``broca-tui/tests/test_stat_highlight.py``）。
"""

from __future__ import annotations

from typing import Any, Optional

from textual.app import ComposeResult
from textual.containers import Vertical
from textual.widgets import Label

from broca_tui.plugins.paths import load_sibling_module
from broca_tui.widgets.common.stat_row import StatRow

#: 兄弟模块（纯函数口径）—— 与后端 ``load_sibling_module`` 同法，不靠 sys.path。
_stats_model = load_sibling_module(__file__, "stats_model")

StatsCounts = _stats_model.StatsCounts
POLL_INTERVAL_SECONDS = _stats_model.POLL_INTERVAL_SECONDS
parse_stats = _stats_model.parse_stats

__all__ = ["MessageStatsCard"]


class MessageStatsCard(Vertical):
    """右栏统计卡片：4 行计数 + 10s 轮询 + 会话/刷新作用域。

    Args:
        context: :class:`broca_tui.plugins.context.TuiExtensionContext`（提供
            ``http_request`` 与 ``scope``）。为 ``None`` 时卡片只显示 0 且不联网
            —— 单测与「宿主没注入端口」的极端情形都要能渲染。
        interval: 轮询周期（秒）。默认 10s，测试可注入更短的值。
    """

    DEFAULT_CSS = """
    MessageStatsCard {
        height: auto;
        background: $surface;
        border: solid $broca-gray-200;
        margin: 0 1 1 1;
        padding: 0 1;
    }
    MessageStatsCard .message-stats-title {
        text-style: bold;
        color: $broca-gray-700;
        margin-bottom: 1;
    }
    MessageStatsCard .message-stats-loading {
        color: $broca-gray-600;
    }
    """

    def __init__(
        self,
        *,
        context: Optional[Any] = None,
        interval: float = POLL_INTERVAL_SECONDS,
        **kwargs: Any,
    ) -> None:
        # 注意：属性**不能**叫 ``_context`` —— Textual 的 ``MessagePump`` 用这个名字存放
        # 「消息处理上下文」方法，同名会把它覆盖成插件上下文，消息泵启动即崩
        # （``with self._context():`` → 'FakePluginContext' object is not callable）。
        kwargs.setdefault("id", "message-stats-card")
        super().__init__(**kwargs)
        self._plugin_context = context
        self._interval = interval
        self._counts = StatsCounts()
        self._loading = False
        #: 请求序号：只有最新一次请求的回包才算数（作用域竞态的唯一判据）。
        self._seq = 0
        self._subscription: Any = None
        self._timer: Any = None
        self._snapshot: Any = None
        self._runner_alive = False
        #: 已应用的回包次数（测试用来断言「没有多打请求」）。
        self.applied = 0

    # -- 渲染 -------------------------------------------------------------

    def compose(self) -> ComposeResult:
        """四行统计：标签在左、数值在右（与 Web 卡片的行序一致）。"""
        yield Label("Message Statistics", classes="message-stats-title")
        yield StatRow("User Messages", 0, value_id="stat-user-messages")
        yield StatRow("Assistant Responses", 0, value_id="stat-assistant-messages")
        yield StatRow("Tool Calls", 0, value_id="stat-tool-calls")
        yield StatRow("Tool Call Errors", 0, positive_is_error=True, value_id="stat-tool-errors")
        loading = Label("刷新中...", classes="message-stats-loading", id="stat-loading")
        loading.display = False
        yield loading

    def on_mount(self) -> None:
        """订阅作用域、做一次初始取数、启动轮询。"""
        scope = self._scope
        if scope is not None:
            self._snapshot = scope.snapshot
            self._runner_alive = bool(getattr(scope, "runner_alive", False))
            subscribe = getattr(scope, "subscribe", None)
            if callable(subscribe):
                self._subscription = subscribe(self._on_scope_changed)
        self._fetch_if_needed()
        self._timer = self.set_interval(self._interval, self._on_tick)

    def on_unmount(self) -> None:
        """撤销订阅并停掉定时器（停用插件 = 不留幽灵轮询）。"""
        if self._subscription is not None:
            try:
                self._subscription.dispose()
            except Exception:  # pragma: no cover - 已撤销
                pass
            self._subscription = None
        if self._timer is not None:
            try:
                self._timer.stop()
            except Exception:  # pragma: no cover - 已停止
                pass
            self._timer = None

    # -- 作用域 -----------------------------------------------------------

    @property
    def _scope(self) -> Any:
        return getattr(self._plugin_context, "scope", None)

    def _current_session_id(self) -> str:
        scope = self._scope
        return str(getattr(scope, "session_id", "") or "")

    def _on_scope_changed(self, snapshot: Any) -> None:
        """作用域变更：会话变了或刷新计数变了 → 重拉一次。"""
        previous = self._snapshot
        self._snapshot = snapshot
        self._runner_alive = bool(getattr(snapshot, "runner_alive", False))
        if previous is None:
            self._fetch_if_needed()
            return
        if getattr(snapshot, "session_id", "") != getattr(previous, "session_id", ""):
            self._fetch_if_needed()
            return
        if getattr(snapshot, "refresh_tick", 0) != getattr(previous, "refresh_tick", 0):
            self._fetch_if_needed()

    def _fetch_if_needed(self) -> None:
        """有会话就拉一次（空会话 = 还没选会话，不联网）。"""
        session_id = self._current_session_id()
        if not session_id:
            return
        self.run_worker(self._fetch(session_id), exclusive=False)

    def _on_tick(self) -> None:
        """定时器：**只在 runner 存活时**取数（对齐 Web 的 ``runnerAlive`` 判据）。"""
        if not self._runner_alive:
            return
        session_id = self._current_session_id()
        if not session_id:
            return
        self.run_worker(self._fetch(session_id), exclusive=False)

    # -- 取数 -------------------------------------------------------------

    async def _fetch(self, session_id: str) -> None:
        """取一次统计；回包过期（会话已切 / 有更新的请求）就丢弃。"""
        http = getattr(self._plugin_context, "http_request", None)
        if not callable(http) or not session_id:
            return
        self._seq += 1
        seq = self._seq
        self._set_loading(True)
        try:
            payload = await http("GET", f"/session/{session_id}/stats")
        except Exception:
            # 静默：统计失败不影响聊天（保留旧值而不是清空，与迁移前一致）
            self._set_loading(False)
            return
        if seq != self._seq or self._current_session_id() != session_id:
            return
        self._apply(parse_stats(payload))
        self._set_loading(False)

    def _apply(self, counts: Any) -> None:
        """把四个计数写进对应行（危险色由 ``StatRow`` 自己按 >0 切换）。"""
        self._counts = counts
        rows = {
            "stat-user-messages": counts.user_messages,
            "stat-assistant-messages": counts.assistant_messages,
            "stat-tool-calls": counts.tool_calls,
            "stat-tool-errors": counts.tool_errors,
        }
        for value_id, value in rows.items():
            try:
                row = self.query_one(f"#{value_id}").parent
            except Exception:  # pragma: no cover - 尚未挂载
                continue
            if isinstance(row, StatRow):
                row.set_value(value)
        self.applied += 1

    def _set_loading(self, loading: bool) -> None:
        if loading == self._loading:
            return
        self._loading = loading
        try:
            self.query_one("#stat-loading", Label).display = loading
        except Exception:  # pragma: no cover - 尚未挂载
            pass

    # -- 只读视图（测试/调试） -------------------------------------------

    @property
    def counts(self) -> Any:
        """最近一次已应用的计数（``StatsCounts``）。"""
        return self._counts

    def displayed_values(self) -> dict[str, str]:
        """界面上四行数值的当前字符串（「不信界面自述就查这里」的反面：这里就是界面自述）。"""
        result: dict[str, str] = {}
        for value_id in (
            "stat-user-messages",
            "stat-assistant-messages",
            "stat-tool-calls",
            "stat-tool-errors",
        ):
            try:
                result[value_id] = str(self.query_one(f"#{value_id}", Label).content)
            except Exception:  # pragma: no cover - 尚未挂载
                result[value_id] = ""
        return result
