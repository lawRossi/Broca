"""回归：Textual 合成器不许把双宽（CJK）字符切成空格。

用户报的现象：TUI 的 toast 一弹出来**中文中间缺字**（ASCII 不受影响），
终端拖宽/拖窄后缺字的位置还会变。

根因不在终端、不在字体，而是 Textual 的合成器（上游缺陷，截至 8.2.8 未修）：

* ``Compositor._render_chops`` 会按「这一行上所有 widget 的左右边界」
  （``Compositor.cuts``）把每一行切成若干 chop，再逐段写进终端；
* 切段粒度是**单元格**，而 ``Strip.divide`` → Rich ``Segment.split_cells``
  会把跨切点的双宽字符替换成两个空格：
  ``Segment("创建会话失败").split_cells(3) -> ("创 ", " 会话失败")``；
* toast 是浮层，别的 widget 的边界正好落在它的文字中间 ⇒ 那个汉字消失。

补丁见 :mod:`broca_tui.patches.textual_cjk`。本文件守三件事：

1. **切分不许吃掉汉字**：一个落在汉字中间的切点，不得改变这一行的文字
   （``test_cut_inside_wide_char_keeps_text``）；
2. **真实 toast 场景**：三栏布局（右栏边界落在 toast 正文中间）时，toast 正文
   必须逐字完好（``test_toast_body_survives_column_edge``）——这条就是用户
   报的现象；
3. **场景仍然有效**：撤掉补丁之后同一个场景**必须坏掉**
   （``test_scenario_still_breaks_without_patch``）。没有这条，「打补丁后正常」
   可能只是因为场景压根没触发缺陷；上游修好之后这条会先红，提醒我们删补丁。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.widgets import Static
from textual.widgets._toast import Toast

from broca_tui.patches import textual_cjk
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio

CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")

#: 被测文字：全是双宽汉字（外加一个全角冒号），任何一个字被吃掉都能看出来。
CJK_TEXT = "创建会话失败：后端未返回"

#: toast 文案（比 toast 宽度长 ⇒ 会折行 ⇒ 首行必然跨过右栏边界）。
TOAST_MESSAGE = "工具调用超时，已中止本次执行，请检查网络连接与服务配置后重试"

#: 模拟真实 TUI 的三栏宽度：左栏 24 + 中栏 73 + 右栏 23 = 120。
#: 右栏左边界因此在第 97 列；toast 左边界是第 58 列 ⇒ 切点落在这行的第 39 格，
#: 是奇数 ⇒ 正好切在一个汉字的**中间**（偶数则切在起笔处，不会触发缺陷）。
LEFT_WIDTH = 24
RIGHT_WIDTH = 23
SCREEN_WIDTH = 120
RIGHT_COLUMN_LEFT = SCREEN_WIDTH - RIGHT_WIDTH


@pytest.fixture(scope="module", autouse=True)
def _patch_applied() -> bool:
    """整份用例都要求补丁生效；打不上直接红（版本守卫/签名不匹配会在这里暴露）。"""
    assert textual_cjk.apply(), (
        "CJK 合成器补丁未生效：Textual 版本不在已知受影响名单，或 _render_chops 签名已变"
    )
    return True


async def _wait_for(pilot, predicate, attempts: int = 40) -> bool:
    for _ in range(attempts):
        if predicate():
            return True
        await pilot.pause(0.05)
    return predicate()


class _SingleCutHost(ThemedApp):
    """下层 widget 在第 5 列有一道边界，上层显示中文：切点落在汉字中间。

    ``#edge`` 放在下层且只有 1 列文字：它不遮挡上层，#text 会整行盖住它，
    但只要它存在，第 5 列就是这一行的一个切点。
    """

    CSS_PATH = CSS_PATH
    CSS = """
    Screen { layers: below above; }
    #text { layer: above; width: 40; height: 1; }
    #edge { layer: below; offset: 5 0; width: 3; height: 1; }
    """

    def compose(self) -> ComposeResult:
        yield Static(CJK_TEXT, id="text")
        yield Static("x", id="edge")


class _ThreeColumnHost(ThemedApp):
    """贴近真实 TUI 的三栏布局 + 右侧详情栏（它的左边界落在 toast 正文中间）。"""

    CSS_PATH = CSS_PATH
    CSS = f"""
    Horizontal {{ height: 1fr; }}
    #left {{ width: {LEFT_WIDTH}; }}
    #main {{ width: 1fr; }}
    #right {{ width: {RIGHT_WIDTH}; }}
    """

    def compose(self) -> ComposeResult:
        with Horizontal():
            with Vertical(id="left"):
                yield Static("会话列表")
            with Vertical(id="main"):
                yield Static("这是聊天记录正文内容，用来模拟 Toast 覆盖在中文之上的情况。")
            with Vertical(id="right"):
                yield Static("详情")


def _line_text(app, y: int) -> str:
    """取合成器算出来的第 ``y`` 行文字（chop 拼回来的结果，等价于终端上的画面）。"""
    strips = app.screen._compositor.render_strips()
    return strips[y].text.rstrip()


def _toast_body_text(app, toast: Toast) -> str:
    """把 toast 区域内的几行拼起来，去掉左边那道 ``▌`` 与所有空白，便于逐字比对。"""
    region = toast.region
    strips = app.screen._compositor.render_strips()
    raw = "".join(
        strips[y].text[region.x : region.x + region.width]
        for y in range(region.y, region.y + region.height)
    )
    return raw.replace("▌", "").replace(" ", "")


async def test_cut_inside_wide_char_keeps_text() -> None:
    """切点落在汉字中间时，这一行文字必须逐字完好。"""
    app = _SingleCutHost()
    async with app.run_test(size=(60, 6)) as pilot:
        await pilot.pause()

        cuts = app.screen._compositor.cuts[0]
        assert 5 in cuts, f"用例前提不成立：第 5 列不是切点（cuts={cuts}）"

        assert _line_text(app, 0) == CJK_TEXT, (
            "切点落在汉字中间后文字被改写了 —— Textual 合成器把双宽字符切成了两个空格"
        )


async def test_toast_body_survives_column_edge() -> None:
    """用户报的现象：右栏边界穿过 toast 正文时，toast 不许缺字。"""
    app = _ThreeColumnHost()
    async with app.run_test(size=(SCREEN_WIDTH, 40), notifications=True) as pilot:
        app.notify(TOAST_MESSAGE, severity="error", timeout=30, markup=False)
        assert await _wait_for(pilot, lambda: bool(list(app.screen.query(Toast)))), (
            "toast 没挂上来，用例前提不成立"
        )
        toast = list(app.screen.query(Toast))[0]
        await pilot.pause()

        cuts = app.screen._compositor.cuts[toast.region.y + 1]
        assert RIGHT_COLUMN_LEFT in cuts, (
            f"用例前提不成立：右栏左边界 {RIGHT_COLUMN_LEFT} 不是 toast 行上的切点（cuts={cuts}）"
        )
        offset = RIGHT_COLUMN_LEFT - toast.region.x
        assert offset % 2 == 1, (
            f"用例前提不成立：切点落在第 {offset} 格（偶数＝汉字起笔处），"
            f"不会触发缺陷；toast.x={toast.region.x}，请调整 RIGHT_WIDTH"
        )

        body = _toast_body_text(app, toast)
        assert body == TOAST_MESSAGE.replace(" ", ""), (
            "toast 正文缺字 —— 合成器在第 "
            f"{RIGHT_COLUMN_LEFT} 列切断了双宽字符（期望 {TOAST_MESSAGE!r}，实际 {body!r}）"
        )


async def test_production_app_actually_applies_patch() -> None:
    """生产入口必须真的调 ``apply()``——补丁写了没人调，等于没修。"""
    source = (Path(__file__).parent.parent / "broca_tui" / "app.py").read_text(
        encoding="utf-8"
    )
    assert "textual_cjk.apply()" in source, (
        "BrocaTUIApp.__init__ 里的 textual_cjk.apply() 被删了：toast 中文缺字会复发"
    )


async def test_scenario_still_breaks_without_patch() -> None:
    """对照组：撤掉补丁后同一场景**必须**坏掉，否则上面两条用例是假绿。"""
    from textual._compositor import Compositor

    original = textual_cjk.original_render_chops()
    assert original is not None, "补丁没保存原始实现，无法做对照"

    Compositor._render_chops = original  # type: ignore[method-assign]
    try:
        app = _SingleCutHost()
        async with app.run_test(size=(60, 6)) as pilot:
            await pilot.pause()
            rendered = _line_text(app, 0)
            assert rendered != CJK_TEXT, (
                "撤掉补丁后文字仍然完好 —— 说明该场景已不再触发上游缺陷"
                "（可能 Textual 已修复，请重新评估 broca_tui/patches/textual_cjk.py 是否还需要）"
            )
            assert "会" not in rendered, f"预期「会」被切成空格，实际 {rendered!r}"
    finally:
        assert textual_cjk.apply(), "恢复补丁失败"


async def test_apply_logs_at_debug_not_info(caplog, monkeypatch) -> None:
    """``apply()`` 不许在 INFO 级别打日志 —— 那一行会漏到命令行上。

    用户可见的现象：TUI 退出后，命令行上多出一行
    ``17:01:45 | INFO | broca.logging_config:emit:173 - 已对 Textual 8.2.8 启用
    CJK 双宽字符合成器补丁``。原因是 ``apply()`` 由 ``BrocaTUIApp.__init__`` 调用，
    而终端隔离（``terminal_output_guard`` 摘掉 loguru 的 stderr sink）只在 ``run()``
    里进 —— 隔离之前打出的 INFO 会径直写到终端主屏，Textual 退出还原主屏时就露出来了。
    补丁生效只是内部细节，落 DEBUG（``log_level=DEBUG`` 时文件日志仍可查）。
    """
    import logging as _logging

    from textual._compositor import Compositor

    original = textual_cjk.original_render_chops()
    assert original is not None, "补丁没保存原始实现，用例前提不成立"
    # 还原成补丁前的实现 → 下一次 apply() 会真的重新打一遍（会走「已启用」日志分支）
    monkeypatch.setattr(Compositor, "_render_chops", original)

    with caplog.at_level(_logging.DEBUG, logger=textual_cjk.__name__):
        assert textual_cjk.apply() is True

    records = [r for r in caplog.records if r.name == textual_cjk.__name__]
    assert records, "补丁重新应用后没有任何日志，级别断言会落空"
    leaked = [(r.levelname, r.getMessage()) for r in records if r.levelno >= _logging.INFO]
    assert not leaked, f"这些日志会漏到 TUI 之外的命令行上：{leaked}"
