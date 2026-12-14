"""TUI 运行期的终端输出隔离 —— 保证日志**不糊在界面上**。

## 为什么需要

Textual（以及任何全屏 TUI）用 raw mode + 备用屏幕**接管整个终端**：光标位置、
清屏、重绘都由 UI 独占。此时任何直接写到 stderr 的字节都会被终端就地打印，
表现为「日志出现在页面中间」并打乱后续重绘 —— 这正是用户看到的
``08:29:07 | ERROR | ... Unclosed client session`` 糊在聊天页上的现象。

stderr 的写入方不止一处，因此这里做两件事：

1. ``broca.logging_config.set_console_output(False)``：摘掉 loguru 的 stderr sink
   （项目里绝大多数日志走这条路，含 stdlib ``logging`` → loguru 的桥接，
   例如 asyncio 的 "Unclosed client session"）；
2. 把 ``sys.stderr`` 换成文件句柄：兜住**绕过 loguru** 的写入
   （``logging.lastResort``、``warnings.showwarning``、``traceback.print_exc``、
   第三方库直接 ``os.write(2, ...)`` 之外的 python 级写入），重定向到
   ``<log_dir>/tui-stderr.log``，既保护界面又保留现场。

退出时（含异常退出）两件事都还原，命令行后续输出照旧。

## 用法

只在 ``BrocaTUIApp.run()`` 里用（``run_test()`` 走不到那里，headless 测试不受影响）::

    with terminal_output_guard():
        return super().run(*args, **kwargs)
"""

from __future__ import annotations

import contextlib
import os
import sys
from pathlib import Path
from typing import IO, Iterator, Optional

from broca.logging_config import (
    console_output_enabled,
    get_log_dir,
    set_console_output,
)

__all__ = ["stderr_log_path", "terminal_output_guard"]


def stderr_log_path() -> Path:
    """TUI 运行期 sys.stderr 的重定向目标（与 loguru 的 agent.log 同目录）。"""
    return Path(get_log_dir()).expanduser() / "tui-stderr.log"


def _open_sink(path: Path) -> Optional[IO[str]]:
    """打开重定向目标；打不开就退到 /dev/null，绝不让日志问题挡住 TUI 启动。"""
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        return open(path, "a", encoding="utf-8", errors="replace")
    except OSError:
        pass
    try:
        return open(os.devnull, "w", encoding="utf-8")
    except OSError:  # pragma: no cover - 极端环境连 devnull 都打不开
        return None


@contextlib.contextmanager
def terminal_output_guard() -> Iterator[None]:
    """运行期把 stderr 从终端挪走：日志只落文件，界面独占终端。"""
    console_was_enabled = console_output_enabled()

    # 1. 摘掉 loguru 的 stderr sink（这是主要污染源）
    set_console_output(False)

    # 2. 兜底：把 sys.stderr 本身指向文件
    original_stderr = sys.stderr
    sink = _open_sink(stderr_log_path())
    if sink is not None:
        sys.stderr = sink

    try:
        yield
    finally:
        # 先还原 stderr，再关 sink：避免关闭过程中的写入落到已关闭的流
        sys.stderr = original_stderr
        if sink is not None:
            try:
                sink.close()
            except Exception:
                pass
        if console_was_enabled:
            set_console_output(True)
