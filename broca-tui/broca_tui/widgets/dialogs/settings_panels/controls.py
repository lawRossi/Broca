"""控件工厂与控件事件（``ConfigFormPanel`` 的「会动的这一半」）。

拆分原因：单文件 ≤500 行的架构门禁。这里只做两件事：

* 把 :class:`broca_tui.core.settings_spec.FieldSpec` 变成 Textual 控件（输入框 /
  开关 / 下拉 / JSON 区 / 逐行区 / 复选框）；
* 把控件事件翻译成「写回 ``self._form`` 的某个路径」，并吞掉挂载瞬间的「回声」事件。

控件的 id 由 :meth:`ControlMixin.wid` 生成，写回路径由 :class:`FieldSpec.wire` 或显式
``wire=(...)`` 决定 —— 两者解耦是因为 LLM 分区的模型路径形如
``(提供商, "models", 别名, "model")``，别名里可能有小数点（``glm-4.7``）。
"""

from __future__ import annotations

from typing import Any, Callable, Optional

from textual.containers import Horizontal, Vertical
from textual.widgets import Button, Checkbox, Input, Label, Select, Static, Switch, TextArea

from broca_tui.core.settings_spec import (
    FieldSpec,
    Wire,
    display_json,
    display_lines,
    display_value,
    parse_scalar,
)

__all__ = ["ControlMixin"]


def _value_key(value: Any) -> tuple[str, Any]:
    """把控件值规整成可比较的键（``Select.NULL`` 与 ``""`` 不能混为一谈）。"""
    if value is Select.NULL:
        return ("null", None)
    return (type(value).__name__, value)


class ControlMixin:
    """``ConfigFormPanel`` 的控件层（与生命周期层的约定见 ``base.py``）。

    Attributes（由 :meth:`_init_control_state` 初始化，``refresh_body`` 每次重绘时清空）：
        _specs: 控件 id → (字段描述, 配置路径)
        _parse_errors: 控件 id → 解析失败原因（保存时一次性报出来）
        _toggles: 复选框 id → 回调
        _actions: 动作按钮 id → 回调
        _initial: 控件 id → 创建时的值（用于吞掉挂载瞬间的回声事件）
        _seen: 已经处理过首个事件的控件 id
        _widgets: 控件 id → 当前挂载的控件实例
        _intended: Select 的「挂载后再设值」表
    """

    def _init_control_state(self) -> None:
        self._specs: dict[str, tuple[FieldSpec, Any]] = {}
        self._parse_errors: dict[str, str] = {}
        self._toggles: dict[str, Callable[[bool], None]] = {}
        self._actions: dict[str, Callable[[], None]] = {}
        self._initial: dict[str, tuple[str, Any]] = {}
        self._seen: set[str] = set()
        self._widgets: dict[str, Any] = {}
        self._intended: dict[str, Any] = {}

    def section_title(self, text: str) -> Label:
        """区块标题（对应 Web 的 ``section h3``）。"""
        return Label(text, classes="settings-block-title")

    def section_hint(self, text: str) -> Static:
        """区块说明（对应 Web 的 ``section-hint``）。"""
        return Static(text, classes="settings-block-hint")

    def field_block(self, spec: FieldSpec, control: Any) -> Vertical:
        """一行字段：``标签 + 控件``，下方是 Web 的同一份 hint 文案。"""
        children: list[Any] = [
            Horizontal(
                Label(spec.label, classes="settings-field-title"),
                control,
                classes="settings-row",
            )
        ]
        hint = self._hint_text(spec)
        if hint:
            children.append(Static(hint, classes="settings-field-hint"))
        return Vertical(*children, classes="settings-field")

    def _hint_text(self, spec: FieldSpec) -> str:
        """字段说明：单位优先拼在 hint 前面（``秒`` 之类不单独占一行）。"""
        if spec.unit and spec.hint:
            return f"单位：{spec.unit} · {spec.hint}"
        if spec.unit:
            return f"单位：{spec.unit}"
        return spec.hint

    # -- 控件工厂（id 与写回路径解耦）-------------------------------------

    def register(
        self, widget_id: str, spec: FieldSpec, wire: Optional[Wire], widget: Any = None
    ) -> None:
        self._specs[widget_id] = (spec, wire if wire is not None else spec.wire)
        if widget is not None:
            self._widgets[widget_id] = widget

    def text_input(
        self, spec: FieldSpec, value: Any, *, wire: Optional[Wire] = None, key: str = ""
    ) -> Input:
        """字符串 / 数字输入框（``key`` 缺省用 ``spec.wire`` 造 id）。"""
        widget_id = self.wid(key or spec.wire)
        self.register(widget_id, spec, wire)
        self._initial[widget_id] = _value_key(display_value(value))
        widget = Input(
            value=display_value(value),
            placeholder=spec.placeholder or "留空使用默认",
            password=spec.secret,
            id=widget_id,
            classes="settings-input",
        )
        self._widgets[widget_id] = widget
        return widget

    def switch_input(
        self,
        spec: FieldSpec,
        value: Any,
        *,
        default: bool = False,
        wire: Optional[Wire] = None,
        key: str = "",
    ) -> Switch:
        """布尔开关（``Switch`` 只有 on/off 两态，与 Web 的 ``UiSwitch`` 对应）。"""
        widget_id = self.wid(key or spec.wire)
        self.register(widget_id, spec, wire)
        self._initial[widget_id] = _value_key(bool(default if value is None else value))
        widget = Switch(
            value=bool(default if value is None else value),
            id=widget_id,
            classes="settings-switch",
        )
        self._widgets[widget_id] = widget
        return widget

    def select_input(
        self,
        spec: FieldSpec,
        value: Any,
        *,
        blank_label: str = "",
        wire: Optional[Wire] = None,
        key: str = "",
    ) -> Select:
        """枚举下拉；``blank_label`` 非空时额外给一项「留空」选项。"""
        widget_id = self.wid(key or spec.wire)
        self.register(widget_id, spec, wire)
        options = [(label, option) for option, label in spec.options]
        if blank_label:
            options.insert(0, (blank_label, ""))
        current = "" if value in (None, "") else value
        allowed = [option for option, _ in spec.options]
        if current not in allowed:
            current = ""
        if current == "" and not blank_label and allowed:
            # 没有「留空」选项时回落到第一个选项（与 Web 的 `?? 'parallel'` 同语义）
            current = allowed[0]
        blank = bool(blank_label) or not allowed
        resolved: Any = Select.NULL if (blank and current == "") else current
        self._initial[widget_id] = _value_key(resolved)
        self._intended[widget_id] = resolved
        # 值在挂载完成后再设（见 `_apply_intended`）：Textual 8.x 的 Select 在
        # `_on_mount` 里就会去查自己的 `#label` 子节点，一次挂几十个下拉时这个子节点
        # 可能还没挂上，抛 `No nodes match '#label'` 并把整个分区的渲染弄挂。
        widget = Select(
            options,
            value=Select.NULL,
            allow_blank=True,
            prompt=blank_label or "未设置",
            id=widget_id,
            classes="settings-select",
        )
        self._widgets[widget_id] = widget
        return widget

    def json_input(
        self,
        spec: FieldSpec,
        value: Any,
        *,
        height: int = 4,
        wire: Optional[Wire] = None,
        key: str = "",
    ) -> TextArea:
        """JSON 对象编辑区（空对象显示为空，保存时按空 = 删除处理）。"""
        widget_id = self.wid(key or spec.wire)
        self.register(widget_id, spec, wire)
        self._initial[widget_id] = _value_key(display_json(value))
        area = TextArea(display_json(value), id=widget_id, classes="settings-json")
        area.styles.height = height
        self._widgets[widget_id] = area
        return area

    def action_button(
        self,
        label: str,
        *,
        key: str,
        on_press: Callable[[], None],
        classes: str = "settings-row-button",
    ) -> Button:
        """动作按钮（删除 / 重命名 / 展开…）：按下时调用 ``on_press``。

        用回调注册表而不是「从 id 里反解出服务器名/别名」：id 会被 :meth:`wid` slug 掉
        （``glm-4.7`` → ``glm-4-7``、``a/b`` → ``a-b``），反解必然出错。
        """
        widget_id = self.wid(key)
        self._actions[widget_id] = on_press
        return Button(label, id=widget_id, classes=classes)

    def checkbox_input(
        self, label: str, checked: bool, *, key: str, on_change: Callable[[bool], None]
    ) -> Checkbox:
        """复选框（多模态开关之类「不对应单个配置路径」的整块逻辑）。"""
        widget_id = self.wid(key)
        self._toggles[widget_id] = on_change
        self._initial[widget_id] = _value_key(bool(checked))
        widget = Checkbox(label, value=bool(checked), id=widget_id, classes="settings-checkbox")
        self._widgets[widget_id] = widget
        return widget

    def lines_input(
        self,
        spec: FieldSpec,
        value: Any,
        *,
        height: int = 4,
        wire: Optional[Wire] = None,
        key: str = "",
    ) -> TextArea:
        """「一行一个」编辑区（MCP ``args``）。"""
        widget_id = self.wid(key or spec.wire)
        self.register(widget_id, spec, wire)
        self._initial[widget_id] = _value_key(display_lines(value))
        area = TextArea(display_lines(value), id=widget_id, classes="settings-lines")
        area.styles.height = height
        self._widgets[widget_id] = area
        return area

    # -- 控件事件 ---------------------------------------------------------

    def _apply_intended(self) -> None:
        """挂载完成后把下拉设回真正的值。

        这些赋值产生的 ``Changed`` 会被 :meth:`is_echo` 吞掉（值与 ``_initial`` 相同），
        因此不会被当成用户改动。
        """
        for widget_id, value in list(self._intended.items()):
            widget = self._widgets.get(widget_id)
            if not isinstance(widget, Select):
                continue
            if widget.value is value or widget.value == value:
                continue
            try:
                widget.value = value
            except Exception:  # pragma: no cover - 选项变化后的陈旧值
                continue

    def _apply_text(self, widget_id: str, spec: FieldSpec, wire: Wire, text: str) -> None:
        """把输入框文本按字段类型写回表单（空串 = 删除该键，数字非法则记错误）。"""
        if spec.kind in ("int", "float"):
            if not text.strip():
                self._parse_errors.pop(widget_id, None)
                self.set_value(wire, None)
                return
            try:
                value = parse_scalar(text, spec.kind, spec.label)
            except ValueError as exc:
                self._parse_errors[widget_id] = str(exc)
                self.refresh_status()
                return
            self._parse_errors.pop(widget_id, None)
            self.set_value(wire, value)
            return
        if spec.kind == "bool":
            try:
                self._parse_errors.pop(widget_id, None)
                self.set_value(wire, parse_scalar(text, "bool", spec.label))
            except ValueError as exc:
                self._parse_errors[widget_id] = str(exc)
                self.refresh_status()
            return
        self.set_value(wire, text)

    #: 控件事件处理器（``@on(...)``）**故意不在这里**：Textual 用元类在「类自己的
    #: ``__dict__``」里登记 ``_decorated_handlers``，普通 mixin 不是它的子类，
    #: 写在这里的 ``@on`` 会被静默丢弃（事件不再触发，界面能点但改不到 ``_form``）。
    #: 它们住在 ``base.py`` 的 :class:`ConfigFormPanel` 里，只调用本类的方法。
    def is_echo(self, widget_id: str, value: Any) -> bool:
        """挂载瞬间的「回声」事件：Textual 的 Input / Select / Checkbox 在挂载时会把
        初始值当成一次 Changed 发出来（空值时不会）。这不是用户操作，必须吞掉 ——
        否则「服务端没配 execution_mode、界面回落到第一个选项」会被当成用户改过，
        一进设置页就显示「有未保存的修改」，保存时还会凭空写回默认值。

        每个控件只吞第一个事件，且只吞「与创建时同值」的那一个：用户把它改回原值
        时不再被误吞。
        """
        if widget_id in self._seen:
            return False
        self._seen.add(widget_id)
        initial = self._initial.get(widget_id)
        if initial is None:
            return False
        return initial == _value_key(value)

    # -- 状态文案 ---------------------------------------------------------
