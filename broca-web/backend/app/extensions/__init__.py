"""后端扩展平台（Phase 2）。

模块划分：
- :mod:`app.extensions.paths`   — 扩展根目录解析（纯函数，不猜 `parents[N]`）
- :mod:`app.extensions.manifest`— `extension.json` 校验 / 归一化
- :mod:`app.extensions.state`   — 启用/停用状态文件 `extensions.json`
- :mod:`app.extensions.host`    — 发现 → 加载 → 生命周期（异常隔离）

设计底线：坏扩展只被 ``logger.warning`` 跳过，绝不抛到启动流程。
"""

from app.extensions.host import ExtensionHost, LoadedExtension, get_extension_host
from app.extensions.manifest import (
    EXTENSION_API_VERSION,
    ExtensionBackendManifest,
    ExtensionManifestError,
    parse_extension_manifest,
)
from app.extensions.paths import resolve_extensions_root
from app.extensions.state import (
    extensions_state_path,
    is_enabled,
    list_overrides,
    set_enabled,
)

__all__ = [
    "EXTENSION_API_VERSION",
    "ExtensionBackendManifest",
    "ExtensionHost",
    "ExtensionManifestError",
    "LoadedExtension",
    "extensions_state_path",
    "get_extension_host",
    "is_enabled",
    "list_overrides",
    "parse_extension_manifest",
    "resolve_extensions_root",
    "set_enabled",
]
