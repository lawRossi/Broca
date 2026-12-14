"""``ConfigFormPanel`` 的查询/断言辅助（``QueryMixin``）。

这些全是**只读或模拟输入**的辅助方法，给验收测试和同一文件内的渲染代码用：

* 读：``field_rows`` / ``control`` / ``has_control`` / ``input_value`` / ``text_of`` /
  ``error_text`` / ``status_text`` / ``count_text``；
* 写（模拟用户操作，绕过 UI 事件）：``set_input`` / ``set_text`` / ``set_switch`` /
  ``set_select``。

拆分原因：单文件 ≤500 行的架构门禁。这里**不能**出现 ``@on(...)`` 处理器 —— Textual
的元类只在「类自己的 ``__dict__``」里登记处理器，普通 mixin 会被静默丢弃（见
``base.py`` 的「控件事件」注释）。
"""

from __future__ import annotations

from typing import Any

from textual.widgets import Select, Static, TextArea

from broca_tui.core.settings_spec import parse_json_object, parse_lines

__all__ = ["QueryMixin"]


class QueryMixin:
    """按控件 id 片段读值 / 写值（id 生成规则见 ``base.ConfigFormPanel.wid``）。"""

    # -- 查询与断言辅助 ---------------------------------------------------

    def field_rows(self) -> list[Any]:
        """当前挂着的表单块（验收断言用）。"""
        try:
            return list(self.query(f"#cfg-{self.id_prefix}-fields > *"))
        except Exception:  # pragma: no cover - 已卸载
            return []

    def control(self, key: str) -> Any:
        """按 id 片段取控件（``key`` 即 ``set_input`` 用的同一套写法）。"""
        return self.query_one(f"#{self.wid(key)}")

    def has_control(self, key: str) -> bool:
        """某个控件当前是否渲染在界面上（条件字段显隐的断言用）。"""
        try:
            self.control(key)
        except Exception:
            return False
        return True

    def input_value(self, key: str) -> str:
        """读某个输入控件的当前文本（验收断言用）。"""
        return str(self.control(key).value)

    def set_input(self, key: str, value: str) -> None:
        """写某个输入控件（验收断言模拟用户输入）。"""
        widget = self.control(key)
        widget.value = value  # type: ignore[attr-defined]
        entry = self._specs.get(widget.id or "")
        if entry is not None:
            spec, wire = entry
            self._apply_text(widget.id or "", spec, wire, value)

    def text_of(self, key: str) -> str:
        """读任意控件（Input / TextArea / Select）的值文本。"""
        widget = self.control(key)
        if isinstance(widget, TextArea):
            return widget.text
        if isinstance(widget, Select):
            return str(widget.value)
        return str(getattr(widget, "value", ""))

    def set_text(self, key: str, value: str) -> None:
        """写任意控件（TextArea 走文本，其余走 ``set_input``）。"""
        widget = self.control(key)
        if not isinstance(widget, TextArea):
            self.set_input(key, value)
            return
        widget.text = value
        widget_id = widget.id or ""
        entry = self._specs.get(widget_id)
        if entry is None:
            return
        spec, wire = entry
        if spec.kind == "lines":
            self.set_value(wire, parse_lines(value) or None)
            return
        if not value.strip():
            self._parse_errors.pop(widget_id, None)
            self.set_value(wire, None)
            return
        try:
            self.set_value(wire, parse_json_object(value, spec.label))
            self._parse_errors.pop(widget_id, None)
        except ValueError as exc:
            self._parse_errors[widget_id] = str(exc)
            self.refresh_status()

    def set_switch(self, key: str, value: bool) -> None:
        """切换某个开关（验收断言模拟用户点击）。"""
        widget = self.control(key)
        widget.value = value  # type: ignore[attr-defined]
        entry = self._specs.get(widget.id or "")
        if entry is not None:
            _, wire = entry
            self.set_value(wire, bool(value))

    def set_select(self, key: str, value: Any) -> None:
        """选择某个下拉项（验收断言模拟用户选择）。"""
        widget = self.control(key)
        widget.value = value
        entry = self._specs.get(widget.id or "")
        if entry is not None:
            _, wire = entry
            self.set_value(wire, None if value in (None, "", Select.NULL) else value)

    def error_text(self) -> str:
        """当前错误文案（验收断言用）。"""
        return str(self._static_text(self.wid("error")))

    def status_text(self) -> str:
        """当前状态文案（「有未保存的修改」「已保存」）。"""
        return str(self._static_text(self.wid("status")))

    def count_text(self) -> str:
        """工具栏统计文案（LLM 分区的「N 个提供商 · M 个模型」）。"""
        return str(self._static_text(self.wid("count")))

    def _static_text(self, widget_id: str) -> str:
        widget = self.query_one(f"#{widget_id}", Static)
        rendered = widget.render()
        return getattr(rendered, "plain", rendered)
