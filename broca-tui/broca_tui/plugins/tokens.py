"""槽位名 / component token 名 —— ``packages/ui/src/registry/tokens.ts`` 的 Python 镜像。

**唯一来源是 TS**：`tests/test_plugin_tokens_mirror.py` 直接解析
``packages/ui/src/registry/tokens.ts`` 并逐字比对名字集合，任何一边改了另一边没跟上
都会变红。手抄一份再"记得同步"是上一轮结构债的成因。

这里额外记录**本宿主对每个槽 / 贡献点的处理方式**（计划 Task 3.1 的关键决策表）：
不实现的槽必须显式列进 :data:`UNSUPPORTED_SLOTS`，而不是沉默地什么都不做 ——

======================  ============================================
Web 槽 / 贡献点           TUI 处理
======================  ============================================
``left`` / ``right`` /   :data:`IMPLEMENTED_SLOTS`（有真实挂载点）
``header-actions`` /
``dialogs``
``header`` / ``banner`` /:data:`UNSUPPORTED_SLOTS`（本期无消费者，见计划非目标）
``message-actions`` /
``turn-footer`` /
``diff-viewer``
``root``                不支持（无全局挂载面）
``chatAction``          接受但无操作（本期无 header 🔍 消费者）
``screen``              接受但无操作（TUI 无插件整屏能力）
======================  ============================================
"""

from __future__ import annotations

__all__ = [
    "COMPONENT_TOKENS",
    "DEFAULT_HOSTS",
    "HOST_KIND",
    "IMPLEMENTED_SLOTS",
    "SLOT_NAMES",
    "UNSUPPORTED_SLOTS",
]

#: 本宿主标识：写进 ``ExtensionContext.host``，也是 ``extension.json`` 的 hosts 取值。
HOST_KIND = "tui"

#: ``hosts`` 缺省值（与 TS ``contract.ts:60`` / ``state.ts:88`` 一致）。
#: 加宿主**不改变**该默认含义：未声明 ``hosts`` 的历史扩展仍然只面向 Web + VS Code。
DEFAULT_HOSTS: tuple[str, ...] = ("web", "vscode")

#: 9 个槽名（``SLOT_NAMES``，顺序与 TS 一致）。
SLOT_NAMES: tuple[str, ...] = (
    "header",
    "banner",
    "left",
    "right",
    "dialogs",
    "message-actions",
    "turn-footer",
    "diff-viewer",
    "header-actions",
)

#: 真正实现（有挂载点）的槽。
IMPLEMENTED_SLOTS: tuple[str, ...] = ("left", "right", "header-actions", "dialogs")

#: 声明不支持、但调用时必须安全返回空句柄的槽。
UNSUPPORTED_SLOTS: tuple[str, ...] = tuple(
    name for name in SLOT_NAMES if name not in IMPLEMENTED_SLOTS
)

#: 6 个 component token（``COMPONENT_TOKENS``）。本期只有 ``AudioInput`` 有内置消费者
#: （voice-input 插件往 chat_input 注入麦克风），其余 5 个登记后可被插件覆盖/查询。
COMPONENT_TOKENS: tuple[str, ...] = (
    "DiffViewer",
    "AudioInput",
    "FilePicker",
    "Feedback",
    "SessionPanel",
    "HostActions",
)
