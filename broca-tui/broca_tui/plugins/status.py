"""扩展状态的取值与中文标签（**唯一来源**）。

为什么单列一个模块而不是塞在 :mod:`broca_tui.plugins.host` 里：状态值是「界面与服务端
之间的公开词表」——设置屏、状态栏、测试都按它对齐。把它与宿主实现解耦之后：

* 界面层只 import 这张表，不会因为读到宿主而顺带引入 HTTP/主题依赖；
* 新增状态时改一处即可，避免「宿主里叫 ``failed``、界面里写「加载失败」」这种拼写漂移。
"""

from __future__ import annotations

__all__ = [
    "EXTENSION_STATUS_LABELS",
    "STATUS_ACTIVE",
    "STATUS_DISABLED",
    "STATUS_FAILED",
    "STATUS_MISSING_IMPL",
    "STATUS_PENDING",
    "STATUS_UNSUPPORTED",
    "SYNC_NOTICE",
]

#: 状态未同步时的提示文案（设置屏与状态栏共用，唯一来源）。
SYNC_NOTICE = "扩展状态未同步"

STATUS_ACTIVE = "active"
STATUS_DISABLED = "disabled"
STATUS_FAILED = "failed"
STATUS_MISSING_IMPL = "missing_impl"
STATUS_PENDING = "pending"
STATUS_UNSUPPORTED = "unsupported"

#: 状态 → 中文标签（**唯一来源**：设置屏只渲染，不自己拼文案）。
#:
#: ``unsynced`` 不是状态而是「未同步」徽标 —— 它和 ``status`` 正交（任何状态都可能
#: 叠加「未同步」），放进同一张表是为了让界面层只认一张表。
EXTENSION_STATUS_LABELS: dict[str, str] = {
    STATUS_ACTIVE: "已启用",
    STATUS_DISABLED: "已停用",
    STATUS_FAILED: "加载失败",
    STATUS_UNSUPPORTED: "不适用",
    STATUS_MISSING_IMPL: "TUI 无实现",
    STATUS_PENDING: "待激活",
    "unsynced": SYNC_NOTICE,
}
