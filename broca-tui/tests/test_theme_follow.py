"""``broca_tui.theme.follow`` 的剥离层测试（G7 / F5 / F11 / F12）。

全部用例只喂纯字节，不打开真实终端、不 sleep：
* 过滤器层：直接断言「剩余字节 / 命中的报告」；
* 包装层：用真实 ``textual._xterm_parser.XTermParser`` 数 Key 事件，用假 parser 类
  验证「包装失败降级」这条路径（G7 / F12）。
"""

from __future__ import annotations

from typing import Any, Iterable

import pytest
from textual._xterm_parser import XTermParser
from textual.events import Key

from broca_tui.theme.detect import DARK, LIGHT
from broca_tui.theme.follow import (
    FeedWrapperError,
    ThemeReportFilter,
    install_feed_wrapper,
    is_feed_wrapper_installed,
    last_install_error,
    mode_from_report,
    uninstall_feed_wrapper,
)

#: 实测：这条 ST 结尾的回复会被 Textual 解析成 23 个 Key 事件（计划「相关材料」）。
OSC11_DARK_ST = b"\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\"
OSC11_LIGHT_BEL = b"\x1b]11;rgb:ffff/ffff/ffff\x07"
OSC10_FG_ST = b"\x1b]10;rgb:cccc/cccc/cccc\x1b\\"
CSI997_DARK = b"\x1b[?997;1n"
CSI997_LIGHT = b"\x1b[?997;2n"
CSI996_LIGHT = b"\x1b[?996;2n"


def _visible_keys(text: str) -> list[str]:
    """把一段字节（解码后）喂给真实 XTermParser，返回可见按键的 ``key``。"""
    parser = XTermParser()
    return [event.key for event in parser.feed(text) if isinstance(event, Key)]


# ===========================================================================
# 必需用例（AC 点名的四条）
# ===========================================================================


def test_st_report_bytes_never_reach_input() -> None:
    """ST 结尾的 OSC 11 回复：剥离前 23 个可见按键，剥离后 0 个。"""
    # 先固化基线：不剥离时确实会漏进输入框（这条是 AC 里引用的实测数字）。
    assert len(_visible_keys(OSC11_DARK_ST.decode("ascii"))) == 23

    report_filter = ThemeReportFilter()
    remaining, reports = report_filter.feed(OSC11_DARK_ST + b"\x1b[?997;1n")

    assert remaining == b""
    assert [report.kind for report in reports] == ["bg-color", "color-scheme"]
    assert _visible_keys(remaining.decode("ascii")) == []
    assert mode_from_report(reports[0]) == DARK
    assert mode_from_report(reports[1]) == DARK
    # 报告字节一个都没留下（不是「被 Textual 静默丢弃」，而是根本没交出去）。
    assert OSC11_DARK_ST not in remaining


def test_bel_terminated_report_is_also_stripped() -> None:
    """BEL 结尾的回复同样剥离（Textual 本来会静默丢弃，这里要能拿到值）。"""
    report_filter = ThemeReportFilter()
    remaining, reports = report_filter.feed(OSC11_LIGHT_BEL + b"hi")

    assert remaining == b"hi"
    assert len(reports) == 1
    assert reports[0].rgb == (255, 255, 255)
    assert mode_from_report(reports[0]) == LIGHT


def test_fragmented_osc_split_across_chunks() -> None:
    """任意切分点都不能泄漏半截字节，也不能丢报告。

    ``split=1``（把 ESC 单独切出来）不在本用例范围：默认配置下孤立 ESC 会立刻透传，
    这是为了「按 Esc 关弹窗」不被延迟——见 :func:`test_escape_only_boundary_is_a_known_tradeoff`。
    """
    payload = OSC11_LIGHT_BEL
    for split in range(2, len(payload)):
        report_filter = ThemeReportFilter()
        first, first_reports = report_filter.feed(payload[:split])
        second, second_reports = report_filter.feed(payload[split:])

        assert first == b"", f"split={split} 泄漏了半截字节"
        assert first_reports == []
        assert second == b"", f"split={split} 泄漏了半截字节"
        assert len(first_reports) + len(second_reports) == 1
        assert mode_from_report((first_reports + second_reports)[0]) == LIGHT
        assert report_filter.pending == b""


def test_escape_only_boundary_is_a_known_tradeoff() -> None:
    """ESC 被单独切开：默认（不攒孤立 ESC）放过 1 个字节，``hold_lone_escape`` 可关闭该缺口。

    取舍理由：终端回复通常一次 write 写出，ESC 与 `]` 被内核切成两段概率极低；
    而 Escape 键就是单字节常态，攒住它会让每个 `Esc` 都等到下一次按键才生效。
    """
    payload = OSC11_LIGHT_BEL

    default_filter = ThemeReportFilter()
    leaked, _reports = default_filter.feed(payload[:1])
    assert leaked == b"\x1b"

    strict_filter = ThemeReportFilter(hold_lone_escape=True)
    assert strict_filter.feed(payload[:1]) == (b"", [])
    remaining, reports = strict_filter.feed(payload[1:])
    assert remaining == b""
    assert len(reports) == 1
    assert mode_from_report(reports[0]) == LIGHT


def test_fragmented_sequence_three_way_split() -> None:
    """三段的残片（含 ST 结尾被切开）也要正确拼回。"""
    report_filter = ThemeReportFilter()

    assert report_filter.feed(b"\x1b[?99") == (b"", [])
    assert report_filter.feed(b"7;") == (b"", [])
    remaining, reports = report_filter.feed(b"2nZ")

    assert remaining == b"Z"
    assert [report.scheme for report in reports] == [LIGHT]


def test_partial_sequence_passthrough_for_keys() -> None:
    """非前缀字节立即透传：普通按键/方向键/单独的 ESC 都不会被当成残片吞掉。"""
    report_filter = ThemeReportFilter()

    # 普通文本：立刻透传。
    assert report_filter.feed(b"hello") == (b"hello", [])
    # 单独 ESC（Escape 键）：默认必须立刻透传，否则「按 Esc 关弹窗」会失效。
    assert report_filter.feed(b"\x1b") == (b"\x1b", [])
    # 整包到达的方向键：一次透传，不进缓冲。
    assert report_filter.feed(b"\x1b[A") == (b"\x1b[A", [])
    # 被切成两段的方向键：先攒住 `ESC [`，第二段一到立刻把两半一起交出去。
    assert report_filter.feed(b"\x1b[") == (b"", [])
    assert report_filter.feed(b"A") == (b"\x1b[A", [])
    assert report_filter.pending == b""
    # OSC 标题（不是本层关心的报告）：原样透传，一个字节都不改。
    assert report_filter.feed(b"\x1b]0;title\x07x") == (b"\x1b]0;title\x07x", [])
    # Alt+键（ESC + 字符）：不匹配任何报告，原样透传。
    assert report_filter.feed(b"\x1bx") == (b"\x1bx", [])


def test_wrapper_failure_degrades_to_startup_only() -> None:
    """包装失败不抛异常、返回 False，调用方据此降级为「仅启动时探测」。"""

    class BrokenParser:
        feed = None  # 不可调用，模拟 Textual 升级把私有方法改没了

    class MissingFeedParser:
        pass

    report_filter = ThemeReportFilter()
    assert install_feed_wrapper(report_filter, lambda _r: None, parser_cls=BrokenParser) is False
    assert "not callable" in (last_install_error() or "")

    assert (
        install_feed_wrapper(report_filter, lambda _r: None, parser_cls=MissingFeedParser)
        is False
    )
    assert is_feed_wrapper_installed(MissingFeedParser) is False

    # 可捕获错误类型始终可用（供需要显式异常的调用方使用）。
    assert issubclass(FeedWrapperError, RuntimeError)


def test_wrapper_failure_when_textual_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    """Textual 缺失/私有类改名时：返回 False + 原因，调用方走「仅启动时探测」。"""
    monkeypatch.setattr(
        "broca_tui.theme.follow._resolve_parser_class", lambda: None, raising=True
    )

    assert install_feed_wrapper(ThemeReportFilter(), lambda _r: None, parser_cls=None) is False
    assert "XTermParser" in (last_install_error() or "")
    assert is_feed_wrapper_installed() is False


# ===========================================================================
# CSI 997 / 996 与其余细节
# ===========================================================================


@pytest.mark.parametrize(
    ("raw", "expected_mode", "expected_kind"),
    [
        (CSI997_DARK, DARK, "color-scheme"),
        (CSI997_LIGHT, LIGHT, "color-scheme"),
        (CSI996_LIGHT, LIGHT, "color-preference"),
    ],
)
def test_csi_scheme_reports(raw: bytes, expected_mode: str, expected_kind: str) -> None:
    remaining, reports = ThemeReportFilter().feed(raw)

    assert remaining == b""
    assert [report.kind for report in reports] == [expected_kind]
    assert mode_from_report(reports[0]) == expected_mode


def test_unterminated_osc_gives_up_instead_of_buffering_forever() -> None:
    """畸形序列不能把后续按键永久扣住：超过上限就整体透传。"""
    report_filter = ThemeReportFilter()
    flood = b"\x1b]11;" + b"a" * 5000

    remaining, reports = report_filter.feed(flood)

    assert reports == []
    assert remaining.startswith(b"\x1b]11;")
    assert report_filter.abandoned_sequences >= 1


def test_hold_lone_escape_then_flush() -> None:
    """可选的全完备模式：攒住孤立 ESC，靠 flush() 交回。"""
    report_filter = ThemeReportFilter(hold_lone_escape=True)

    assert report_filter.feed(b"\x1b") == (b"", [])
    assert report_filter.pending == b"\x1b"
    assert report_filter.flush() == b"\x1b"
    assert report_filter.pending == b""


def test_foreground_reports_are_stripped_but_reported() -> None:
    """OSC 10（前景色）同样剥离：它会以可见字符漏进输入框。"""
    remaining, reports = ThemeReportFilter().feed(OSC10_FG_ST + b"ok")

    assert remaining == b"ok"
    assert [report.kind for report in reports] == ["fg-color"]
    assert reports[0].rgb == (204, 204, 204)


# ===========================================================================
# 包装层（真实 XTermParser / 假 parser 类）
# ===========================================================================


class _RecordingParser:
    """最小的假 XTermParser：记录收到的字符串，便于断言「剩余字节原样交回」。"""

    received: list[str] = []

    def feed(self, data: str) -> Iterable[Any]:  # noqa: ANN401 - 与 Textual 签名对齐
        type(self).received.append(data)
        return []


@pytest.fixture
def recording_parser() -> type[_RecordingParser]:
    _RecordingParser.received = []
    return _RecordingParser


def test_wrapper_forwards_remaining_bytes_and_reports(
    recording_parser: type[_RecordingParser],
) -> None:
    """命中报告 → 回调拿到报告；按键原样交给 Textual，一字节不丢。"""
    captured: list[object] = []
    report_filter = ThemeReportFilter()

    assert install_feed_wrapper(report_filter, captured.extend, parser_cls=recording_parser)
    assert is_feed_wrapper_installed(recording_parser) is True
    # 幂等：重复安装不二次包装，也不再报错。
    assert install_feed_wrapper(report_filter, captured.extend, parser_cls=recording_parser)

    parser = recording_parser()
    list(parser.feed("a" + OSC11_DARK_ST.decode("ascii") + "b"))

    assert recording_parser.received == ["ab"]
    assert len(captured) == 1
    assert mode_from_report(captured[0]) == DARK  # type: ignore[arg-type]
    assert uninstall_feed_wrapper(parser_cls=recording_parser) is True
    assert is_feed_wrapper_installed(recording_parser) is False


def test_wrapper_callback_exception_never_swallows_keys(
    recording_parser: type[_RecordingParser],
) -> None:
    """主题回调抛异常时按键仍必须到达 Textual（G7 / F12）。"""

    def explode(_reports: object) -> None:
        raise RuntimeError("theme callback bug")

    report_filter = ThemeReportFilter()
    assert install_feed_wrapper(report_filter, explode, parser_cls=recording_parser)

    parser = recording_parser()
    list(parser.feed("x" + CSI997_LIGHT.decode("ascii") + "y"))

    assert recording_parser.received == ["xy"]
    uninstall_feed_wrapper(parser_cls=recording_parser)


def test_real_xterm_parser_gets_no_visible_keys_after_wrapping() -> None:
    """端到端（不启 App）：包装真实 XTermParser 后，报告不再产生任何可见按键。"""
    captured: list[Any] = []
    report_filter = ThemeReportFilter()

    assert install_feed_wrapper(report_filter, captured.extend) is True
    try:
        parser = XTermParser()
        stream = "abc" + OSC11_DARK_ST.decode("ascii") + CSI997_LIGHT.decode("ascii") + "d"

        keys = [event.key for event in parser.feed(stream) if isinstance(event, Key)]
    finally:
        uninstall_feed_wrapper()

    assert keys == ["a", "b", "c", "d"]
    assert [report.kind for report in captured] == ["bg-color", "color-scheme"]
    assert [mode_from_report(report) for report in captured] == [DARK, LIGHT]


def test_real_xterm_parser_eof_signal_still_reaches_parser() -> None:
    """空串是 Textual 的 EOF 信号，不能被包装层吞掉。"""
    report_filter = ThemeReportFilter()
    assert install_feed_wrapper(report_filter, lambda _r: None) is True
    try:
        parser = XTermParser()
        list(parser.feed(""))
        assert parser.is_eof is True
    finally:
        uninstall_feed_wrapper()


# ===========================================================================
# AC5：包装失败按键照样生效 + 真实 App 里报告字节不污染输入框
# ===========================================================================


def test_wrapper_failure_keeps_keys_working(monkeypatch: pytest.MonkeyPatch) -> None:
    """包装失败的降级路径必须「一层都不生效」，而不是「半层生效吞键」。

    实测失败方式是 Textual 升级把 ``XTermParser.feed`` 改名/改没了：此时
    :func:`install_feed_wrapper` 返回 ``False``，真实解析器**一个字节都没被改**，
    所以按键、方向键、Esc 全部照常工作（G7 / F12：宁可主题不跟随，也不能吞键）。
    """

    class _NotCallableFeed:
        feed = "renamed-away"

    monkeypatch.setattr(
        "broca_tui.theme.follow._resolve_parser_class", lambda: _NotCallableFeed
    )
    assert install_feed_wrapper(ThemeReportFilter(), lambda _r: None) is False
    assert "not callable" in (last_install_error() or "")
    assert is_feed_wrapper_installed() is False

    # 真实解析器没被污染：普通字符、方向键、Ctrl 组合键全部还原
    parser = XTermParser()
    keys = [event.key for event in parser.feed("ab\x1b[A\x03") if isinstance(event, Key)]
    assert keys == ["a", "b", "up", "ctrl+c"]


@pytest.mark.asyncio
async def test_real_app_input_untouched_by_terminal_reports(offline_backend) -> None:
    """真实 ``BrocaTUIApp`` + pilot：终端报告字节一个可见字符都不会进输入框。

    基线（计划「相关材料」）：未包装时同一条 OSC 11 回复会被解析成 23 个 Key 事件，
    全部打进输入框。这里把「解析器产出的事件」原样投给 App（即驱动线程做的事），
    断言输入框 value 仍是空的，随后真实按键仍然生效。
    """
    from broca_tui.app import BrocaTUIApp

    report_filter = ThemeReportFilter()
    captured: list[Any] = []
    assert install_feed_wrapper(report_filter, captured.extend) is True
    try:
        app = BrocaTUIApp()
        async with app.run_test(size=(120, 40)) as pilot:
            for _ in range(6):
                await pilot.pause(0.05)

            field = app.screen.query_one("#chat-input-field")
            field.focus()
            for _ in range(4):
                await pilot.pause(0.05)
            assert field.text == ""

            parser = XTermParser()
            # 终端报告（ST 结尾）+ 一条真实按键，模拟「用户刚敲一个字时终端回了一条」
            events = list(
                parser.feed(OSC11_LIGHT_BEL.decode("ascii") + CSI997_DARK.decode("ascii") + "z")
            )
            visible = [event for event in events if isinstance(event, Key)]
            assert [event.key for event in visible] == ["z"], "报告字节变成了可见按键"

            for event in events:
                app.post_message(event)
            for _ in range(6):
                await pilot.pause(0.05)

            assert field.text == "z", f"输入框被污染：{field.text!r}"
            assert [report.kind for report in captured] == ["bg-color", "color-scheme"]
    finally:
        uninstall_feed_wrapper()
