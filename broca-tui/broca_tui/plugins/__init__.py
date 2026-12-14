"""TUI 插件宿主。

依赖约束（由 ``tests/test_architecture.py`` 守卫）：本包只允许依赖 ``core`` 与
``widgets/common``，不得依赖 ``screens`` / ``stores`` / ``api`` / ``app``。HTTP 端口与
主题管理器都由组合根（``app.py``）注入，因此这里既不认识 ``APIClient`` 也不认识
``ThemeRuntime`` —— 换实现不用改插件层。
"""

from broca_tui.plugins.host import (
    EXTENSION_STATUS_LABELS,
    STATUS_ACTIVE,
    STATUS_DISABLED,
    STATUS_FAILED,
    STATUS_MISSING_IMPL,
    STATUS_PENDING,
    STATUS_UNSUPPORTED,
    SYNC_NOTICE,
    TuiExtensionHost,
)

__all__ = [
    "EXTENSION_STATUS_LABELS",
    "STATUS_ACTIVE",
    "STATUS_DISABLED",
    "STATUS_FAILED",
    "STATUS_MISSING_IMPL",
    "STATUS_PENDING",
    "STATUS_UNSUPPORTED",
    "SYNC_NOTICE",
    "TuiExtensionHost",
]
