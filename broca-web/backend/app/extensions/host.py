"""扩展宿主：发现 → 校验 → 装配 → 释放。

约定（Phase 2 契约）：
- 扩展模块由**文件路径**加载（``spec_from_file_location``），绕开连字符目录名不能
  当包名的限制；模块名固定为 ``broca_ext_<id 下划线化>``。
- 每次 ``load()`` 都丢弃 ``sys.modules`` 里的旧模块再重新执行 —— 同一份 fixture 在一个
  进程里会被反复加载（测试 / 重载），复用旧对象会「假绿」。
- 任何单个扩展的错误（坏 manifest、import 失败、没导出 ``APIRouter``、``startup()``
  抛异常）都只影响它自己：记 warning，其余扩展与核心 API 照常。
- 实现可以拆进同目录的兄弟模块（``broca_socket.py`` / ``asr_service.py`` …），用
  :func:`load_sibling_module` 加载 —— 不用污染 ``sys.path``，也不用把 400 行塞进
  ``extension.py``。
- 扩展 router **不得自带 ``/api`` 前缀**，由装配端（``ExtensionHost.mount_app_routes``，
  唯一调用点 ``app/main.py``）统一加 ``/api`` + ``manifest.prefix``；manifest 的
  ``prefix`` 用于 ``/session`` 这类公共前缀。
- **装配是运行期可重复动作**：``mount_app_routes`` 挂、``_unmount_one`` 摘，两者都按
  扩展 id + route 对象身份精确定位，所以「启用/停用扩展」不需要重启后端。
"""

from __future__ import annotations

import asyncio
import importlib.util
import inspect
import sys
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from pathlib import Path
from types import ModuleType
from typing import Any

from fastapi import APIRouter
from loguru import logger

from app.extensions.manifest import (
    ExtensionBackendManifest,
    ExtensionManifestError,
    parse_extension_manifest,
)
from app.extensions.state import is_enabled, log_state_path_once


@dataclass
class LoadedExtension:
    """一次加载的结果；``error`` 非空表示该扩展被跳过（其余扩展不受影响）。"""

    manifest: ExtensionBackendManifest
    module: ModuleType | None = None
    router: APIRouter | None = None
    #: 可选：WebSocket 路由。**永远挂 ``/api``**，不吃 ``manifest.prefix``，
    #: 也不带 ``verify_token``（见 :func:`mount_extension_ws_routers`）。
    ws_router: APIRouter | None = None
    enabled: bool = True
    error: str | None = None
    disposables: list[Callable[[], object]] = field(default_factory=list)

    @property
    def id(self) -> str:
        return self.manifest.id


@dataclass
class MountedRoutes:
    """一个扩展挂到 ``app.router.routes`` 上的**具体 route 对象**。

    记住对象身份（而不是路径前缀）是运行期精确摘除的唯一办法：两个扩展共用
    ``/session`` 这类前缀时，按前缀删会把兄弟扩展的端点一起删掉。
    """

    rest: list[Any] = field(default_factory=list)
    ws: list[Any] = field(default_factory=list)


def _load_module_from_path(
    module_name: str,
    path: Path,
    *,
    use_bytecode_cache: bool = True,
) -> ModuleType:
    """按文件路径执行模块并登记到 ``sys.modules``（重复加载会先丢弃旧对象）。

    ``use_bytecode_cache=False`` 时直接编译源码执行，绕开 ``__pycache__``：Python 的
    pyc 失效判据是「源文件 mtime + size」，同一秒内写两次等长内容会命中旧 pyc ——
    对「改文件 → 重新加载 → 真的换实现」这条语义是致命的（表现为改了没生效）。
    兄弟模块走这条路径，扩展入口保持原行为（其模块名按扩展 id 唯一）。
    """
    sys.modules.pop(module_name, None)

    spec = importlib.util.spec_from_file_location(module_name, path)
    if spec is None or spec.loader is None:  # pragma: no cover - 极少数非法路径
        raise ImportError(f"无法为 {path} 创建模块 spec")

    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    try:
        if use_bytecode_cache:
            spec.loader.exec_module(module)
        else:
            source = path.read_text(encoding="utf-8")
            exec(compile(source, str(path), "exec"), module.__dict__)  # noqa: S102
    except BaseException:
        sys.modules.pop(module_name, None)
        raise
    return module



def _import_extension_module(manifest: ExtensionBackendManifest) -> ModuleType:
    """按文件路径加载扩展模块（支持连字符目录名）。"""
    entry_path = manifest.entry_path
    if not entry_path.is_file():
        raise FileNotFoundError(f"入口文件不存在: {entry_path}")

    # 丢弃上一次执行留下的模块对象：否则改了文件 / 改了状态仍会拿到旧 router。
    return _load_module_from_path(manifest.module_name, entry_path)


def load_sibling_module(entry_file: str | Path, name: str) -> ModuleType:
    """加载**扩展入口同目录**的兄弟模块（多文件后端扩展的官方写法）。

    用法（扩展入口 ``backend/extension.py`` 里）::

        from app.extensions.host import load_sibling_module

        config = load_sibling_module(__file__, "config")
        ws = load_sibling_module(__file__, "feishu_ws")

    两个硬约束：

    1. **模块名全局唯一前缀** —— 实际登记进 ``sys.modules`` 的名字是
       ``broca_ext_sibling_<name>``。``name`` 必须在一个进程内唯一：两个扩展各自有
       一个 ``config.py`` 时会互相顶掉 ``sys.modules`` 里的同一条目（虽然两者都会拿到
       各自的函数对象，但 ``import broca_ext_sibling_config`` 只会解析到一个）。
       需要真正隔离时，让 ``name`` 带上扩展特征（``feishu_bridge_config``）。
    2. **每次调用都重新执行模块代码**（先 ``sys.modules.pop`` 再 exec，与
       ``_import_extension_module`` 同款语义）—— 这是为了让「改文件 → 重新加载 → 真的
       换实现」成立（测试与 dev 重载依赖它）。因此调用方应把结果缓存成模块级变量
       （``config = load_sibling_module(__file__, "config")``），**不要**放进热路径。

    Args:
        entry_file: 扩展入口文件的路径（通常是 ``__file__``）；兄弟模块按它的**目录**定位。
        name: 兄弟模块名（不含 ``.py``），即 ``<entry 同目录>/<name>.py``。

    Returns:
        执行后的模块对象。

    Raises:
        ImportError: 文件不存在 / 无法创建 spec / 模块执行失败（由扩展自己隔离）。

    """
    directory = Path(entry_file).resolve().parent
    path = directory / f"{name}.py"
    if not path.is_file():
        raise ImportError(f"兄弟模块不存在: {path}")

    try:
        return _load_module_from_path(
            f"broca_ext_sibling_{name}", path, use_bytecode_cache=False
        )
    except ImportError:
        raise
    except BaseException as exc:  # 统一成 ImportError，便于扩展捕获
        raise ImportError(f"兄弟模块 {path} 加载失败: {exc}") from exc



class ExtensionHost:
    """扩展发现 / 加载 / 生命周期。测试可注入 ``root`` 与 ``enabled_resolver``。"""

    def __init__(
        self,
        root: str | Path | None = None,
        enabled_resolver: Callable[[str], bool] | None = None,
    ) -> None:
        self._explicit_root = Path(root) if root is not None else None
        self._enabled_resolver = enabled_resolver
        self._manifests: list[ExtensionBackendManifest] | None = None
        self._loaded: list[LoadedExtension] = []
        self._root_logged = False
        #: 该扩展在 ``app.router.routes`` 上挂载的具体 route 对象（按扩展 id 归档）
        self._mounted: dict[str, MountedRoutes] = {}
        #: 扩展路由装配到的 FastAPI 实例（``mount_app_routes`` 时记录）
        self._app: Any | None = None
        #: 挂到扩展 REST 路由上的依赖（生产是 ``[Depends(verify_token)]``）
        self._rest_dependencies: list[Any] = []
        #: 「已经扫过一遍」的标记。**不能用 ``self._loaded`` 当缓存判据**：停用会把
        #: 条目移出 ``_loaded``，空列表会让下一次 ``load()`` 全量重扫并重新 import，
        #: 把仍启用的扩展模块对象换掉（状态分裂）。
        self._scanned = False

    # --- 根目录 ---

    @property
    def root(self) -> Path:
        if self._explicit_root is not None:
            return self._explicit_root
        from app.core.config import settings

        return settings.extensions_root

    # --- 发现 ---

    def discover(self, *, force: bool = False) -> list[ExtensionBackendManifest]:
        """扫描扩展根目录，返回**全部**合法扩展的 manifest（坏扩展跳过）。

        纯前端扩展（没有 ``backend.entry``，例如 ``screenshot``）也在返回里：它们是设置页
        必须能列出、能启停的扩展，但不会有路由。只想装配后端路由的调用方（``load()``）
        用 ``manifest.has_backend`` 过滤。
        """
        if self._manifests is not None and not force:
            return self._manifests

        root = self.root
        if not self._root_logged:
            self._root_logged = True
            logger.info("扩展根目录: {}", root)
            log_state_path_once()

        manifests: list[ExtensionBackendManifest] = []
        if not root.is_dir():
            logger.warning("扩展目录不存在，跳过扩展发现: {}", root)
            self._manifests = manifests
            return manifests

        for child in sorted(root.iterdir(), key=lambda p: p.name):
            if not child.is_dir() or child.name.startswith((".", "_")):
                continue
            try:
                manifest = parse_extension_manifest(child)
            except ExtensionManifestError as exc:
                logger.warning("跳过扩展 {}: {}", child.name, exc)
                continue
            except Exception as exc:
                # 兜底：任何坏扩展都不得冒泡到启动流程 / import 流程
                logger.warning("跳过扩展 {}: 未预期的错误 {}", child.name, exc)
                continue
            manifests.append(manifest)

        self._manifests = manifests
        backend_ids = [m.id for m in manifests if m.has_backend]
        logger.info(
            "发现 %d 个扩展（其中 %d 个带后端路由）: {}",
            len(manifests),
            len(backend_ids),
            ", ".join(m.id for m in manifests) or "-",
        )
        return manifests

    # --- 加载 ---

    def _resolve_enabled(self, extension_id: str) -> bool:
        resolver = self._enabled_resolver or is_enabled
        try:
            return bool(resolver(extension_id))
        except Exception as exc:
            logger.warning("读取扩展 {} 的启停状态失败，按启用处理: {}", extension_id, exc)
            return True

    def load(self, *, force: bool = False) -> list[LoadedExtension]:
        """Import 所有**启用**的后端扩展，返回加载结果（停用的不返回）。"""
        if self._scanned and not force:
            return self._loaded

        loaded: list[LoadedExtension] = []
        for manifest in self.discover(force=force):
            if not manifest.has_backend:
                # 纯前端扩展：没有可装配的路由，但它的启停状态仍由 extensions.json 管。
                logger.debug("扩展 {} 无 backend.entry，跳过路由装配（纯前端扩展）", manifest.id)
                continue
            if not self._resolve_enabled(manifest.id):
                logger.info("扩展 {} 已停用，跳过加载", manifest.id)
                continue

            try:
                module = _import_extension_module(manifest)
            except Exception as exc:
                entry = self._entry_from_module(
                    manifest, module=None, error=f"import failed: {exc}"
                )
                logger.warning("扩展 {} 加载失败，已跳过: {}", manifest.id, exc)
                loaded.append(entry)
                continue

            entry = self._entry_from_module(manifest, module=module, error=None)
            loaded.append(entry)

        self._loaded = loaded
        self._scanned = True
        return loaded

    @staticmethod
    def _entry_from_module(
        manifest: ExtensionBackendManifest,
        *,
        module: ModuleType | None,
        error: str | None,
    ) -> LoadedExtension:
        """把「import 结果」归一成 :class:`LoadedExtension`（校验 router / ws_router）。

        ``load()``（全量）与 :meth:`load_one`（单个）共用这一段，避免两条路径对
        「什么算合法 router」的判断漂移。
        """
        entry = LoadedExtension(manifest=manifest)
        if error is not None:
            entry.error = error
            return entry
        entry.module = module

        router = getattr(module, "router", None)
        if isinstance(router, APIRouter):
            entry.router = router
        else:
            entry.error = f"{manifest.entry} 未导出 APIRouter 类型的 router"
            logger.warning("扩展 {} 未导出 APIRouter `router`，跳过注册: {}", manifest.id, manifest.entry)

        # ws_router 是**可选**能力：缺省不警告（绝大多数扩展没有 WS）。
        ws_router = getattr(module, "ws_router", None)
        if ws_router is not None:
            if isinstance(ws_router, APIRouter):
                entry.ws_router = ws_router
            else:
                logger.warning(
                    "扩展 {} 的 `ws_router` 不是 APIRouter（{}），已忽略；REST 路由不受影响",
                    manifest.id,
                    type(ws_router).__name__,
                )
        return entry

    async def load_one(self, manifest: ExtensionBackendManifest) -> LoadedExtension:
        """Import **单个**扩展（运行期启用用），结果并入 ``self._loaded``。

        import 走 ``asyncio.to_thread``：重依赖扩展（``voice-input`` 的 sherpa-onnx）
        在事件循环里同步 import 会把整个后端卡住，而 ``PUT`` 期间正好有别的请求在飞。
        """
        try:
            module = await asyncio.to_thread(_import_extension_module, manifest)
        except Exception as exc:
            logger.warning("扩展 {} 加载失败，已跳过: {}", manifest.id, exc)
            return self._add_loaded(
                self._entry_from_module(manifest, module=None, error=f"import failed: {exc}")
            )

        entry = self._entry_from_module(manifest, module=module, error=None)
        return self._add_loaded(entry)

    def _add_loaded(self, entry: LoadedExtension) -> LoadedExtension:
        """把 entry 放进 ``_loaded``（同 id 的旧对象被替换，不留重复条目）。"""
        self._loaded = [existing for existing in self._loaded if existing.id != entry.id]
        self._loaded.append(entry)
        return entry

    @property
    def extensions(self) -> list[LoadedExtension]:
        """当前已加载的扩展（未 ``load()`` 时先加载）。"""
        return self.load()

    # --- 装配（REST + WS）---

    def mount_app_routes(self, app: Any, *, dependencies: Iterable[Any] = ()) -> int:
        """把当前**已加载**扩展的路由挂到 ``app`` 上，返回成功挂载的扩展数。

        这是扩展路由的**唯一**装配入口 —— 启动期（``app/main.py``）与运行期
        （``PUT /api/extensions/{id}``）走同一条路径，否则两套实现必然漂移。

        REST 路由挂 ``/api`` + ``manifest.prefix``，并把装配端注入的 ``dependencies``
        （生产是 ``verify_token``）原样带上；``ws_router`` 仍固定挂 ``/api``、不吃
        ``manifest.prefix``、**不带** ``dependencies``（WS 握手没有 ``Authorization``
        头，鉴权由扩展自己做）。

        扩展路由追加在表尾，因此不会抢占核心同名路径（Starlette 按注册顺序匹配）。
        单个扩展装配失败只记 warning，其余扩展与核心 API 不受影响。
        """
        self._app = app
        self._rest_dependencies = list(dependencies)
        entries = self.load()  # 记录 _scanned，避免后续重复全量扫描/import
        self._scanned = True

        mounted = 0
        for entry in entries:
            try:
                routes = self._mount_one(entry)
            except Exception as exc:
                logger.warning("扩展 {} 的路由装配失败，已跳过: {}", entry.id, exc)
                continue
            if routes.rest or routes.ws:
                mounted += 1
        if mounted:
            logger.info(
                "已装配 {} 个扩展路由（REST: /api + manifest.prefix；WS: 固定 /api）",
                mounted,
            )
        return mounted

    def _mount_one(self, entry: LoadedExtension) -> MountedRoutes:
        """把**单个**扩展的路由复制成具体 route 对象并追加到 app 路由表（幂等）。"""
        existing = self._mounted.get(entry.id)
        if existing is not None:
            # 重复 include 会产生**新的** route 对象（spike 已证实），所以这个判重
            # 是正确性必需项，不是性能优化。
            return existing

        if self._app is None:
            # 未绑定 app 的测试 harness / 降级场景：不抛，只记 warning。
            logger.warning(
                "扩展 {} 的宿主尚未绑定 FastAPI app，跳过路由挂载（生命周期照常执行）",
                entry.id,
            )
            return MountedRoutes()

        mounted = MountedRoutes()

        if entry.router is not None:
            rest_router = APIRouter()
            rest_router.include_router(
                entry.router,
                prefix="/api" + (entry.manifest.prefix or ""),
                dependencies=self._rest_dependencies,
                tags=[f"ext:{entry.id}"],
            )
            mounted.rest = list(rest_router.routes)
            self._app.router.routes.extend(mounted.rest)

        ws_routes = _build_ws_routes(entry)
        if ws_routes:
            mounted.ws = ws_routes
            self._app.router.routes.extend(mounted.ws)

        if mounted.rest or mounted.ws:
            self._app.openapi_schema = None
        self._mounted[entry.id] = mounted
        return mounted

    def _unmount_one(self, extension_id: str) -> None:
        """按 route **对象身份**摘除该扩展那批路由（整表替换，不按路径前缀匹配）。"""
        mounted = self._mounted.pop(extension_id, None)
        if mounted is None:
            return
        if self._app is None:  # pragma: no cover - 只有极端的降级路径
            return
        doomed = {id(route) for route in (*mounted.rest, *mounted.ws)}
        if not doomed:
            return
        self._app.router.routes = [
            route for route in self._app.router.routes if id(route) not in doomed
        ]
        self._app.openapi_schema = None

    # --- 生命周期 ---

    async def startup(self) -> None:
        """逐个调用扩展的 ``startup()``，异常隔离。

        这是**启动期**语义（遍历全部已加载扩展）。运行期开关单个扩展**必须**用
        :meth:`_run_startup` —— 复用本方法会把兄弟扩展一起重启。
        """
        for entry in self.load():
            await self._run_startup(entry)

    async def shutdown(self) -> None:
        """逆序调用扩展的 ``shutdown()``，异常隔离（启动期/进程退出语义）。"""
        for entry in self._dispose_order():
            await self._run_shutdown(entry)

    async def _invoke_hook(
        self,
        entry: LoadedExtension,
        hook_name: str,
        *,
        record_error: bool,
    ) -> bool:
        """对**单个** entry 调一个生命周期钩子（同步/异步都支持，异常只 warning）。

        ``startup()`` / ``shutdown()`` / :meth:`apply_state` 共用这一段，所以「单个
        扩展的钩子怎么调」只有一份实现。
        """
        hook = getattr(entry.module, hook_name, None) if entry.module is not None else None
        if not callable(hook):
            return False
        try:
            result = hook()
            if inspect.isawaitable(result):
                await result
        except Exception as exc:
            if record_error:
                entry.error = f"{hook_name} failed: {exc}"
            logger.warning("扩展 {} 的 {}() 抛异常，已隔离: {}", entry.id, hook_name, exc)
            return False
        logger.info("扩展 {} 已{}", entry.id, "启动" if hook_name == "startup" else "关闭")
        return True

    async def _run_startup(self, entry: LoadedExtension) -> None:
        """只对**这一个** entry 调 ``startup()``。

        硬约束：``apply_state`` 只能用它，**不得**调用 :meth:`startup` —— 后者遍历
        ``self._loaded`` 全部扩展，在真机上就是「关掉语音输入，飞书桥接的 WS 监听一起
        断」，而且不报任何错。
        """
        await self._invoke_hook(entry, "startup", record_error=True)

    async def _run_shutdown(self, entry: LoadedExtension) -> None:
        """只对**这一个** entry 调 ``shutdown()``（异常只 warning，不写 ``error``）。"""
        await self._invoke_hook(entry, "shutdown", record_error=False)

    async def apply_state(self, extension_id: str) -> LoadedExtension | None:
        """让某个扩展的运行期状态与**状态真源**（``extensions.json``）一致。

        启用 → import（若未加载）→ 挂路由 → ``startup()``；停用 → ``shutdown()`` →
        摘路由 → 移出 ``_loaded``。状态已一致时直接返回（幂等：不重复 startup、不重复
        挂载）；每一步只作用于 **这一个** entry。

        Args:
            extension_id: 扩展 id。

        Returns:
            该扩展的加载结果；未知扩展（``discover()`` 里没有）返回 ``None``，
            纯前端扩展（无 ``backend.entry``）也返回 ``None`` —— 它没有后端可装，
            调用方应按「已应用」处理。状态本就一致时返回代表该扩展的结果（已加载时是
            原 entry，未加载时是一个 ``error=None`` 的空壳），这样「目标状态已到位」与
            「装载失败」在调用方眼里不会混成一件事。

        """
        manifest = next((m for m in self.discover() if m.id == extension_id), None)
        if manifest is None:
            return None
        if not manifest.has_backend:
            logger.debug("扩展 {} 无 backend.entry，启停无需装卸后端路由", extension_id)
            return None

        started = time.perf_counter()
        want = self._resolve_enabled(extension_id)
        current = next((entry for entry in self._loaded if entry.id == extension_id), None)
        mounted = extension_id in self._mounted

        if want and not mounted:
            entry = current if current is not None else await self.load_one(manifest)
            self._mount_one(entry)
            await self._run_startup(entry)
        elif not want and (mounted or current is not None):
            entry = current
            if entry is not None:
                await self._run_shutdown(entry)
            self._unmount_one(extension_id)
            self._loaded = [item for item in self._loaded if item.id != extension_id]
        else:
            # 状态已一致（例如重复停用一个从未加载的扩展）：不重复装卸。
            # 仍要返回「代表该扩展」的结果 —— ``None`` 会被调用方误读成「没装上」。
            logger.debug("扩展 {} 状态已一致（enabled={}），无需装卸", extension_id, want)
            return current if current is not None else LoadedExtension(manifest=manifest)

        logger.info(
            "扩展 {} 运行期装卸完成（enabled={}，耗时 {:.0f}ms）",
            extension_id,
            want,
            (time.perf_counter() - started) * 1000,
        )
        return entry

    def _dispose_order(self) -> Iterable[LoadedExtension]:
        return list(reversed(self._loaded))


def _build_ws_routes(entry: LoadedExtension) -> list[Any]:
    """把 ``entry.ws_router`` 的 routes 复制成具体 route 对象（**固定挂 ``/api``**）。

    ``manifest.backend.prefix`` **只作用于 REST**；WS URL 被客户端硬编码（例如
    ``/api/asr/stream``），参与拼装就没法让同一个扩展同时拥有
    ``/api/voice-input/status``（REST）与 ``/api/asr/stream``（WS）。
    """
    if entry.ws_router is None:
        return []
    ws_router = APIRouter()
    ws_router.include_router(entry.ws_router, prefix="/api")
    return list(ws_router.routes)


def mount_extension_ws_routers(
    app: Any,
    loaded: Iterable[LoadedExtension] | None = None,
) -> int:
    """把扩展的 ``ws_router`` 挂到 ``/api`` 下 —— **固定前缀，不吃 ``manifest.prefix``**。

    两条定死的规则（``docs/extensions-development.md`` §6 同款）：

    1. ``manifest.backend.prefix`` **只作用于 ``router``（REST）**，``ws_router`` 永远挂
       ``/api``。理由：WS URL 是被客户端**硬编码**的 —— VS Code 扩展宿主写死
       ``/api/asr/stream``（``broca-vscode/src/extension/asrClient.ts``），
       ``@broca/protocol`` 的 ``ASR_STREAM_PATH`` 也带 ``/asr/stream``。让 ``prefix``
       参与拼装，就没法让同一个扩展同时拥有 ``/api/voice-input/status``（REST）与
       ``/api/asr/stream``（WS）。
    2. **不带 ``verify_token``**。``HTTPBearer`` 与 WebSocket 路由不兼容（握手阶段没有
       ``Authorization`` 头），所以 WS 路由必须自己鉴权（query-param token + loopback
       校验）。**扩展作者有责任做这件事**。

    生产的装配入口是 :meth:`ExtensionHost.mount_app_routes`（REST + WS 一起挂）；本函数
    保留为**只挂 WS 的薄包装**，供既有的装配型测试与降级场景使用。单个扩展挂载失败只记
    warning，不影响其它扩展与核心 API。

    Returns:
        成功挂载的 ``ws_router`` 数量（便于启动日志与测试断言）。

    """
    mounted = 0
    entries = list(loaded) if loaded is not None else get_extension_host().load()
    for entry in entries:
        try:
            ws_routes = _build_ws_routes(entry)
        except Exception as exc:
            logger.warning("扩展 {} 的 WebSocket 路由装配失败，已跳过: {}", entry.manifest.id, exc)
            continue
        if not ws_routes:
            continue
        app.router.routes.extend(ws_routes)
        app.openapi_schema = None
        mounted += 1
    if mounted:
        logger.info("已装配 {} 个扩展 WebSocket 路由（前缀固定 /api）", mounted)
    return mounted


_host: ExtensionHost | None = None


def get_extension_host() -> ExtensionHost:
    """进程级单例（``app/api`` 装配与 ``app/main`` 生命周期共用同一份加载结果）。"""
    global _host
    if _host is None:
        _host = ExtensionHost()
    return _host


def reset_extension_host() -> None:
    """丢弃单例（测试用；下一次 ``get_extension_host()`` 会重新扫描）。"""
    global _host
    _host = None
