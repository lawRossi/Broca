"""扩展根目录与入口文件的解析（TUI 侧，不靠 ``parents[N]`` 猜）。

为什么必须显式规定：``GET /api/extensions`` 的返回体**不含路径**，而 ``broca-tui`` 的
打包声明是 ``include = ["broca_tui*"]`` —— 不含 ``extensions/``。于是「插件在哪」只能由
本模块决定，且必须覆盖「从仓库外任意工作目录启动」这条真实路径（G3 / F10）。

解析顺序（与后端 ``app/extensions/paths.py`` 同思想）：

1. ``BROCA_TUI_EXTENSIONS_DIR`` —— TUI 专用覆盖（测试与自定义安装）
2. ``BROCA_EXTENSIONS_DIR`` —— 复用后端同名变量，一处配置两端生效
3. 仓库标记 ``pnpm-workspace.yaml`` → ``<repo>/extensions``（dev）；
   否则 ``<broca_home>/web/extensions``（生产安装布局）
4. 仓库相对兜底 ``<package_root>/../../extensions``

**不看 ``cwd``**：所以 ``cd /tmp && broca tui`` 与在仓库里启动解析出同一个目录。
"""

from __future__ import annotations

import importlib.util
import os
import sys
from pathlib import Path
from types import ModuleType
from typing import Mapping

__all__ = [
    "ENTRY_FILENAME",
    "ENV_BACKEND_EXTENSIONS_DIR",
    "ENV_TUI_EXTENSIONS_DIR",
    "ExtensionsRootResolution",
    "load_extension_module",
    "load_sibling_module",
    "resolve_extensions_root",
    "tui_entry_dir",
    "tui_entry_file",
]

#: TUI 专用覆盖（优先级最高）。
ENV_TUI_EXTENSIONS_DIR = "BROCA_TUI_EXTENSIONS_DIR"
#: 与后端同名的覆盖（第二优先）。
ENV_BACKEND_EXTENSIONS_DIR = "BROCA_EXTENSIONS_DIR"

#: dev 仓库标记：它的存在说明当前是仓库布局而不是安装布局。
REPO_MARKER = "pnpm-workspace.yaml"
#: 扩展目录名（相对 repo 根 / ``<broca_home>/web``）。
EXTENSIONS_DIRNAME = "extensions"
#: 某个扩展里 TUI 实现所在子目录（与后端 ``backend/`` 对称）。
TUI_DIRNAME = "tui"
#: TUI 实现入口文件名（与后端 ``backend/extension.py`` 对称）。
ENTRY_FILENAME = "extension.py"

#: ``broca_tui/`` 包目录（``.../broca-tui/broca_tui``）。
PACKAGE_ROOT = Path(__file__).resolve().parent.parent


class ExtensionsRootResolution:
    """解析结果 + 来源说明（设置屏/日志可以告诉用户「插件目录是从哪来的」）。"""

    __slots__ = ("path", "source")

    def __init__(self, path: Path, source: str) -> None:
        self.path = path
        self.source = source

    def __repr__(self) -> str:  # pragma: no cover - 仅调试
        return f"ExtensionsRootResolution(path={self.path!r}, source={self.source!r})"


def _clean(value: str | None) -> str:
    return (value or "").strip()


def _repo_root_from(package_root: Path) -> Path | None:
    """从包目录向上找仓库标记；找不到返回 ``None``。"""
    for candidate in (package_root, *package_root.parents):
        if (candidate / REPO_MARKER).exists():
            return candidate
    return None


def resolve_extensions_root(
    *,
    environ: Mapping[str, str] | None = None,
    package_root: Path | None = None,
    home: Path | None = None,
) -> ExtensionsRootResolution:
    """按四段顺序解析扩展根目录，返回 :class:`ExtensionsRootResolution`。

    Args:
        environ: 环境变量（默认 ``os.environ``，测试可注入）。
        package_root: ``broca_tui`` 包目录（默认本模块所在包）。
        home: 用户主目录（默认 ``Path.home()``，测试注入 tmp 目录）。
    """
    env = os.environ if environ is None else environ
    root = package_root or PACKAGE_ROOT

    explicit = _clean(env.get(ENV_TUI_EXTENSIONS_DIR))
    if explicit:
        return ExtensionsRootResolution(Path(explicit).expanduser().resolve(), ENV_TUI_EXTENSIONS_DIR)

    shared = _clean(env.get(ENV_BACKEND_EXTENSIONS_DIR))
    if shared:
        return ExtensionsRootResolution(Path(shared).expanduser().resolve(), ENV_BACKEND_EXTENSIONS_DIR)

    repo_root = _repo_root_from(root)
    if repo_root is not None:
        return ExtensionsRootResolution(repo_root / EXTENSIONS_DIRNAME, "repo-marker")

    user_home = (home or Path.home()).expanduser()
    return ExtensionsRootResolution(
        user_home / ".broca" / "web" / EXTENSIONS_DIRNAME, "installed-layout"
    )


def tui_entry_dir(root: Path, extension_id: str) -> Path:
    """``<root>/<id>/tui`` —— TUI 实现的固定位置。"""
    return Path(root) / extension_id / TUI_DIRNAME


def tui_entry_file(root: Path, extension_id: str) -> Path:
    """``<root>/<id>/tui/extension.py``。"""
    return tui_entry_dir(root, extension_id) / ENTRY_FILENAME


def load_extension_module(entry: Path, extension_id: str) -> ModuleType:
    """用 ``spec_from_file_location`` 加载扩展的 TUI 入口（不做静态 import 表）。

    与后端 ``app/extensions/host.py`` 同法：**目录扫描 + 动态加载**，因此新增扩展
    不需要改 ``broca_tui/`` 的任何一行（G3 / F7）。

    Raises:
        FileNotFoundError: 入口文件不存在。
        Exception: 模块自身 import 期抛出的任何异常（由宿主隔离）。
    """
    path = Path(entry)
    if not path.is_file():
        raise FileNotFoundError(f"扩展入口不存在: {path}")

    module_name = f"broca_tui_ext_{extension_id.replace('-', '_')}"
    spec = importlib.util.spec_from_file_location(module_name, path)
    if spec is None or spec.loader is None:  # pragma: no cover - 理论上不可达
        raise ImportError(f"无法为 {path} 构建 import spec")

    module = importlib.util.module_from_spec(spec)
    # 先登记再执行：模块内部若 `import` 自己（或在异常回溯里）能解析到。
    sys.modules[module_name] = module
    try:
        spec.loader.exec_module(module)
    except Exception:
        sys.modules.pop(module_name, None)
        raise
    return module


def load_sibling_module(entry_file: Path, name: str) -> ModuleType:
    """加载扩展目录里的兄弟模块（``tui/`` 下的 ``stats_card.py`` 这类）。

    与后端 ``app/extensions/host.py::load_sibling_module`` 同法、同目的：

    * **不用 ``sys.path`` 注入**：把扩展目录塞进 ``sys.path`` 会让同名模块（比如两个扩展
      都有 ``utils.py``）互相串味，且宿主退出后无法回收；
    * **不改扩展的写法**：扩展内部可以写 ``from . import`` 之外的相对路径吗？不能 ——
      扩展是「目录里的一堆文件」，没有包的 ``__init__`` 链。所以由加载器按路径造 spec，
      注册成 ``broca_tui_ext_<id>__<name>`` 后再执行，模块内再引兄弟模块时用同一个函数；
    * **每进程一次**：同名已注册则直接返回（``sys.modules`` 命中），因此模块级状态
      （如探测缓存）不会因为多次挂载而重建。

    Args:
        entry_file: 调用方自己的 ``__file__``（兄弟模块与它同目录）。
        name: 兄弟模块文件名（不含 ``.py``）。

    Raises:
        FileNotFoundError: 文件不存在（扩展写错路径，属于该扩展的加载失败）。
    """
    base = Path(entry_file).resolve().parent
    path = base / f"{name}.py"
    if not path.is_file():
        raise FileNotFoundError(f"扩展兄弟模块不存在: {path}")

    owner = base.parent.name.replace("-", "_")
    module_name = f"broca_tui_ext_{owner}__{name}"
    existing = sys.modules.get(module_name)
    if existing is not None:
        return existing

    spec = importlib.util.spec_from_file_location(module_name, path)
    if spec is None or spec.loader is None:  # pragma: no cover - 理论上不可达
        raise ImportError(f"无法为 {path} 构建 import spec")

    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    try:
        spec.loader.exec_module(module)
    except Exception:
        sys.modules.pop(module_name, None)
        raise
    return module
