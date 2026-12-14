"""终端明暗探测：主动查询 + 硬超时 → ``light`` / ``dark``。

对应计划「总体方案 · 主题跟随终端为什么能成立」的第一档（启动时探测）。
协议常量与纯解析在 :mod:`broca_tui.theme.protocol`；本模块只负责
「写查询 → 读回复」，因此所有失败路径都必须安静降级（G7 / F4 / F13）。

设计约束（每条都对应一条失效模式）：

* **不依赖 Textual 运行时**：探测必须在 Textual 接管 stdin **之前**跑完（G7 / F11）。
* **绝不阻塞**：所有终端 I/O 都有硬超时（默认 100ms 量级，可配）。
* **绝不抛异常**：非 POSIX / 无 ``termios`` / 非 TTY / 取不到 fileno / termios 报错
  / 超时 → 一律返回带「为什么降级」的结果对象，调用方照常启动。
* **绝不吞键**：探测窗口内读到的非报告字节放在 :attr:`ProbeReply.leftover` 里交回。
"""

from __future__ import annotations

import os
import sys
import time
from typing import Callable, Mapping

from broca_tui.theme.protocol import (
    CSI996_QUERY,
    CSI_SCHEME_SUBSCRIBE,
    CSI_SCHEME_UNSUBSCRIBE,
    DARK,
    DEFAULT_MODE,
    DEFAULT_QUERY,
    DEFAULT_TIMEOUT_MS,
    LIGHT,
    LUMINANCE_THRESHOLD,
    OSC11_QUERY,
    THEME_MODES,
    ProbeReply,
    ThemeProbe,
    ThemeReport,
    find_theme_reports,
    luminance,
    mode_from_colorfgbg,
    mode_from_reports,
    mode_from_rgb,
    normalize_theme_mode,
    parse_osc_color_payload,
    query_bytes,
)

__all__ = [
    "CSI996_QUERY",
    "CSI_SCHEME_SUBSCRIBE",
    "CSI_SCHEME_UNSUBSCRIBE",
    "DARK",
    "DEFAULT_MODE",
    "DEFAULT_QUERY",
    "DEFAULT_TIMEOUT_MS",
    "LIGHT",
    "LUMINANCE_THRESHOLD",
    "OSC11_QUERY",
    "ProbeReply",
    "THEME_MODES",
    "ThemeProbe",
    "ThemeReport",
    "detect_theme",
    "find_theme_reports",
    "luminance",
    "mode_from_colorfgbg",
    "mode_from_reports",
    "mode_from_rgb",
    "normalize_theme_mode",
    "parse_osc_color_payload",
    "probe_background_color",
    "query_bytes",
]


# ---------------------------------------------------------------------------
# 终端探测（唯一的 I/O 入口，硬超时 + 绝不抛异常）
# ---------------------------------------------------------------------------


def _posix_modules() -> tuple[object, object, object] | None:
    """返回 ``(select, termios, tty)``；非 POSIX / 无 ``termios`` 返回 ``None``。

    单独抽成函数是为了让「Windows 无 ``termios``」这条路径可以被 monkeypatch 单测
    （G7 / F13：启动直接崩是最不能接受的失败方式）。
    """
    if os.name != "posix":
        return None
    try:
        import select
        import termios
        import tty
    except ImportError:  # pragma: no cover - 仅在缺 termios 的解释器上发生
        return None
    return select, termios, tty


def _write_query(fd: int, data: bytes) -> None:
    written = 0
    while written < len(data):
        written += os.write(fd, data[written:])


def _fileno(stream: object) -> int | None:
    try:
        return int(stream.fileno())  # type: ignore[attr-defined]
    except Exception:
        return None


def probe_background_color(
    timeout_ms: float = DEFAULT_TIMEOUT_MS,
    *,
    query: bytes = DEFAULT_QUERY,
    stdin_fd: int | None = None,
    stdout_fd: int | None = None,
    read_size: int = 256,
) -> ProbeReply:
    """向终端发一次查询，最多等 ``timeout_ms`` 毫秒读回复。

    任何失败都返回 ``ok=False`` + ``reason``，**不抛异常、不重试、不 sleep 等下一次**。
    """
    started = time.monotonic()

    def elapsed() -> float:
        return round((time.monotonic() - started) * 1000.0, 2)

    modules = _posix_modules()
    if modules is None:
        return ProbeReply(
            ok=False,
            reason="no_termios" if os.name == "posix" else "not_posix",
            elapsed_ms=elapsed(),
        )
    select, termios, tty = modules

    fd_in = _fileno(sys.stdin) if stdin_fd is None else stdin_fd
    if fd_in is None:
        return ProbeReply(ok=False, reason="no_stdin_fd", elapsed_ms=elapsed())
    fd_out = _fileno(sys.stdout) if stdout_fd is None else stdout_fd

    try:
        if not os.isatty(fd_in):
            return ProbeReply(ok=False, reason="not_a_tty", elapsed_ms=elapsed())
        if fd_out is None or not os.isatty(fd_out):
            return ProbeReply(ok=False, reason="no_tty_stdout", elapsed_ms=elapsed())
    except OSError as exc:
        return ProbeReply(ok=False, reason=f"isatty_error: {exc}", elapsed_ms=elapsed())

    saved: list[object] | None = None
    buffer = bytearray()
    try:
        saved = termios.tcgetattr(fd_in)
        tty.setraw(fd_in)
        _write_query(fd_out, query)
        deadline = started + max(timeout_ms, 0.0) / 1000.0
        while True:
            remain = deadline - time.monotonic()
            if remain <= 0:
                break
            ready, _, _ = select.select([fd_in], [], [], remain)
            if not ready:
                break
            chunk = os.read(fd_in, read_size)
            if not chunk:
                break
            buffer += chunk
            _, reports = find_theme_reports(bytes(buffer))
            if reports:
                break
    except Exception as exc:  # termios.error / OSError / KeyboardInterrupt 的兜底
        reason = f"probe_error: {type(exc).__name__}: {exc}"
        return ProbeReply(
            ok=False,
            raw=bytes(buffer),
            reason=reason,
            elapsed_ms=elapsed(),
        )
    finally:
        if saved is not None:
            try:
                termios.tcsetattr(fd_in, termios.TCSADRAIN, saved)
            except Exception:  # pragma: no cover - 恢复失败也不能让启动崩
                pass

    raw = bytes(buffer)
    leftover, reports = find_theme_reports(raw)
    if not reports:
        return ProbeReply(
            ok=False,
            raw=raw,
            leftover=raw,
            reason="no_reply_timeout" if raw == b"" else "unparsed_reply",
            elapsed_ms=elapsed(),
        )
    return ProbeReply(
        ok=True,
        raw=raw,
        reports=tuple(reports),
        leftover=leftover,
        reason="ok",
        elapsed_ms=elapsed(),
    )


# ---------------------------------------------------------------------------
# 组合：环境变量兜底 + 探测 + 默认值
# ---------------------------------------------------------------------------

ProbeFn = Callable[[], ProbeReply]


def detect_theme(
    env: Mapping[str, str] | None = None,
    *,
    timeout_ms: float = DEFAULT_TIMEOUT_MS,
    probe: ProbeFn | None = None,
    fallback: str = DEFAULT_MODE,
) -> ThemeProbe:
    """判定当前终端的明暗。**永不抛异常、永不阻塞超过 ``timeout_ms``。**

    优先级：``BROCA_TUI_THEME``（显式指定）> 终端探测（``OSC 11`` / ``CSI 996``）>
    ``COLORFGBG`` > ``fallback``（默认 ``dark``）。

    Args:
        env: 环境变量映射，默认取 ``os.environ``（单测可注入）。
        timeout_ms: 探测硬超时。
        probe: 注入的探测函数（默认 :func:`probe_background_color`；单测传假实现，
            从而完全不碰真实终端）。
        fallback: 全部失败时的回落值（调用方可传上次主题）。
    """
    environ: Mapping[str, str] = os.environ if env is None else env
    started = time.monotonic()

    explicit = normalize_theme_mode(environ.get("BROCA_TUI_THEME"))
    if explicit is not None:
        return ThemeProbe(
            mode=explicit,
            source="env:BROCA_TUI_THEME",
            reason="explicit BROCA_TUI_THEME",
        )

    reply: ProbeReply | None
    try:
        reply = probe() if probe is not None else probe_background_color(timeout_ms)
    except Exception as exc:  # 注入的探测实现也不许把启动搞崩
        reply = ProbeReply(ok=False, reason=f"probe_raised: {type(exc).__name__}")

    elapsed_ms = round((time.monotonic() - started) * 1000.0, 2)
    reports: tuple[ThemeReport, ...] = tuple(reply.reports) if reply is not None else ()
    if not reports and reply is not None and reply.raw:
        # 调用方只交回原始字节（不自己解析）时在这里补一次解析。
        _leftover, parsed = find_theme_reports(reply.raw)
        reports = tuple(parsed)
    if reports:
        mode, source = mode_from_reports(reports)
        if mode is not None:
            rgb = next(
                (report.rgb for report in reports if report.rgb is not None), None
            )
            return ThemeProbe(
                mode=mode,
                source=source,
                reason="terminal replied",
                raw=reply.raw,
                rgb=rgb,
                elapsed_ms=reply.elapsed_ms or elapsed_ms,
            )

    probe_reason = (reply.reason if reply is not None else "") or "no_reply"

    colorfgbg = normalize_theme_mode(mode_from_colorfgbg(environ.get("COLORFGBG")))
    if colorfgbg is not None:
        return ThemeProbe(
            mode=colorfgbg,
            source="env:COLORFGBG",
            reason=f"probe failed ({probe_reason}); COLORFGBG={environ.get('COLORFGBG')}",
            raw=(reply.raw if reply is not None else b""),
            elapsed_ms=elapsed_ms,
            degraded=True,
        )

    mode = normalize_theme_mode(fallback) or DEFAULT_MODE
    return ThemeProbe(
        mode=mode,
        source="fallback",
        reason=f"probe failed ({probe_reason}); no COLORFGBG; fallback={mode}",
        raw=(reply.raw if reply is not None else b""),
        elapsed_ms=elapsed_ms,
        degraded=True,
    )
