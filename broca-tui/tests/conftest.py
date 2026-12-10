"""broca-tui 测试共享 fixture。

设计原则：**headless 测试绝不访问真实后端**。
- 真实 REST API（默认 127.0.0.1:9000）与 Socket.IO（6868 端口）在测试机上通常
  不存在；直接联网会让用例变慢、偶发失败，甚至误连到开发者正在使用的生产服务。
- 因此在 ``fake_backend`` fixture 里把唯一 HTTP 汇聚点
  ``broca_tui.api.client.APIClient._request`` 换成按路径分发的假实现，
  并在 ``offline_socket`` fixture 里短路 ``ChatStore.connect()``。

用法::

    async def test_xxx(fake_backend):
        ...
        assert fake_backend.called("/session/sessions")
"""

from __future__ import annotations

import json
import re
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest

from broca_tui.api.client import APIClient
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


class FakeBackend:
    """按路径分发的假 REST 后端（只实现 TUI 会用到的那部分接口）。"""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, Any, Any]] = []
        self.sessions = list(SAMPLE_SESSIONS)
        self.agents = list(SAMPLE_AGENTS)
        self.turns = list(SAMPLE_TURNS)
        self.providers = list(SAMPLE_PROVIDERS)
        self.models = list(SAMPLE_MODELS)
        self.commands = list(SAMPLE_COMMANDS)
        self.fail_paths: set[str] = set()
        #: 返回 None 的路径（后端 204 语义），默认全部成功
        self.extra: dict[str, Any] = {}

    # -- helpers ------------------------------------------------------------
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
            return {"sessions": sessions, "total": len(sessions)}
        if re.fullmatch(r"/session/[^/]+", path):
            if method == "PUT":
                return None
            if method == "DELETE":
                return None
            return dict(self.sessions[0])
        if path.endswith("/agents"):
            return list(self.agents)
        if path.endswith("/messages"):
            return {"messages": [], "total": 0}
        if path.endswith("/turns"):
            skip = int((params or {}).get("skip", 0) or 0)
            limit = int((params or {}).get("limit", 10) or 10)
            page = self.turns[skip : skip + limit]
            return {"turns": page, "total": len(self.turns)}
        if path.endswith("/stats"):
            return {"total_messages": 12, "total_turns": len(self.turns)}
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
        if path == "/job/jobs":
            return {"total": 0, "jobs": []}
        if path == "/task/tasks":
            return {"total": 0, "tasks": []}
        if path.startswith("/crews"):
            if method == "POST":
                return {"execution_id": "crew-1"}
            return {"executions": [], "total": 0}
        # 未知路径：返回空 dict，避免 AttributeError 级联
        return {}


@pytest.fixture(autouse=True)
def _isolate_tui_home(tmp_path, monkeypatch):
    """隔离 HOME 并把 TUI 配置固定为 localhost 默认值。

    防止 headless 测试读取/写入开发者真实的 ``~/.broca/``，
    也防止真实 ``configs.json`` 把测试指向生产服务地址。
    """
    fake_home = tmp_path / "fake_home"
    (fake_home / ".broca" / "configs").mkdir(parents=True, exist_ok=True)
    (fake_home / ".broca" / "data").mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("HOME", str(fake_home))

    from broca_tui import config as config_module
    from broca_tui.config import TUIConfig

    config_module._config_instance = TUIConfig()
    yield
    config_module._config_instance = None


@pytest.fixture
def fake_backend():
    """把所有 REST 请求拦截到 FakeBackend（不联网）。"""
    backend = FakeBackend()

    async def _fake_request(self, method, path, params=None, data=None):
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
