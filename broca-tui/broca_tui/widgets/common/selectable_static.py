"""可选中复制的 Static（支持 Rich renderable 内容）。

背景
----
Textual 8.2.8 里 ``Static`` 一旦塞进 Rich 可渲染对象（最典型的是
``rich.markdown.Markdown``），``visualize()`` 会把它包成 ``RichVisual``。相比
``Content``（纯文本 ``Label`` / ``Static("...")`` 走这条），``RichVisual`` 有几个
和「文本选中」相关的缺陷：

1. **选不中（提取不到文本）**：``Widget.get_selection`` 只认 ``Text`` / ``Content``
   两种 Visual，``RichVisual`` 落到 ``else: return None``，于是
   ``Screen.get_selected_text()`` 拿不到这段文字。→ ``get_selection`` 修复。
2. **一选就选中整块**：Textual 靠 segment 上的 ``meta["offset"]``（**字符**坐标）
   来做字符级选区；``Content`` 会打这个 meta，``RichVisual`` 不打，于是
   ``get_widget_and_offset_at`` 返回 ``None``，只能退化成整块 ``SELECT_ALL``。
   → ``render_strips`` 里给每条渲染行 ``apply_offsets(0, y)`` 补上偏移。
3. **选中没有高亮 / 高亮把中文弄乱**：高亮是 ``Visual.to_strips`` 把
   ``selection_style`` 通过 ``RenderOptions`` 交给 ``visual.render_strips`` 画的，
   ``RichVisual`` 直接忽略。→ 在 strips 上按 ``Selection.get_span(y)`` 叠高亮。
   **关键**：偏移是字符坐标（不是单元格/列坐标），所以高亮必须**按字符**切
   segment，不能用 ``Strip.crop``（那是按列裁，中文宽字符会被劈开、补成空格）。

另外：
- 空行（Rich 渲染出的空 strip）没有任何 segment → 没有偏移 meta →
  ``get_widget_and_offset_at`` 返回 ``None``，跨空行拖选会卡。这里给空行补一个带
  偏移的空格 segment。
- ``screen--selection`` 的前景是**透明**（沿用原文字色），所以只叠背景、不能把透明
  前景合成进去，否则前景会被合成成底色、整块文字看不见。
"""

from __future__ import annotations

from rich.segment import Segment
from rich.style import Style as RichStyle
from textual.geometry import Region
from textual.selection import Selection
from textual.strip import Strip
from textual.visual import RenderOptions, RichVisual, Visual
from textual.widgets import Static

__all__ = ["SelectableStatic"]


def _selection_rich_style(selection_style) -> RichStyle:
    """把 Textual 选中样式转成 Rich 样式，**跳过透明前景**。

    ``screen--selection`` 默认 ``color`` 是透明（``alpha == 0``，语义是"保留原文字
    颜色"）。若直接 ``selection_style.rich_style``，透明前景会和底色合成，前景变成
    底色 → 文字看不见。这里只在确实有颜色时才带上前景。
    """
    kwargs: dict = {}
    background = selection_style.background
    if background is not None and background.a != 0:
        kwargs["bgcolor"] = background.rich_color
    foreground = selection_style.foreground
    if foreground is not None and foreground.a != 0:
        kwargs["color"] = foreground.rich_color
    for attr in (
        "bold",
        "dim",
        "italic",
        "underline",
        "underline2",
        "reverse",
        "strike",
        "blink",
    ):
        if getattr(selection_style, attr):
            kwargs[attr] = True
    return RichStyle(**kwargs)


def _restyle(strip: Strip, rich_style: RichStyle) -> Strip:
    """把 ``rich_style`` 盖在 strip 每个 segment 的样式之上（保留原前景）。"""
    segments = [
        Segment(text, (style + rich_style) if style else rich_style, control)
        for text, style, control in strip
    ]
    return Strip(segments, strip.cell_length)


def _apply_highlight(strip: Strip, span, rich_style: RichStyle) -> Strip:
    """按**字符**区间 ``span=(start, end)`` 给 strip 叠高亮。

    不能用 ``Strip.crop``：它按列（单元格）裁，中文宽字符（1 字 2 列）会被劈开补成
    空格。这里按字符遍历 segment 切分。``end == -1``（或 ``None``）表示到行尾。
    """
    if span is None:
        return strip
    start, end = span
    total = sum(len(text) for text, _, _ in strip)
    if end is None or end == -1 or end > total:
        end = total
    start = max(0, start)
    if start >= end:
        return strip
    if start == 0 and end >= total:
        return _restyle(strip, rich_style)

    segments: list[Segment] = []
    pos = 0
    for text, style, control in strip:
        seg_len = len(text)
        seg_start = pos
        seg_end = pos + seg_len
        pos = seg_end
        if seg_end <= start or seg_start >= end:
            segments.append(Segment(text, style, control))
            continue
        local_start = max(0, start - seg_start)
        local_end = min(seg_len, end - seg_start)
        if local_start > 0:
            segments.append(Segment(text[:local_start], style, control))
        inside_style = (style + rich_style) if style else rich_style
        segments.append(Segment(text[local_start:local_end], inside_style, control))
        if local_end < seg_len:
            segments.append(Segment(text[local_end:], style, control))
    return Strip(segments, strip.cell_length)


class _SelectableRichVisual(RichVisual):
    """``RichVisual`` 子类：补选区偏移（字符级选区）+ 按字符画选中高亮。"""

    def render_strips(
        self,
        width: int,
        height: int | None,
        style,
        options: RenderOptions,
    ) -> list[Strip]:
        strips = super().render_strips(width, height, style, options)

        # 空行（Rich 渲染成空 strip）补一个带偏移的空格 segment，否则空行处 offset 为
        # None，跨空行拖选会卡。**关键**：这个空格必须带上 widget 的底色，否则它是个
        # 无背景的裸 segment —— 合成器只给 padding 段补背景，这 1 格就会透出终端默认
        # 底色（深色终端里就是一个小黑块）。
        blank_rich_style = style.rich_style if hasattr(style, "rich_style") else style

        # 给每条渲染行打 (字符列, 行) 偏移 —— 没有它 get_widget_and_offset_at 拿不到
        # 字符位置，选区只能退化成整块 SELECT_ALL。
        offset_strips: list[Strip] = []
        for y, strip in enumerate(strips):
            if strip.cell_length == 0:
                strip = Strip([Segment(" ", blank_rich_style)], 1)
            offset_strips.append(strip.apply_offsets(0, y))
        strips = offset_strips

        selection = options.selection
        selection_style = options.selection_style
        if selection is None or selection_style is None:
            return strips
        rich_selection_style = _selection_rich_style(selection_style)
        return [
            _apply_highlight(strip, selection.get_span(y), rich_selection_style)
            for y, strip in enumerate(strips)
        ]


class SelectableStatic(Static):
    """``Static`` 子类：让 Rich 渲染内容（Markdown 等）也能被选中、有高亮、可复制。"""

    def _render(self) -> Visual:
        """把默认渲染出的 ``RichVisual`` 换成会补偏移、画高亮的子类。"""
        visual = super()._render()
        if isinstance(visual, RichVisual) and not isinstance(
            visual, _SelectableRichVisual
        ):
            renderable = getattr(visual, "_renderable", None)
            if renderable is None:
                return visual
            return _SelectableRichVisual(self, renderable)
        return visual

    def get_selection(self, selection: Selection) -> tuple[str, str] | None:
        """从渲染后的 strips 重建文本，再按选区切片（默认实现只认 Text/Content）。

        与 ``Widget.get_selection`` 的 ``Content`` 分支语义一致：返回
        ``(选中文本, "\\n")``；无法提取时返回 ``None``。

        用 ``render_lines``（渲染后、按实际折行的行）而不是原始文本，是为了和
        ``render_strips`` 里 ``apply_offsets`` 打的「字符坐标」对齐；每行 rstrip 掉
        行尾填充空格，复制结果更干净。
        """
        width, height = self.size
        if width <= 0 or height <= 0:
            # 尚未完成布局（size 还是 0）——交给默认实现兜底
            return super().get_selection(selection)
        strips = self.render_lines(Region(0, 0, width, height))
        text = "\n".join(strip.text.rstrip() for strip in strips)
        return selection.extract(text), "\n"
