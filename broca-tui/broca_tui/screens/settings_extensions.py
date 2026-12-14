"""设置屏「扩展」分区：列出全部扩展 + 即时启停 + 配置入口。

四条硬约束（对应计划的 G3 / F5 / F6 / F9）：

* **状态只有一份**：行的状态、错误原因、是否激活全部来自
  :class:`broca_tui.plugins.host.TuiExtensionHost`。本分区不认识
  ``GET /extensions`` 的字段语义，也不缓存「上次看到的状态」。
* **启停即时生效**：调用宿主的 ``set_enabled()``（内部先 PUT 后端、再当场撤销/挂载
  贡献），成功后**不需要重启**，也不需要回 chat 刷新。
* **``applied=false`` 必须回滚**：后端说「没完全生效」时，行按真实状态重渲染并把原因
  显示出来，**绝不留一个显示成「已启用」的假绿**。
* **未同步不静默**：宿主没拿到后端状态时，顶部显示「扩展状态未同步」+ 原因；即使一行
  都列不出来，也明确说「未知/未同步」，而不是让用户以为没装扩展。
"""

from __future__ import annotations

from typing import Any, Optional

from textual import on
from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.widgets import Button, Label, Static

from broca_tui.plugins.status import (
    EXTENSION_STATUS_LABELS,
    STATUS_FAILED,
    STATUS_UNSUPPORTED,
)
from broca_tui.screens.settings import SettingsPanel, register_panel
from broca_tui.widgets.dialogs.extension_config import ExtensionConfigDialog

__all__ = ["ExtensionsPanel", "build_extension_row", "register"]

_TOGGLE_PREFIX = "ext-toggle-"
_CONFIG_PREFIX = "ext-config-"

#: 只有「开关说不清」的异常状态才配徽标（与 Web ``ExtensionsPanel.vue`` 同一取舍）。
#:
#: 「已启用/已停用」由启停按钮本身表达（按钮写着「停用」就是当前已启用），再挂一枚
#: 徽标等于把同一个事实说两遍 —— 乐观更新/回弹的那一瞬间两处还会互相打架。
_BADGE_STATUSES: tuple[str, ...] = (STATUS_FAILED, STATUS_UNSUPPORTED)


def extension_badge(state: Any) -> str:
    """异常状态的徽标文案（普通状态返回空串 = 不渲染徽标）。"""
    if state.status not in _BADGE_STATUSES:
        return ""
    return EXTENSION_STATUS_LABELS.get(state.status, state.status)


def extension_meta(state: Any) -> str:
    """副标题：``v1.0.0 · 内置 · tui, web · 含后端``（字段与顺序对齐 Web 行）。"""
    source = "内置" if state.loading == "builtin" else "外部"
    parts = [f"v{state.version}" if state.version else "v?", source]
    parts.append(", ".join(state.hosts) or "—")
    if state.has_backend:
        parts.append("含后端")
    return " · ".join(parts)


def build_extension_row(state: Any) -> Vertical:
    """造一行扩展（名称 / 版本+来源+宿主 / 状态徽标 / 原因 / 启停 / 配置）。

    Args:
        state: :class:`broca_tui.core.models.ExtensionInfo`（宿主的状态视图）。

    Returns:
        一个 ``Vertical`` 行；**文案全部来自常量表**，本函数不拼「是不是激活了」的判断。
    """
    badge = extension_badge(state)
    unsupported = state.status == STATUS_UNSUPPORTED

    children: list[Any] = [
        Static(state.name, id=f"ext-name-{state.id}"),
        Static(extension_meta(state), id=f"ext-meta-{state.id}", classes="extension-meta"),
        # 元素始终存在（id 稳定，断言与样式都靠它），没有徽标时挂 `-hidden` 不占行高
        Static(
            badge,
            id=f"ext-status-{state.id}",
            classes="extension-status" if badge else "-hidden",
        ),
    ]
    if state.description:
        children.append(
            Static(state.description, id=f"ext-desc-{state.id}", classes="extension-meta")
        )
    if state.reason:
        children.append(
            Static(state.reason, id=f"ext-reason-{state.id}", classes="extension-reason")
        )
    children.append(
        Button(
            "启用" if not state.enabled else "停用",
            id=f"{_TOGGLE_PREFIX}{state.id}",
            classes="extension-action",
            # 「不适用」的扩展按了也不会生效，直接禁用按钮而不是让它报错
            disabled=unsupported,
        )
    )
    if state.has_config and not unsupported:
        children.append(
            Button("配置", id=f"{_CONFIG_PREFIX}{state.id}", classes="extension-action")
        )
    return Vertical(*children, id=f"ext-row-{state.id}", classes="extension-row")


class ExtensionsPanel(Vertical):
    """「扩展」分区内容（行由宿主状态驱动）。"""

    def compose(self) -> ComposeResult:
        yield Label("扩展", classes="settings-section-title")
        yield Static(
            "关闭某个扩展后，它贡献的入口与页面会立即消失；带后端的扩展，其 /api 路由同时失效"
            " —— 无需重启服务。",
            classes="settings-section-hint",
        )
        with Horizontal(classes="settings-actions"):
            yield Button("重新扫描", id="btn-extensions-reload")
        yield Static("", id="extensions-sync-notice", classes="settings-hint")
        yield Static("", id="extensions-error", classes="settings-hint")
        yield Static("", id="extensions-action-error", classes="extension-reason")
        yield Vertical(id="extensions-rows")

    # -- 数据 -------------------------------------------------------------

    @property
    def host(self):
        """扩展宿主（组合根注入；未接入时为 ``None``）。"""
        return getattr(self.app, "extensions", None)

    def on_mount(self) -> None:
        self.run_worker(self.reload(), group="extensions-panel", exclusive=True)

    async def reload(self) -> None:
        """重拉真源 + 重绘行（只在后台 worker 里跑，界面不阻塞）。"""
        host = self.host
        if host is None:
            self._set_text("extensions-sync-notice", "未接入扩展宿主，无法管理扩展")
            return
        await host.sync()  # 真源在后端：每次进分区都重拉，避免陈旧状态
        await self.render_rows()

    async def render_rows(self) -> None:
        """按宿主当前状态重绘全部行。"""
        host = self.host
        if host is None:  # pragma: no cover - reload() 已拦
            return
        self._render_notice()
        try:
            container = self.query_one("#extensions-rows")
        except Exception:  # pragma: no cover - 屏已弹出
            return
        await container.remove_children()
        rows = host.rows()
        if rows:
            await container.mount(*[build_extension_row(state) for state in rows])
        else:
            await container.mount(
                Static(
                    "扩展列表未知（尚未同步，且没有可用的缓存）"
                    if not host.synced
                    else "后端未返回任何扩展",
                    id="extensions-empty",
                    classes="settings-hint",
                )
            )

    def _render_notice(self) -> None:
        host = self.host
        notice = "" if host is None else host.sync_notice
        error = "" if host is None else host.sync_error
        self._set_text("extensions-sync-notice", notice)
        self._set_text("extensions-error", f"（{error}）" if error else "")

    # -- 交互 -------------------------------------------------------------

    @on(Button.Pressed)
    def _action_pressed(self, event: Button.Pressed) -> None:
        button_id = event.button.id or ""
        if button_id == "btn-extensions-reload":
            event.stop()
            self.run_worker(self.reload(), group="extensions-panel", exclusive=True)
            return
        if button_id.startswith(_TOGGLE_PREFIX):
            event.stop()
            self.run_worker(
                self._toggle(button_id[len(_TOGGLE_PREFIX) :]), group="extensions-toggle"
            )
        elif button_id.startswith(_CONFIG_PREFIX):
            event.stop()
            self.app.push_screen(
                ExtensionConfigDialog(button_id[len(_CONFIG_PREFIX) :])
            )

    async def _toggle(self, extension_id: str) -> None:
        host = self.host
        if host is None:  # pragma: no cover - 无宿主时没有行可点
            return
        state = host.state(extension_id)
        target = not (state.enabled if state is not None else False)
        result = await host.set_enabled(extension_id, target)
        await self.render_rows()
        # 重绘会重置同步提示，因此「本次操作的结果」写在自己的那一行上
        self._set_text(
            "extensions-action-error", "" if result.applied else f"未能生效：{result.error}"
        )

    # -- 渲染工具 ---------------------------------------------------------

    def _set_text(self, widget_id: str, text: str) -> None:
        try:
            self.query_one(f"#{widget_id}", Static).update(text)
        except Exception:  # pragma: no cover - 未挂载的边界
            pass

    def row_for(self, extension_id: str) -> Optional[Any]:
        """取某扩展的行 widget（验收断言用；不存在返回 ``None``）。"""
        try:
            return self.query_one(f"#ext-row-{extension_id}")
        except Exception:
            return None


def register() -> None:
    """把「扩展」分区注册进设置屏分区表（位置在「客户端」之后，与 Web 一致）。"""
    register_panel(
        SettingsPanel(
            id="extensions",
            label="扩展",
            factory=lambda: ExtensionsPanel(id="settings-panel-extensions"),
        )
    )
