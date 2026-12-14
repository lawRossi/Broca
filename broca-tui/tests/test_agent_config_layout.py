"""Agent 配置弹窗的**布局几何**回归（对齐 Web `AgentConfigDialog.vue`）。

`test_agent_config_dialog.py` 守的是「7 个分区 + 字段集 + 保存语义」这些**功能**合同；
本文件守**布局**，并且一律用几何判据（`region` / `styles`），不用「类名存在」——
否则把结构改回去、样式断言照样绿。

| 合同 | 判据 |
|---|---|
| 分区 = 卡片 | 每个 `.config-section` 有 `round` 边框、底色与弹窗底色不同、左右有内边距 |
| 标题不与字段粘连 | 标题行底部 ≤ 第一个字段标签的 y |
| 两列栅格 | LLM / 基本信息 / 记忆(2×2) / 压缩(2×2，两种策略下都是) 的成对字段 y 相同、x 递增 |
| 标签在上 | 字段标签在控件上方 1 行、左边缘对齐、不再带「（只读）」类后缀 |
| 长标签单行 | `快照跟踪（undo 恢复文件）` 等标签高度 = 1（折行才会变 2） |
| 批量按钮 | `Tools`/`Skills` 标签与「全选/全不选」同一行、靠右、无边框、高 1 行 |
| 页脚 | 左「关闭」右「保存」，保存是主色实心且带整框边框 |
| 文本域行数 | MCP 3 行 / System Prompt 6 行 / Environment 3 行（+2 行边框） |
| 只读与占位 | 只读仍不可编辑；「留空=全局」用占位表达（标签不再写死） |
| 错误位置 | 默认不占位；有文案时在标题下方、第一张卡片上方 |

测试必须用**生产 CSS**（`theme/app.tcss` + 弹窗 `DEFAULT_CSS` 两层）才量得准：
`CSS_PATH` 样式层会压掉 `DEFAULT_CSS` 里的同名声明（标签 padding、按钮 min-width 等），
只用 `ThemedApp` 挂弹窗会得到一个「看起来对齐了」的假绿。
"""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any, AsyncIterator

import pytest
from textual.widgets import Button, Input, Select, Static, TextArea

from broca_tui.app import BrocaTUIApp
from broca_tui.widgets.dialogs.agent_config import AgentConfigDialog

pytestmark = pytest.mark.asyncio

AGENT = {
    "agent_id": "agent-main",
    "session_id": "sess-alpha",
    "name": "Broca",
    "role": "main",
    "workspace": "/tmp/ws-alpha",
    "agent_config": {},
}


def _current(app: BrocaTUIApp) -> Any:
    return next(
        (s for s in app.screen_stack if isinstance(s, AgentConfigDialog)), None
    )


async def _wait_ready(pilot, dialog: AgentConfigDialog) -> None:
    """等 on_mount 的取数完成（provider/model/tools/skills/config 都到位）。"""
    for _ in range(80):
        try:
            if dialog.query_one("#config-skills").option_count > 0:
                break
        except Exception:  # 还没 mount 完
            pass
        await pilot.pause(0.05)
    await pilot.pause(0.2)


@asynccontextmanager
async def _open_dialog(
    size: tuple[int, int] = (140, 140),
) -> AsyncIterator[tuple[BrocaTUIApp, Any, AgentConfigDialog]]:
    """打开弹窗并等取数完成，产出 (app, pilot, dialog)。"""
    app = BrocaTUIApp()
    async with app.run_test(size=size) as pilot:
        # 必须在 App 挂载**之后**再 push（生产路径是用户点 Agent 卡片时
        # `push_screen_wait`）：在 `on_mount` 里 push 出来的弹窗拿不到完整的
        # 样式层（`Button.-style-default` 的 tall 边框会盖住 `.config-link-btn`
        # 的 `border: none`），量出来的是假样式。
        await pilot.pause(0.2)
        await app.push_screen(AgentConfigDialog(dict(AGENT)))
        dialog = _current(app)
        assert isinstance(dialog, AgentConfigDialog), "配置弹窗没被 push"
        await _wait_ready(pilot, dialog)
        yield app, pilot, dialog


def _sections(dialog: AgentConfigDialog) -> list:
    return list(dialog.query(".config-section"))


def _field(selector: str, dialog: AgentConfigDialog):
    """控件所在的「字段/行」容器（`.config-field` 或 `.config-row`）。"""
    return dialog.query_one(selector).parent


def _label_of(selector: str, dialog: AgentConfigDialog):
    return _field(selector, dialog).query_one("Label")


def _text(widget) -> str:
    return str(widget.render())


def _token(app: BrocaTUIApp, name: str) -> str:
    """当前主题里某个变量的实际色值（私有 `broca-*` 在 variables，原生在色表里）。"""
    theme = app.current_theme
    if name in theme.variables:
        return str(theme.variables[name]).lower()
    return str(theme.to_color_system().generate()[name]).lower()


def _assert_same_row(first, second, name: str) -> None:
    assert first.region.y == second.region.y, f"{name} 的两个字段不在同一行"
    assert second.region.x > first.region.right, f"{name} 的两个字段不是左右分列"


# ---------------------------------------------------------------------------
# 1. 分区 = 卡片
# ---------------------------------------------------------------------------


async def test_sections_are_cards(offline_backend):
    """7 个分区各自是圆角卡片，底色与弹窗底色不同（否则只剩一圈边框）。"""
    async with _open_dialog() as (app, _pilot, dialog):
        sections = _sections(dialog)
        assert len(sections) == 7

        dialog_bg = dialog.query_one(".dialog").styles.background
        for section in sections:
            assert section.styles.border_top[0] == "round", "分区必须是圆角卡片边框"
            assert section.styles.background != dialog_bg, (
                "卡片底色必须与弹窗底色可区分"
            )
            assert section.styles.padding.left >= 1, "卡片要有左右内边距"
        # 卡片底色 = Web 的 surface-raised（= $panel），不是写死的灰阶
        assert sections[0].styles.background.hex.lower() == _token(app, "panel")


async def test_section_title_not_stuck_to_first_field(offline_backend):
    """标题行与第一个字段标签之间必须隔开（重构前两者挤在同一行）。"""
    async with _open_dialog() as (_app, _pilot, dialog):
        for section in _sections(dialog):
            header = section.query_one(".config-section-header")
            labels = list(section.query(".config-field-label")) or list(
                section.query(".config-row > Label")
            )
            assert labels, f"{section.id} 没有字段标签"
            assert header.region.y < labels[0].region.y, f"{section.id} 标题与字段粘连"


# ---------------------------------------------------------------------------
# 2. 两列栅格 + 标签在上
# ---------------------------------------------------------------------------


async def test_llm_and_basic_sections_use_two_column_grid(offline_backend):
    """Provider|Model、Name|Role 同排两列（Web 是 `repeat(2, minmax(0,1fr))`）。"""
    async with _open_dialog() as (_app, _pilot, dialog):
        for left, right, name in (
            ("#provider-select", "#model-select", "LLM"),
            ("#config-name", "#config-role", "基本信息"),
        ):
            first = _field(left, dialog)
            second = _field(right, dialog)
            _assert_same_row(first, second, name)
            delta = abs(first.region.width - second.region.width)
            assert delta <= 1, f"{name} 两列宽度不等（差 {delta}）"


async def test_memory_section_is_two_by_two(offline_backend):
    """持久化记忆的 4 个阈值是 2 行 × 2 列。"""
    async with _open_dialog() as (_app, _pilot, dialog):
        fields = [
            _field(selector, dialog)
            for selector in (
                "#config-min-messages-init",
                "#config-min-messages-update",
                "#config-steps-between-updates",
                "#config-freshness-days",
            )
        ]
        assert len({f.region.y for f in fields}) == 2, "记忆分区应是 2 行"
        _assert_same_row(fields[0], fields[1], "记忆第 1 行")
        _assert_same_row(fields[2], fields[3], "记忆第 2 行")
        assert fields[2].region.y > fields[0].region.y, "第 2 行必须在第 1 行下方"


async def test_compact_section_is_two_by_two(offline_backend):
    """压缩分区是 2 行 × 2 列：策略|阈值 / 百分比|保留Step（与 Web 栅格同构）。"""
    async with _open_dialog() as (_app, _pilot, dialog):
        strategy = _field("#compact-strategy", dialog)
        threshold = _field("#compact-trunc-threshold", dialog)
        percentage = _field("#compact-trunc-percentage", dialog)
        keep = _field("#compact-keep-steps", dialog)

        _assert_same_row(strategy, threshold, "压缩第 1 行")
        _assert_same_row(percentage, keep, "压缩第 2 行")
        assert percentage.region.y > strategy.region.y, "压缩分区必须是 2 行"

        # session_memory 策略下「滑动窗口保留 Turn 数」不占格（否则第 1 行会被拉宽）
        assert _field("#compact-sliding-turns", dialog).display is False
        delta = abs(strategy.region.width - threshold.region.width)
        assert delta <= 1, f"压缩两列宽度不等（差 {delta}）"


async def test_compact_grid_stays_two_by_two_after_strategy_switch(offline_backend):
    """切到 sliding_window 后仍是 2×2（隐藏项让位，后面的字段自动补位）。"""
    async with _open_dialog() as (_app, pilot, dialog):
        dialog.query_one("#compact-strategy").value = "sliding_window"
        await pilot.pause()

        strategy = _field("#compact-strategy", dialog)
        sliding = _field("#compact-sliding-turns", dialog)
        threshold = _field("#compact-trunc-threshold", dialog)
        percentage = _field("#compact-trunc-percentage", dialog)

        assert sliding.display is True, "切到 sliding_window 应显示「滑动窗口保留 Turn 数」"
        assert _field("#compact-keep-steps", dialog).display is False
        _assert_same_row(strategy, sliding, "压缩第 1 行（sliding）")
        _assert_same_row(threshold, percentage, "压缩第 2 行（sliding）")


async def test_field_label_sits_above_its_control(offline_backend):
    """字段标签在控件**上方**且左边缘对齐（重构前是「标签左、控件右」）。"""
    async with _open_dialog() as (_app, _pilot, dialog):
        for selector in (
            "#provider-select",
            "#config-name",
            "#config-mcp",
            "#compact-trunc-threshold",
        ):
            label = _label_of(selector, dialog)
            control = dialog.query_one(selector)
            text = _text(label)
            assert label.region.y < control.region.y, f"{selector} 标签不在控件上方"
            assert label.region.x == control.region.x, f"{selector} 标签与控件左边缘不齐"
            assert "（只读）" not in text and "（空=全局）" not in text, (
                f"{selector} 标签不该再用括号说明只读/全局：{text!r}"
            )


async def test_long_labels_stay_single_line(offline_backend):
    """行为开关里的长标签必须单行（宽度固定 26 列时会被折成 2 行）。"""
    async with _open_dialog() as (_app, _pilot, dialog):
        for selector, expected in (
            ("#sw-snapshot-tracking", "快照跟踪（undo 恢复文件）"),
            ("#config-max-parallel", "最大并行工具数"),
        ):
            label = _label_of(selector, dialog)
            assert label.region.height == 1, f"{selector} 的标签折行了：{_text(label)!r}"
            assert _text(label) == expected, (
                f"{selector} 标签文案与 Web 不一致：{_text(label)!r}"
            )


async def test_two_columns_survive_narrow_terminal(offline_backend):
    """100 列终端下两列仍成立（Web 固定两列，不做断点）。"""
    async with _open_dialog(size=(100, 40)) as (_app, _pilot, dialog):
        provider = _field("#provider-select", dialog)
        model = _field("#model-select", dialog)
        _assert_same_row(provider, model, "窄终端 LLM")
        assert min(provider.region.width, model.region.width) >= 20, (
            f"窄终端下列宽过窄：{provider.region.width}/{model.region.width}"
        )


# ---------------------------------------------------------------------------
# 3. 工具与技能的批量按钮
# ---------------------------------------------------------------------------


async def test_tools_batch_buttons_share_label_row(offline_backend):
    """「全选 / 全不选」与 `Tools` 标签同一行、在右端、且是没有残边的文本按钮。"""
    async with _open_dialog() as (_app, _pilot, dialog):
        labels = {
            _text(lbl): lbl for lbl in dialog.query(".config-label-row > Label")
        }
        for label_text, selectors in (
            ("Tools", ("#btn-tools-all", "#btn-tools-none")),
            ("Skills", ("#btn-skills-all", "#btn-skills-none")),
        ):
            label = labels[label_text]
            for selector in selectors:
                button = dialog.query_one(selector, Button)
                assert button.region.y == label.region.y, f"{selector} 不在标签行"
                assert button.region.x > label.region.x + len(label_text), (
                    f"{selector} 没有靠右排"
                )
                assert button.region.height == 1, f"{selector} 被裁成多行（边框残边）"
                assert button.styles.border_top[0] in ("", None), (
                    f"{selector} 仍有边框（会渲染成 `▔▔▁▁` 残边）"
                )
                assert button.styles.min_width.value == 0, (
                    f"{selector} 的 min-width 没写回（全局 `Button {{ min-width: 8 }}`）"
                )


# ---------------------------------------------------------------------------
# 4. 页脚
# ---------------------------------------------------------------------------


async def test_footer_order_and_primary_save(offline_backend):
    """页脚左「关闭」右「保存」，保存是主色实心（与 Web 页脚同序同义）。"""
    async with _open_dialog() as (app, _pilot, dialog):
        cancel = dialog.query_one("#btn-cancel", Button)
        save = dialog.query_one("#btn-save", Button)
        assert cancel.region.x < save.region.x, "「关闭」必须在「保存」左边"
        assert save.region.y == cancel.region.y, "两个按钮必须在同一行"
        assert save.region.height == cancel.region.height, "两个按钮必须同高"
        assert save.styles.background.hex.lower() == _token(app, "broca-primary-600"), (
            "保存按钮必须是主色实心"
        )
        assert save.styles.border_top[0] == "solid", (
            "保存按钮要有整框边框（不是只剩上下两条）"
        )


# ---------------------------------------------------------------------------
# 5. 文本域行数 / 只读 / 占位
# ---------------------------------------------------------------------------


async def test_textareas_match_web_rows(offline_backend):
    """MCP 3 行、System Prompt 6 行、Environment 3 行（tall 边框再占 2 行）。"""
    async with _open_dialog() as (_app, _pilot, dialog):
        for selector, expected in (
            ("#config-mcp", 5),
            ("#config-system-prompt", 8),
            ("#config-environment", 5),
        ):
            widget = dialog.query_one(selector, TextArea)
            assert widget.region.height == expected, (
                f"{selector} 高度 {widget.region.height}，应为 {expected}（正文 + 2 行边框）"
            )


async def test_readonly_semantics_and_global_placeholders(offline_backend):
    """只读不靠标签文案表达；「留空 = 跟随全局」用占位表达。"""
    async with _open_dialog() as (_app, _pilot, dialog):
        assert dialog.query_one("#config-name", Input).disabled is True
        assert dialog.query_one("#config-role", Input).disabled is True
        assert dialog.query_one("#config-environment", TextArea).read_only is True

        assert _text(_label_of("#config-name", dialog)) == "Name"
        assert _text(_label_of("#config-role", dialog)) == "Role"
        assert _text(_label_of("#config-environment", dialog)) == "Environment"

        assert _text(_label_of("#sel-tool-exec-mode", dialog)) == "工具执行方式"
        tool_exec = dialog.query_one("#sel-tool-exec-mode", Select)
        assert tool_exec.prompt == "全局"
        assert tool_exec._allow_blank is True, "清空后仍要能表达「跟随全局」"
        assert dialog.query_one("#config-max-parallel", Input).placeholder == "全局"
        assert dialog.query_one("#config-mcp", TextArea).placeholder == "[]"


# ---------------------------------------------------------------------------
# 6. 错误提示位置
# ---------------------------------------------------------------------------


async def test_error_hidden_by_default_and_shown_above_first_card(offline_backend):
    """无文案时不占位；有文案时出现在标题下方、第一张卡片上方（Web 同位置）。"""
    async with _open_dialog() as (_app, pilot, dialog):
        error = dialog.query_one("#config-error", Static)
        first_card = _sections(dialog)[0]
        assert error.display is False, "没有错误时不该占一行空白"

        dialog._set_error("Agent name is required.")
        await pilot.pause()

        assert error.display is True
        assert error.region.y < first_card.region.y, "错误文案必须在第一张卡片上方"
        assert error.region.y > dialog.query_one(".dialog-title").region.y
        assert "Agent name is required." in _text(error)
