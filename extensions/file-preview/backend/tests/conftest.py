"""让扩展侧后端测试既能 `import app.*`，也能按文件路径加载自己的 `extension.py`。

两件事：

1. ``sys.path`` 前置仓库里的 ``broca-web/backend`` —— 照抄
   ``broca-web/backend/tests/conftest.py`` 的做法。`poetry install` 会把 `app/` 复制进
   site-packages，而 pytest 只把**测试目录**放进 `sys.path`；不前置的话 `from app…`
   会解析到「上次 poetry install 时的快照」，测试与工作树脱钩（假绿）。
2. 扩展目录名带连字符（``file-preview``），不能当包名 import，所以按**文件路径**
   加载 ``backend/extension.py``（与 ``app/extensions/host.py`` 用
   ``spec_from_file_location`` 的理由相同）。每次重新执行模块，避免跨用例串状态。
"""

import importlib.util
import sys
from pathlib import Path
from types import ModuleType

_REPO_ROOT = Path(__file__).resolve().parents[4]
_BACKEND_ROOT = str(_REPO_ROOT / "broca-web" / "backend")
if sys.path and sys.path[0] != _BACKEND_ROOT:
    sys.path.insert(0, _BACKEND_ROOT)

EXTENSION_ENTRY = Path(__file__).resolve().parents[1] / "extension.py"


def load_extension() -> ModuleType:
    """按文件路径加载本扩展的后端入口模块（``router`` 在里面）。"""
    module_name = "broca_ext_file_preview_under_test"
    sys.modules.pop(module_name, None)
    spec = importlib.util.spec_from_file_location(module_name, EXTENSION_ENTRY)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module
