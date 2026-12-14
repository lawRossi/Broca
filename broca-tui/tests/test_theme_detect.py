"""``broca_tui.theme.detect`` 的纯函数测试（G7 / F13 / F4）。

全部用例都不碰真实终端：探测函数一律注入假实现，真实 ``probe_background_color()``
只用来断言「在非 TTY 环境里安静降级、不抛异常、不阻塞」。
"""

from __future__ import annotations

import time

import pytest

from broca_tui.theme.detect import (
    CSI996_QUERY,
    CSI_SCHEME_SUBSCRIBE,
    DARK,
    DEFAULT_TIMEOUT_MS,
    LIGHT,
    OSC11_QUERY,
    ProbeReply,
    ThemeReport,
    detect_theme,
    find_theme_reports,
    luminance,
    mode_from_colorfgbg,
    mode_from_reports,
    mode_from_rgb,
    normalize_theme_mode,
    parse_osc_color_payload,
    probe_background_color,
    query_bytes,
)

#: 真实终端会发的两种结尾（iTerm2/kitty 用 ST，部分终端用 BEL）。
OSC11_DARK_ST = b"\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\"
OSC11_LIGHT_BEL = b"\x1b]11;rgb:ffff/ffff/ffff\x07"
OSC10_FG_ST = b"\x1b]10;rgb:cccc/cccc/cccc\x1b\\"


def _reply(raw: bytes) -> ProbeReply:
    """构造「终端回话了」的探测结果（只给原始字节，让 detect 自己解析）。"""
    return ProbeReply(ok=True, raw=raw, reason="ok")


def _timeout() -> ProbeReply:
    return ProbeReply(ok=False, reason="no_reply_timeout", elapsed_ms=100.0)


# ===========================================================================
# 必需用例（AC 点名的五条）
# ===========================================================================


def test_osc11_light_reply_parses_to_light() -> None:
    """浅色背景的 OSC 11 回复 → light，且依据是终端探测而非兜底。"""
    probe = detect_theme(env={}, probe=lambda: _reply(OSC11_LIGHT_BEL))

    assert probe.mode == LIGHT
    assert probe.source == "probe:bg-color"
    assert probe.rgb == (255, 255, 255)
    assert probe.degraded is False
    # 原始字节被完整保留，spike / 日志可以直接取证。
    assert probe.raw == OSC11_LIGHT_BEL


def test_osc11_dark_reply_parses_to_dark() -> None:
    """深色背景的 OSC 11 回复（ST 结尾）→ dark。"""
    probe = detect_theme(env={}, probe=lambda: _reply(OSC11_DARK_ST))

    assert probe.mode == DARK
    assert probe.source == "probe:bg-color"
    assert probe.rgb == (30, 30, 30)
    assert probe.degraded is False


def test_colorfgbg_fallback() -> None:
    """探测失败时用 ``COLORFGBG`` 兜底：7/9..15 是浅色背景。"""
    dark = detect_theme(env={"COLORFGBG": "15;0"}, probe=_timeout)
    light = detect_theme(env={"COLORFGBG": "0;15"}, probe=_timeout)
    bright = detect_theme(env={"COLORFGBG": "0;9"}, probe=_timeout)
    white = detect_theme(env={"COLORFGBG": "0;7"}, probe=_timeout)
    garbage = detect_theme(env={"COLORFGBG": "nonsense"}, probe=_timeout)

    assert (dark.mode, dark.source) == (DARK, "env:COLORFGBG")
    assert (light.mode, light.source) == (LIGHT, "env:COLORFGBG")
    assert bright.mode == LIGHT
    assert white.mode == LIGHT
    # 无法解析的 COLORFGBG 不能猜，直接落到默认值。
    assert (garbage.mode, garbage.source) == (DARK, "fallback")
    assert garbage.degraded is True


def test_explicit_env_overrides_probe() -> None:
    """``BROCA_TUI_THEME`` 优先级最高：显式指定后不再看探测结果。"""
    light = detect_theme(
        env={"BROCA_TUI_THEME": "light"}, probe=lambda: _reply(OSC11_DARK_ST)
    )
    dark = detect_theme(
        env={"BROCA_TUI_THEME": " DARK "}, probe=lambda: _reply(OSC11_LIGHT_BEL)
    )

    assert (light.mode, light.source) == (LIGHT, "env:BROCA_TUI_THEME")
    assert light.degraded is False
    assert (dark.mode, dark.source) == (DARK, "env:BROCA_TUI_THEME")
    # 非法值不被采纳，回到正常探测路径。
    bogus = detect_theme(env={"BROCA_TUI_THEME": "purple"}, probe=_timeout)
    assert (bogus.mode, bogus.source) == (DARK, "fallback")


def test_timeout_and_missing_termios_fall_back_to_dark(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """超时 / 无 termios / 非 TTY → 回落 dark，且说明为什么降级、耗时可控。"""
    timed_out = detect_theme(env={}, probe=_timeout, timeout_ms=100)
    assert timed_out.mode == DARK
    assert timed_out.source == "fallback"
    assert timed_out.degraded is True
    assert "no_reply_timeout" in timed_out.reason

    # 无 termios（Windows / 精简解释器）这条路径：探测函数直接说不可用。
    monkeypatch.setattr(
        "broca_tui.theme.detect._posix_modules", lambda: None, raising=True
    )
    no_termios = probe_background_color(timeout_ms=10)
    assert no_termios.ok is False
    assert no_termios.reason in {"no_termios", "not_posix"}
    verdict = detect_theme(env={}, timeout_ms=10)
    assert verdict.mode == DARK
    assert verdict.degraded is True
    assert "termios" in verdict.reason or "posix" in verdict.reason


# ===========================================================================
# 不阻塞 / 不抛异常（G7 / F4 / F13）
# ===========================================================================


def test_probe_in_non_tty_environment_is_fast_and_silent() -> None:
    """测试进程没有 TTY：必须立刻返回而不是等超时，也不许抛异常。"""
    started = time.monotonic()
    reply = probe_background_color(timeout_ms=DEFAULT_TIMEOUT_MS)
    elapsed_ms = (time.monotonic() - started) * 1000

    assert reply.ok is False
    assert reply.reason in {"not_a_tty", "no_stdin_fd", "no_termios", "not_posix"}
    # 不因为「等不到回复」而把超时睡满。
    assert elapsed_ms < DEFAULT_TIMEOUT_MS


def test_probe_exception_is_contained() -> None:
    """注入的探测实现抛异常时，detect_theme 仍返回可用结论。"""

    def boom() -> ProbeReply:
        raise RuntimeError("terminal on fire")

    verdict = detect_theme(env={}, probe=boom)
    assert verdict.mode == DARK
    assert verdict.degraded is True
    assert "probe_raised" in verdict.reason


def test_fallback_uses_previous_theme() -> None:
    """调用方可以把「上次主题」作为回落值（G7 / F4：回落上次主题或 dark）。"""
    verdict = detect_theme(env={}, probe=_timeout, fallback=LIGHT)
    assert (verdict.mode, verdict.source) == (LIGHT, "fallback")


# ===========================================================================
# 解析细节
# ===========================================================================


@pytest.mark.parametrize(
    ("payload", "expected"),
    [
        ("rgb:1e1e/1e1e/1e1e", (30, 30, 30)),
        ("rgb:ffff/ffff/ffff", (255, 255, 255)),
        ("rgb:1e/1e/1e", (30, 30, 30)),
        ("rgb:f/f/f", (255, 255, 255)),
        ("rgb:0/0/0", (0, 0, 0)),
        ("#fdf6e3", (253, 246, 227)),
        ("#fff", (255, 255, 255)),
    ],
)
def test_parse_osc_color_payload(payload: str, expected: tuple[int, int, int]) -> None:
    assert parse_osc_color_payload(payload) == expected


@pytest.mark.parametrize(
    "payload",
    ["", "rgb:", "rgb:1e1e/1e1e", "rgb:zzzz/1e1e/1e1e", "not-a-color", "#12345"],
)
def test_parse_osc_color_payload_rejects_garbage(payload: str) -> None:
    assert parse_osc_color_payload(payload) is None


def test_luminance_and_mode_from_rgb() -> None:
    assert luminance((0, 0, 0)) == pytest.approx(0.0)
    assert luminance((255, 255, 255)) == pytest.approx(1.0)
    assert luminance((30, 30, 30)) < luminance((128, 128, 128)) < luminance((240, 240, 240))
    # VS Code 深色 / Solarized 浅色（真实主题底色的两端）。
    assert mode_from_rgb((30, 30, 30)) == DARK
    assert mode_from_rgb((253, 246, 227)) == LIGHT


def test_mode_from_colorfgbg_variants() -> None:
    assert mode_from_colorfgbg("15;0") == DARK
    assert mode_from_colorfgbg("0;15") == LIGHT
    assert mode_from_colorfgbg("0;8") == DARK
    assert mode_from_colorfgbg("") is None
    assert mode_from_colorfgbg(None) is None
    assert mode_from_colorfgbg("15") is None
    assert mode_from_colorfgbg("0;99") is None


def test_normalize_theme_mode() -> None:
    assert normalize_theme_mode("Light") == LIGHT
    assert normalize_theme_mode(" dark\n") == DARK
    assert normalize_theme_mode("auto") is None
    assert normalize_theme_mode(None) is None
    assert normalize_theme_mode(1) is None


def test_find_theme_reports_strips_and_keeps_leftover() -> None:
    data = OSC11_DARK_ST + b"ab" + b"\x1b[?996;2n" + OSC10_FG_ST
    remaining, reports = find_theme_reports(data)

    assert remaining == b"ab"
    assert [report.kind for report in reports] == [
        "bg-color",
        "color-preference",
        "fg-color",
    ]
    assert [report.mode for report in reports] == [DARK, LIGHT, LIGHT]


def test_mode_from_reports_prefers_declared_scheme() -> None:
    """终端自己声明的方案（CSI 996/997）优先于按亮度推算。"""
    bg_only = [ThemeReport(kind="bg-color", rgb=(30, 30, 30))]
    with_scheme = [
        ThemeReport(kind="bg-color", rgb=(30, 30, 30)),
        ThemeReport(kind="color-scheme", scheme=LIGHT, payload="2"),
    ]

    assert mode_from_reports(bg_only) == (DARK, "probe:bg-color")
    assert mode_from_reports(with_scheme) == (LIGHT, "probe:color-scheme")
    assert mode_from_reports([]) == (None, "")


def test_query_bytes_contains_osc11_and_csi996() -> None:
    """探测实际写出的查询串：``OSC 11 ; ? ST``（+ 可选的 ``CSI ? 996 n``）。"""
    query = query_bytes()
    assert OSC11_QUERY in query
    assert CSI996_QUERY in query
    assert query.startswith(b"\x1b]11;?")
    # 订阅通知的序列留给运行期（follow），启动探测不订阅。
    assert CSI_SCHEME_SUBSCRIBE not in query


def test_probe_leftover_keeps_user_keystrokes() -> None:
    """探测窗口内用户敲的键不能被静默丢弃（G7 / F11）：报告之外的字节留在 leftover。"""
    reply = ProbeReply(ok=True, raw=b"k" + OSC11_DARK_ST, reason="ok")
    leftover, reports = find_theme_reports(reply.raw)

    assert leftover == b"k"
    assert len(reports) == 1
    assert detect_theme(env={}, probe=lambda: reply).mode == DARK
