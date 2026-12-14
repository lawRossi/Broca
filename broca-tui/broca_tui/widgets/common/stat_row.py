"""「标签 + 数值」统计行原语（可复用，支持「大于 0 即危险色」高亮）。

**为什么单独成模块**：右栏原先有一段内建 Message Statistics（`info_stats_section.py`），
其中「Tool Call Errors > 0 用危险色、= 0 用常规色」是**既有渲染语义**，由
`tests/test_info_sidebar_stats_style.py` 两条用例固化（源起 Textual 8 把
``styles.color = ""`` 解析成白色、导致「0 错时数字变白像消失」的静默回归）。

Phase 2 删除内建统计（统计改由 Phase 4 的 message-stats 插件提供），但这条语义
**不能跟着一起删**（G4 / F9）。因此把整行原语收敛到这里：

- 核心不再渲染任何统计，也不再请求 ``/stats``；
- 插件卡片（Phase 4）直接 ``StatRow("Tool Call Errors", 0, positive_is_error=True)``，
  复用同一份高亮语义；
- 两条渲染回归跟着搬到 ``tests/test_stat_highlight.py``，指向本原语而不是即将删除的侧栏。
"""

from __future__ import annotations

from textual.app import ComposeResult
from textual.containers import Horizontal
from textual.widgets import Label

__all__ = ["StatRow"]


class StatRow(Horizontal):
    """一行统计：左边标签、右边数值；``positive_is_error`` 时数值 > 0 转为危险色。

    Attributes:
        value: 当前数值（``int`` 或已格式化字符串）。
    """

    DEFAULT_CSS = """
    StatRow {
        height: 1;
        width: 1fr;
        padding: 0 1;
    }
    StatRow .stat-row-label {
        width: 1fr;
        color: $broca-gray-600;
    }
    StatRow .stat-row-value {
        width: auto;
        color: $broca-gray-800;
        text-style: bold;
    }
    StatRow .stat-row-value.error {
        color: $error;
    }
    """

    def __init__(
        self,
        label: str,
        value: int | str = 0,
        *,
        positive_is_error: bool = False,
        value_id: str | None = None,
        **kwargs,
    ) -> None:
        """Initialize the row.

        Args:
            label: 左侧标签文案。
            value: 初始数值。
            positive_is_error: 数值 > 0 时是否用危险色（Tool Call Errors 这类）。
            value_id: 值 Label 的 widget id（插件卡片可能需要按 id 定位）。
        """
        super().__init__(**kwargs)
        self._label_text = label
        self._positive_is_error = positive_is_error
        self._value_id = value_id
        self.value = value

    def compose(self) -> ComposeResult:
        yield Label(self._label_text, classes="stat-row-label")
        # 用 CSS 类而不是内联 styles.color：Textual 8 里把 color 设成空值会被
        # 解析成白色，覆盖掉 CSS 的默认色（这正是当年那条回归的来源）。
        yield Label(
            str(self.value),
            classes=self._value_classes(),
            id=self._value_id,
        )

    def _value_classes(self) -> str:
        is_error = self._positive_is_error and _as_int(self.value) > 0
        return "stat-row-value error" if is_error else "stat-row-value"

    def _value_label(self) -> Label | None:
        try:
            return self.query_one(".stat-row-value", Label)
        except Exception:
            return None

    def set_value(self, value: int | str) -> None:
        """更新数值并按需切换危险色。"""
        self.value = value
        label = self._value_label()
        if label is None:
            return
        label.update(str(value))
        label.set_class(
            self._positive_is_error and _as_int(value) > 0,
            "error",
        )


def _as_int(value: int | str) -> int:
    """把数值安全地转成 int（非数字按 0 处理，不让显示逻辑抛异常）。"""
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, int):
        return value
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return 0
