"""槽位作用域 —— 界面把「当前会话态」喂给插件 widget 的唯一通道（TUI 版 slot scope）。

**为什么需要它**：Phase 3 的 ``SlotRegistry`` 存的是**零参工厂**（Textual widget 不能
重新挂载，每次挂载必须造新实例），工厂签名里塞不下参数。但 Web 侧的扩展卡片是从
**槽的 scope** 取输入的（``MessageStatsCard.vue`` 的 ``sessionId`` / ``runnerAlive`` /
``refreshTick`` 三个 prop 由 ``ChatInfoSidebar`` 通过 ``v-bind`` 摊进槽位）。TUI 若没有
等价物，插件只能自己去读宿主的全局状态 —— 那正好是 ``plugins`` 层禁止的方向（插件不该
知道 chat 屏、store、API 客户端）。

因此这里提供一个**只读快照 + 单向订阅**的最小模型：

- 界面侧（``widgets/``）调用 :meth:`SlotScope.update` / :meth:`SlotScope.bump_refresh`；
- 插件侧（任意宿主扩展）拿 ``context.scope`` 读属性、``subscribe()`` 收变更；
- 值没变不通知（避免每次轮询都重拉统计）；
- 订阅回调的异常被吞掉：一个插件写崩了不能连带界面。

**它不是响应式框架**：没有 diff、没有 computed、没有双向绑定，只有「值变了就叫你」。
这个克制是刻意的 —— 作用域只有三个字段，多一个字段就该先问「是不是插件在读不该读的东西」。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Optional

from broca_tui.core.disposable import Disposable, disposable

__all__ = ["SlotScope", "SlotScopeSnapshot"]


@dataclass(frozen=True)
class SlotScopeSnapshot:
    """某一刻的作用域取值（不可变，订阅回调拿到的就是它）。"""

    #: 当前会话 id（空串 = 还没选会话）。
    session_id: str = ""
    #: 当前会话的 runner 是否在跑（Web 侧同名 prop）。
    runner_alive: bool = False
    #: 宿主「刷新」计数：递增一次 = 请重拉一次（Web 侧同名 prop）。
    refresh_tick: int = 0


class SlotScope:
    """会话态作用域（线程内单实例，由宿主持有）。"""

    def __init__(self) -> None:
        self._snapshot = SlotScopeSnapshot()
        self._subscribers: list[Callable[[SlotScopeSnapshot], None]] = []

    # -- 只读视图 ---------------------------------------------------------

    @property
    def snapshot(self) -> SlotScopeSnapshot:
        """当前取值快照。"""
        return self._snapshot

    @property
    def session_id(self) -> str:
        return self._snapshot.session_id

    @property
    def runner_alive(self) -> bool:
        return self._snapshot.runner_alive

    @property
    def refresh_tick(self) -> int:
        return self._snapshot.refresh_tick

    # -- 写入（界面侧） ---------------------------------------------------

    def update(
        self,
        *,
        session_id: Optional[str] = None,
        runner_alive: Optional[bool] = None,
        refresh_tick: Optional[int] = None,
    ) -> SlotScopeSnapshot:
        """更新若干字段并通知订阅者（值没变则静默）。返回新快照。"""
        current = self._snapshot
        new = SlotScopeSnapshot(
            session_id=current.session_id if session_id is None else str(session_id),
            runner_alive=current.runner_alive if runner_alive is None else bool(runner_alive),
            refresh_tick=current.refresh_tick if refresh_tick is None else int(refresh_tick),
        )
        if new == current:
            return current
        self._snapshot = new
        self._notify()
        return new

    def bump_refresh(self) -> SlotScopeSnapshot:
        """刷新计数 +1（宿主刷新按钮的唯一入口）。"""
        return self.update(refresh_tick=self._snapshot.refresh_tick + 1)

    def reset(self) -> None:
        """回到初始态（会话关闭 / 测试清理）。会通知一次（若确实变了）。"""
        self.update(session_id="", runner_alive=False, refresh_tick=0)

    # -- 订阅（插件侧） ---------------------------------------------------

    def subscribe(self, callback: Callable[[SlotScopeSnapshot], None]) -> Disposable:
        """登记一个变更回调，返回撤销句柄（幂等；重复撤销无害）。"""
        self._subscribers.append(callback)
        state = {"active": True}

        def _undo() -> None:
            if not state["active"]:
                return
            state["active"] = False
            if callback in self._subscribers:
                self._subscribers.remove(callback)

        return disposable(_undo, name="slot-scope:subscribe")

    @property
    def subscriber_count(self) -> int:
        """当前订阅者数量（「停用扩展后订阅是否泄漏」的取证件）。"""
        return len(self._subscribers)

    # -- 内部 -------------------------------------------------------------

    def _notify(self) -> None:
        snapshot = self._snapshot
        for callback in list(self._subscribers):
            try:
                callback(snapshot)
            except Exception:
                # 订阅者自己崩了不能拖垮界面：这条边界与宿主的异常隔离同义
                continue
