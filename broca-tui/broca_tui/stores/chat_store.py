"""兼容 re-export：`ChatStore` 已按职责拆分到 `broca_tui/stores/chat/`。

保留本模块是为了不打断既有 import 路径（widgets / screens / tests 共 20+ 处），
它**不含任何实现**，不是第二份实现（`tests/test_architecture.py` 的规模与职责
门禁按 `stores/chat/*` 判定）。
"""

from broca_tui.core.models import TurnSummary
from broca_tui.stores.chat import ChatStore

__all__ = ["ChatStore", "TurnSummary"]
