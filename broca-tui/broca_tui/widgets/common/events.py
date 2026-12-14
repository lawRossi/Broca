"""TUI 自定义消息（Textual ``Message``）的集中定义。

重构前这些类以内嵌类的形式散落在 `chat_header` / `agent_sidebar` / `orchestration_banner` /
`turn_card` 四个 widget 里。集中到此处的收益：

- 消息契约（payload 字段）只有一处定义，handler 端与 post 端不会各写一份而漂移；
- 新增消息时不必先想「该挂在哪个 widget 下面」。

**位置说明**：计划的目标结构把它写在 `core/events.py`，但同一条计划又要求
`core/` 内不存在任何 UI 框架引用（G6/F5 的机械判据），而 ``Message`` 来自
`textual.message`。两者冲突，经用户确认放在 UI 原语层（本模块）。

``namespace=`` 保持既有 handler 名不变：Textual 由 ``__qualname__`` 推导 ``handler_name``
（`AgentCard.Clicked` → `on_agent_card_clicked`），搬到模块级后 qualname 只剩类名，
必须显式补上 namespace，否则既有 ``on_*`` handler 会静默失效。
"""

from textual.message import Message

__all__ = [
    "Clicked",
    "DisplayModeToggleRequested",
    "UndoRequested",
    "FileDiffRequested",
    "NavigateToCrew",
    "NavigateToJobs",
    "NavigateToSessions",
    "NavigateToTasks",
    "RefreshRequested",
    "SettingsRequested",
]


class NavigateToSessions(Message, bubble=True, namespace="chat_header"):
    """用户请求跳转到会话列表。"""


class RefreshRequested(Message, bubble=True, namespace="chat_header"):
    """用户点击了刷新按钮。"""


class SettingsRequested(Message, bubble=True, namespace="chat_header"):
    """用户点击了 header 左格的设置入口（与 ``ctrl+,`` 同一目的地）。"""


class DisplayModeToggleRequested(Message, bubble=True, namespace="chat_header"):
    """用户点击了 header 中格的「简洁 / 明细」按钮。"""


class Clicked(Message, bubble=True, namespace="agent_card"):
    """用户点击了 Agent 卡片。"""

    def __init__(self, agent_id: str) -> None:
        super().__init__()
        self.agent_id = agent_id


class NavigateToCrew(Message, bubble=True, namespace="orchestration_banner"):
    """用户点击「查看编排」按钮。"""

    def __init__(self, session_id: str = "") -> None:
        super().__init__()
        self.session_id = session_id


class NavigateToTasks(Message, bubble=True, namespace="info_sidebar"):
    """右栏「Agent Task」入口：打开任务管理屏（带当前会话筛选）。

    对齐 Web ``ChatInfoSidebar.vue`` 的 ``navigate('tasks')``：入口在右栏、
    带 ``session_id``，两端点的是同一件事。
    """

    def __init__(self, session_id: str = "") -> None:
        super().__init__()
        self.session_id = session_id


class NavigateToJobs(Message, bubble=True, namespace="info_sidebar"):
    """右栏「后台Job」入口：打开定时任务屏（带当前会话筛选）。"""

    def __init__(self, session_id: str = "") -> None:
        super().__init__()
        self.session_id = session_id


class FileDiffRequested(Message, namespace="turn_card"):
    """点击 TurnCard 里的文件名，沿父链冒泡到 ChatScreen 处理。"""

    def __init__(self, turn_id: str, file_path: str) -> None:
        super().__init__()
        self.turn_id = turn_id
        self.file_path = file_path


class UndoRequested(Message, bubble=True, namespace="message_card"):
    """明细模式里点击某条消息的「撤销」入口。

    ``level`` 由消息类型决定（``user_message`` → ``"turn"``，其余 → ``"step"``），
    对齐 Web ``MessageItem.vue:137-140``。

    类名故意只叫 ``UndoRequested``：Textual 的 handler 名 = ``on_{namespace}_{snake(类名)}``，
    所以对应 handler 是 ``on_message_card_undo_requested``（写成
    ``MessageUndoRequested``（旧名）会变成 ``on_message_card_message_undo_requested``）。
    """

    def __init__(self, message_id: str, level: str) -> None:
        super().__init__()
        self.message_id = message_id
        self.level = level
