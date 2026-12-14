"""终端报告剥离层：把 In-band 报告从按键字节流里摘掉，再交给 Textual。

对应计划「总体方案 · 主题跟随终端为什么能成立」的第二档（运行中实时跟随）。

为什么需要这一层（实测，见计划「相关材料」）::

    ST 结尾的 OSC 11 回复 "\\x1b]11;rgb:1e1e/1e1e/1e1e\\x1b\\\\"
      → Textual 8.2.8 的 XTermParser 解析出 23 个 Key 事件（`]11;rgb:…` 直接打进输入框）

因此本模块做两件事：

1. :class:`ThemeReportFilter` —— 纯字节流过滤器：喂 ``bytes`` → 返回 ``(剩余 bytes,
   命中的报告)``。**不 import textual**，可完全离线单测。
2. :func:`install_feed_wrapper` —— 把 ``XTermParser.feed`` **包一层**（不复制 Textual
   的输入循环）。失败返回 ``False``（并把原因记在 :func:`last_install_error`），调用方
   据此降级为「仅启动时探测」；任何情况下都**绝不吞键**。

三条硬约束（每条都有对应测试）：

* **命中即剥离**：报告字节一个都不回传给 Textual，所以不可能变成可见字符（G7 / F5）。
* **跨 chunk 残片缓冲**：序列被切成多段时先攒着，不泄漏半截字节；同时非前缀字节
  **立即透传**，普通按键（含单独的 ESC）不会被当成残片吞掉（G7 / F11）。
* **包装失败可降级**：Textual 升级导致私有属性变形时返回 ``False`` 而不是崩。

安装时机很重要：``textual/drivers/linux_driver.py`` 的 ``run_input_thread`` 里
``feed = parser.feed`` 是**提前绑定**的，所以包装必须发生在 App/Diver 启动之前
（即「Textual 接管 stdin 之前」，与启动探测同一窗口）。
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Callable, Iterable, Sequence

from broca_tui.theme.detect import (
    DARK,
    LIGHT,
    THEME_MODES,
    ThemeReport,
    mode_from_rgb,
    parse_osc_color_payload,
)

__all__ = [
    "FeedWrapperError",
    "ThemeReportFilter",
    "install_feed_wrapper",
    "is_feed_wrapper_installed",
    "last_install_error",
    "uninstall_feed_wrapper",
]

#: 单个 OSC 序列的最大缓冲长度。超过就判定「不是我们关心的报告」，原样透传，
#: 避免一个畸形序列把后续按键永久扣在缓冲里。
MAX_PENDING_BYTES = 4096

_ESC = b"\x1b"
_OSC_INTRO = b"\x1b]"
_CSI_INTRO = b"\x1b[?"
_OSC_HEADS: tuple[bytes, bytes] = (b"\x1b]10;", b"\x1b]11;")
_CSI_HEADS: tuple[bytes, bytes] = (b"\x1b[?996;", b"\x1b[?997;")
_CSI_COMPLETE_RE = re.compile(rb"\x1b\[\?(996|997);(\d+)n")
_OSC_KIND = {"10": "fg-color", "11": "bg-color"}
_CSI_KIND = {"996": "color-preference", "997": "color-scheme"}
_SCHEME_BY_PARAM = {"1": DARK, "2": LIGHT}


class FeedWrapperError(RuntimeError):
    """包装 ``XTermParser.feed`` 失败。调用方应捕获并降级为「仅启动时探测」。"""


@dataclass(frozen=True)
class _Match:
    """一次匹配尝试的结果。"""

    #: 已识别的字节数（0 表示还需要更多字节）。
    consumed: int
    report: ThemeReport | None = None
    #: True 表示「当前缓冲是某个报告序列的真前缀」，需要等待下一个 chunk。
    need_more: bool = False


class ThemeReportFilter:
    """从按键字节流里剥离终端报告（纯字节，无 I/O，无 textual 依赖）。

    用法::

        filter = ThemeReportFilter()
        remaining, reports = filter.feed(chunk)
        # remaining 原样喂给 Textual；reports 用来重算主题

    Args:
        hold_lone_escape: 是否把「末尾只有一个 ESC」也当成残片攒起来。

            默认 ``False``：单个 ``ESC`` 在真实终端里 99% 是 **Escape 键**，攒着会让
            「按 Esc 关弹窗」失效（G7 / F11「绝不吞键」）。终端把一条 OSC 回复拆成
            「ESC」+「]11;…」两次 write 的概率极低（回复通常一次 write 写出），所以
            宁可漏掉这种极端情况也不延迟 Escape 键。设为 ``True`` 时残片缓冲更完备，
            但必须配合 :meth:`flush` 定期冲刷。
    """

    def __init__(self, *, hold_lone_escape: bool = False) -> None:
        self._pending = bytearray()
        self._hold_lone_escape = hold_lone_escape
        #: 因为「超长 / 中途放弃」而被当作普通文本透传的次数（便于诊断）。
        self.abandoned_sequences = 0

    # -- 状态 ---------------------------------------------------------------
    @property
    def pending(self) -> bytes:
        """当前攒着的残片（诊断/测试用）。"""
        return bytes(self._pending)

    def flush(self) -> bytes:
        """把残片当普通字节交回（流结束或需要丢弃缓冲的状态时调用）。"""
        pending = bytes(self._pending)
        self._pending.clear()
        return pending

    # -- 入口 ---------------------------------------------------------------
    def feed(self, data: bytes) -> tuple[bytes, list[ThemeReport]]:
        """喂一段字节，返回 ``(应交给 Textual 的剩余字节, 命中的报告)``。"""
        if data is None:
            return b"", []
        buffer = bytes(self._pending) + bytes(data)
        self._pending.clear()

        out = bytearray()
        reports: list[ThemeReport] = []
        index = 0
        length = len(buffer)
        while index < length:
            escape_at = buffer.find(_ESC, index)
            if escape_at < 0:
                out += buffer[index:]
                break
            out += buffer[index:escape_at]
            match = self._match_at(buffer, escape_at)
            if match.need_more:
                self._pending += buffer[escape_at:]
                break
            if match.report is not None:
                reports.append(match.report)
            else:
                # 不是报告：原样透传（包括那个 ESC 本身）。
                out += buffer[escape_at : escape_at + max(match.consumed, 1)]
            index = escape_at + max(match.consumed, 1)
        return bytes(out), reports

    # -- 匹配 ---------------------------------------------------------------
    def _match_at(self, buffer: bytes, pos: int) -> _Match:
        """尝试在 ``buffer[pos]``（必然是 ESC）处匹配一条报告。"""
        rest = buffer[pos:]
        if len(rest) == 1:
            if self._hold_lone_escape:
                return _Match(consumed=0, need_more=True)
            return _Match(consumed=1)
        second = rest[1:2]
        if second == b"]":
            return self._match_osc(rest)
        if second == b"[":
            return self._match_csi(rest)
        # Alt+<key> 之类：只吃掉 ESC，后面按普通字节继续扫描。
        return _Match(consumed=1)

    def _match_osc(self, rest: bytes) -> _Match:
        """匹配 ``ESC ] 10|11 ; <payload> (BEL | ESC \\)``。"""
        head_len = len(b"\x1b]11;")
        if len(rest) < head_len:
            if any(head.startswith(rest) for head in _OSC_HEADS):
                return _Match(consumed=0, need_more=True)
            return _Match(consumed=1)
        head = rest[:head_len]
        if head not in _OSC_HEADS:
            return _Match(consumed=1)

        bel_at = rest.find(b"\x07", head_len)
        st_at = rest.find(b"\x1b\\", head_len)
        ends = [value for value in (bel_at, st_at) if value >= 0]
        if not ends:
            if len(rest) > MAX_PENDING_BYTES:
                self.abandoned_sequences += 1
                return _Match(consumed=1)
            return _Match(consumed=0, need_more=True)
        end = min(ends)
        consumed = end + (2 if end == st_at else 1)
        payload = rest[head_len:end].decode("ascii", "replace")
        report = ThemeReport(
            kind=_OSC_KIND[head[2:4].decode("ascii")],
            raw=rest[:consumed],
            rgb=parse_osc_color_payload(payload),
            payload=payload,
        )
        return _Match(consumed=consumed, report=report)

    def _match_csi(self, rest: bytes) -> _Match:
        """匹配 ``ESC [ ? 996|997 ; <digits> n``。"""
        if _CSI_INTRO.startswith(rest):
            # "\x1b[" 或 "\x1b[?" —— 可能是报告的开头，也可能是方向键（"\x1b[A"）的开头，
            # 先攒着；下一个 chunk 一到就能判断。
            return _Match(consumed=0, need_more=True)
        if not rest.startswith(_CSI_INTRO):
            return _Match(consumed=1)

        complete = _CSI_COMPLETE_RE.match(rest)
        if complete is not None:
            code = complete.group(1).decode("ascii")
            param = complete.group(2).decode("ascii")
            return _Match(
                consumed=complete.end(),
                report=ThemeReport(
                    kind=_CSI_KIND[code],
                    raw=rest[: complete.end()],
                    scheme=_SCHEME_BY_PARAM.get(param),
                    payload=param,
                ),
            )

        if len(rest) > MAX_PENDING_BYTES:
            self.abandoned_sequences += 1
            return _Match(consumed=1)
        if any(head.startswith(rest) for head in _CSI_HEADS):
            return _Match(consumed=0, need_more=True)
        for head in _CSI_HEADS:
            if rest.startswith(head):
                tail = rest[len(head) :]
                if tail.isdigit():
                    return _Match(consumed=0, need_more=True)
                return _Match(consumed=1)
        return _Match(consumed=1)


# ---------------------------------------------------------------------------
# 包装 XTermParser.feed
# ---------------------------------------------------------------------------

ReportCallback = Callable[[Sequence[ThemeReport]], None]

_WRAPPED_FLAG = "_broca_report_feed"
_FILTER_ATTR = "_broca_report_filter"
_ORIGINAL_ATTR = "_broca_original_feed"
_last_install_error: str | None = None


def last_install_error() -> str | None:
    """最近一次 :func:`install_feed_wrapper` 失败的原因（成功则为 ``None``）。"""
    return _last_install_error


def is_feed_wrapper_installed(parser_cls: object | None = None) -> bool:
    """是否已经包装过（幂等判断）。"""
    cls = parser_cls if parser_cls is not None else _resolve_parser_class()
    return bool(cls is not None and getattr(cls, _WRAPPED_FLAG, None))


def _resolve_parser_class() -> object | None:
    """定位 ``textual._xterm_parser.XTermParser``；取不到返回 ``None``。"""
    try:
        from textual._xterm_parser import XTermParser
    except Exception:  # pragma: no cover - textual 缺失/改名
        return None
    return XTermParser


def _decode(data: object) -> tuple[bytes, bool]:
    """把 ``feed`` 收到的数据统一成 bytes，返回 ``(bytes, 原本是否 bytes)``。"""
    if isinstance(data, bytes):
        return data, True
    if isinstance(data, str):
        return data.encode("utf-8", "surrogatepass"), False
    return str(data).encode("utf-8", "surrogatepass"), False


def _wrap_feed(
    original: Callable[..., object],
    report_filter: ThemeReportFilter,
    on_reports: ReportCallback,
    instance: object,
    data: object,
) -> Iterable[object]:
    """包装体：剥离报告 → 把剩余字节原样交给原 ``feed`` → 回调。"""
    try:
        raw, was_bytes = _decode(data)
        if not raw:
            # 空串是 Textual 的 EOF 信号；先把残片倒回给它，再走原逻辑。
            flushed = report_filter.flush()
            if not flushed:
                return original(instance, data)  # type: ignore[operator]
            raw = flushed
        remaining, reports = report_filter.feed(raw)
    except Exception:
        # 过滤器自身出问题也绝不能吞键：原样透传。
        return original(instance, data)  # type: ignore[operator]

    encoded = remaining.decode("utf-8", "surrogatepass") if not was_bytes else remaining
    # 报告回调先于「喂剩余字节」，保证主题在下一帧就位；回调异常不得影响按键。
    if reports:
        try:
            on_reports(reports)
        except Exception:
            pass
    if not encoded:
        return ()
    return original(instance, encoded)  # type: ignore[operator]


def install_feed_wrapper(
    report_filter: ThemeReportFilter,
    on_reports: ReportCallback,
    *,
    parser_cls: object | None = None,
) -> bool:
    """包装 ``XTermParser.feed``，成功返回 ``True``。

    失败时**不抛异常**，返回 ``False`` 并把原因写进 :func:`last_install_error`
    （调用方据此降级为「仅启动时探测」，见 G7 / F12）。需要显式异常的调用方可以
    用 :class:`FeedWrapperError` 自行包装。

    幂等：重复调用返回 ``True`` 且不会二次包装。

    必须在 App/Driver 启动之前调用（``linux_driver.run_input_thread`` 会提前绑定
    ``parser.feed``）。
    """
    global _last_install_error
    _last_install_error = None

    cls = parser_cls if parser_cls is not None else _resolve_parser_class()
    if cls is None:
        _last_install_error = "XTermParser not found (textual missing or renamed)"
        return False
    if getattr(cls, _WRAPPED_FLAG, None):
        return True

    original = getattr(cls, "feed", None)
    if original is None or not callable(original):
        _last_install_error = f"{cls!r}.feed is not callable"
        return False

    def feed(self: object, data: object) -> Iterable[object]:  # noqa: ANN401
        return _wrap_feed(original, report_filter, on_reports, self, data)

    try:
        setattr(cls, _ORIGINAL_ATTR, original)
        cls.feed = feed
    except Exception as exc:  # pragma: no cover - 只读类等极端情况
        _last_install_error = f"setattr failed: {type(exc).__name__}: {exc}"
        return False
    setattr(cls, _FILTER_ATTR, report_filter)
    setattr(cls, _WRAPPED_FLAG, True)
    return True


def uninstall_feed_wrapper(*, parser_cls: object | None = None) -> bool:
    """撤销包装（测试与热重载用）。未安装过返回 ``False``。"""
    cls = parser_cls if parser_cls is not None else _resolve_parser_class()
    if cls is None or not getattr(cls, _WRAPPED_FLAG, None):
        return False
    original = getattr(cls, _ORIGINAL_ATTR, None)
    try:
        if original is not None:
            cls.feed = original
        for attr in (_WRAPPED_FLAG, _FILTER_ATTR, _ORIGINAL_ATTR):
            if hasattr(cls, attr):
                delattr(cls, attr)
    except Exception:  # pragma: no cover
        return False
    return True


# ---------------------------------------------------------------------------
# 便捷函数（供上层「重算主题」直接使用）
# ---------------------------------------------------------------------------


def mode_from_report(report: ThemeReport) -> str | None:
    """单条报告 → 明暗（CSI 声明优先，其次背景色亮度）。"""
    if report.scheme in THEME_MODES:
        return report.scheme
    if report.rgb is not None:
        return mode_from_rgb(report.rgb)
    return None
