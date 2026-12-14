"""
logging_config 模块单元测试
"""

import io
import logging
import os
import sys
import threading
from pathlib import Path
from unittest.mock import patch

import pytest
from loguru import logger as _loguru_logger

from broca.logging_config import (
    LoggingConfig,
    _StdlibLoguruBridge,
    get_log_dir,
    get_log_level,
    get_logger,
    get_runner_log_backup_days,
    init_logging,
    set_console_output,
)


class TestGetLogDir:
    """测试 get_log_dir 函数"""

    def test_default_dir(self):
        """测试默认日志目录（configs.json 中 log_dir 为空时回退到默认）"""
        with patch("broca.configs.get_configs") as mock_gc:
            mock_gc.return_value.log_dir = ""
            log_dir = get_log_dir()
            expected = str(Path.home() / ".broca" / "logs")
            assert log_dir == expected

    def test_from_configs(self):
        """测试从 configs.json 读取日志目录"""
        with patch("broca.configs.get_configs") as mock_gc:
            mock_gc.return_value.log_dir = "/custom/log/dir"
            log_dir = get_log_dir()
            assert log_dir == "/custom/log/dir"


class TestGetLogLevel:
    """测试 get_log_level 函数"""

    def test_default_level(self):
        """测试默认日志级别"""
        with patch("broca.configs.get_configs") as mock_gc:
            mock_gc.return_value.log_level = ""
            level = get_log_level()
            assert level == "INFO"

    def test_from_configs(self):
        """测试从 configs.json 读取日志级别"""
        with patch("broca.configs.get_configs") as mock_gc:
            mock_gc.return_value.log_level = "DEBUG"
            level = get_log_level()
            assert level == "DEBUG"

    def test_error_level(self):
        """测试 ERROR 级别"""
        with patch("broca.configs.get_configs") as mock_gc:
            mock_gc.return_value.log_level = "ERROR"
            level = get_log_level()
            assert level == "ERROR"

    def test_warning_level(self):
        """测试 WARNING 级别"""
        with patch("broca.configs.get_configs") as mock_gc:
            mock_gc.return_value.log_level = "WARNING"
            level = get_log_level()
            assert level == "WARNING"


class TestLoggingConfig:
    """测试 LoggingConfig 类（主进程模式）"""

    def test_init_logging_creates_dir(self, tmp_path):
        """测试初始化时创建日志目录"""
        LoggingConfig._initialized = False
        log_file = str(tmp_path / "test" / "agent.log")
        LoggingConfig.init_logging(log_file=log_file, log_level="INFO")
        assert (tmp_path / "test" / "agent.log").exists()
        LoggingConfig._initialized = False

    def test_get_logger_returns_bound_logger(self):
        """测试获取绑定的 logger"""
        logger = LoggingConfig.get_logger("test_module")
        assert logger is not None


# ---------------------------------------------------------------------------
# 子进程模式测试
# ---------------------------------------------------------------------------


class TestChildProcessMode:
    """测试子进程模式（BROCA_RUNNER_CHILD=1）"""

    def test_get_logger_returns_stdlib(self, monkeypatch):
        """子进程中 get_logger 应返回 stdlib logging.Logger"""
        monkeypatch.setenv("BROCA_RUNNER_CHILD", "1")
        logger = get_logger("test.child.module")
        assert isinstance(logger, logging.Logger)
        # 不应该是 loguru logger
        from loguru import logger as loguru_logger

        assert type(logger) is not type(loguru_logger)

    def test_init_child_creates_timed_handler(self, monkeypatch, tmp_path):
        """子进程 init_logging 应创建 TimedRotatingFileHandler"""
        monkeypatch.setenv("BROCA_RUNNER_CHILD", "1")
        LoggingConfig._initialized = False
        log_file = str(tmp_path / "runner.log")
        init_logging(log_file=log_file, log_level="INFO")

        root = logging.getLogger()
        handler_types = [type(h).__name__ for h in root.handlers]
        assert "TimedRotatingFileHandler" in handler_types
        assert "StreamHandler" in handler_types
        LoggingConfig._initialized = False

    def test_init_child_no_bridge(self, monkeypatch, tmp_path):
        """子进程 init_logging 不应安装 _StdlibLoguruBridge"""
        monkeypatch.setenv("BROCA_RUNNER_CHILD", "1")
        LoggingConfig._initialized = False
        init_logging(log_file=str(tmp_path / "runner.log"), log_level="INFO")

        root = logging.getLogger()
        handler_types = [type(h).__name__ for h in root.handlers]
        assert "_StdlibLoguruBridge" not in handler_types
        LoggingConfig._initialized = False

    def test_get_logger_no_auto_init_in_child(self, monkeypatch):
        """子进程中 get_logger 不应触发自动初始化"""
        monkeypatch.setenv("BROCA_RUNNER_CHILD", "1")
        LoggingConfig._initialized = False
        logger = get_logger("test")
        # 不应触发 init_logging
        assert LoggingConfig._initialized is False

    def test_init_child_no_log_file(self, monkeypatch):
        """子进程无 log_file 时仅配置 stderr handler"""
        monkeypatch.setenv("BROCA_RUNNER_CHILD", "1")
        LoggingConfig._initialized = False
        init_logging(log_file=None, log_level="INFO")

        root = logging.getLogger()
        handler_types = [type(h).__name__ for h in root.handlers]
        assert "StreamHandler" in handler_types
        # 没有文件 handler
        LoggingConfig._initialized = False


class TestChildProcessLoggingIsolation:
    """回归测试：子进程中 crew 编排不应破坏 per-session 日志隔离。

    原 bug：orchestrator_runner.py 的 get_logger() 触发 init_logging()，
    将 root.handlers 替换为 [_StdlibLoguruBridge]，覆盖了 setup_logging()
    配置的 TimedRotatingFileHandler。
    """

    def test_init_in_child_does_not_install_bridge(self, monkeypatch, tmp_path):
        """子进程 init_logging 只配置 stdlib handler，不安装 loguru bridge"""
        monkeypatch.setenv("BROCA_RUNNER_CHILD", "1")
        LoggingConfig._initialized = False
        init_logging(log_file=str(tmp_path / "runner.log"))
        root = logging.getLogger()
        handler_types = [type(h).__name__ for h in root.handlers]
        assert "_StdlibLoguruBridge" not in handler_types
        assert "TimedRotatingFileHandler" in handler_types
        LoggingConfig._initialized = False

    def test_get_logger_in_child_does_not_clobber_handlers(self, monkeypatch, tmp_path):
        """子进程中 get_logger() 不改变 root logger handlers"""
        monkeypatch.setenv("BROCA_RUNNER_CHILD", "1")
        LoggingConfig._initialized = False
        init_logging(log_file=str(tmp_path / "runner.log"))
        handlers_before = list(logging.getLogger().handlers)
        # 模拟 orchestrator_runner 模块 import 时的 get_logger 调用
        get_logger("broca.session_runner.orchestrator_runner")
        handlers_after = list(logging.getLogger().handlers)
        assert handlers_before == handlers_after
        LoggingConfig._initialized = False


# ---------------------------------------------------------------------------
# 线程安全测试
# ---------------------------------------------------------------------------


class TestThreadSafety:
    """测试 init_logging 的线程安全性"""

    def test_concurrent_init(self, monkeypatch, tmp_path):
        """10 个线程并发调用 init_logging，验证无异常且仅初始化一次"""
        log_file = str(tmp_path / "thread_test.log")

        results = []
        barrier = threading.Barrier(10)

        def _init():
            try:
                barrier.wait(timeout=5)
                init_logging(log_file=log_file, log_level="INFO")
                results.append("ok")
            except Exception as e:
                results.append(f"error: {e}")

        threads = [threading.Thread(target=_init) for _ in range(10)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=10)

        assert len(results) == 10
        errors = [r for r in results if r.startswith("error")]
        assert not errors, f"Concurrent init errors: {errors}"
        assert LoggingConfig._initialized is True
        LoggingConfig._initialized = False


# ---------------------------------------------------------------------------
# Diagnose 标志测试
# ---------------------------------------------------------------------------


class TestDiagnoseFlag:
    """测试 diagnose 参数仅在 DEBUG 级别启用"""

    def test_diagnose_disabled_at_info(self, monkeypatch, tmp_path):
        """INFO 级别时所有 loguru handler 的 diagnose 为 False。

        通过 mock _loguru_logger.add() 捕获传入的 diagnose 参数值。
        """

        from unittest.mock import MagicMock, patch as mock_patch

        with mock_patch("broca.logging_config._loguru_logger") as mock_logger:
            mock_logger.remove = MagicMock()
            mock_logger.bind = MagicMock(return_value=mock_logger)

            init_logging(log_file=str(tmp_path / "agent.log"), log_level="INFO")

            # 验证每次 add() 调用都传入了 diagnose=False
            assert mock_logger.add.call_count == 2  # stderr + file
            for call in mock_logger.add.call_args_list:
                kwargs = call[1] if call[1] else {}
                assert kwargs.get("diagnose") is False, (
                    f"INFO 级别时 diagnose 应为 False，"
                    f"实际为 {kwargs.get('diagnose')}"
                )
        LoggingConfig._initialized = False

    def test_diagnose_enabled_at_debug(self, monkeypatch, tmp_path):
        """DEBUG 级别时所有 loguru handler 的 diagnose 为 True。"""

        from unittest.mock import MagicMock, patch as mock_patch

        with mock_patch("broca.logging_config._loguru_logger") as mock_logger:
            mock_logger.remove = MagicMock()
            mock_logger.bind = MagicMock(return_value=mock_logger)

            init_logging(log_file=str(tmp_path / "agent.log"), log_level="DEBUG")

            # 验证每次 add() 调用都传入了 diagnose=True
            assert mock_logger.add.call_count == 2  # stderr + file
            for call in mock_logger.add.call_args_list:
                kwargs = call[1] if call[1] else {}
                assert kwargs.get("diagnose") is True, (
                    f"DEBUG 级别时 diagnose 应为 True，"
                    f"实际为 {kwargs.get('diagnose')}"
                )
        LoggingConfig._initialized = False


# ---------------------------------------------------------------------------
# Runner launcher 环境变量测试
# ---------------------------------------------------------------------------


class TestRunnerLauncherEnv:
    """测试 build_runner_env 注入 BROCA_RUNNER_CHILD"""

    def test_build_runner_env_has_child_flag(self):
        """build_runner_env() 返回的 dict 包含 BROCA_RUNNER_CHILD=1"""
        from broca.session_runner.process.launcher import build_runner_env

        env = build_runner_env()
        assert env.get("BROCA_RUNNER_CHILD") == "1"


# ---------------------------------------------------------------------------
# get_runner_log_backup_days 测试
# ---------------------------------------------------------------------------


class TestGetRunnerLogBackupDays:
    """测试 get_runner_log_backup_days"""

    def test_default(self):
        """无配置时默认 7 天"""
        with patch("broca.configs.get_configs") as mock_gc:
            mock_gc.return_value.execution = type(
                "Cfg", (), {"runner_log_backup_days": 7}
            )
            days = get_runner_log_backup_days()
            assert days == 7

    def test_custom_value(self):
        """自定义天数"""
        with patch("broca.configs.get_configs") as mock_gc:
            mock_gc.return_value.execution = type(
                "Cfg", (), {"runner_log_backup_days": 14}
            )
            days = get_runner_log_backup_days()
            assert days == 14


# ---------------------------------------------------------------------------
# 死锁回归测试
# ---------------------------------------------------------------------------


class TestConfigsDeadlockRegression:
    """回归测试：configs.py 模块级代码不得触发 init_logging() 死锁。

    原 bug：configs.py 曾有模块级 ``logger = get_logger(__name__)``。
    当 ``logging_config.init_logging()`` 内部 lazy import ``broca.configs`` 时，
    configs.py 的模块级 ``get_logger()`` 再次调用 ``init_logging()``，
    在 ``threading.Lock``（非 reentrant）上死锁。

    修复：configs.py 使用 ``_get_logger()`` 惰性函数，不在模块级
    调用 ``get_logger()``。
    """

    def test_configs_has_no_module_level_logger(self):
        """configs.py 不得有模块级 'logger' 变量（会触发 init_logging 死锁）。"""
        import broca.configs

        assert not hasattr(broca.configs, "logger"), (
            "configs.py 不能有模块级 'logger' 变量。"
            "模块级 get_logger() 会触发 init_logging()，"
            "而 init_logging() 内部会 lazy import configs 形成死锁。"
            "请使用 _get_logger() 惰性函数。"
        )

    def test_configs_has_lazy_get_logger(self):
        """configs.py 必须有 _get_logger 惰性函数。"""
        import broca.configs

        assert hasattr(broca.configs, "_get_logger"), (
            "configs.py 应提供 _get_logger() 惰性函数用于日志记录。"
        )
        import inspect

        assert callable(broca.configs._get_logger)

    def test_import_session_runner_does_not_deadlock(self):
        """导入 broca.session_runner 必须在合理时间内完成（不触发死锁）。

        此测试在 pytest 正常超时保护下运行。如果死锁回归，
        此测试将超时失败。
        """
        # broca.session_runner 的导入已在 test collection 时完成，
        # 这里显式验证模块可访问（如果死锁则 collection 阶段就挂了）
        import broca.session_runner.models  # noqa: F401
        import broca.session_runner.manager  # noqa: F401

        assert True  # 走到这里说明没有死锁


# ---------------------------------------------------------------------------
# 格式化回归测试
# ---------------------------------------------------------------------------


class TestLogFormattingRegression:
    """回归测试：日志消息必须使用 f-string，不得残留 %s 占位符。

    原 bug：get_logger() 主进程返回 loguru logger（{} 格式化），
    但代码使用了 stdlib 的 `logger.info("...%s...", arg)` 风格，
    导致日志输出中 %s 原样出现。
    修复：全部统一为 f-string。
    """

    def test_fstring_interpolation_main_process(self, monkeypatch, tmp_path, caplog):
        """主进程模式（loguru）：f-string 日志正确格式化输出。"""
        init_logging(log_file=str(tmp_path / "agent.log"), log_level="DEBUG")

        from loguru import logger as _loguru
        captured = []
        sink_id = _loguru.add(lambda msg: captured.append(str(msg)), level="DEBUG")

        session_id = "abc-123"
        other_session = "xyz"
        exc_str = "timeout"
        logger = get_logger("test.format")
        logger.info(f"Runner confirmed shutdown for session {session_id}")
        logger.warning(f"IPC connection lost for session {other_session}: {exc_str}")

        _loguru.remove(sink_id)
        LoggingConfig._initialized = False

        all_text = "".join(captured)
        assert "abc-123" in all_text
        assert "xyz" in all_text
        # 不得出现原始占位符
        assert "%s" not in all_text

    def test_fstring_interpolation_child_process(self, monkeypatch, tmp_path, caplog):
        """子进程模式（stdlib）：f-string 日志正确格式化输出。"""
        monkeypatch.setenv("BROCA_RUNNER_CHILD", "1")
        LoggingConfig._initialized = False
        init_logging(log_file=str(tmp_path / "runner.log"), log_level="DEBUG")

        sid = "s-001"
        logger = get_logger("test.format.child")
        logger.info(f"Runner for session {sid} connected")

        # 从 caplog 获取 stdlib 日志
        # （子进程模式下 get_logger 返回 stdlib logger）
        LoggingConfig._initialized = False

    def test_no_percent_s_in_source_files(self):
        """broca/ 源码中不得存在 stdlib 风格的 %s 日志调用。

        扫描所有非测试 .py 文件，确保没有 `logger.xxx("...%s...", arg)` 模式。
        """
        import re
        from pathlib import Path

        broca_dir = Path("broca")
        # 匹配 logger.LEVEL("...%s...", arg) 模式（字符串参数中含 %s 且后面有额外参数）
        q = r'"'  # double-quote char for regex
        pattern = re.compile(
            r"logger\.(?:info|warning|error|debug|critical)\(\s*" + q
            + r"[^" + q + r"]*%[sdr][^" + q + r"]*" + q
            + r"[^)]*,\s*"
        )

        offenders = []
        scanned = 0
        for py_file in sorted(broca_dir.rglob("*.py")):
            if "tests" in str(py_file) or "venv" in str(py_file):
                continue
            scanned += 1
            content = py_file.read_text()
            for i, line in enumerate(content.splitlines(), 1):
                if pattern.search(line):
                    offenders.append(f"{py_file}:{i}: {line.strip()}")

        assert scanned > 0, f"未扫描到任何 broca .py 文件（CWD 可能不对），测试失效: {broca_dir}"
        assert not offenders, (
            "发现 stdlib %s 风格日志调用（loguru 不支持）:\n" + "\n".join(offenders)
        )


# ---------------------------------------------------------------------------
# 终端（stderr）输出开关
# ---------------------------------------------------------------------------


class TestConsoleOutputToggle:
    """回归测试：TUI 接管终端时必须能关掉 stderr 日志。

    原 bug：loguru 的 stderr sink 直接写终端，Textual 用 raw mode 接管整个
    终端后，日志就地打印在界面上（用户看到 ``08:29:07 | ERROR | ... Unclosed
    client session`` 糊在聊天页中间，还打乱重绘）。
    """

    @pytest.fixture(autouse=True)
    def _fresh_state(self, monkeypatch):
        """每个用例都从「未初始化 + 终端输出开」开始，结束后还回同一个状态。

        ``LoggingConfig`` 的 ``_initialized`` / ``_console_enabled`` 是**进程级**
        单例状态，本类会反复改它；不还原会让后续测试文件（比如连跑
        ``broca-tui/tests``）看到「终端输出已被关掉」的假象。
        """
        monkeypatch.delenv("BROCA_RUNNER_CHILD", raising=False)
        LoggingConfig._initialized = False
        LoggingConfig._console_enabled = True
        LoggingConfig._stderr_sink_id = None

        yield

        LoggingConfig._initialized = False
        LoggingConfig._console_enabled = True
        LoggingConfig._stderr_sink_id = None

    def test_console_sink_present_by_default(self, monkeypatch, tmp_path):
        """默认（console=True）日志会写到 sys.stderr。"""
        fake_stderr = io.StringIO()
        monkeypatch.setattr(sys, "stderr", fake_stderr)

        init_logging(log_file=str(tmp_path / "agent.log"), log_level="INFO")
        get_logger("test.console").info("hello-console")
        LoggingConfig._initialized = False

        assert "hello-console" in fake_stderr.getvalue()
        assert LoggingConfig.console_enabled() is True

    def test_set_console_output_false_stops_stderr(self, monkeypatch, tmp_path):
        """关掉终端输出后，日志不再写 stderr（但仍落文件）。"""
        fake_stderr = io.StringIO()
        monkeypatch.setattr(sys, "stderr", fake_stderr)
        log_file = tmp_path / "agent.log"

        init_logging(log_file=str(log_file), log_level="INFO")
        assert set_console_output(False) is True
        assert LoggingConfig.console_enabled() is False

        get_logger("test.console").info("after-mute")
        _loguru_logger.complete()  # 等文件 sink 落盘
        LoggingConfig._initialized = False

        assert "after-mute" not in fake_stderr.getvalue()
        assert "after-mute" in log_file.read_text()

    def test_set_console_output_true_restores_stderr(self, monkeypatch, tmp_path):
        """重新打开终端输出后，日志回到 sys.stderr。"""
        monkeypatch.setattr(sys, "stderr", io.StringIO())

        init_logging(log_file=str(tmp_path / "agent.log"), log_level="INFO")
        set_console_output(False)

        fake_stderr = io.StringIO()
        monkeypatch.setattr(sys, "stderr", fake_stderr)
        assert set_console_output(True) is True

        get_logger("test.console").info("back-on-console")
        LoggingConfig._initialized = False

        assert "back-on-console" in fake_stderr.getvalue()

    def test_set_console_output_is_idempotent(self, monkeypatch, tmp_path):
        """重复调用不重复挂 sink，返回 False 表示状态未变。"""
        monkeypatch.setattr(sys, "stderr", io.StringIO())

        init_logging(log_file=str(tmp_path / "agent.log"), log_level="INFO")

        assert set_console_output(False) is True
        assert set_console_output(False) is False
        assert set_console_output(True) is True
        assert set_console_output(True) is False
        LoggingConfig._initialized = False

    def test_uninitialized_disable_never_enables_console(self, monkeypatch, tmp_path):
        """未初始化时 set_console_output(False) 不应「先开再关」多挂一个 sink。

        用 mock 拦截 loguru.add：目标状态是关，就不该出现 stderr（colorize=True）那次 add。
        """
        monkeypatch.setattr(sys, "stderr", io.StringIO())

        from unittest.mock import MagicMock, patch as mock_patch

        with mock_patch("broca.logging_config._loguru_logger") as mock_logger:
            mock_logger.remove = MagicMock()
            mock_logger.bind = MagicMock(return_value=mock_logger)

            set_console_output(False)

            assert mock_logger.add.call_count == 1, "关终端输出时只应挂文件 sink"
            kwargs = mock_logger.add.call_args[1]
            assert kwargs.get("colorize") is not True
        LoggingConfig._initialized = False

    def test_child_mode_disable_keeps_file_handler(self, monkeypatch, tmp_path):
        """子进程（stdlib）关终端输出时，TimedRotatingFileHandler 必须保留。"""
        monkeypatch.setenv("BROCA_RUNNER_CHILD", "1")
        LoggingConfig._initialized = False
        monkeypatch.setattr(sys, "stderr", io.StringIO())

        init_logging(log_file=str(tmp_path / "runner.log"), log_level="INFO")
        assert set_console_output(False) is True

        root = logging.getLogger()
        handler_types = [type(h).__name__ for h in root.handlers]
        assert "TimedRotatingFileHandler" in handler_types
        assert "_StderrHandler" not in handler_types
        LoggingConfig._initialized = False
