"""TUI 插件宿主：发现 → 装载 → 激活/撤销 → 状态。

五条职责，全部集中在这一个文件里（宿主是唯一知道「扩展现在是什么状态」的地方）：

1. **发现**：目录扫描 + ``spec_from_file_location``（见 :mod:`broca_tui.plugins.paths`）。
2. **状态真源**：``GET /api/extensions`` 是唯一真源；本地只缓存**上次成功结果**
   （:mod:`broca_tui.plugins.cache`），请求失败时按缓存 + ``synced=False``
   （文案「扩展状态未同步」），**绝不静默全开**（G3 / F1）。
3. **生命周期**：每个扩展一个 :class:`~broca_tui.core.disposable.DisposableGroup`，
   停用即逆序撤销（撤 widget、停定时器、注销槽位与主题、执行 on_dispose 回调）。
4. **异常隔离**：``activate()`` 与贡献点注册的任何异常都在这里被捕获 → TUI 不崩、
   该扩展记 ``failed`` + 原因、**已注册的部分贡献整体回滚**、其余扩展照常（G3 / F8）。
5. **槽位挂载点**：界面挂载 ``#right-slot`` / ``#left-slot`` / ``#header-actions`` 时
   调 :meth:`TuiExtensionHost.mount_target`，宿主把已登记的贡献补挂上（激活早于界面
   渲染是常态）。

>`hosts` 闸门（见 :meth:`TuiExtensionHost.supports_host`）：清单里没声明 ``tui`` 的扩展
> 记为 ``unsupported``（「不适用」）且**永不调用**它的 ``activate()``。语义等价于
> `broca-web/frontend/src/extensions/loader.ts` 的 ``manifest.hosts.includes(host)``，
> 唯一差别是那里只在 ``loading === 'external'`` 分支执行，TUI 对所有扩展都执行。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Mapping, Optional

from broca_tui.core.disposable import Disposable, DisposableGroup
from broca_tui.core.models import ExtensionInfo, ExtensionToggleResult
from broca_tui.plugins.cache import CACHE_VERSION, read_cache, write_cache
from broca_tui.plugins.context import TuiExtensionContext
from broca_tui.plugins.contributions import TuiContributions
from broca_tui.plugins.http import request_via
from broca_tui.plugins.manifest import TuiExtensionManifest, discover_manifests
from broca_tui.plugins.notify import notify_user
from broca_tui.plugins.paths import (
    ExtensionsRootResolution,
    load_extension_module,
    resolve_extensions_root,
    tui_entry_file,
)
from broca_tui.plugins.registry import ComponentRegistry, SlotRegistry
from broca_tui.plugins.scope import SlotScope
from broca_tui.plugins.status import (
    EXTENSION_STATUS_LABELS,
    STATUS_ACTIVE,
    STATUS_DISABLED,
    STATUS_FAILED,
    STATUS_MISSING_IMPL,
    STATUS_PENDING,
    STATUS_UNSUPPORTED,
    SYNC_NOTICE,
)
from broca_tui.plugins.tokens import HOST_KIND

__all__ = [
    "CACHE_VERSION",
    "STATUS_ACTIVE",
    "STATUS_DISABLED",
    "STATUS_FAILED",
    "STATUS_MISSING_IMPL",
    "STATUS_PENDING",
    "STATUS_UNSUPPORTED",
    "SYNC_NOTICE",
    "EXTENSION_STATUS_LABELS",
    "TuiExtensionHost",
]


@dataclass
class _Runtime:
    """一个已激活扩展的运行期句柄。"""

    manifest: TuiExtensionManifest
    group: DisposableGroup
    module: Any = None
    warnings: list[str] = field(default_factory=list)


class TuiExtensionHost:
    """TUI 扩展宿主。所有方法都不得让异常外溢到 UI 主循环。"""

    def __init__(
        self,
        app: Any = None,
        *,
        extensions_root: str | Path | None = None,
        cache_path: str | Path | None = None,
        http_factory: Optional[Callable[[], Any]] = None,
        theme_manager: Any = None,
        timer_factory: Optional[Callable[[float, Callable[[], None]], Any]] = None,
        notify: Optional[Callable[..., None]] = None,
        environ: Mapping[str, str] | None = None,
        package_root: Path | None = None,
        home: Path | None = None,
    ) -> None:
        """构造宿主（**不联网、不读盘**：发现与同步都是显式调用）。

        Args:
            app: Textual App（提供定时器与提示；可为 ``None`` —— 单测直接驱动宿主）。
            extensions_root: 显式扩展根目录；``None`` 时按四段顺序解析。
            cache_path: 上次同步结果的缓存文件；``None`` 表示不缓存。
            http_factory: 造一个 ``APIClient`` 的工厂（由组合根注入，``plugins`` 不 import ``api``）。
            theme_manager: ``ThemeManager``（插件主题贡献点用）。
            timer_factory: ``(seconds, callback) -> timer``；默认用 ``app.set_interval``。
            notify: ``(message, severity) -> None``；默认用 ``app.notify``。
        """
        self._app = app
        self._http_factory = http_factory
        self._theme_manager = theme_manager
        self._timer_factory = timer_factory
        self._notify = notify
        self._cache_path = Path(cache_path) if cache_path else None

        self._resolution: ExtensionsRootResolution = (
            ExtensionsRootResolution(Path(extensions_root), "explicit")
            if extensions_root is not None
            else resolve_extensions_root(
                environ=environ, package_root=package_root, home=home
            )
        )

        self._slots = SlotRegistry()
        self._components = ComponentRegistry()
        self._scope = SlotScope()
        #: 组合根注入的额外上下文能力（服务基址 / 令牌…），激活时原样透传给每个扩展。
        self.context_options: dict[str, Any] = {}
        self._manifests: dict[str, TuiExtensionManifest] = {}
        self._backend_rows: dict[str, dict[str, Any]] = {}
        self._cached_rows: list[dict[str, Any]] = []
        self._warnings: list[str] = []
        self._active: dict[str, _Runtime] = {}
        self._failed: dict[str, str] = {}
        self._chat_actions: dict[str, Callable[[object], None]] = {}
        self._discovered = False
        self._synced = False
        self._sync_error = ""

    # -- 只读视图 ---------------------------------------------------------

    @property
    def extensions_root(self) -> Path:
        """扩展根目录。"""
        return self._resolution.path

    @property
    def root_source(self) -> str:
        """根目录来源（``explicit`` / 环境变量名 / ``repo-marker`` / ``installed-layout``）。"""
        return self._resolution.source

    @property
    def scope(self) -> SlotScope:
        """槽位作用域：界面侧写入会话态，插件侧只读订阅。"""
        return self._scope

    @property
    def slots(self) -> SlotRegistry:
        """槽位注册表（界面挂载点用）。"""
        return self._slots

    @property
    def components(self) -> ComponentRegistry:
        """component token 注册表。"""
        return self._components

    @property
    def warnings(self) -> tuple[str, ...]:
        """发现/激活过程中的全部警告（不抛异常的降级记录）。"""
        extra = [w for runtime in self._active.values() for w in runtime.warnings]
        return tuple(self._warnings) + tuple(extra)

    @property
    def synced(self) -> bool:
        """本次启动是否成功从后端拿到过状态。"""
        return self._synced

    @property
    def sync_error(self) -> str:
        """同步失败原因（成功时为空串）。"""
        return self._sync_error

    @property
    def sync_notice(self) -> str:
        """状态未同步时的提示文案；已同步返回空串。"""
        return "" if self._synced else SYNC_NOTICE

    # -- 发现 -------------------------------------------------------------

    def discover(self) -> list[TuiExtensionManifest]:
        """扫描扩展根目录（只做一次，结果缓存）。"""
        manifests, warnings = discover_manifests(self.extensions_root)
        self._warnings.extend(warnings)
        self._manifests = {manifest.id: manifest for manifest in manifests}
        self._discovered = True
        return manifests

    def supports_host(self, ext_id: str) -> bool:
        """清单是否声明了 ``tui`` 宿主（缺省 ``hosts`` 不含 tui → ``False``）。

        「缺省」按契约默认值 ``['web','vscode']`` 理解（见 ``contract.ts``），**不是**
        「缺省即全部」—— 后者会把 4 个未适配 TUI 的扩展当成可用（G3 / F3）。
        """
        manifest = self._manifests.get(ext_id)
        if manifest is None:
            # 后端有、本地无清单：宿主无法判定，按契约默认值「不含 tui」处理
            row = self._backend_row(ext_id)
            hosts = tuple(row.get("hosts") or ())
            return HOST_KIND in hosts
        return HOST_KIND in manifest.hosts

    def manifests(self) -> tuple[TuiExtensionManifest, ...]:
        """已发现的清单（需要时先自动发现一次）。"""
        if not self._discovered:
            self.discover()
        return tuple(self._manifests.values())

    # -- 状态同步 ---------------------------------------------------------

    async def sync(self) -> bool:
        """拉取 ``GET /api/extensions``；失败则回落缓存并标记未同步。"""
        try:
            payload = await self._request("GET", "/extensions")
            rows = self._extract_rows(payload)
            self._backend_rows = {row["id"]: row for row in rows if row.get("id")}
            self._cached_rows = []
            self._synced = True
            self._sync_error = ""
            write_cache(self._cache_path, rows)
            return True
        except Exception as exc:  # 网络/解析/权限：一律降级，绝不抛给 UI
            self._synced = False
            self._sync_error = f"{type(exc).__name__}: {exc}"
            self._backend_rows = {}
            self._cached_rows = read_cache(self._cache_path)
            return False

    @staticmethod
    def _extract_rows(payload: Any) -> list[dict[str, Any]]:
        if isinstance(payload, dict):
            rows = payload.get("extensions")
            if isinstance(rows, list):
                return [row for row in rows if isinstance(row, dict)]
        raise ValueError("GET /extensions 响应缺少 extensions 列表")

    # -- 合并视图 ---------------------------------------------------------

    def _backend_row(self, ext_id: str) -> dict[str, Any]:
        row = self._backend_rows.get(ext_id)
        if row is not None:
            return row
        for cached in self._cached_rows:
            if cached.get("id") == ext_id:
                return cached
        return {}

    def rows(self) -> list[ExtensionInfo]:
        """全部扩展的合并视图（清单里有的 + 后端独有的一起列出）。"""
        if not self._discovered:
            self.discover()

        states: list[ExtensionInfo] = []
        seen: set[str] = set()
        for ext_id in sorted(self._manifests):
            states.append(self._state_for(ext_id))
            seen.add(ext_id)
        extra_ids = {row.get("id") for row in self._cached_rows}
        extra_ids.update(self._backend_rows)
        for ext_id in sorted(extra_ids):
            if not isinstance(ext_id, str) or ext_id in seen:
                continue
            states.append(self._state_for(ext_id))
        return states

    def states(self) -> list[ExtensionInfo]:
        """:meth:`rows` 的别名（设置屏/测试的常用叫法）。"""
        return self.rows()

    def state(self, ext_id: str) -> Optional[ExtensionInfo]:
        """单个扩展的状态；未知 id 返回 ``None``。"""
        if not self._discovered:
            self.discover()
        known = (
            ext_id in self._manifests
            or ext_id in self._backend_rows
            or any(row.get("id") == ext_id for row in self._cached_rows)
        )
        return self._state_for(ext_id) if known else None

    def _state_for(self, ext_id: str) -> ExtensionInfo:
        manifest = self._manifests.get(ext_id)
        row = self._backend_row(ext_id)
        enabled = bool(row.get("enabled", manifest is not None and self._synced))
        status, reason = self._compute_status(ext_id, enabled)
        return ExtensionInfo(
            id=ext_id,
            name=str(row.get("name") or (manifest.name if manifest else ext_id)),
            enabled=enabled,
            status=status,
            reason=reason,
            version=str(row.get("version") or (manifest.version if manifest else "")),
            loading=str(row.get("loading") or (manifest.loading if manifest else "")),
            hosts=tuple(row.get("hosts") or (manifest.hosts if manifest else ())),
            description=str(row.get("description") or (manifest.description if manifest else "")),
            has_backend=bool(row.get("has_backend", False)),
            has_config=bool(row.get("has_config", False)),
            warnings=tuple(manifest.warnings) if manifest else (),
        )

    def _compute_status(self, ext_id: str, enabled: bool) -> tuple[str, str]:
        if ext_id in self._active:
            return STATUS_ACTIVE, ""
        failure = self._failed.get(ext_id) or str(self._backend_row(ext_id).get("error") or "")
        if failure:
            # 本地激活失败与「后端上报的加载失败」同一种呈现：状态 failed + 原因可读
            return STATUS_FAILED, failure
        if not self.supports_host(ext_id):
            # 「不适用」优先于「已停用」：开关对这个扩展无论如何都不会生效
            return STATUS_UNSUPPORTED, f"本扩展未声明 {HOST_KIND} 宿主"
        if not enabled:
            return STATUS_DISABLED, ""
        if not self._has_tui_entry(ext_id):
            return STATUS_MISSING_IMPL, "TUI 无实现（缺少 tui/extension.py）"
        return STATUS_PENDING, ""

    def _has_tui_entry(self, ext_id: str) -> bool:
        return tui_entry_file(self.extensions_root, ext_id).is_file()

    # -- 生命周期 ---------------------------------------------------------

    def activate(self, ext_id: str) -> Optional[ExtensionInfo]:
        """激活单个扩展；已激活则为空操作（幂等，不重复挂载）。"""
        if not self._discovered:
            self.discover()
        if ext_id in self._active:
            return self.state(ext_id)

        manifest = self._manifests.get(ext_id)
        if manifest is None:
            return None
        if not self.supports_host(ext_id):
            # hosts 闸门：不声明 tui 的扩展一律不激活（也不记失败 —— 这不是错误）
            return self.state(ext_id)
        entry = tui_entry_file(self.extensions_root, ext_id)
        if not entry.is_file():
            self._failed.pop(ext_id, None)
            return self.state(ext_id)

        group = DisposableGroup(name=ext_id)
        runtime = _Runtime(manifest=manifest, group=group)
        try:
            module = load_extension_module(entry, ext_id)
            runtime.module = module
            contributions = TuiContributions(
                extension_id=ext_id,
                slots=self._slots,
                components=self._components,
                group=group,
                theme_manager=self._theme_manager,
                warnings=runtime.warnings,
                chat_actions=self._chat_actions,
            )
            context = TuiExtensionContext(
                manifest=manifest,
                contributions=contributions,
                group=group,
                http=self._make_http(),
                notify=self._notify_message,
                app=self._app,
                timer_factory=self._timer_factory,
                scope=self._scope,
                **self.context_options,
            )
            activate = getattr(module, "activate", None)
            if not callable(activate):
                raise TypeError("tui/extension.py 未定义 activate(context)")
            activate(context)
        except Exception as exc:
            # 隔离边界：整体回滚已注册的贡献，其余扩展与核心照常
            group.dispose()
            self._failed[ext_id] = f"{type(exc).__name__}: {exc}"
            return self.state(ext_id)

        self._failed.pop(ext_id, None)
        self._active[ext_id] = runtime
        return self.state(ext_id)

    def deactivate(self, ext_id: str) -> Optional[ExtensionInfo]:
        """停用单个扩展：逆序撤销全部贡献（幂等）。"""
        runtime = self._active.pop(ext_id, None)
        if runtime is not None:
            deactivate = getattr(runtime.module, "deactivate", None)
            if callable(deactivate):
                try:
                    deactivate()
                except Exception as exc:  # 扩展的 deactivate 失败不阻止宿主撤销
                    runtime.warnings.append(f"{ext_id}: deactivate 抛异常（{exc}）")
            runtime.group.dispose()
        self._failed.pop(ext_id, None)
        return self.state(ext_id)

    def activate_enabled(self) -> list[ExtensionInfo]:
        """激活所有「后端说启用」且 TUI 有实现的扩展（启动期入口）。"""
        for state in self.rows():
            if state.enabled and self._has_tui_entry(state.id):
                self.activate(state.id)
        return self.rows()

    def dispose(self) -> None:
        """App 退出：停用全部扩展并清空注册表。"""
        for ext_id in list(self._active):
            self.deactivate(ext_id)
        self._slots.dispose()

    # -- 启停（写后端）----------------------------------------------------

    async def set_enabled(self, ext_id: str, enabled: bool) -> ExtensionToggleResult:
        """``PUT /api/extensions/{id}`` 并在本地立即生效（不需要重启）。

        ``applied=False`` 时**不改本地状态**，把原因交给调用方回滚开关（G3 / F9）。
        """
        try:
            payload = await self._request(
                "PUT", f"/extensions/{ext_id}", data={"enabled": enabled}
            )
        except Exception as exc:
            return ExtensionToggleResult(
                extension_id=ext_id,
                enabled=not enabled,
                applied=False,
                error=f"{type(exc).__name__}: {exc}",
                state=self.state(ext_id),
            )

        data = payload if isinstance(payload, dict) else {}
        applied = bool(data.get("applied", True))
        error = str(data.get("error") or "")
        if not applied:
            return ExtensionToggleResult(
                extension_id=ext_id,
                enabled=not enabled,
                applied=False,
                error=error or "后端未完全应用本次变更",
                state=self.state(ext_id),
            )

        row = dict(self._backend_rows.get(ext_id) or {})
        row["id"] = ext_id
        row["enabled"] = enabled
        self._backend_rows[ext_id] = row
        if enabled:
            self.activate(ext_id)
        else:
            self.deactivate(ext_id)
        write_cache(self._cache_path, self._backend_rows.values())
        return ExtensionToggleResult(
            extension_id=ext_id,
            enabled=enabled,
            applied=True,
            error="",
            state=self.state(ext_id),
        )

    # -- 界面挂载点 -------------------------------------------------------

    def mount_target(self, slot: str, container: Any) -> Disposable:
        """界面提供一个槽位容器；返回句柄（dispose 时摘掉容器登记）。"""
        return self._slots.attach_target(slot, container)

    def unmount_target(self, slot: str, container: Any) -> None:
        """容器即将销毁（屏幕切换）：摘掉它的挂载记录。"""
        self._slots.detach_target(slot, container)

    def slot_count(self, slot: str, owner: str | None = None) -> int:
        """某槽位已挂载的 widget 数（验收断言用）。"""
        return self._slots.count(slot, owner)

    # -- 内部 -------------------------------------------------------------

    def _make_http(self) -> Optional[Callable[..., Any]]:
        return None if self._http_factory is None else self._request

    async def _request(
        self,
        method: str,
        path: str,
        *,
        params: Optional[dict[str, Any]] = None,
        data: Any = None,
    ) -> Any:
        """走 :func:`broca_tui.plugins.http.request_via` 发一次请求。"""
        return await request_via(self._http_factory, method, path, params=params, data=data)

    def _notify_message(self, message: str, severity: str = "info") -> None:
        """把扩展的提示转给 App（实现见 ``plugins/notify.py``）。"""
        notify_user(message, severity, notify=self._notify, app=self._app)
