"""Make the extension tests exercise the workspace source, not the stale installed copy.

扩展测试不在 `broca-web/backend/tests/` 里，pytest 会把 **本测试目录**（而不是后端根）
放到 `sys.path` 首位，于是 `from app.api import ...` 会解析到 `site-packages/app`
（`poetry install` 时拷过去的快照）—— 测试就会对着旧代码「假绿」。做法与
`broca-web/backend/tests/conftest.py` 完全一致：先把后端根插到 `sys.path[0]`。

路径推算：本文件 → tests(0) → backend(1) → message-search(2) → extensions(3) → 仓库根(4)。
"""

import sys
from pathlib import Path

_BACKEND_ROOT = str(Path(__file__).resolve().parents[4] / "broca-web" / "backend")
if sys.path and sys.path[0] != _BACKEND_ROOT:
    sys.path.insert(0, _BACKEND_ROOT)
