"""回归测试：TUI 运行期日志不得糊在界面上。

## 历史 bug

用户截图里能看到聊天页中间凭空出现日志：

    08:29:07 | ERROR | broca.logging_config:emit:144 - Unclosed client session
    client_session: <aiohttp.client.ClientSession object at 0x10f059a90>

原因：Textual 用 raw mode + 备用屏幕接管整个终端，而 ``broca.logging_config``
默认把日志同时写 **stderr**（loguru sink，且 stdlib ``logging`` → loguru 有桥接，
asyncio 的 "Unclosed client session" 正好走这条路）。任何写 stderr 的字节都会被
终端就地打印，表现为「日志出现在页面」并打乱后续重绘。

修复：``BrocaTUIApp.run()`` 用 :func:`broca_tui.core.terminal_logs.terminal_output_guard`
包住 ``App.run()`` —— 关掉 loguru 的 stderr sink，并把 ``sys.stderr`` 重定向到
``<log_dir>/tui-stderr.log``，退出（含异常）后还原。

这里守住三件事：
1. guard 内 stderr 落到文件、guard 外恢复原状；
2. 绕过 loguru 的直写（``print(..., file=sys.stderr)`` / stdlib lastResort）同样不碰终端；
3. ``BrocaTUIApp.run()`` 真的接上了 guard（否则修复等于没接线）。

断言一律用 ``capfd``（fd 级捕获）而不是 monkeypatch ``sys.stderr``：
pytest 默认的 fd 捕获会在 fixture 之后重新绑定 ``sys.stderr``，monkeypatch 会被覆盖。
"""

from __future__ import annotations

import logging
import sys
from pathlib import Path

import pytest
from broca.logging_config import (
    LoggingConfig,
    console_output_enabled,
    init_logging,
)


@pytest.fixture(autouse=True)
def _restore_logging_state(_isolate_tui_home):
    """还原全局日志状态。

    ``logging_config`` 是进程级单例（``_initialized`` + loguru sink 列表），
    在此文件里改完必须还原，否则后续用例的日志会莫名消失。
    """
    saved_initialized = LoggingConfig._initialized
    saved_console = LoggingConfig._console_enabled
    saved_sink = LoggingConfig._stderr_sink_id
    root = logging.getLogger()
    saved_handlers = list(root.handlers)
    saved_level = root.level

    # 收敛到「未初始化 + 终端输出开启」再进用例：
    # 1）本文件断言的是「guard 退出后会**还原**终端日志」，前提是进入时开着；
    # 2）初始化必须发生在用例内部 —— loguru sink 绑定的是**初始化那一刻**的
    #    ``sys.stderr`` 对象，在 fixture 里 init 会绑到 pytest 全局捕获流上，
    #    用例里的 ``capfd`` 就看不到东西了。
    LoggingConfig._initialized = False
    LoggingConfig._console_enabled = True
    LoggingConfig._stderr_sink_id = None

    yield

    root.handlers = saved_handlers
    root.level = saved_level
    LoggingConfig._initialized = saved_initialized
    LoggingConfig._console_enabled = saved_console
    LoggingConfig._stderr_sink_id = saved_sink


def test_guard_redirects_stderr_and_restores(capfd):
    """guard 内 stderr 指向文件，退出后恢复成原终端。"""
    from broca_tui.core.terminal_logs import stderr_log_path, terminal_output_guard

    original = sys.stderr
    with terminal_output_guard():
        assert sys.stderr is not original, "guard 内 stderr 必须被重定向"
        print("stray-write", file=sys.stderr)
        sys.stderr.flush()

    assert sys.stderr is original, "guard 退出后必须还原 sys.stderr"
    assert "stray-write" in stderr_log_path().read_text(encoding="utf-8")
    assert "stray-write" not in capfd.readouterr().err, "字节漏到了真终端（会糊在界面上）"


def test_guard_mutes_loguru_console_sink(capfd):
    """guard 内 loguru 日志不写终端 —— 这正是截图里的污染源。"""
    from broca.logging_config import get_log_dir

    from broca_tui.core.terminal_logs import terminal_output_guard

    init_logging(log_level="INFO", console=True)
    logger = LoggingConfig.get_logger("broca_tui.test.terminal")

    logger.error("visible-before-guard")
    assert "visible-before-guard" in capfd.readouterr().err, "前提不成立：终端 sink 没生效"

    with terminal_output_guard():
        assert console_output_enabled() is False
        logger.error("Unclosed client session")  # 复现截图里的那条

    terminal_err = capfd.readouterr().err
    assert "Unclosed client session" not in terminal_err, (
        "日志漏到了终端上 —— 会和 Textual 界面抢同一块屏幕"
    )
    assert console_output_enabled() is True, "guard 退出后必须恢复终端日志"
    # 只是不上屏，日志本身不能丢
    agent_log = Path(get_log_dir()) / "agent.log"
    assert "Unclosed client session" in agent_log.read_text(encoding="utf-8")


def test_guard_blocks_non_loguru_writes(capfd):
    """绕过 loguru 的写入（stdlib lastResort / print）同样不得进终端。"""
    from broca_tui.core.terminal_logs import terminal_output_guard

    stray = logging.getLogger("broca_tui.test.stray")
    stray.propagate = True

    with terminal_output_guard():
        print("plain-print", file=sys.stderr)
        stray.warning("stdlib-lastresort")

    terminal_err = capfd.readouterr().err
    assert "plain-print" not in terminal_err
    assert "stdlib-lastresort" not in terminal_err


def test_guard_restores_after_exception(capfd):
    """界面崩了也必须还原，不能让命令行后续报错哑掉。"""
    from broca_tui.core.terminal_logs import terminal_output_guard

    original = sys.stderr
    with pytest.raises(RuntimeError):
        with terminal_output_guard():
            raise RuntimeError("boom")

    assert sys.stderr is original
    assert console_output_enabled() is True


def test_app_run_uses_terminal_guard(monkeypatch, capfd):
    """``BrocaTUIApp.run()`` 必须真的接上 guard（修复接线，而非只写工具函数）。

    这里把 ``App.run`` 换成探针（headless 不启动真实驱动），
    检查探针被调用时的终端/日志状态。
    """
    from broca_tui.app import BrocaTUIApp

    original = sys.stderr
    observed: dict[str, object] = {}

    def fake_app_run(self, *args, **kwargs):  # noqa: ANN001, ANN002, ANN003
        observed["console_enabled"] = console_output_enabled()
        observed["stderr_redirected"] = sys.stderr is not original
        return "ran"

    monkeypatch.setattr("textual.app.App.run", fake_app_run)

    app = BrocaTUIApp(theme_runtime_factory=_FakeThemeRuntime)
    assert app.run() == "ran"

    assert observed["console_enabled"] is False, "App.run() 期间必须关掉终端日志"
    assert observed["stderr_redirected"] is True, "App.run() 期间 stderr 必须被重定向"
    assert sys.stderr is original
    assert console_output_enabled() is True


class _FakeThemeRuntime:
    """最小主题运行时替身：不探测终端、不碰真实偏好。"""

    def __init__(self, app) -> None:  # noqa: ANN001
        self.app = app
        self.manager = None

    def start_terminal_session(self) -> None:
        return None
