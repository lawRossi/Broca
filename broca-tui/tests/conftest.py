"""broca-tui 测试共享 fixture。

设计原则：**headless 测试绝不访问真实后端**。
- 真实 REST API（默认 127.0.0.1:9000）与 Socket.IO（6868 端口）在测试机上通常
  不存在；直接联网会让用例变慢、偶发失败，甚至误连到开发者正在使用的生产服务。
- 因此在 ``fake_backend`` fixture 里把唯一 HTTP 汇聚点
  ``broca_tui.api.client.APIClient._request`` 换成按路径分发的假实现，
  并在 ``offline_socket`` fixture 里短路 ``ChatStore.connect()``。

用法::

    async def test_xxx(offline_backend):
        ...
        assert offline_backend.called("/session/sessions")

**约定（新测试必须遵守，见 docs/tui-coding-standards.md §5）**：

1. 只要用例路径会碰到 ``APIClient`` 或 ``ChatStore.connect()``，就必须显式声明
   ``offline_backend`` fixture（= ``fake_backend`` + ``offline_socket``）。
   漏声明会去连真实 ``127.0.0.1:9000`` / ``6868``：测试机上变慢、偶发失败，
   开发者机器上甚至可能误连正在跑的生产服务。
2. 需要配置目录时用 ``tmp_path``，**不要**拼真实 ``~/.broca/``
   （``_isolate_tui_home`` 已经把 HOME 指向 ``tmp_path``，绕过它等于绕过隔离）。
3. 断言要能防住具体历史 bug（高度塌陷 / 列表空白 / loading 卡死），
   不写 ``assert x is not None`` 这类恒真检查。
4. 调试探针不留仓：定位完问题把**有效断言**迁进正式测试文件，
   删掉 ``*debug*.py`` 与 ``print``。
"""

from __future__ import annotations

import asyncio
import json
import os
import re
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

from broca_tui.api.client import APIClient
from broca_tui.core.workspace import is_same_or_inside_workspace
from broca_tui.stores.chat_store import ChatStore

# ============================================================================
# Fixture data — 形状对齐后端 REST 返回（已解包 {code,msg,data} 信封后的 data）
# ============================================================================

SAMPLE_SESSIONS = [
    {
        "session_id": "sess-alpha",
        "description": "Alpha 会话",
        "workspace": "/tmp/ws-alpha",
        "is_active": True,
        "created_at": "2026-01-01T10:00:00Z",
        "updated_at": "2026-01-01T10:05:00Z",
        "agent_status": "idle",
        "category": "normal",
    },
    {
        "session_id": "sess-beta",
        "description": "Beta 会话",
        "workspace": "/tmp/ws-beta",
        "is_active": False,
        "created_at": "2026-01-02T10:00:00Z",
        "updated_at": "2026-01-02T10:06:00Z",
        "agent_status": "idle",
        "category": "normal",
    },
]

#: ``GET /api/extensions`` 的行（形状与后端 ``_summary`` 一致）。
#: 三个覆盖三种关键情形：有 TUI 实现且启用 / 启用且有配置文件 / 只面向 web。
SAMPLE_EXTENSIONS = [
    {
        "id": "message-stats",
        "name": "消息统计",
        "version": "1.0.0",
        "loading": "builtin",
        "hosts": ["web", "vscode", "tui"],
        "description": "聊天页右侧栏的消息统计卡片",
        "enabled": True,
        "error": None,
        "has_backend": True,
        "has_config": False,
    },
    {
        "id": "voice-input",
        "name": "语音输入",
        "version": "1.0.0",
        "loading": "builtin",
        "hosts": ["web", "vscode", "tui"],
        "description": "麦克风录音 + 流式 ASR",
        "enabled": True,
        "error": None,
        "has_backend": True,
        "has_config": True,
    },
    {
        "id": "feishu-bridge",
        "name": "飞书桥",
        "version": "1.0.0",
        "loading": "builtin",
        "hosts": ["web"],
        "description": "只面向 Web 的扩展（TUI 应显示不适用）",
        "enabled": True,
        "error": None,
        "has_backend": True,
        "has_config": False,
    },
]

#: ``GET /api/session/{id}/stats`` 的假响应（形状逐字对齐
#: ``extensions/message-stats/backend/extension.py``：``messages_by_type`` + ``tool_call_errors``）。
#:
#: 刻意让两个会话**数字完全不同**、且用**两套 key** 写法（alpha 用枚举名、beta 用裸值）、
#: 只有 alpha 带 ``runner`` 键 —— 一次钉住三件事：数字随会话变、两套 key 都认、
#: 「后端可能不返回 runner」时插件不得崩。
SAMPLE_SESSION_STATS: dict[str, dict[str, Any]] = {
    "sess-alpha": {
        "messages_by_type": {
            "MessageType.USER_MESSAGE": 3,
            "MessageType.AGENT_RESPONSE": 4,
            "MessageType.TOOL_CALL": 5,
        },
        "tool_call_errors": 2,
        "runner": {"status": "alive", "pid": 4242},
    },
    "sess-beta": {
        "messages_by_type": {
            "USER_MESSAGE": 7,
            "AGENT_RESPONSE": 8,
            "TOOL_CALL": 9,
        },
        "tool_call_errors": 0,
    },
}

#: 没有统计数据的会话（插件应显示 0 而不是崩）。
EMPTY_SESSION_STATS: dict[str, Any] = {"messages_by_type": {}, "tool_call_errors": 0}

#: 4 个服务端分区的假配置（形状对齐后端真实文件）。
#:
#: 刻意带上「TUI 不展示但 Web 认识」的字段（``execution.dead_loop_window``、
#: ``search.log_level``、``tools`` 之外的元数据…）：保存合并语义出错时它们会消失，
#: 这是 AC3 唯一的取证方式。
SAMPLE_SERVER_CONFIGS: dict[str, dict[str, Any]] = {
    "general": {
        "api_server_url": "http://localhost:9000",
        "socket_server_url": "http://localhost:6868",
        "database_dir": "~/.broca/data",
        "llm_config_file": "llm_config.json",
        "log_file": "~/.broca/logs/broca.log",
        "log_level": "INFO",
        "execution": {
            "max_parallel_tools": 4,
            "tool_call_timeout": 60.0,
            "llm_timeout": 120.0,
            "llm_retry_delay": 2.0,
            "bash_background_auto_notify": True,
            "agent_pause_enabled": True,
            # ↓ TUI 不展示（AC3 的取证字段）
            "dead_loop_window": 7,
        },
        "search": {
            "tavily_api_key": "",
            "anysearch_api_base_url": "https://api.anysearch.example",
            "anysearch_api_key": "",
            # ↓ TUI 不展示
            "log_level": "DEBUG",
        },
    },
    "llm": {
        "deepseek": {
            "base_url": "https://api.deepseek.com/v1",
            "api_key": "sk-deepseek",
            "models": {
                "deepseek-v4": {
                    "model": "openai/deepseek-v4",
                    "temperature": 0.5,
                    "meta": {"modality": {"text": "", "image": {}}},
                }
            },
        },
        "z-ai": {
            "base_url": "https://open.bigmodel.cn/api/paas/v4",
            "api_key": "sk-zai",
            "models": {
                "glm-4.7": {
                    "model": "openai/glm-4.7",
                    "temperature": 0.6,
                    "meta": {"modality": {"text": ""}},
                }
            },
        },
    },
    "toolPermission": {
        "_description": "工具权限配置文件（元数据，TUI 只读）",
        "_permission_values": {
            "allow": "直接执行，无需询问",
            "ask": "每次执行前询问用户",
            "forbidden": "禁止执行",
        },
        "tools": {"read_file": "allow", "bash": "ask", "write_file": "allow"},
    },
    "mcp": {
        "filesystem": {"command": "npx", "args": ["-y", "server-filesystem", "/tmp"]},
        "remote": {"url": "https://mcp.example.com/sse", "headers": {}},
    },
}

SAMPLE_AGENTS = [
    {
        "agent_id": "agent-main",
        "name": "Broca",
        "role": "main",
        "agent_status": "idle",
        "session_id": "sess-alpha",
        "provider": "openai",
        "model": "gpt-4o",
    },
    {
        "agent_id": "agent-sub",
        "name": "explorer",
        "role": "sub",
        "agent_status": "idle",
        "session_id": "sess-alpha",
    },
]

SAMPLE_TURNS = [
    {
        "turn_id": "turn-1",
        "sequence_number": 1,
        "agent_id": "agent-main",
        "agent_name": "Broca",
        "user_message": "你好",
        "final_response": "**你好**，我是 Broca。",
        "status": "completed",
        "total_duration": 1.5,
        "started_at": "2026-01-01T10:00:00Z",
        "ended_at": "2026-01-01T10:00:01Z",
        "last_message_id": "msg-1",
    },
    {
        "turn_id": "turn-2",
        "sequence_number": 2,
        "agent_id": "agent-main",
        "agent_name": "Broca",
        "user_message": "帮我读一下 README",
        "final_response": "README 已读取。",
        "status": "completed",
        "total_duration": 2.5,
        "started_at": "2026-01-01T10:01:00Z",
        "ended_at": "2026-01-01T10:01:02Z",
        "last_message_id": "msg-2",
    },
]

#: 明细模式数据源（``GET /session/{id}/messages``）。形状对齐后端返回：
#: ``data.content`` 常见形态是 ``json.dumps({"content": ..., "reasoning_content": ...})``。
SAMPLE_MESSAGES = [
    {
        "message_id": "msg-1",
        "message_type": "user_message",
        "turn_id": "turn-1",
        "agent_id": "agent-main",
        "sequence_number": 1,
        "timestamp": "2026-01-01T10:00:00Z",
        "data": {"content": "你好", "raw_input": "你好"},
    },
    {
        "message_id": "msg-2",
        "message_type": "agent_response",
        "turn_id": "turn-1",
        "agent_id": "agent-main",
        "sequence_number": 2,
        "timestamp": "2026-01-01T10:00:01Z",
        "data": {
            "content": json.dumps(
                {"content": "**你好**，我是 Broca。", "reasoning_content": "用户在打招呼"},
                ensure_ascii=False,
            )
        },
    },
    {
        "message_id": "msg-3",
        "message_type": "tool_call",
        "turn_id": "turn-2",
        "agent_id": "agent-main",
        "sequence_number": 3,
        "timestamp": "2026-01-01T10:01:00Z",
        "data": {
            "tool_name": "read_file",
            "tool_call_id": "call-1",
            "arguments": {"path": "README.md"},
            "result": "README 已读取。",
        },
    },
    {
        # 工具注入消息（如 read_image 产生的多模态消息）：明细模式要显示，
        # 简洁模式不得把它当成用户消息（F7 / docs/clients.md:25）。
        "message_id": "msg-4",
        "message_type": "user_message",
        "turn_id": "turn-2",
        "agent_id": "agent-main",
        "sequence_number": 4,
        "timestamp": "2026-01-01T10:01:01Z",
        "data": {"tool_injected": True, "content": "[image] mock.png"},
    },
]

#: Agent 配置样本（``GET /session/{sid}/agents/{aid}/config`` → ``config_content``）。
SAMPLE_AGENT_CONFIG = {
    "name": "Broca",
    "role": "main",
    "provider": "openai",
    "model": "gpt-4o",
    "tools": ["read_file"],
    "skills": "all",
    "interactive": True,
    "save_history": True,
    "enable_context_compression": False,
    "enable_snapshot_tracking": True,
    "bash_security_check": True,
    "skill_loading_mode": "eager",
    "environment": "workspace=/tmp/ws-alpha",
    "system_prompt_template": "You are Broca.",
    # 后端/TUI 都不认识的字段：保存时必须原样保留（防止整体覆盖）
    "unknown_field": "keep-me",
    "persistent_memory_config": {"auto_extract": False, "minimum_messages_to_init": 10},
    "compact_config": {
        "strategy": "session_memory",
        "session_trunc_threshold": 250000,
        "session_trunc_percentage": 0.5,
        "keep_steps": 5,
    },
}

SAMPLE_TOOLS = ["bash", "read_file", "write_file"]
SAMPLE_SKILLS = ["create-plan", "review-plan", "execute-tasks"]

SAMPLE_PROVIDERS = [
    {"id": "openai", "name": "OpenAI"},
    {"id": "anthropic", "name": "Anthropic"},
]

SAMPLE_MODELS = [
    {"id": "gpt-4o", "name": "GPT-4o"},
    {"id": "gpt-4o-mini", "name": "GPT-4o mini"},
]

SAMPLE_COMMANDS = [
    {"name": "/help", "description": "显示帮助", "type": "builtin"},
    {"name": "/compact", "description": "压缩上下文", "type": "builtin"},
]

#: 任务管理页的样本（形状对齐后端 ``GET /api/task/tasks``）。
#:
#: 三条刻意覆盖三种状态 / 三种优先级，并让 beta 是 alpha 的**子任务**、
#: alpha 又**依赖** beta —— 卡片上的「↳ 子任务」「🔗 n 个依赖」两处标记才有取证件。
SAMPLE_TASKS = [
    {
        "task_id": "task-alpha",
        "name": "整理回归测试",
        "description": "给任务管理页补上回归用例",
        "status": "in_progress",
        "priority": "high",
        "assignee": "broca",
        "parent_id": None,
        "session_id": "sess-alpha",
        "details": "先写屏幕用例，再补 store 用例。",
        "acceptance_criteria": ["列表能翻页", "详情能改状态"],
        "context_files": ["broca-tui/tests/test_task_job_screens.py"],
        "context_links": ["https://example.com/spec"],
        "context_notes": "注意与 Web 端文案保持一致",
        "report": "已完成 60%",
        "dependencies": ["task-beta"],
        "created_at": "2026-01-01T10:00:00Z",
        "updated_at": "2026-01-01T11:00:00Z",
    },
    {
        "task_id": "task-beta",
        "name": "定时任务卡片",
        "description": "对齐 Web 的 JobList 卡片",
        "status": "pending",
        "priority": "medium",
        "assignee": None,
        "parent_id": "task-alpha",
        "session_id": "sess-beta",
        "details": None,
        "acceptance_criteria": None,
        "context_files": None,
        "context_links": None,
        "context_notes": None,
        "report": None,
        "dependencies": None,
        "created_at": "2026-01-02T10:00:00Z",
        "updated_at": "2026-01-02T10:30:00Z",
    },
    {
        "task_id": "task-gamma",
        "name": "已完成的示例任务",
        "description": "用来验证 completed 标签",
        "status": "completed",
        "priority": "low",
        "assignee": "explorer",
        "parent_id": None,
        "session_id": "sess-alpha",
        "details": None,
        "acceptance_criteria": None,
        "context_files": None,
        "context_links": None,
        "context_notes": None,
        "report": None,
        "dependencies": None,
        "created_at": "2026-01-03T10:00:00Z",
        "updated_at": "2026-01-03T12:00:00Z",
    },
]

#: ``task_id`` → 评论列表（``GET /api/task/{id}`` 的 ``comments``）。
SAMPLE_TASK_COMMENTS = {
    "task-alpha": [
        {
            "comment_id": "comment-1",
            "author": "broca",
            "content": "先把列表渲染钉住。",
            "created_at": "2026-01-01T10:30:00Z",
        },
        {
            "comment_id": "comment-2",
            "author": "explorer",
            "content": "详情页的区块顺序与 Web 一致。",
            "created_at": "2026-01-01T10:40:00Z",
        },
    ],
    "task-beta": [],
    "task-gamma": [],
}

#: 定时任务样本（形状对齐后端 ``GET /api/job/jobs``）。
SAMPLE_JOBS = [
    {
        "job_id": "job-alpha",
        "name": "每小时巡检",
        "job_type": "command",
        "status": "active",
        "trigger_type": "cron",
        "trigger_config": {
            "minute": "0",
            "hour": "*",
            "day": "*",
            "month": "*",
            "day_of_week": "*",
        },
        "content": "检查服务健康状态并把异常汇报到当前会话",
        "session_id": "sess-alpha",
        "agent_id": "agent-main",
        "created_at": "2026-01-01T10:00:00Z",
        "updated_at": "2026-01-01T10:00:00Z",
        "next_run_time": "2026-01-01T11:00:00Z",
    },
    {
        "job_id": "job-beta",
        "name": "每日提醒",
        "job_type": "reminder",
        "status": "paused",
        "trigger_type": "interval",
        "trigger_config": {"hours": 1, "minutes": 30},
        "content": "提醒我喝水和站起来走一走",
        "session_id": "sess-beta",
        "agent_id": None,
        "created_at": "2026-01-02T09:00:00Z",
        "updated_at": "2026-01-02T09:30:00Z",
        "next_run_time": None,
    },
]

#: ``job_id`` → 执行历史（6 条，正好压住「默认 5 条 + 查看全部」这条判据）。
SAMPLE_JOB_EXECUTIONS = {
    "job-alpha": [
        {
            "execution_id": f"exec-{index}",
            "executed_at": f"2026-01-01T1{index}:00:00Z",
            "success": index % 2 == 0,
            "result": f"第 {index} 次巡检输出",
        }
        for index in range(6)
    ],
    "job-beta": [],
}


class FakeBackend:
    """按路径分发的假 REST 后端（只实现 TUI 会用到的那部分接口）。"""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, Any, Any]] = []
        self.sessions = list(SAMPLE_SESSIONS)
        self.agents = list(SAMPLE_AGENTS)
        self.turns = list(SAMPLE_TURNS)
        self.messages = list(SAMPLE_MESSAGES)
        self.providers = list(SAMPLE_PROVIDERS)
        #: Agent 配置（PUT 会整份替换，便于断言「未展示字段是否被抹掉」）
        self.agent_config: dict[str, Any] = json.loads(json.dumps(SAMPLE_AGENT_CONFIG))
        self.tools = list(SAMPLE_TOOLS)
        self.skills = list(SAMPLE_SKILLS)
        self.models = list(SAMPLE_MODELS)
        self.commands = list(SAMPLE_COMMANDS)
        #: 任务 / 定时任务（PUT / POST / DELETE 会真的改动它们，便于断言副作用）
        self.tasks: list[dict[str, Any]] = json.loads(json.dumps(SAMPLE_TASKS))
        self.task_comments: dict[str, list[dict[str, Any]]] = json.loads(
            json.dumps(SAMPLE_TASK_COMMENTS)
        )
        self.jobs: list[dict[str, Any]] = json.loads(json.dumps(SAMPLE_JOBS))
        self.job_executions: dict[str, list[dict[str, Any]]] = json.loads(
            json.dumps(SAMPLE_JOB_EXECUTIONS)
        )
        self.extensions: list[dict[str, Any]] = json.loads(json.dumps(SAMPLE_EXTENSIONS))
        #: ``PUT /extensions/{id}`` 的 applied/error（可注入「未完全应用」）
        self.extension_applied: bool = True
        self.extension_error: str | None = None
        #: 有配置文件的扩展 → 原文（``GET/PUT /extensions/{id}/config``）
        self.extension_configs: dict[str, str] = {
            "voice-input": json.dumps(
                {"provider": "paraformer", "language": "zh", "sample_rate": 16000},
                ensure_ascii=False,
                indent=2,
            )
        }
        #: 配置端点被请求过几次（「非法 JSON 不发 PUT」的取证件）
        self.extension_config_puts: list[tuple[str, str]] = []
        #: 4 个服务端分区的配置（``PUT /config/{panel}`` 会整份替换，便于断言合并语义）
        self.server_configs: dict[str, dict[str, Any]] = json.loads(
            json.dumps(SAMPLE_SERVER_CONFIGS)
        )
        #: ``/session/{id}/stats`` 的假数据（按会话 id）与调用记录
        self.session_stats: dict[str, dict[str, Any]] = json.loads(
            json.dumps(SAMPLE_SESSION_STATS)
        )
        #: 每个会话被请求统计的次数与顺序（「停用后不再产生请求」的取证件）
        self.stats_calls: list[str] = []
        #: 会话 id → asyncio.Event：置入后该会话的统计请求会**阻塞**到 event 被 set，
        #: 用来造「A 的回包晚于切到 B」这类竞态。
        self.stats_gates: dict[str, asyncio.Event] = {}
        self.fail_paths: set[str] = set()
        #: 返回 None 的路径（后端 204 语义），默认全部成功
        self.extra: dict[str, Any] = {}

    # -- helpers ------------------------------------------------------------
    @staticmethod
    def extension_config_path(extension_id: str) -> str:
        """扩展配置文件的假路径（形状与后端一致）。"""
        return f"~/.broca/extensions/{extension_id}/config.json"

    def called(self, path_fragment: str) -> bool:
        """是否请求过包含该片段的路径。"""
        return any(path_fragment in path for _, path, _, _ in self.calls)

    def paths(self) -> list[str]:
        return [path for _, path, _, _ in self.calls]

    def last_payload(self, path_fragment: str, method: str | None = None) -> Any:
        """最近一次匹配请求的请求体（可用 method 过滤，避免 GET 覆盖 POST）。"""
        for call_method, path, _params, data in reversed(self.calls):
            if path_fragment not in path:
                continue
            if method is not None and call_method != method:
                continue
            return data
        return None

    # -- tasks / jobs ------------------------------------------------------
    def _handle_task(
        self,
        method: str,
        path: str,
        params: dict[str, Any] | None,
        data: Any,
    ) -> Any:
        """任务相关接口（``/task/...``）；不匹配时返回 ``None`` 交给下一个分发器。"""
        params = params or {}
        if path == "/task/tasks" and method == "GET":
            tasks = list(self.tasks)
            for field in ("status", "priority", "assignee", "session_id", "parent_id"):
                value = params.get(field)
                if value:
                    tasks = [t for t in tasks if str(t.get(field) or "") == str(value)]
            keyword = (params.get("keyword") or "").lower()
            if keyword:
                tasks = [
                    t
                    for t in tasks
                    if keyword in str(t.get("name", "")).lower()
                    or keyword in str(t.get("task_id", "")).lower()
                    or keyword in str(t.get("description") or "").lower()
                    or keyword in str(t.get("details") or "").lower()
                ]
            skip = int(params.get("skip", 0) or 0)
            limit = int(params.get("limit", 20) or 20)
            return {
                "tasks": tasks[skip : skip + limit],
                "total": len(tasks),
                "skip": skip,
                "limit": limit,
            }
        if path == "/task/search" and method == "GET":
            query = str(params.get("query") or "").lower()
            matched = [
                t
                for t in self.tasks
                if query in str(t.get("name", "")).lower()
                or query in str(t.get("description") or "").lower()
            ]
            return {"tasks": matched, "total": len(matched)}
        if path == "/task/" and method == "POST":
            payload = dict(data or {})
            created = {
                "task_id": f"task-new-{len(self.tasks) + 1}",
                "name": payload.get("name"),
                "description": payload.get("description"),
                "status": "pending",
                "priority": payload.get("priority") or "medium",
                "assignee": payload.get("assignee"),
                "parent_id": payload.get("parent_id"),
                "session_id": payload.get("session_id"),
                "details": payload.get("details"),
                "acceptance_criteria": payload.get("acceptance_criteria"),
                "context_files": payload.get("context_files"),
                "context_links": payload.get("context_links"),
                "context_notes": payload.get("context_notes"),
                "report": payload.get("report"),
                "dependencies": payload.get("dependencies"),
                "created_at": "2026-01-05T10:00:00Z",
                "updated_at": "2026-01-05T10:00:00Z",
            }
            self.tasks.append(created)
            self.task_comments[created["task_id"]] = []
            return {"task": created}
        match = re.fullmatch(r"/task/([^/]+)/comments", path)
        if match and method == "POST":
            task_id = match.group(1)
            payload = data or {}
            comment = {
                "comment_id": f"comment-new-{len(self.task_comments.get(task_id, [])) + 1}",
                "author": payload.get("author"),
                "content": payload.get("content"),
                "created_at": "2026-01-05T11:00:00Z",
            }
            self.task_comments.setdefault(task_id, []).append(comment)
            return {"comment": comment}
        match = re.fullmatch(r"/task/([^/]+)", path)
        if match:
            task_id = match.group(1)
            task = next((t for t in self.tasks if t.get("task_id") == task_id), None)
            if task is None:
                raise FileNotFoundError(f"404: task {task_id}")
            if method == "DELETE":
                self.tasks = [t for t in self.tasks if t.get("task_id") != task_id]
                return None
            if method == "PUT":
                task.update(dict(data or {}))
                return None
            children = [
                {
                    "task_id": child.get("task_id"),
                    "name": child.get("name"),
                    "description": child.get("description"),
                    "status": child.get("status"),
                    "priority": child.get("priority"),
                }
                for child in self.tasks
                if child.get("parent_id") == task_id
            ]
            return {
                "task": dict(task),
                "comments": json.loads(json.dumps(self.task_comments.get(task_id, []))),
                "children": children,
            }
        return None

    def _handle_job(
        self,
        method: str,
        path: str,
        params: dict[str, Any] | None,
        data: Any,
    ) -> Any:
        """定时任务相关接口（``/job/...``）；不匹配时返回 ``None``。"""
        params = params or {}
        if path == "/job/jobs" and method == "GET":
            jobs = list(self.jobs)
            for field in ("status", "job_type", "session_id"):
                value = params.get(field)
                if value:
                    jobs = [j for j in jobs if str(j.get(field) or "") == str(value)]
            keyword = (params.get("keyword") or "").lower()
            if keyword:
                jobs = [
                    j
                    for j in jobs
                    if keyword in str(j.get("name", "")).lower()
                    or keyword in str(j.get("job_id", "")).lower()
                    or keyword in str(j.get("content") or "").lower()
                ]
            skip = int(params.get("skip", 0) or 0)
            limit = int(params.get("limit", 20) or 20)
            return {
                "jobs": jobs[skip : skip + limit],
                "total": len(jobs),
                "skip": skip,
                "limit": limit,
            }
        match = re.fullmatch(r"/job/([^/]+)/(execute|pause|resume)", path)
        if match and method == "POST":
            job_id, action = match.group(1), match.group(2)
            job = next((j for j in self.jobs if j.get("job_id") == job_id), None)
            if job is None:
                raise FileNotFoundError(f"404: job {job_id}")
            if action == "pause":
                job["status"] = "paused"
            elif action == "resume":
                job["status"] = "active"
            else:
                self.job_executions.setdefault(job_id, []).insert(
                    0,
                    {
                        "execution_id": f"exec-manual-{job_id}",
                        "executed_at": "2026-01-06T10:00:00Z",
                        "success": True,
                        "result": "手动触发成功",
                    },
                )
            return None
        match = re.fullmatch(r"/job/([^/]+)", path)
        if match:
            job_id = match.group(1)
            job = next((j for j in self.jobs if j.get("job_id") == job_id), None)
            if job is None:
                raise FileNotFoundError(f"404: job {job_id}")
            if method == "DELETE":
                self.jobs = [j for j in self.jobs if j.get("job_id") != job_id]
                return None
            limit = int(params.get("execution_limit", 10) or 10)
            executions = self.job_executions.get(job_id, [])[:limit]
            return {"job": dict(job), "executions": json.loads(json.dumps(executions))}
        return None

    # -- request dispatch ---------------------------------------------------
    async def request(
        self,
        method: str,
        path: str,
        params: dict[str, Any] | None = None,
        data: Any = None,
    ) -> Any:
        self.calls.append((method, path, params, data))

        for fragment in self.fail_paths:
            if fragment in path:
                raise RuntimeError(f"fake backend failure for {path}")

        if path in self.extra:
            return self.extra[path]

        if path == "/session/sessions":
            if method == "POST":
                return {"session_id": "sess-new", **(data or {})}
            keyword = (params or {}).get("keyword")
            sessions = self.sessions
            if keyword:
                lowered = str(keyword).lower()
                sessions = [
                    s
                    for s in sessions
                    if lowered in str(s.get("description", "")).lower()
                    or lowered in str(s.get("session_id", "")).lower()
                ]
            # workspace 范围过滤（与后端 ``GET /session/sessions?workspace=`` 同语义：
            # 相等或位于其下），供「只看当前项目」与落地决策的用例取证。
            workspace = (params or {}).get("workspace")
            if workspace:
                sessions = [
                    s
                    for s in sessions
                    if is_same_or_inside_workspace(s.get("workspace"), workspace)
                ]
            return {"sessions": sessions, "total": len(sessions)}
        match = re.fullmatch(r"/session/([^/]+)", path)
        if match:
            if method == "PUT":
                return None
            if method == "DELETE":
                return None
            # 按 id 查找：查不到必须 404（落地决策靠它区分「已删除」与「不知道」）
            session_id = match.group(1)
            found = next(
                (s for s in self.sessions if s.get("session_id") == session_id), None
            )
            if found is None:
                raise FileNotFoundError(f"404: session {session_id}")
            return dict(found)
        if path.endswith("/agents"):
            return list(self.agents)
        if path.endswith("/messages"):
            skip = int((params or {}).get("skip", 0) or 0)
            limit = int((params or {}).get("limit", 50) or 50)
            page = self.messages[skip : skip + limit]
            return {"messages": page, "total": len(self.messages)}
        if path.endswith("/turns"):
            skip = int((params or {}).get("skip", 0) or 0)
            limit = int((params or {}).get("limit", 10) or 10)
            page = self.turns[skip : skip + limit]
            return {"turns": page, "total": len(self.turns)}
        if path.endswith("/config") and "/agents/" in path:
            if method == "PUT":
                payload = data or {}
                content = payload.get("config_content")
                if isinstance(content, dict):
                    self.agent_config = content
                return {"config_content": self.agent_config}
            return {"config_content": self.agent_config}
        if path == "/tools":
            return {"tools": list(self.tools)}
        if path == "/skills":
            return {"skills": list(self.skills)}
        if path == "/extensions":
            return {"extensions": json.loads(json.dumps(self.extensions))}
        if re.fullmatch(r"/extensions/[^/]+/config", path):
            ext_id = path.split("/")[2]
            if ext_id not in self.extension_configs:
                # 后端语义：没有配置文件 → 404 且**不创建**（docs/extensions-development.md:407）
                raise FileNotFoundError(f"404: {ext_id} 没有配置文件")
            if method == "PUT":
                content = (data or {}).get("content")
                if not isinstance(content, str):
                    raise ValueError("400: content 必须是字符串")
                self.extension_configs[ext_id] = content
                self.extension_config_puts.append((ext_id, content))
                return {"id": ext_id, "path": self.extension_config_path(ext_id)}
            return {
                "id": ext_id,
                "path": self.extension_config_path(ext_id),
                "content": self.extension_configs[ext_id],
            }
        if re.fullmatch(r"/extensions/[^/]+", path):
            ext_id = path.rsplit("/", 1)[-1]
            if method == "PUT":
                enabled = bool((data or {}).get("enabled", True))
                if self.extension_applied:
                    for row in self.extensions:
                        if row["id"] == ext_id:
                            row["enabled"] = enabled
                return {
                    "id": ext_id,
                    "enabled": enabled,
                    "restartRequired": False,
                    "applied": self.extension_applied,
                    "error": self.extension_error,
                }
            for row in self.extensions:
                if row["id"] == ext_id:
                    return dict(row)
            return {}
        stats_match = re.fullmatch(r"/session/([^/]+)/stats", path)
        if stats_match:
            session_id = stats_match.group(1)
            self.stats_calls.append(session_id)
            gate = self.stats_gates.get(session_id)
            if gate is not None:
                await gate.wait()
            payload = self.session_stats.get(session_id, EMPTY_SESSION_STATS)
            return json.loads(json.dumps(payload))
        if path.endswith("/runner/status"):
            # 对齐 broca.session_runner.models.RunnerStatus 的取值（"alive"）
            return {
                "session_id": self.sessions[0]["session_id"],
                "status": "alive",
                "pid": 4242,
                "is_alive": True,
            }
        if path.endswith("/runner/restart"):
            return {"status": "running"}
        if path.endswith("/runner/stop"):
            return None
        if path.endswith("/config"):
            if method == "PUT":
                return None
            return {"provider": "openai", "model": "gpt-4o"}
        if re.fullmatch(r"/config/(general|llm|tool-permission|mcp)", path):
            panel = {
                "general": "general",
                "llm": "llm",
                "tool-permission": "toolPermission",
                "mcp": "mcp",
            }[path.rsplit("/", 1)[-1]]
            if method == "PUT":
                payload = data or {}
                config = payload.get("config")
                if not isinstance(config, dict):
                    raise ValueError("400: config 必须是对象")
                self.server_configs[panel] = json.loads(json.dumps(config))
                return None
            return json.loads(json.dumps(self.server_configs.get(panel, {})))
        if path == "/config/llm/providers":
            return list(self.providers)
        if path.startswith("/config/llm/models/"):
            return list(self.models)
        if path == "/commands":
            return {"commands": list(self.commands)}
        if path == "/files/complete":
            return {
                "completions": [
                    {"name": "src", "path": "src", "is_dir": True},
                    {"name": "README.md", "path": "README.md", "is_dir": False},
                ]
            }
        task_response = self._handle_task(method, path, params, data)
        if task_response is not None:
            return task_response
        job_response = self._handle_job(method, path, params, data)
        if job_response is not None:
            return job_response
        if path.startswith("/crews"):
            if method == "POST":
                return {"execution_id": "crew-1"}
            return {"executions": [], "total": 0}
        # 未知路径：返回空 dict，避免 AttributeError 级联
        return {}


@pytest.fixture(autouse=True)
def _isolate_tui_home(tmp_path, monkeypatch):
    """隔离 HOME / 工作目录，并把 TUI 配置固定为 localhost 默认值。

    防止 headless 测试读取/写入开发者真实的 ``~/.broca/``，
    也防止真实 ``configs.json`` 把测试指向生产服务地址。

    **还要把 cwd 固定到一个临时项目目录**：TUI 的「当前项目」= 启动目录
    （``config.current_workspace()``），默认落点与会话列表的「只看当前项目」
    都按它收窄（对齐 VS Code）。如果 cwd 是仓库目录，会话样本（``<project>/ws-*``）
    就不在范围内 —— 每个用例都得先关筛选，测试会把真实交互掩盖掉。
    """
    fake_home = tmp_path / "fake_home"
    (fake_home / ".broca" / "configs").mkdir(parents=True, exist_ok=True)
    (fake_home / ".broca" / "data").mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("HOME", str(fake_home))

    project = tmp_path / "project"
    project.mkdir(parents=True, exist_ok=True)
    monkeypatch.chdir(project)

    from broca_tui import config as config_module
    from broca_tui.config import TUIConfig

    config_module._config_instance = TUIConfig()
    yield
    config_module._config_instance = None


@pytest.fixture
def fake_backend(_isolate_tui_home):
    """把所有 REST 请求拦截到 FakeBackend（不联网）。

    显式依赖 ``_isolate_tui_home`` 保证 cwd 已指向临时项目目录：
    会话样本的 workspace 会被重定位到该目录下（``<project>/ws-alpha``），
    这样「默认落点只在本项目内」「只看当前项目」两条规则在 headless 下有确定结果。
    """
    backend = FakeBackend()
    project = os.getcwd()
    backend.sessions = [
        {
            **row,
            "workspace": f"{project}/{Path(row['workspace']).name}",
        }
        for row in backend.sessions
    ]

    async def _fake_request(self, method, path, params=None, data=None):
        # 和真实 aiohttp 一样校验 query 参数类型：`params` 里混进 bool / list 之类
        # 在真实网络栈里会在发请求前抛错（详情页因此打不开），而假后端若照单全收
        # 就测不出来。这里主动复刻那条约束，让所有屏幕用例都受保护。
        for key, value in (params or {}).items():
            if not isinstance(value, (str, int, float)) or isinstance(value, bool):
                raise TypeError(
                    "Invalid variable type: value should be str, int or float, "
                    f"got {value!r} of type {type(value)} (query param {key!r})"
                )
        return await backend.request(method, path, params=params, data=data)

    with patch.object(APIClient, "_request", new=_fake_request):
        yield backend


@pytest.fixture
def offline_socket(monkeypatch):
    """短路 Socket.IO 连接，但模拟"已连接 + Runner 存活"的正常状态。

    ChatInput 的可用状态 = ``store.connected and store.runner_alive``，
    因此这里要同时把 connected 置 True 并拉一次 runner 状态（走 FakeBackend），
    否则输入框会一直 disabled，测不出真实交互。
    """

    async def _offline_connect(self, session_id: str, execution_id: str | None = None):
        self.session_id = session_id
        self.execution_id = execution_id
        self.connected = True
        try:
            await self._fetch_runner_status()
        except Exception:
            self.runner_alive = True
        self._notify_change(force=True)

    monkeypatch.setattr(ChatStore, "connect", _offline_connect)
    return None


@pytest.fixture
def offline_backend(fake_backend, offline_socket):
    """离线后端总开关：HTTP + Socket.IO 都不联网。"""
    return fake_backend


# ============================================================================
# 插件测试辅助：在 tmp 目录里造一个「真的能被宿主发现并激活」的扩展
# ============================================================================
#
# 刻意**不用静态 import 表**（与生产同一条发现路径：目录扫描 + spec 加载），
# 否则「新增扩展不用改核心代码」这条 AC 会被测试自己的写法架空。

#: 记数用的小工具：扩展的副作用写到它自己目录下的文件里，测试从外部观测
_COUNTER_HELPER = '''
from pathlib import Path


def _read(path: Path) -> int:
    try:
        return int(path.read_text().strip() or 0)
    except (OSError, ValueError):
        return 0


def bump(path: Path) -> int:
    value = _read(path) + 1
    path.write_text(str(value))
    return value
'''

#: 默认扩展：往 right 槽注入一行文字 + 注册一个主题 + 起一个周期定时器。
#: 三个副作用各自对应 AC 里的一条断言（widget / 主题 / 轮询）。
DEFAULT_PLUGIN_BODY = (
    _COUNTER_HELPER
    + '''
from textual.theme import Theme
from textual.widgets import Static

BASE = Path(__file__).parent
TICKS = BASE / "ticks.txt"
ACTIVATIONS = BASE / "activations.txt"


def activate(context):
    bump(ACTIVATIONS)
    context.contributions.slot(
        "right", lambda: Static("plugin-hi", classes="plugin-hi")
    )
    context.contributions.theme(Theme(name="mini-theme", primary="#123456"))
    context.set_interval(0.02, lambda: bump(TICKS))
'''
)

#: 「先注册一半再抛」的扩展：用来证明异常隔离会整体回滚已注册的贡献。
FAILING_PLUGIN_BODY = (
    _COUNTER_HELPER
    + '''
from textual.widgets import Static

BASE = Path(__file__).parent
ACTIVATIONS = BASE / "activations.txt"


def activate(context):
    bump(ACTIVATIONS)
    context.contributions.slot("right", lambda: Static("half-mounted", classes="half"))
    raise RuntimeError("boom")
'''
)


def write_extension_cache(rows) -> "object":
    """预置「上次成功同步」的扩展缓存（``~/.broca/configs/tui-extensions.json``）。

    Args:
        rows: 缓存里的扩展行（形状同 ``GET /api/extensions``）。

    Returns:
        缓存文件路径（断言「确实写了缓存」用）。
    """
    from broca_tui.config import get_extension_cache_path
    from broca_tui.plugins.cache import CACHE_VERSION

    path = get_extension_cache_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"version": CACHE_VERSION, "extensions": list(rows)}, ensure_ascii=False),
        encoding="utf-8",
    )
    return path


def write_tui_extension(
    root,
    extension_id: str,
    *,
    body: str | None = None,
    hosts=("web", "tui"),
    version: str = "1.0.0",
    name: str | None = None,
) -> "object":
    """在 ``root/<id>/`` 下造一个扩展（extension.json + tui/extension.py）。

    Args:
        root: 扩展根目录（通常是 ``tmp_path / "extensions"``）。
        extension_id: 扩展 id（必须等于目录名）。
        body: ``tui/extension.py`` 的内容；``None`` 用 :data:`DEFAULT_PLUGIN_BODY`。
        hosts: 清单里的 hosts（默认含 ``tui``）。
        version: 清单版本号。
        name: 展示名。

    Returns:
        该扩展的目录 ``Path``。
    """
    from pathlib import Path as _Path

    ext_dir = _Path(root) / extension_id
    (ext_dir / "tui").mkdir(parents=True, exist_ok=True)
    manifest = {
        "id": extension_id,
        "name": name or extension_id,
        "version": version,
        "apiVersion": 1,
        "loading": "builtin",
        "hosts": list(hosts),
        "description": f"{extension_id} test extension",
    }
    (ext_dir / "extension.json").write_text(
        json.dumps(manifest, ensure_ascii=False), encoding="utf-8"
    )
    (ext_dir / "tui" / "extension.py").write_text(
        body if body is not None else DEFAULT_PLUGIN_BODY, encoding="utf-8"
    )
    return ext_dir


def plugin_counter(ext_dir, filename: str) -> int:
    """读扩展写在 ``tui/<filename>`` 里的计数（不存在 = 0）。"""
    from pathlib import Path as _Path

    path = _Path(ext_dir) / "tui" / filename
    try:
        return int(path.read_text(encoding="utf-8").strip() or 0)
    except (OSError, ValueError):
        return 0
