"""让 Textual 合成器不再把双宽（CJK）字符切成空格。

## 现象

toast（右上角/右下角通知）弹出来时，中文**中间**缺字，ASCII 不受影响；
把终端拖宽、拖窄之后缺字的位置还会变。用户侧的说法是「toast 中文显示不全」。

## 根因（是 Textual 的缺陷，不是终端、字体或编码）

Textual 把每一行按「这一行上所有 widget 的左右边界」（``Compositor.cuts``）
切成若干 chop，再逐段写进终端。切段的粒度是**单元格**，而 ``Strip.divide``
落到 Rich 的 ``Segment.split_cells`` 上时，跨切点的双宽字符会被替换成两个空格：

    Segment("创建会话失败").split_cells(3)  ->  ("创 ", " 会话失败")

于是「会」凭空消失；后续列不位移，所以看起来是「中间少了个字」，而不是整行错位。
toast 是浮层，天生叠在别的 widget 之上——**那些 widget 的边界就成了落在它文字
中间的切点**，因此 toast 是最容易中招的控件。toast 左边界是奇是偶、终端宽度
多少，决定了切点落在汉字起笔还是字中间，于是表现成「时好时坏」。

上游：[Textualize/textual#6357](https://github.com/Textualize/textual/issues/6357)
（同类现象）、[#6818](https://github.com/Textualize/textual/issues/6818)（同根因
家族的「部分刷新裁剪」）。截至 Textual 8.2.8（PyPI 最新）均未修复。

## 做法

替换 ``Compositor._render_chops``：跳过「两侧桶位都没有更高层 widget 认领」的
**内部切点**——这种切点切了也不会让任何 widget 的像素更靠前，只会白白把汉字
劈开。被跳过的桶位塞一个零宽占位 ``Strip``，防止下层 widget 的内容从缝里漏上来。

实现取自 issue #6357 中被两位使用者验证过的社区补丁（kaaass 版，源自 0x7c13 的
PR），本仓只在外面加了三样东西：版本/签名守卫、失败降级、回归用例。

## 边界

* ``apply()`` 幂等；版本或签名不认识就记日志跳过——**打不上最多缺字，不能让 TUI
  起不来**；
* 只覆盖「切分」这条路径；``ChopsUpdate.render_segments`` 在脏区末端裁剪
  （#6818）是另一处，若将来仍偶发缺字再补那条；
* 上游修复后：删掉本模块 + ``app.py`` 里的调用，回归用例的「对照组」会先红。
"""

from __future__ import annotations

import inspect
import logging
from bisect import bisect_left, bisect_right
from typing import TYPE_CHECKING, Callable, Iterable, Mapping, Sequence, cast

import textual
from textual.geometry import Region
from textual.strip import Strip

if TYPE_CHECKING:  # pragma: no cover - 仅供类型检查
    from textual._compositor import Compositor

logger = logging.getLogger(__name__)

__all__ = ["apply", "original_render_chops"]

#: 已确认受影响的 Textual 主版本（7.x 有上游报告，8.2.8 本仓复现；均未修复）。
_AFFECTED_MAJOR_VERSIONS = frozenset({7, 8})

#: 零宽占位：占住被跳过的桶位，但不产出任何字节。
_PLACEHOLDER = Strip([], 0)

#: 补丁前的原始实现（回归用例拿它做「无补丁即失败」的对照）。
_ORIGINAL_RENDER_CHOPS: Callable[..., object] | None = None


def original_render_chops() -> Callable[..., object] | None:
    """返回补丁前的 ``Compositor._render_chops``（未打过补丁时返回 ``None``）。"""
    return _ORIGINAL_RENDER_CHOPS


def _version_is_affected() -> bool:
    """当前 Textual 主版本是否在「已知受影响」名单里。"""
    raw = str(getattr(textual, "__version__", ""))
    try:
        major = int(raw.split(".", 1)[0])
    except (TypeError, ValueError):
        return False
    return major in _AFFECTED_MAJOR_VERSIONS


def _signature_matches(function: Callable[..., object]) -> bool:
    """签名是否仍是 ``(self, crop, is_rendered_line)``（私有 API，升级就可能变）。"""
    try:
        parameters = list(inspect.signature(function).parameters)
    except (TypeError, ValueError):  # 内建/C 实现拿不到签名
        return False
    return parameters == ["self", "crop", "is_rendered_line"]


def _render_chops_without_internal_cuts(
    self: "Compositor",
    crop: Region,
    is_rendered_line: Callable[[int], bool],
) -> Sequence[Mapping[int, Strip]]:
    """``Compositor._render_chops`` 的替代实现：只在必要的切点切分。

    与上游实现的唯一差别：``effective_cuts`` 里剔除了「相邻两个桶位都还没有
    更高层 widget 认领」的内部切点，从而不会在无意义的边界上把双宽字符劈成
    两个空格。语义（谁先画谁赢、桶位按 cut 升序）与上游保持一致。
    """
    cuts = self.cuts
    fromkeys = cast("Callable[[list[int]], dict[int, Strip | None]]", dict.fromkeys)
    chops: list[dict[int, Strip | None]] = [fromkeys(cut_set[:-1]) for cut_set in cuts]

    renders = self._get_renders(crop)
    intersection = Region.intersection
    find_left = bisect_left
    find_right = bisect_right

    for region, clip, strips in renders:
        render_region = intersection(region, clip)
        render_x = render_region.x
        first_cut, last_cut = render_region.column_span

        for y, strip in zip(render_region.line_range, strips, strict=False):
            if not is_rendered_line(y):
                continue

            chops_line = chops[y]
            line_cuts = cuts[y]
            # 只保留落在本次渲染区间内的切点（等价于上游的列表推导，改用二分）。
            final_cuts = line_cuts[
                find_left(line_cuts, first_cut) : find_right(line_cuts, last_cut)
            ]
            if len(final_cuts) < 2:
                continue

            get_chop = chops_line.get

            # 相邻桶位有一侧已被更高层 widget 认领 ⇒ 这个切点必须切（否则会盖掉别人）；
            # 两侧都空 ⇒ 切了也没人受益，只会把跨越切点的宽字符劈开，故跳过。
            effective_cuts = [final_cuts[0]]
            for index in range(1, len(final_cuts) - 1):
                if (
                    get_chop(final_cuts[index - 1]) is not None
                    or get_chop(final_cuts[index]) is not None
                ):
                    effective_cuts.append(final_cuts[index])
            effective_cuts.append(final_cuts[-1])

            divided: Iterable[Strip] = strip.divide(
                [cut - render_x for cut in effective_cuts[1:]]
            )
            divided_iter = iter(divided)
            effective_index = 0
            for cut in final_cuts[:-1]:
                is_leader = (
                    effective_index < len(effective_cuts) - 1
                    and cut == effective_cuts[effective_index]
                )
                if is_leader:
                    piece = next(divided_iter, None)
                    if piece is None:  # 理论上不会发生：divide 的段数与切点数对应
                        break
                    effective_index += 1
                    if get_chop(cut) is None:
                        chops_line[cut] = piece
                elif get_chop(cut) is None:
                    # 被跳过的内部切点也要占位，否则下层 widget 会从这个缝里漏出来。
                    chops_line[cut] = _PLACEHOLDER

    return cast("Sequence[Mapping[int, Strip]]", chops)


def apply() -> bool:
    """打补丁（幂等）。返回 ``True`` 表示补丁处于生效状态。

    失败一律降级：记一条日志、返回 ``False``，绝不抛异常——补丁失效的后果只是
    「可能又缺字」，不该把 TUI 拖死。
    """
    global _ORIGINAL_RENDER_CHOPS

    from textual._compositor import Compositor

    if getattr(Compositor, "_render_chops", None) is _render_chops_without_internal_cuts:
        return True  # 已经打过了（幂等）

    if not _version_is_affected():
        logger.info(
            "跳过 CJK 合成器补丁：Textual %s 不在已知受影响版本 %s 内",
            getattr(textual, "__version__", "?"),
            sorted(_AFFECTED_MAJOR_VERSIONS),
        )
        return False

    current = getattr(Compositor, "_render_chops", None)
    if current is None or not _signature_matches(current):
        logger.warning(
            "跳过 CJK 合成器补丁：Textual %s 的 _render_chops 签名已变（toast 中文可能缺字）",
            getattr(textual, "__version__", "?"),
        )
        return False

    if _ORIGINAL_RENDER_CHOPS is None:
        _ORIGINAL_RENDER_CHOPS = current

    Compositor._render_chops = _render_chops_without_internal_cuts  # type: ignore[method-assign]
    # 必须是 DEBUG：``apply()`` 由 ``BrocaTUIApp.__init__`` 调用，而终端隔离
    # （``terminal_output_guard``，摘掉 loguru 的 stderr sink）只在 ``run()`` 里进 ——
    # 这条日志打在隔离**之前**，INFO 级会径直写到终端主屏，Textual 退出还原主屏后
    # 用户就看见命令行上多了一行「17:01:45 | INFO | ... 已对 Textual 8.2.8 启用
    # CJK 双宽字符合成器补丁」。补丁生效属于内部细节，落 DEBUG 足够：
    # ``log_level=DEBUG`` 时文件日志（agent.log）里照样查得到。
    logger.debug(
        "已对 Textual %s 启用 CJK 双宽字符合成器补丁（上游 #6357）",
        getattr(textual, "__version__", "?"),
    )
    return True
