"""终端颜色/方案报告协议：常量、解析与语义（无 I/O）。

从 ``theme/detect.py`` 拆出（原文件 525 行，超出 G6 的 500 行判据）。这里只做
「字节 → 报告 → 明暗」的纯函数，不做任何终端读写，因此 ``detect.py``（启动探测）
与 ``follow.py``（运行期跟随）可以共用同一份解析。

协议（已核实，见计划「相关材料」）::

    OSC 11 ; ? ST            →  OSC 11 ; rgb:RRRR/GGGG/BBBB ST|BEL   背景色
    CSI ? 996 n              →  CSI ? 996 ; Ps n                     Ps=1 dark / 2 light
    CSI ? 2031 h             →  CSI ? 997 ; Ps n                     方案变更通知（运行中使用）
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Iterable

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
    "find_theme_reports",
    "luminance",
    "mode_from_colorfgbg",
    "mode_from_reports",
    "mode_from_rgb",
    "normalize_theme_mode",
    "parse_osc_color_payload",
    "query_bytes",
]

DARK = "dark"
LIGHT = "light"
THEME_MODES: tuple[str, str] = (DARK, LIGHT)
DEFAULT_MODE = DARK

#: 亮度阈值：BT.601 luma（0..1）大于它判为浅色。``#808080`` 正好落在 0.5 附近，
#: 而实际主题的浅色底（``#fdf6e3`` ≈ 0.97）与深色底（``#1e1e1e`` ≈ 0.12）离它很远。
LUMINANCE_THRESHOLD = 0.5

#: 硬超时（毫秒）。100ms 是「用户察觉不到 + 终端回包来得及」的折中；
#: 计划要求百毫秒级（G7 / F4），不要为了「更准」把它调大。
DEFAULT_TIMEOUT_MS = 100.0

OSC11_QUERY = b"\x1b]11;?\x1b\\"
CSI996_QUERY = b"\x1b[?996n"
CSI_SCHEME_SUBSCRIBE = b"\x1b[?2031h"
CSI_SCHEME_UNSUBSCRIBE = b"\x1b[?2031l"
DEFAULT_QUERY = OSC11_QUERY + CSI996_QUERY


# ---------------------------------------------------------------------------
# 报告解析
# ---------------------------------------------------------------------------

#: OSC 10/11 颜色回复（BEL 与 ST 两种结尾都认，payload 里不允许出现 BEL/ESC/CAN）。
_OSC_COLOR_RE = re.compile(rb"\x1b\](10|11);([^\x07\x1b\x18]*)(?:\x07|\x1b\\)")
#: CSI ? 996 / 997 方案回复。
_CSI_SCHEME_RE = re.compile(rb"\x1b\[\?(996|997);(\d+)n")

_OSC_KIND = {"10": "fg-color", "11": "bg-color"}
_CSI_KIND = {"996": "color-preference", "997": "color-scheme"}
_PREFERRED_SCHEME = {"1": DARK, "2": LIGHT}


@dataclass(frozen=True)
class ThemeReport:
    """一条从字节流里剥出来的终端报告。

    Attributes:
        kind: ``bg-color`` / ``fg-color`` / ``color-scheme`` / ``color-preference``。
        raw: 命中的原始字节（含 ESC 与结尾符，便于日志与 spike 取证）。
        rgb: ``bg-color`` / ``fg-color`` 解析出的 0..255 RGB。
        scheme: 终端自己声明的明暗（``light`` / ``dark``），仅 CSI 类报告有。
        payload: 颜色报告的原始 payload 文本（如 ``rgb:1e1e/1e1e/1e1e``）。
    """

    kind: str
    raw: bytes = b""
    rgb: tuple[int, int, int] | None = None
    scheme: str | None = None
    payload: str = ""

    @property
    def mode(self) -> str | None:
        """这条报告蕴含的明暗；解析不出来返回 ``None``。"""
        if self.scheme in THEME_MODES:
            return self.scheme
        if self.rgb is not None:
            return mode_from_rgb(self.rgb)
        return None


@dataclass(frozen=True)
class ProbeReply:
    """一次探测的原始结果（不做任何判定）。"""

    ok: bool
    #: 探测窗口内读到的**全部**字节，含非报告字节（取证用）。
    raw: bytes = b""
    #: 识别出的报告；``raw`` 里剩下的部分。
    reports: tuple[ThemeReport, ...] = ()
    leftover: bytes = b""
    reason: str = ""
    elapsed_ms: float = 0.0


@dataclass(frozen=True)
class ThemeProbe:
    """探测的最终结论：明暗 + 依据 + 为什么降级。"""

    mode: str
    #: ``env:BROCA_TUI_THEME`` / ``probe:bg-color`` / ``env:COLORFGBG`` / ``fallback``
    source: str
    reason: str
    raw: bytes = b""
    rgb: tuple[int, int, int] | None = None
    elapsed_ms: float = 0.0
    #: True 表示「没拿到终端回复，用了环境变量或默认值」。
    degraded: bool = False

    @property
    def is_light(self) -> bool:
        return self.mode == LIGHT


def normalize_theme_mode(value: object) -> str | None:
    """把外部输入规范成 ``light`` / ``dark``；无法识别返回 ``None``（不抛异常）。"""
    if not isinstance(value, str):
        return None
    lowered = value.strip().lower()
    return lowered if lowered in THEME_MODES else None


def parse_osc_color_payload(payload: str) -> tuple[int, int, int] | None:
    """解析 ``rgb:RRRR/GGGG/BBBB``（也接受 1~4 位/通道与 ``#rrggbb``）。

    ``OSC 10/11`` 的回复是 16 位/通道（``rgb:1e1e/1e1e/1e1e``），但部分终端发
    8 位（``rgb:1e/1e/1e``）。按「该宽度下的满量程」归一化，再折到 0..255。
    """
    text = (payload or "").strip()
    if not text:
        return None
    lowered = text.lower()
    if lowered.startswith("#"):
        digits = lowered[1:]
        if len(digits) == 3:
            digits = "".join(ch * 2 for ch in digits)
        if len(digits) != 6:
            return None
        try:
            return (int(digits[0:2], 16), int(digits[2:4], 16), int(digits[4:6], 16))
        except ValueError:
            return None
    if not lowered.startswith("rgb:"):
        return None
    parts = lowered[4:].split("/")
    if len(parts) != 3:
        return None
    channels: list[int] = []
    for part in parts:
        if not part or len(part) > 4:
            return None
        try:
            value = int(part, 16)
        except ValueError:
            return None
        full_scale = 16 ** len(part) - 1
        channels.append(round(value * 255 / full_scale))
    return (channels[0], channels[1], channels[2])


def luminance(rgb: tuple[int, int, int]) -> float:
    """BT.601 luma，归一到 0..1（0=纯黑，1=纯白）。"""
    red, green, blue = (max(0, min(255, int(c))) for c in rgb)
    return (0.299 * red + 0.587 * green + 0.114 * blue) / 255.0


def mode_from_rgb(
    rgb: tuple[int, int, int], threshold: float = LUMINANCE_THRESHOLD
) -> str:
    """按背景色亮度判明暗。"""
    return LIGHT if luminance(rgb) > threshold else DARK


def mode_from_colorfgbg(value: str | None) -> str | None:
    """``COLORFGBG`` 兜底：``"<fg>;<bg>"``，bg 取 0..15 的 ANSI 色号。

    浅色背景是 ``7``（白）与 ``9..15``（亮色系），其余按深色处理。这个约定来自
    rxvt/xterm 的 ``COLORFGBG``，vim 的 ``background`` 自动判定也是同一套。
    """
    if not value:
        return None
    text = value.strip()
    if ";" not in text:
        return None
    background = text.rsplit(";", 1)[-1].strip()
    if not background.isdigit():
        return None
    index = int(background)
    if index < 0 or index > 15:
        return None
    return LIGHT if index == 7 or index >= 9 else DARK


def find_theme_reports(data: bytes) -> tuple[bytes, list[ThemeReport]]:
    """从一段**完整的**字节流里扒出所有报告，返回 (剩余字节, 报告列表)。

    只认完整的序列（不做跨 chunk 缓冲）——增量场景请用
    :class:`broca_tui.theme.follow.ThemeReportFilter`。
    """
    matched: list[tuple[int, int, ThemeReport]] = []
    for match in _OSC_COLOR_RE.finditer(data):
        payload = match.group(2).decode("ascii", "replace")
        matched.append(
            (
                match.start(),
                match.end(),
                ThemeReport(
                    kind=_OSC_KIND.get(match.group(1).decode("ascii"), "osc"),
                    raw=match.group(0),
                    rgb=parse_osc_color_payload(payload),
                    payload=payload,
                ),
            )
        )
    for match in _CSI_SCHEME_RE.finditer(data):
        matched.append(
            (
                match.start(),
                match.end(),
                ThemeReport(
                    kind=_CSI_KIND.get(match.group(1).decode("ascii"), "csi"),
                    raw=match.group(0),
                    scheme=_PREFERRED_SCHEME.get(match.group(2).decode("ascii")),
                    payload=match.group(2).decode("ascii", "replace"),
                ),
            )
        )
    if not matched:
        return data, []
    matched.sort(key=lambda item: item[0])
    kept: list[tuple[int, int, ThemeReport]] = []
    cursor = 0
    for start, end, report in matched:
        if start < cursor:  # 重叠（理论上不会出现），保留先到的那条
            continue
        kept.append((start, end, report))
        cursor = end
    remaining = bytearray()
    cursor = 0
    for start, end, _report in kept:
        remaining += data[cursor:start]
        cursor = end
    remaining += data[cursor:]
    return bytes(remaining), [report for _start, _end, report in kept]


def mode_from_reports(reports: Iterable[ThemeReport]) -> tuple[str | None, str]:
    """从报告集合里定明暗，返回 ``(mode, 依据说明)``。

    优先级：终端自己声明的方案（CSI 996/997）> 背景色亮度。``fg-color`` 不参与判定
    （前景色与底色没有稳定关系），但会用于剥离。
    """
    reports = tuple(reports)
    for kind in ("color-preference", "color-scheme"):
        for report in reports:
            if report.kind == kind and report.scheme in THEME_MODES:
                return report.scheme, f"probe:{kind}"
    for report in reports:
        if report.kind == "bg-color" and report.rgb is not None:
            return mode_from_rgb(report.rgb), "probe:bg-color"
    return None, ""




# ---------------------------------------------------------------------------
# 查询串
# ---------------------------------------------------------------------------


def query_bytes() -> bytes:
    """启动探测要写出的查询串（``OSC 11 ; ? ST`` + ``CSI ? 996 n``）。"""
    return DEFAULT_QUERY
