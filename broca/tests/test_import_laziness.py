"""回归测试：导入惰性化，避免无关重依赖拖慢启动。

背景（本次修复的两个启动瓶颈）：

1. ``broca/session/__init__.py`` 曾在包导入时 eager import
   ``models`` / ``service`` / ``session_manager`` / ``db_migration``。
   其中 ``session_manager`` 依赖 ``litellm``，仅 ``from broca.session.models import Message``
   就会把整条 LLM 栈（litellm + openai + tokenizers）拉起来，
   实测 ``import broca_tui.app`` 6.0s → 0.36s、``import broca.agent`` 6.9s → 1.7s。

2. ``litellm`` 在 import 时会同步 HTTP 拉取远程 model cost map
   （timeout=5s + 后台重试），国内网络实测把 ``import litellm`` 从 1.5s 拉到 4.6~8.7s。
   ``broca/__init__.py`` 现在默认切到 litellm 随包附带的本地副本。

这些断言必须跑在子进程里，否则同进程内 litellm 早已被其他测试导入，测不出问题。
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

import broca
import broca.session

_REPO_ROOT = Path(broca.__file__).resolve().parent.parent
_LITELLM_FAMILY = {"litellm", "openai", "tokenizers"}


def _run_python(code: str, *, env_extra: dict[str, str] | None = None, drop_env: tuple[str, ...] = ()) -> dict:
    """在子进程里执行代码，返回其 print 出的 JSON。"""
    import os

    env = os.environ.copy()
    env["PYTHONPATH"] = str(_REPO_ROOT)
    env.setdefault("HOME", env.get("HOME", "/tmp"))
    for key in drop_env:
        env.pop(key, None)
    if env_extra:
        env.update(env_extra)

    proc = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        cwd=str(_REPO_ROOT),
        env=env,
        timeout=120,
    )
    assert proc.returncode == 0, f"子进程失败:\nstdout={proc.stdout}\nstderr={proc.stderr}"
    return json.loads(proc.stdout.strip().splitlines()[-1])


# ---------------------------------------------------------------------------
# 1. broca.session 惰性导出
# ---------------------------------------------------------------------------


def test_importing_session_models_does_not_import_litellm():
    """纯数据模型导入不应拖入 litellm / openai。"""
    payload = _run_python(
        "import json, sys\n"
        "from broca.session.models import Message, MessageType, Session\n"
        "print(json.dumps({'heavy': sorted(k.split('.')[0] for k in sys.modules"
        " if k.split('.')[0] in {'litellm', 'openai', 'tokenizers'})}))"
    )
    assert payload["heavy"] == []


def test_importing_session_package_does_not_import_litellm():
    """连 `import broca.session` 本身也不应触发 litellm。"""
    payload = _run_python(
        "import json, sys\n"
        "import broca.session as s\n"
        "before = 'litellm' in sys.modules\n"
        "_ = (s.Message, s.MessageType, s.generate_message_id)\n"
        "after_models = 'litellm' in sys.modules\n"
        "print(json.dumps({'before': before, 'after_models': after_models}))"
    )
    assert payload == {"before": False, "after_models": False}


def test_lazy_exports_cover_entire_public_api():
    """__all__ 里每个名字都必须能取到，且都登记在 _LAZY_EXPORTS 中。

    防止以后往 __all__ 加名字却忘了接惰性映射（会变成 AttributeError）。
    """
    missing = [name for name in broca.session.__all__ if name not in broca.session._LAZY_EXPORTS]
    assert missing == [], f"__all__ 中未登记惰性导出的名字: {missing}"

    for name in broca.session.__all__:
        assert getattr(broca.session, name) is not None, name


def test_lazy_submodules_are_importable_as_attributes():
    """`from broca.session import models/service/session_manager` 仍然可用。"""
    from broca.session import database as db_module
    from broca.session import models as models_module
    from broca.session import session_manager as sm_module
    from broca.session import service as service_module

    assert models_module.Message is broca.session.Message
    assert service_module.SessionService is broca.session.SessionService
    assert sm_module.SessionManager is broca.session.SessionManager
    assert hasattr(db_module, "db_manager")


def test_unknown_attribute_still_raises_attribute_error():
    with pytest.raises(AttributeError):
        _ = broca.session.definitely_not_a_real_export


def test_dir_exposes_public_api():
    assert "SessionManager" in dir(broca.session)
    assert "Message" in dir(broca.session)


def test_litellm_message_type_hint_is_still_resolvable():
    """`LLMMessage` 只在注解里用，但反射解析（get_type_hints）不能被破坏。"""
    import typing

    from broca.session.session_manager import SQLSessionManager

    hints = typing.get_type_hints(SQLSessionManager.save_agent_response)
    assert "response" in hints


# ---------------------------------------------------------------------------
# 2. litellm 远程 cost map 默认关闭
# ---------------------------------------------------------------------------


def test_local_model_cost_map_enabled_by_default():
    """import broca 后应默认使用 litellm 内置的本地 cost map。"""
    payload = _run_python(
        "import json, os\n"
        "import broca\n"
        "print(json.dumps({'value': os.environ.get('LITELLM_LOCAL_MODEL_COST_MAP')}))",
        drop_env=("LITELLM_LOCAL_MODEL_COST_MAP",),
    )
    assert payload["value"] == "True"


def test_local_model_cost_map_override_is_respected():
    """用户可以显式覆盖回远程拉取（需要最新价格表时）。"""
    payload = _run_python(
        "import json, os\n"
        "import broca\n"
        "print(json.dumps({'value': os.environ.get('LITELLM_LOCAL_MODEL_COST_MAP')}))",
        env_extra={"LITELLM_LOCAL_MODEL_COST_MAP": "False"},
    )
    assert payload["value"] == "False"


# ---------------------------------------------------------------------------
# 3. 启动耗时看门狗自身（scripts/perf/startup_budget.py）
# ---------------------------------------------------------------------------


def _load_watchdog():
    """按路径加载门禁脚本模块（它不是包的一部分）。"""
    import importlib.util

    path = _REPO_ROOT / "scripts" / "perf" / "startup_budget.py"
    spec = importlib.util.spec_from_file_location("startup_budget", path)
    module = importlib.util.module_from_spec(spec)
    # dataclass 需要能在 sys.modules 里找到自己所属的模块
    sys.modules["startup_budget"] = module
    spec.loader.exec_module(module)
    return module


def test_startup_watchdog_declares_structural_guards():
    """TUI 场景必须把 litellm/openai 列为禁止加载，否则护栏形同虚设。"""
    watchdog = _load_watchdog()
    by_name = {scenario.name: scenario for scenario in watchdog.SCENARIOS}

    tui = by_name["import broca_tui.app"]
    assert {"litellm", "openai", "tokenizers"} <= tui.forbidden
    # TUI 装不上时跳过而不是失败（避免 ruamel/未安装环境误报）
    assert tui.optional is True

    root = by_name["import broca"]
    assert {"litellm", "textual"} <= root.forbidden

    for scenario in watchdog.SCENARIOS:
        assert scenario.budget_ms > 0


def test_startup_watchdog_detects_forbidden_module():
    """结构断言必须真的能咬住：加载了禁止的模块就判 fail（与耗时无关）。"""
    watchdog = _load_watchdog()
    scenario = watchdog.Scenario(
        name="synthetic",
        import_code="import json",  # 廉价且必定加载
        budget_ms=10_000,
        forbidden=frozenset({"json"}),
    )
    result = watchdog._measure(scenario, repeat=1, scale=1.0)
    assert result["status"] == "fail"
    assert result["forbidden_loaded"] == ["json"]
