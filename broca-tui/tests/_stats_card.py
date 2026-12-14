"""message-stats 卡片的测试装备：按路径加载真实插件代码 + 假上下文 + 宿主 App。

**为什么按路径加载而不是 ``import``**：``extensions/message-stats/tui/`` 不是
``broca_tui`` 包的一部分（生产里由宿主 ``spec_from_file_location`` 加载），测试要测的正是
**那份会被加载的代码**。用同一个 ``load_extension_module`` 加载，等于顺带验证了「插件能被
按目录发现并 import」。

**为什么需要假上下文**：卡片的两个输入通道是 ``http_request``（宿主注入的 REST 端口）与
``scope``（宿主持有的会话态）。假上下文把两者都换成可控对象，于是「轮询次数」「回包迟到」
「切会话」这些时序都能精确制造，不需要等 10 秒真实周期。
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

from textual.app import ComposeResult

from broca_tui.plugins.paths import load_extension_module
from broca_tui.plugins.scope import SlotScope
from tests._themed_app import ThemedApp

#: 仓库根（``broca-tui/tests/`` 的上两级）。
REPO_ROOT = Path(__file__).resolve().parents[2]
#: 仓库里的扩展根目录（生产里由 ``resolve_extensions_root`` 解析到同一处）。
EXTENSIONS_ROOT = REPO_ROOT / "extensions"
#: 真实插件的卡片模块路径。
STATS_CARD_PATH = EXTENSIONS_ROOT / "message-stats" / "tui" / "stats_card.py"

#: 两个会话的假统计（数字刻意不同、key 写法不同、beta 没有 ``runner`` 键）。
SESSION_STATS: dict[str, dict[str, Any]] = {
    "sess-alpha": {
        "messages_by_type": {
            "MessageType.USER_MESSAGE": 3,
            "MessageType.AGENT_RESPONSE": 4,
            "MessageType.TOOL_CALL": 5,
        },
        "tool_call_errors": 2,
        "runner": {"status": "alive"},
    },
    "sess-beta": {
        "messages_by_type": {"USER_MESSAGE": 7, "AGENT_RESPONSE": 8, "TOOL_CALL": 9},
        "tool_call_errors": 0,
    },
}

_stats_card = load_extension_module(STATS_CARD_PATH, "message-stats-card-tests")
MessageStatsCard = _stats_card.MessageStatsCard
POLL_INTERVAL_SECONDS = _stats_card.POLL_INTERVAL_SECONDS


class FakePluginContext:
    """卡片需要的最小宿主上下文：``http_request`` + ``scope``。"""

    def __init__(
        self,
        *,
        stats: dict[str, dict[str, Any]] | None = None,
        gates: dict[str, asyncio.Event] | None = None,
        failing: set[str] | None = None,
        scope: SlotScope | None = None,
    ) -> None:
        self.scope = scope if scope is not None else SlotScope()
        self.stats = stats if stats is not None else json.loads(json.dumps(SESSION_STATS))
        #: 会话 id → Event：置入后该会话的统计请求阻塞到 event 被 set（造竞态用）
        self.gates = gates if gates is not None else {}
        #: 这些会话的统计请求抛异常（静默降级断言用）
        self.failing = failing if failing is not None else set()
        #: 收到的请求（``("GET", "/session/sess-alpha/stats")``）
        self.requests: list[tuple[str, str]] = []

    async def http_request(self, method: str, path: str, **_kwargs: Any) -> Any:
        self.requests.append((method, path))
        session_id = path.split("/session/", 1)[-1].split("/", 1)[0]
        gate = self.gates.get(session_id)
        if gate is not None:
            await gate.wait()
        if session_id in self.failing:
            raise RuntimeError(f"fake stats failure for {session_id}")
        return json.loads(json.dumps(self.stats.get(session_id, {})))

    def requests_for(self, session_id: str) -> int:
        """某会话被请求了几次统计。"""
        return sum(1 for _method, path in self.requests if f"/session/{session_id}/" in path)


class StatsCardApp(ThemedApp):
    """只挂一张统计卡片的宿主 App（卡片是唯一被测对象）。"""

    def __init__(self, card: Any) -> None:
        super().__init__()
        self._card = card

    def compose(self) -> ComposeResult:
        yield self._card


def make_card(context: FakePluginContext, *, interval: float = 0.05) -> Any:
    """造一张卡片（默认 50ms 轮询，让「停/不停」在一秒内可观测）。"""
    return MessageStatsCard(context=context, interval=interval)


async def wait_until(pilot: Any, predicate: Any, timeout: float = 3.0) -> bool:
    """推进消息循环直到条件成立（不靠固定 sleep，避免机器快慢导致假绿/假红）。"""
    import time

    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        await pilot.pause(0.02)
    return predicate()


async def settle(pilot: Any, times: int = 4) -> None:
    """让 Textual 把 worker / 定时器 / 消息都跑完。"""
    for _ in range(times):
        await pilot.pause()
