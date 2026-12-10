"""回归测试：TUI 启动不应导入 litellm 等重型服务端依赖。

`broca` 命令（无参数）只做一件事：`from broca_tui.app import BrocaTUIApp`。
TUI 是纯客户端，只需要 `broca.session.models` 里的数据模型和 socketio 客户端，
却在历史上因为 `broca/session/__init__.py` 的 eager import 连带加载了
`broca.session.session_manager` → `litellm`（import 时会同步联网拉取 model cost map）。

实测：`import broca_tui.app` 6.0s → 0.4s（litellm 约占 5.7s / 93%）。
本测试用结构断言（litellm 是否进入 sys.modules）而不是计时断言，避免 CI 抖动。
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

_TUI_ROOT = Path(__file__).resolve().parent.parent
_REPO_ROOT = _TUI_ROOT.parent

_HEAVY_ROOTS = {"litellm", "openai", "tokenizers", "torch", "boto3"}


def _run(code: str) -> dict:
    env = os.environ.copy()
    env["PYTHONPATH"] = os.pathsep.join([str(_TUI_ROOT), str(_REPO_ROOT)])
    proc = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        cwd=str(_TUI_ROOT),
        env=env,
        timeout=120,
    )
    assert proc.returncode == 0, f"子进程失败:\nstdout={proc.stdout}\nstderr={proc.stderr}"
    return json.loads(proc.stdout.strip().splitlines()[-1])


def test_importing_tui_app_does_not_load_litellm_stack():
    heavy = json.dumps(sorted(_HEAVY_ROOTS))
    payload = _run(
        "import json, sys\n"
        "from broca_tui.app import BrocaTUIApp\n"
        f"heavy = {heavy}\n"
        "print(json.dumps({'loaded': sorted(k for k in heavy if k in sys.modules)}))"
    )
    assert payload["loaded"] == [], (
        "导入 broca_tui.app 时加载了重型服务端依赖，TUI 启动会变慢: "
        f"{payload['loaded']}"
    )


def test_tui_startup_path_keeps_session_manager_lazy():
    """TUI 用到 broca.session 的数据模型时，不应顺带加载 session_manager。"""
    payload = _run(
        "import json, sys\n"
        "from broca_tui.app import BrocaTUIApp\n"
        "from broca_tui.stores.chat_store import ChatStore\n"
        "from broca.session import Message, MessageType, MessageProtocol\n"
        "print(json.dumps({\n"
        "    'session_manager': 'broca.session.session_manager' in sys.modules,\n"
        "    'litellm': 'litellm' in sys.modules,\n"
        "}))"
    )
    assert payload == {"session_manager": False, "litellm": False}
