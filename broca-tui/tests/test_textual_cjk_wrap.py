"""回归：Textual 的软换行必须能在中文里「按字折行」，不许把整句中文当成超长单词。

用户报的现象：TUI 输入框里一句中文第一行提前截断 ——

    语音输入换成固定使用sensevoicesmall
    onnx模型，非流失调用，……

第一行还有大半行空白，剩下的整句却整块挪到第二行。

根因不在字体/编码，而是 Textual 的换行算法（上游缺陷，截至 8.2.8 未修）：

* ``textual._wrap.compute_wrap_offsets`` 用 ``chunks()``（正则 ``\\S+\\s*|\\s+``）
  按**空白**把文本切成「词」再往行里塞；
* 中文没有空格 ⇒ 一整句被当成一个超长「词」；
* 一个「词」塞不进当前行剩余空间、但本身**没超过整行宽度**时，会被**整块挪到下一行**
  （不拆）⇒ 第一行提前截断。

补丁见 :mod:`broca_tui.patches.textual_cjk_wrap`。本文件守四件事：

1. **中文能填满第一行**：换行后第一行应接近整行宽度，而不是停在 ``sensevoicesmall``
   （``test_first_line_fills_with_cjk``）；
2. **英文单词不被拆开**：ASCII 词仍整词换行（``test_ascii_word_not_broken``）；
3. **禁则**：句末标点不许顶到行首（``test_no_closing_punctuation_at_line_start``）；
4. **场景仍然有效**：撤掉补丁后同一场景**必须**复现截断
   （``test_scenario_still_breaks_without_patch``）—— 没有这条，「打补丁后正常」
   可能只是因为场景压根没触发缺陷；上游修好后这条会先红，提醒删补丁。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from rich.text import Text
from textual._cells import cell_len
from textual._wrap import compute_wrap_offsets

from broca_tui.patches import textual_cjk_wrap

#: 复现用户截图里那句话（中文 + 一个 ASCII 词 ``sensevoicesmall`` + ``onnx``）。
USER_TEXT = (
    "语音输入换成固定使用sensevoicesmall onnx模型，非流失调用，"
    "使用轻量模型做vad，默认350ms切断送asr，识别文本任然拼接处理。"
)

#: 普通终端输入框的换行宽度（落在 84–118 的「必现区间」里）。
WRAP_WIDTH = 100


@pytest.fixture(scope="module", autouse=True)
def _patch_applied() -> bool:
    """整份用例都要求补丁生效；打不上直接红（版本守卫/签名不匹配会在这里暴露）。"""
    assert textual_cjk_wrap.apply(), (
        "CJK 换行补丁未生效：Textual 版本不在已知受影响名单，或 _wrap.chunks 签名已变"
    )
    return True


def _wrapped_lines(text: str, width: int = WRAP_WIDTH) -> list[str]:
    """用 Textual 的换行算法把 ``text`` 在 ``width`` 处折行，返回各行文字。"""
    offsets = compute_wrap_offsets(text, width, 4)
    return [section.plain for section in Text(text).divide(offsets)]


def test_first_line_fills_with_cjk() -> None:
    """补丁生效后，第一行必须填到接近整行宽度，而不是提前截断在 ASCII 词处。"""
    lines = _wrapped_lines(USER_TEXT, WRAP_WIDTH)
    first_width = cell_len(lines[0])

    assert first_width >= WRAP_WIDTH - 1, (
        f"第一行只填了 {first_width} 格（换行宽度 {WRAP_WIDTH}）—— 中文被当成整块换行了："
        f"{lines[0]!r}"
    )
    # 截断的旧症状：第一行停在 sensevoicesmall（宽 36），后面整句被推到下一行。
    assert lines[0].rstrip() != "语音输入换成固定使用sensevoicesmall", (
        f"第一行仍停在 sensevoicesmall —— 补丁没生效：{lines[0]!r}"
    )
    # 折行不丢字：拼回来必须等于原文。
    assert "".join(lines) == USER_TEXT


def test_ascii_word_not_broken() -> None:
    """英文单词仍整词换行（补丁只放宽 CJK 断点，不能顺手拆了 ASCII 词）。"""
    text = "the quick brown fox jumps over the lazy dog"
    lines = _wrapped_lines(text, 20)
    # 每个英文单词都应完整出现在某一行里（不被从中间拆开）。
    joined = "\n".join(lines)
    for word in ("quick", "brown", "jumps", "lazy"):
        assert word in joined, f"英文单词 {word!r} 被拆开了：{lines!r}"


def test_no_closing_punctuation_at_line_start() -> None:
    """禁则：句末标点不许作为一行的第一个字符。"""
    # 宽度挑一个会让标点恰好落到边界的位置，检验禁则是否把它拉回上一行。
    for width in (18, 22, 26, 30):
        lines = _wrapped_lines("模型模型，模型模型。模型模型，", width)
        for line in lines[1:]:
            assert line[:1] not in textual_cjk_wrap._NO_LINE_START, (
                f"宽度 {width} 时某行以禁则标点开头：{lines!r}"
            )


def test_production_app_actually_applies_patch() -> None:
    """生产入口必须真的调 ``apply()``——补丁写了没人调，等于没修。"""
    source = (Path(__file__).parent.parent / "broca_tui" / "app.py").read_text(
        encoding="utf-8"
    )
    assert "textual_cjk_wrap.apply()" in source, (
        "BrocaTUIApp.__init__ 里的 textual_cjk_wrap.apply() 被删了：输入框中文会再次提前截断"
    )


def test_scenario_still_breaks_without_patch() -> None:
    """对照组：撤掉补丁后同一场景**必须**复现截断，否则上面的用例是假绿。"""
    from textual import _wrap

    original = textual_cjk_wrap.original_chunks()
    assert original is not None, "补丁没保存原始实现，无法做对照"

    _wrap.chunks = original  # type: ignore[assignment]
    try:
        lines = _wrapped_lines(USER_TEXT, WRAP_WIDTH)
        first_width = cell_len(lines[0])
        assert first_width == 36, (
            "撤掉补丁后第一行仍然填满 —— 说明该场景已不再触发上游缺陷"
            f"（可能 Textual 已修复，请重新评估 textual_cjk_wrap.py 是否还需要）；"
            f"实际第一行宽 {first_width}：{lines[0]!r}"
        )
        assert lines[0].rstrip() == "语音输入换成固定使用sensevoicesmall"
    finally:
        assert textual_cjk_wrap.apply(), "恢复补丁失败"
