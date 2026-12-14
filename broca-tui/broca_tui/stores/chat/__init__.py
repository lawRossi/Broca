"""ChatStore 的按职责切片（每个文件 ≤500 行）。

重构前 `stores/chat_store.py` 是 1387 行的单体，同时承载 socket 事件、消息摄入、
turn 合并、历史分页与 runner 控制五类职责。这里拆成 mixin 切片，由 `ChatStore`
多重继承装配（对外 API 与拆分前完全一致）：

- `base`   状态字段 + 回调注册 + 节流通知
- `socket` Socket.IO 连接与事件注册
- `ingest` 上行消息 → turn 分发（含 tool_call 去重）
- `turns`  TurnSummary 合并与终态收敛
- `history` 历史分页取数与对账
- `messages` 明细模式消息切片（`preserveLive` 合并语义）
- `runner` 发送 / 中止 / 撤销重做 / 权限回答 / Runner 启停

`broca_tui/stores/chat_store.py` 保留为兼容 re-export（不是第二份实现）。
"""

from broca_tui.stores.chat.base import ChatStoreBase
from broca_tui.stores.chat.history import ChatHistoryMixin
from broca_tui.stores.chat.ingest import ChatIngestMixin
from broca_tui.stores.chat.messages import ChatMessagesMixin
from broca_tui.stores.chat.runner import ChatRunnerMixin
from broca_tui.stores.chat.socket import ChatSocketMixin
from broca_tui.stores.chat.turns import ChatTurnMixin

__all__ = ["ChatStore"]


class ChatStore(
    ChatSocketMixin,
    ChatIngestMixin,
    ChatTurnMixin,
    ChatHistoryMixin,
    ChatMessagesMixin,
    ChatRunnerMixin,
    ChatStoreBase,
):
    """Chat 状态（切片装配；公共 API 与拆分前一致）。"""
