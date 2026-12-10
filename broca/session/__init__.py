"""Session管理模块

提供session管理功能，包括：
- Session管理（创建、加载、关闭）
- 消息历史管理
- Turn管理
- Agent配置管理
- 与现有Agent系统的集成
- 数据库迁移管理（Alembic集成）

## 为什么这里是惰性导出（PEP 562）

历史实现把所有子模块（`models` / `service` / `session_manager` / `db_migration`）在包
`__init__` 里一次性 import。`session_manager` 依赖 `litellm`，而 `litellm` 的 import
成本约 5s（连带 openai / tokenizers / rust_bridge）。结果只要 `from broca.session.models
import Message` 这种纯模型导入，也会被迫把整条 LLM 栈拉起来 —— TUI/CLI 客户端启动慢
的主因就是这个（实测 `import broca_tui.app` 6.0s → 0.36s）。

因此这里改为惰性导出：包导入只登记名字，真正访问某个名字时才加载对应子模块。
`__all__` 与 `TYPE_CHECKING` 静态导出保证 `from broca.session import Message`、
静态类型检查、IDE 补全和 `dir()` 的行为都不变。
"""

from __future__ import annotations

import importlib
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:  # pragma: no cover - 仅供类型检查器/IDE
    from .db_migration import (
        DatabaseMigrationManager,
        handle_migration_command,
        migration_manager,
    )
    from .models import (
        Agent,
        AgentConfig,
        Message,
        MessageProtocol,
        MessageRole,
        MessageType,
        Session,
        Task,
        TaskComment,
        TaskPriority,
        TaskStatus,
        Turn,
        generate_message_id,
    )
    from .service import (
        AgentConfigService,
        AgentService,
        BaseService,
        MessageService,
        SessionService,
        TaskCommentService,
        TaskService,
        TurnService,
        get_agent_config_service,
        get_agent_service,
        get_message_service,
        get_session_service,
        get_task_comment_service,
        get_task_service,
        get_turn_service,
    )
    from .session_manager import (
        SessionManager,
        SQLSessionManager,
    )

__all__ = [
    # Models
    "Agent",
    "AgentConfig",
    "Message",
    "MessageProtocol",
    "MessageRole",
    "MessageType",
    "Session",
    "Task",
    "TaskComment",
    "TaskPriority",
    "TaskStatus",
    "Turn",
    "generate_message_id",
    # Services
    "BaseService",
    "SessionService",
    "TurnService",
    "MessageService",
    "AgentService",
    "AgentConfigService",
    "TaskService",
    "TaskCommentService",
    "get_session_service",
    "get_turn_service",
    "get_message_service",
    "get_agent_service",
    "get_agent_config_service",
    "get_task_service",
    "get_task_comment_service",
    # Session Manager
    "SessionManager",
    "SQLSessionManager",
    # Database Migration
    "DatabaseMigrationManager",
    "migration_manager",
    "handle_migration_command",
]

# name -> 相对子模块名（惰性加载）
_LAZY_EXPORTS: dict[str, str] = {
    "Agent": ".models",
    "AgentConfig": ".models",
    "Message": ".models",
    "MessageProtocol": ".models",
    "MessageRole": ".models",
    "MessageType": ".models",
    "Session": ".models",
    "Task": ".models",
    "TaskComment": ".models",
    "TaskPriority": ".models",
    "TaskStatus": ".models",
    "Turn": ".models",
    "generate_message_id": ".models",
    "BaseService": ".service",
    "SessionService": ".service",
    "TurnService": ".service",
    "MessageService": ".service",
    "AgentService": ".service",
    "AgentConfigService": ".service",
    "TaskService": ".service",
    "TaskCommentService": ".service",
    "get_session_service": ".service",
    "get_turn_service": ".service",
    "get_message_service": ".service",
    "get_agent_service": ".service",
    "get_agent_config_service": ".service",
    "get_task_service": ".service",
    "get_task_comment_service": ".service",
    "SessionManager": ".session_manager",
    "SQLSessionManager": ".session_manager",
    "DatabaseMigrationManager": ".db_migration",
    "migration_manager": ".db_migration",
    "handle_migration_command": ".db_migration",
}

# 子模块名（支持 `from broca.session import models` 这类用法）
_LAZY_SUBMODULES = frozenset({"models", "service", "database", "db_migration", "session_manager"})


def __getattr__(name: str) -> Any:
    """按需加载子模块属性（PEP 562）。"""
    submodule = _LAZY_EXPORTS.get(name)
    if submodule is None:
        if name in _LAZY_SUBMODULES:
            return importlib.import_module(f"{__name__}.{name}")
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")

    module = importlib.import_module(submodule, __name__)
    value = getattr(module, name)
    globals()[name] = value  # 缓存，后续访问不再走 __getattr__
    return value


def __dir__() -> list[str]:
    return sorted(set(globals()) | set(__all__))
