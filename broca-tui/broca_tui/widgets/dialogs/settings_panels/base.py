"""服务端分区表单的骨架：加载 / 保存 / 重置 / 脏状态。

三条设计约束：

* **保存 = 以服务端最新值为基底合并表单差异**：先重拉一次服务端配置，只把用户真的
  改过的键（:func:`broca_tui.core.settings_spec.diff_maps`）合进去。整份覆盖会把 Web
  侧刚加的字段抹掉（G8 / F3）。
* **失败一律显式**：读取失败显示「无法加载 <分区名>」且**不渲染表单控件**（不能给
  ``0`` / ``false`` 之类伪默认值，否则用户会把它们当真值保存回去，G8 / F4）。
* **表单状态只有一份**：``self._form`` 是本地副本（控件的每次变化都写回它），
  ``self._server`` 是这次渲染所依据的服务端基线。脏状态、补丁、重绘全部由这两份
  dict 派生 —— 界面里不出现第二份「用户改了什么」的记录。

控件工厂与控件事件在 :mod:`broca_tui.widgets.dialogs.settings_panels.controls`
（``ControlMixin``）；本文件只管生命周期与状态机。
"""

from __future__ import annotations

import copy
import json
from typing import Any, Iterable, Optional, Sequence

from textual import on
from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.widgets import Button, Checkbox, Input, Label, Select, Static, Switch, TextArea

from broca_tui.api.config import ConfigAPI
from broca_tui.core.lifecycle import close_api_soon
from broca_tui.core.settings_spec import (
    FieldSpec,
    Wire,
    assign_path,
    deep_delete,
    deep_merge,
    diff_maps,
    dig,
    parse_json_object,
    parse_lines,
    slug,
)
from broca_tui.widgets.dialogs.settings_panels.controls import ControlMixin
from broca_tui.widgets.dialogs.settings_panels.queries import QueryMixin

__all__ = ["ConfigFormPanel", "FieldSpec", "Wire", "apply_delta"]



class ConfigFormPanel(QueryMixin, ControlMixin, Vertical):
    """服务端分区表单的公共骨架（加载 / 保存 / 重置 / 错误态）。"""

    #: 分区 id（同时是 ``ConfigAPI`` 的 key 与 widget id 前缀）。
    panel_id: str = ""
    #: 分区标题（导航项文案 + 内容标题，与 Web 一致）。
    title: str = ""
    #: 标题下的分区说明（与 Web 的分区提示同文案；空串表示不显示）。
    hint: str = ""

    def __init__(self, api: Optional[ConfigAPI] = None, **kwargs: Any) -> None:
        kwargs.setdefault("classes", "settings-form")
        super().__init__(**kwargs)
        self._api = api or ConfigAPI()
        #: True = 这条连接由本面板自建，卸载时也由本面板关闭（注入的归调用方管）
        self._owns_api = api is None
        #: 渲染所依据的服务端基线（脏状态与补丁的比较基准）。
        self._server: dict[str, Any] = {}
        #: 用户编辑中的本地副本（控件变化直接写这里）。
        self._form: dict[str, Any] = {}
        self._loaded = False
        self._init_control_state()
        #: 表单是否渲染完毕（挂载中的 Select 会有一帧 `value is None`，测试要等它）。
        self._ready = False

    # -- 组合 -------------------------------------------------------------

    def compose(self) -> ComposeResult:
        yield Label(self.title, classes="settings-section-title")
        if self.hint:
            yield Static(self.hint, classes="settings-section-hint")
        yield Static("", id=self.wid("status"), classes="settings-hint")
        yield Static("", id=self.wid("count"), classes="settings-count")
        yield Vertical(id=self.wid("fields"))
        with Horizontal(classes="settings-actions"):
            yield from self.action_buttons()
            yield Button("保存", id=self.wid("save"), variant="primary")
            yield Button("重置", id=self.wid("reset"))
        yield Static("", id=self.wid("error"), classes="settings-error")

    def action_buttons(self) -> Iterable[Button]:
        """分区自带的动作按钮（「添加工具」/「添加服务器」/「添加提供商」…）。"""
        return ()

    @property
    def id_prefix(self) -> str:
        """widget id 前缀（小写：Textual 的 id 与 CSS 选择器统一用小写更稳）。"""
        return self.panel_id.lower()

    def wid(self, *parts: str) -> str:
        """造 widget id：``cfg-<panel>-<part>``（多段用连字符拼）。"""
        suffix = "-".join(slug(part) for part in parts if part)
        return f"cfg-{self.id_prefix}-{suffix}" if suffix else f"cfg-{self.id_prefix}"

    def on_mount(self) -> None:
        self.run_worker(self.load(), group=f"cfg-{self.id_prefix}", exclusive=True)

    def on_unmount(self) -> None:
        """卸载时关掉自建的 ``APIClient``。

        不关会漏 aiohttp session（GC 时 asyncio 报 ``Unclosed client session``，
        在 TUI 里还会糊到界面上，见 :mod:`broca_tui.core.terminal_logs`）。
        """
        if self._owns_api:
            close_api_soon(self._api)

    # -- 子类接口 ---------------------------------------------------------

    def build_body(self) -> list[Any]:
        """由 ``self._form`` 造表单控件列表（子类实现）。"""
        raise NotImplementedError

    def validate_form(self) -> Optional[str]:
        """保存前校验（子类可覆盖）；通过返回 ``None``。"""
        return None

    # -- 加载 / 保存 / 重置 -----------------------------------------------

    async def load(self) -> bool:
        """拉取服务端配置并渲染表单；失败时只显示错误、不渲染控件。"""
        try:
            config = await self._api.get_config(self.panel_id)
        except Exception as exc:
            self._loaded = False
            self._form = {}
            self._server = {}
            self._ready = True  # 没有表单可渲染：不能卡在「未就绪」
            await self._render_fields([])
            self._set_error(f"无法加载{self.title}：{type(exc).__name__}: {exc}")
            self._set_status("")
            return False
        self._server = copy.deepcopy(config)
        self._form = copy.deepcopy(config)
        self._parse_errors.clear()
        self._loaded = True
        self.on_config_loaded()
        self._set_error("")
        self._set_status("")
        await self.refresh_body()
        return True

    async def refresh_body(self) -> None:
        """按当前 ``self._form`` 重绘表单（不动 ``_server`` 基线）。"""
        self._ready = False
        self._specs.clear()
        self._toggles.clear()
        self._actions.clear()
        self._initial.clear()
        self._seen.clear()
        self._widgets.clear()
        self._intended.clear()
        await self._render_fields(self.build_body())
        self._apply_intended()
        self._ready = True
        self.refresh_status()

    @property
    def ready(self) -> bool:
        """表单是否已渲染完毕（挂载中的 Select 会有一帧 `value is NULL`）。"""
        return self._ready

    def _schedule_rerender(self) -> None:
        """结构变化后异步重绘（值都在 ``self._form`` 里，重绘不丢草稿）。

        **先同步置 ``_ready = False`` 再排 worker**：``run_worker`` 只是排期，worker 真
        正开跑前 ``_ready`` 仍是上一轮的 ``True``。若只等 ``ready`` 再继续（测试/调用方），
        就会在这个窗口里提前放行、与在途重绘赛跑（历史 flaky：展开提供商后立刻改默认
        模型，偶发「改了没生效」）。提前置 False 让 ``ready`` 立刻反映「有重绘在途」。
        """
        self._ready = False
        self.run_worker(
            self.refresh_body(), group=f"cfg-{self.id_prefix}-body", exclusive=True
        )

    def on_config_loaded(self) -> None:
        """配置加载完成、首次渲染之前的钩子（子类初始化「展开态」这类视图状态）。"""
        return None

    async def save(self) -> bool:
        """合并式保存：重拉服务端最新值 → 合并表单差异 → PUT。"""
        if not self._loaded:
            return False
        try:
            patch, removals = self.compute_delta()
        except ValueError as exc:
            self._set_error(str(exc))
            return False
        if not patch and not removals:
            self._set_status("没有改动，未提交")
            self._set_error("")
            return False
        try:
            latest = await self._api.get_config(self.panel_id)
        except Exception as exc:
            self._set_error(f"无法读取服务端最新配置，未保存：{type(exc).__name__}: {exc}")
            return False
        merged = apply_delta(latest, patch, removals)
        try:
            await self._api.save_config(self.panel_id, merged)
        except Exception as exc:
            self._set_error(f"保存失败：{type(exc).__name__}: {exc}")
            return False
        self._server = copy.deepcopy(merged)
        self._form = copy.deepcopy(merged)
        self._parse_errors.clear()
        self._set_error("")
        await self.refresh_body()
        self._set_status("已保存（服务端已生效）")
        return True

    async def reset(self) -> bool:
        """重新拉服务端当前值填回表单（**不写盘**）。"""
        ok = await self.load()  # load() 会清状态文案，因此顺序不能反
        if ok:
            self._set_status("已按服务端当前值重置（未写盘）")
        return ok

    def compute_delta(self) -> tuple[dict, list[tuple[str, ...]]]:
        """算出提交补丁；解析失败或校验不通过时抛 ``ValueError``。"""
        if self._parse_errors:
            raise ValueError(next(iter(self._parse_errors.values())))
        message = self.validate_form()
        if message:
            raise ValueError(message)
        return diff_maps(self._server, self._form)

    # -- 表单读写（控件事件 → ``self._form``）-----------------------------

    def set_value(self, wire: Wire, value: Any) -> None:
        """把 ``value`` 写进 ``self._form``（``None`` = 删除该键）。"""
        if value is None:
            deep_delete(self._form, wire)
        else:
            assign_path(self._form, wire, value)
        self.refresh_status()

    def value_of(self, wire: Wire, default: Any = None) -> Any:
        """读 ``self._form`` 上 ``wire`` 的当前值。"""
        return dig(self._form, wire, default)

    # -- 交互 -------------------------------------------------------------

    @on(Button.Pressed)
    def _action_pressed(self, event: Button.Pressed) -> None:
        """本分区的按钮统一在这里分流（保存 / 重置 / 子类动作）。

        只有一个 ``Button.Pressed`` 处理器（而不是基类 + 子类各挂一个）：Textual 在同
        节点上按 MRO 依次调用处理器，基类里的一次 ``event.stop()`` 就会让子类的处理器
        收不到消息 —— 保存按钮和「删除第 3 个参数」按钮会互相踩。
        """
        button_id = event.button.id or ""
        if not button_id.startswith(f"cfg-{self.id_prefix}-"):
            return
        event.stop()
        if button_id == self.wid("save"):
            self.run_worker(self.save(), group=f"cfg-{self.id_prefix}", exclusive=True)
            return
        if button_id == self.wid("reset"):
            self.run_worker(self.reset(), group=f"cfg-{self.id_prefix}", exclusive=True)
            return
        callback = self._actions.get(button_id)
        if callback is not None:
            callback()
            return
        self.on_action(button_id)

    def on_action(self, button_id: str) -> None:
        """分区自定义按钮（「添加工具」/「删除服务器」…）的钩子。"""
        return None

    # -- 渲染工具 ---------------------------------------------------------

    def is_dirty(self) -> bool:
        """是否有未保存的改动（含解析失败 —— 那也是「用户改了但没存」）。"""
        if self._parse_errors:
            return True
        return json.dumps(self._form, sort_keys=True, default=str) != json.dumps(
            self._server, sort_keys=True, default=str
        )

    def refresh_status(self) -> None:
        """状态行：脏 / 干净两态。"""
        if not self._loaded:
            return
        self._set_status("有未保存的修改" if self.is_dirty() else "")

    # -- 控件事件 ---------------------------------------------------------
    #
    # 这些处理器必须写在**本类**（MessagePump 子类）的类体里：Textual 的元类只扫类
    # 自己的 ``__dict__`` 登记 ``@on`` 装饰的处理器，写进 ``ControlMixin`` 会被静默
    # 丢弃（控件能点、``_form`` 不变，保存时什么也没改）。其余逻辑仍在 ``controls.py``。

    @on(Input.Changed)
    def _input_changed(self, event: Input.Changed) -> None:
        """输入框变化 → 写回 ``self._form``（解析失败只记错误，不写半截值）。"""
        widget_id = event.input.id or ""
        entry = self._specs.get(widget_id)
        if entry is None or self._widgets.get(widget_id) is not event.input:
            return
        if self.is_echo(widget_id, event.value):
            return
        spec, wire = entry
        self._apply_text(widget_id, spec, wire, event.value)

    @on(Switch.Changed)
    def _switch_changed(self, event: Switch.Changed) -> None:
        widget_id = event.switch.id or ""
        entry = self._specs.get(widget_id)
        if entry is None or self._widgets.get(widget_id) is not event.switch:
            return
        event.stop()
        _, wire = entry
        self.set_value(wire, bool(event.value))

    @on(Select.Changed)
    def _select_changed(self, event: Select.Changed) -> None:
        widget_id = event.select.id or ""
        entry = self._specs.get(widget_id)
        if entry is None or self._widgets.get(widget_id) is not event.select:
            return
        event.stop()
        if self.is_echo(widget_id, event.value):
            return
        _, wire = entry
        value = event.value
        if value is Select.NULL:
            self.set_value(wire, None)
            return
        self.set_value(wire, None if value == "" else value)

    @on(Checkbox.Changed)
    def _checkbox_changed(self, event: Checkbox.Changed) -> None:
        widget_id = event.checkbox.id or ""
        callback = self._toggles.get(widget_id)
        if callback is None or self._widgets.get(widget_id) is not event.checkbox:
            return
        event.stop()
        callback(bool(event.value))

    @on(TextArea.Changed)
    def _textarea_changed(self, event: TextArea.Changed) -> None:
        widget_id = event.text_area.id or ""
        entry = self._specs.get(widget_id)
        if entry is None or self._widgets.get(widget_id) is not event.text_area:
            return
        if self.is_echo(widget_id, event.text_area.text):
            return
        spec, wire = entry
        text = event.text_area.text
        if spec.kind == "lines":
            self.set_value(wire, parse_lines(text) or None)
            return
        if not text.strip():
            self._parse_errors.pop(widget_id, None)
            self.set_value(wire, None)
            return
        try:
            payload = parse_json_object(text, spec.label)
        except ValueError as exc:
            self._parse_errors[widget_id] = str(exc)
            self.refresh_status()
            return
        self._parse_errors.pop(widget_id, None)
        self.set_value(wire, payload)

    async def _render_fields(self, rows: Iterable[Any]) -> None:
        try:
            container = self.query_one(f"#cfg-{self.id_prefix}-fields")
        except Exception:  # pragma: no cover - 已卸载
            return
        await container.remove_children()
        rows = list(rows)
        if rows:
            # 逐个挂载（mount_all）而不是一次 mount(*rows)：一次挂几十个含 Select 的行时，
            # Textual 的 Select._on_mount 可能在它自己的 SelectCurrent 子节点挂载前就跑，
            # 触发 `No nodes match '#label'` 的内部异常（面板会整块渲染不出来）。
            await container.mount_all(rows)

    def _set_error(self, message: str) -> None:
        try:
            self.query_one(f"#{self.wid('error')}", Static).update(message)
        except Exception:  # pragma: no cover - 已卸载
            pass

    def _set_status(self, message: str) -> None:
        try:
            self.query_one(f"#{self.wid('status')}", Static).update(message)
        except Exception:  # pragma: no cover - 已卸载
            pass

    def _set_count(self, message: str) -> None:
        try:
            self.query_one(f"#{self.wid('count')}", Static).update(message)
        except Exception:  # pragma: no cover - 已卸载
            pass


def _value_key(value: Any) -> tuple[str, Any]:
    """把控件值规整成可比较的键（``Select.NULL`` 与 ``""`` 不能混为一谈）。"""
    if value is Select.NULL:
        return ("null", None)
    return (type(value).__name__, value)


def apply_delta(base: Any, patch: dict, removals: Sequence[tuple[str, ...]]) -> dict:
    """把补丁与删除路径应用到 ``base`` 的副本上（保存链路最后一步）。"""
    merged = deep_merge(base, patch)
    if not isinstance(merged, dict):  # pragma: no cover - 分区顶层都是对象
        merged = {}
    for path in removals:
        deep_delete(merged, path)
    return merged
