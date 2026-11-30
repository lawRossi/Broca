"""扩展宿主：发现 → 校验 → 装配 → 释放。

约定（Phase 2 契约）：
- 扩展模块由**文件路径**加载（``spec_from_file_location``），绕开连字符目录名不能
  当包名的限制；模块名固定为 ``broca_ext_<id 下划线化>``。
- 每次 ``load()`` 都丢弃 ``sys.modules`` 里的旧模块再重新执行 —— 同一份 fixture 在一个
  进程里会被反复加载（测试 / 重载），复用旧对象会「假绿」。
- 任何单个扩展的错误（坏 manifest、import 失败、没导出 ``APIRouter``、``startup()``
  抛异常）都只影响它自己：记 warning，其余扩展与核心 API 照常。
- 扩展 router **不得自带 ``/api`` 前缀**，由装配端（``app/api/__init__.py``）统一加；
  manifest 的 ``prefix`` 用于 ``/session`` 这类公共前缀。
"""

from __future__ import annotations

import importlib.util
import inspect
import sys
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from pathlib import Path
from types import ModuleType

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
    enabled: bool = True
    error: str | None = None
    disposables: list[Callable[[], object]] = field(default_factory=list)

    @property
    def id(self) -> str:
        return self.manifest.id


def _import_extension_module(manifest: ExtensionBackendManifest) -> ModuleType:
    """按文件路径加载扩展模块（支持连字符目录名）。"""
    entry_path = manifest.entry_path
    if not entry_path.is_file():
        raise FileNotFoundError(f"入口文件不存在: {entry_path}")

    module_name = manifest.module_name
    # 丢弃上一次执行留下的模块对象：否则改了文件 / 改了状态仍会拿到旧 router。
    sys.modules.pop(module_name, None)

    spec = importlib.util.spec_from_file_location(module_name, entry_path)
    if spec is None or spec.loader is None:  # pragma: no cover - 极少数非法路径
        raise ImportError(f"无法为 {entry_path} 创建模块 spec")

    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    try:
        spec.loader.exec_module(module)
    except BaseException:
        sys.modules.pop(module_name, None)
        raise
    return module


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
        if self._loaded and not force:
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

            entry = LoadedExtension(manifest=manifest)
            try:
                module = _import_extension_module(manifest)
            except Exception as exc:
                entry.error = f"import failed: {exc}"
                logger.warning("扩展 {} 加载失败，已跳过: {}", manifest.id, exc)
                loaded.append(entry)
                continue

            entry.module = module
            router = getattr(module, "router", None)
            if isinstance(router, APIRouter):
                entry.router = router
            else:
                entry.error = f"{manifest.entry} 未导出 APIRouter 类型的 router"
                logger.warning("扩展 {} 未导出 APIRouter `router`，跳过注册: {}", manifest.id, manifest.entry)
            loaded.append(entry)

        self._loaded = loaded
        return loaded

    @property
    def extensions(self) -> list[LoadedExtension]:
        """当前已加载的扩展（未 ``load()`` 时先加载）。"""
        return self.load()

    # --- 生命周期 ---

    async def startup(self) -> None:
        """逐个调用扩展的 ``startup()``，异常隔离。"""
        for entry in self.load():
            hook = getattr(entry.module, "startup", None) if entry.module is not None else None
            if not callable(hook):
                continue
            try:
                result = hook()
                if inspect.isawaitable(result):
                    await result
            except Exception as exc:
                entry.error = f"startup failed: {exc}"
                logger.warning("扩展 {} 的 startup() 抛异常，已隔离: {}", entry.manifest.id, exc)
            else:
                logger.info("扩展 {} 已启动", entry.manifest.id)

    async def shutdown(self) -> None:
        """逆序调用扩展的 ``shutdown()``，异常隔离。"""
        for entry in self._dispose_order():
            hook = getattr(entry.module, "shutdown", None) if entry.module is not None else None
            if not callable(hook):
                continue
            try:
                result = hook()
                if inspect.isawaitable(result):
                    await result
            except Exception as exc:
                logger.warning("扩展 {} 的 shutdown() 抛异常，已隔离: {}", entry.manifest.id, exc)
            else:
                logger.info("扩展 {} 已关闭", entry.manifest.id)

    def _dispose_order(self) -> Iterable[LoadedExtension]:
        return list(reversed(self._loaded))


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
