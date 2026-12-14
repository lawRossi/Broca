"""TUI 的数据模型（纯 dataclass，无 UI 依赖）。

从 ``stores/chat_store.py`` 抽出，供 stores / widgets / api 共用同一份定义。
"""

from dataclasses import dataclass, field
from typing import Any

__all__ = ["ExtensionInfo", "ExtensionToggleResult", "TurnSummary"]


@dataclass
class TurnSummary:
    """Turn 摘要数据类（简洁模式使用，对齐 Web ChatTurnCard.vue 的 TurnSummary 接口）。

    表示一个 Agent 执行轮次的摘要信息，包含用户输入、工具执行统计、最终回复等。
    """

    turn_id: str
    sequence_number: int
    agent_id: str
    agent_name: str
    user_message: str | None = None
    #: 一轮内的全部用户消息（非阻塞注入会产生多条，见 `core/turn_messages.py`）。
    user_messages: list[str] = field(default_factory=list)
    #: 与 `user_messages` 逐项对齐：`True` 表示这条是 agent / 系统组件发的，不是人类输入。
    user_message_from_agent: list[bool] = field(default_factory=list)
    #: 用户消息的附件（跨多条消息累积）。
    user_files: list[dict[str, Any]] = field(default_factory=list)
    status: str = "active"  # active, thinking, calling_tool, completed, error
    current_tool: str | None = None
    current_file_path: str | None = None
    current_tool_call_id: str | None = None
    current_todo_list: list[dict[str, Any]] = field(default_factory=list)
    total_duration: float = 0.0
    total_steps: int = 0
    tool_call_stats: list[dict[str, Any]] = field(default_factory=list)
    final_response: str = ""
    reasoning_content: str = ""
    is_active: bool = True
    started_at: float = 0.0  # timestamp in ms
    ended_at: float = 0.0  # timestamp in ms（0 = 还没结束/未知）
    created_at: str = ""
    last_message_id: str | None = None
    changed_files: dict[str, Any] | None = None
    error_message: str | None = None
    error_severity: str | None = None
    recovery_hint: str | None = None


@dataclass(frozen=True)
class ExtensionInfo:
    """一条扩展的「后端真相 + 运行期状态」合并视图（设置屏一行 / 宿主 ``rows()``）。

    字段与 ``packages/protocol`` 的 ``ExtensionSummary`` 对齐，外加 TUI 自己的
    ``status`` / ``reason``（运行期状态只有宿主知道）。放在 ``core/`` 里是因为
    ``plugins/`` 与 ``widgets/`` 都要用它，而两者不能互相依赖。
    """

    id: str
    name: str
    enabled: bool = False
    status: str = "disabled"
    reason: str = ""
    version: str = ""
    loading: str = ""
    hosts: tuple[str, ...] = ()
    description: str = ""
    has_backend: bool = False
    has_config: bool = False
    warnings: tuple[str, ...] = ()

    @property
    def active(self) -> bool:
        """是否正在运行（贡献已挂载）。"""
        return self.status == "active"


@dataclass(frozen=True)
class ExtensionToggleResult:
    """``PUT /api/extensions/{id}`` 的结果（含「未完全应用」）。"""

    extension_id: str
    enabled: bool
    applied: bool = True
    error: str = ""
    state: ExtensionInfo | None = None
