"""Agent 域的取数客户端（与 session 域分开）。

`api/session.py` 已经承载了会话 / turn / message 的大量方法，Agent 配置相关
（config / tools / skills）放这里，避免 session 客户端继续膨胀。

继承 :class:`SessionAPI` 而不是另起一套 HTTP 封装：provider / model 两个方法
（``get_llm_providers`` / ``get_llm_models``）原本就在 SessionAPI 上，直接复用
—— 顺带保住既有测试与调用方对 ``SessionAPI.get_llm_providers`` 的 patch 点。
"""

from __future__ import annotations

from typing import Any, Dict, Optional

from broca_tui.api.session import SessionAPI

__all__ = ["AgentAPI"]


class AgentAPI(SessionAPI):
    """Agent 配置 / 工具 / 技能取数。"""

    async def get_available_tools(
        self, workspace: Optional[str] = None
    ) -> Dict[str, Any]:
        """可用工具列表（内置 + 指定 workspace 的自定义工具）。

        空字符串等价于「没有 workspace」：后端把 ``?workspace=`` 当 falsy，
        这里统一不挂这个参数，URL 形态只有一种。
        """
        params: Dict[str, Any] = {}
        if workspace:
            params["workspace"] = workspace
        return await self._client.get("/tools", params=params or None)

    async def get_available_skills(
        self, workspace: Optional[str] = None
    ) -> Dict[str, Any]:
        """可用技能列表（``/skills?workspace=``，返回 ``{"skills": [...]}``）。"""
        params: Dict[str, Any] = {}
        if workspace:
            params["workspace"] = workspace
        return await self._client.get("/skills", params=params or None)

    async def get_agent_config_content(
        self, session_id: str, agent_id: str
    ) -> Dict[str, Any]:
        """只取 ``config_content`` 对象（取不到时返回空 dict，不抛）。"""
        try:
            data = await self.get_agent_config(session_id, agent_id)
        except Exception:
            return {}
        if not isinstance(data, dict):
            return {}
        content = data.get("config_content")
        return content if isinstance(content, dict) else {}
