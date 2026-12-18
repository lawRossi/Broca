"""让 Textual 的软换行在中文里能「按字折行」，而不是把整句中文当成一个超长单词。

## 现象

TUI 输入框（``TextArea(soft_wrap=True)``）里，一句中文经常**第一行提前截断**：

    语音输入换成固定使用sensevoicesmall
    onnx模型，非流失调用，使用轻量模型做vad，……

第一行明明还有大半行空白，剩下的整句却整块挪到了第二行。

## 根因（是 Textual 的换行算法，不是字体/编码）

``textual._wrap.compute_wrap_offsets`` 用 ``chunks()`` 把文本切成「词」再往行里塞，
而 ``chunks()`` 的正则是::

    re_chunk = re.compile(r"\\S+\\s*|\\s+")

也就是**按空白分词**。中文没有空格 ⇒ 一整句中文（连同中间的 ASCII，如 ``onnx``）
被当成**一个**超长「词」。算法规则是：

* 词能塞进当前行剩余空间 → 塞；
* 塞不下、且词**比整行还宽** → 才逐字符折行；
* 塞不下、且词**没超过整行宽度** → **整块挪到下一行**（不拆）。

于是「``onnx模型，…处理。``」这段（宽 83 格）在 ``onnx`` 处被整块推到第二行，
第一行就停在 ``sensevoicesmall`` —— 视觉上就是「提前截断」。只要换行宽度 ``W`` 满足
``84 ≤ W ≤ 118``（普通终端都是这个量级）就必然复现；只有 ``W ≥ 119``（整句一行放得下）
才看不出问题。

## 做法

替换 ``textual._wrap.chunks``（``compute_wrap_offsets`` 以模块全局名引用它，所以
只 patch 这一个函数即可，无需碰 ``_wrapped_document`` 里按名导入的引用）：

* **宽字符（CJK，``east_asian_width`` 为 ``W``/``F``）** 各自成块 ⇒ 可在任意汉字处折行；
* **ASCII 词** 仍按空白成块 ⇒ 英文单词不会被从中间拆开（保持原行为）；
* 附带一层轻量**禁则**：句末标点（``。，、；：？！`` 等）不许出现在行首，
  开括号（``（【《「『`` 等）不许留在行尾 —— 通过把这类字符并入相邻块来阻止断点。

## 边界

* ``apply()`` 幂等；版本或签名不认识就记日志跳过 —— 打不上最多是「中文还是整块换行」，
  绝不能让 TUI 起不来；
* 只覆盖 ``chunks`` 这条路径（``TextArea`` / ``Static`` 的软换行都走它）；
* 上游修复后：删掉本模块 + ``app.py`` 里的调用，回归用例的「对照组」会先红。
"""

from __future__ import annotations

import inspect
import logging
import unicodedata
from typing import Callable, Iterable

import textual

logger = logging.getLogger(__name__)

__all__ = ["apply", "original_chunks"]

#: 已确认受影响的 Textual 主版本（与 ``textual_cjk`` 同一家族，7.x / 8.x 均未修）。
_AFFECTED_MAJOR_VERSIONS = frozenset({7, 8})

#: 补丁前的原始实现（回归用例拿它做「无补丁即失败」的对照）。
_ORIGINAL_CHUNKS: Callable[[str], Iterable[tuple[int, int, str]]] | None = None

#: 行首禁则（这些字符不许作为一行的第一个字）。
_NO_LINE_START = frozenset(
    "。，、；：？！）】》」』〉〕］｝…—～·"  # 全角 / CJK
    "”’"  # 右引号
    ",.;:?!)]}"  # ASCII 兜底
)

#: 行尾禁则（这些字符不许留在行尾，必须跟着下一段一起换行）。
_NO_LINE_END = frozenset(
    "（【《「『〈〔［｛"  # 全角 / CJK
    "“‘"  # 左引号
    "([{"  # ASCII 兜底
)


def original_chunks() -> Callable[[str], Iterable[tuple[int, int, str]]] | None:
    """返回补丁前的 ``textual._wrap.chunks``（未打过补丁时返回 ``None``）。"""
    return _ORIGINAL_CHUNKS


def _version_is_affected() -> bool:
    """当前 Textual 主版本是否在「已知受影响」名单里。"""
    raw = str(getattr(textual, "__version__", ""))
    try:
        major = int(raw.split(".", 1)[0])
    except (TypeError, ValueError):
        return False
    return major in _AFFECTED_MAJOR_VERSIONS


def _signature_matches(function: Callable[..., object]) -> bool:
    """签名是否仍是 ``(text)``（私有 API，升级就可能变）。"""
    try:
        parameters = list(inspect.signature(function).parameters)
    except (TypeError, ValueError):  # 内建/C 实现拿不到签名
        return False
    return parameters == ["text"]


def _is_wide(ch: str) -> bool:
    """是否为双宽（CJK / 全角）字符 —— 这类字符应可作为换行断点。"""
    return unicodedata.east_asian_width(ch) in ("W", "F")


def _raw_spans(text: str) -> list[tuple[int, int]]:
    """把文本切成「断点机会」的连续区间，完整覆盖 ``text``（无缝隙/无重叠）。

    与原始 ``chunks`` 的差别只在：宽字符各自成段（可断），ASCII 词仍按空白成段。
    每段附带其后紧邻的空白（尾随空白跟着前一段走，避免行首出现空格）。
    """
    n = len(text)
    i = 0
    spans: list[tuple[int, int]] = []
    while i < n:
        ch = text[i]
        if ch.isspace():
            j = i + 1
            while j < n and text[j].isspace():
                j += 1
            spans.append((i, j))
            i = j
        elif _is_wide(ch):
            j = i + 1
            while j < n and text[j].isspace():
                j += 1
            spans.append((i, j))
            i = j
        else:
            j = i
            while j < n and not text[j].isspace() and not _is_wide(text[j]):
                j += 1
            while j < n and text[j].isspace():
                j += 1
            spans.append((i, j))
            i = j
    return spans


def _merge_kinsoku(text: str, spans: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """轻量禁则：把行首禁则字并入前一段、把行尾禁则字并入后一段，消除非法断点。"""
    merged: list[tuple[int, int]] = []
    for start, end in spans:
        if merged and text[start] in _NO_LINE_START:
            # 行首禁则：并进前一段 ⇒ 断点落在更前面，本字不会顶到行首。
            prev_start, _ = merged[-1]
            merged[-1] = (prev_start, end)
        elif merged and text[merged[-1][1] - 1] in _NO_LINE_END:
            # 行尾禁则：前一段以开括号结尾 ⇒ 把本段并过去，开括号不会孤零零留在行尾。
            prev_start, _ = merged[-1]
            merged[-1] = (prev_start, end)
        else:
            merged.append((start, end))
    return merged


def _chunks_cjk_aware(text: str) -> Iterable[tuple[int, int, str]]:
    """``chunks`` 的替代实现：宽字符可断，ASCII 词仍整词不拆。"""
    for start, end in _merge_kinsoku(text, _raw_spans(text)):
        yield start, end, text[start:end]


def apply() -> bool:
    """打补丁（幂等）。返回 ``True`` 表示补丁处于生效状态。

    失败一律降级：记一条日志、返回 ``False``，绝不抛异常 —— 补丁失效的后果只是
    「中文又变成整块换行」，不该把 TUI 拖死。
    """
    global _ORIGINAL_CHUNKS

    from textual import _wrap

    current = getattr(_wrap, "chunks", None)
    if current is _chunks_cjk_aware:
        return True  # 已经打过了（幂等）

    if not _version_is_affected():
        logger.info(
            "跳过 CJK 换行补丁：Textual %s 不在已知受影响版本 %s 内",
            getattr(textual, "__version__", "?"),
            sorted(_AFFECTED_MAJOR_VERSIONS),
        )
        return False

    if current is None or not _signature_matches(current):
        logger.warning(
            "跳过 CJK 换行补丁：Textual %s 的 _wrap.chunks 签名已变（中文可能整块换行）",
            getattr(textual, "__version__", "?"),
        )
        return False

    if _ORIGINAL_CHUNKS is None:
        _ORIGINAL_CHUNKS = current

    _wrap.chunks = _chunks_cjk_aware  # type: ignore[assignment]
    # 必须是 DEBUG：apply() 由 BrocaTUIApp.__init__ 调用，而终端隔离只在 run() 里进 ——
    # INFO 会径直写到终端主屏，用户退出 TUI 后在命令行看见多余的一行（同 textual_cjk）。
    logger.debug(
        "已对 Textual %s 启用 CJK 换行补丁（中文按字折行）",
        getattr(textual, "__version__", "?"),
    )
    return True
