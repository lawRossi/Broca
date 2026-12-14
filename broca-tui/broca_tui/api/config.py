"""服务端设置配置的 REST 客户端（4 个分区 + provider/model 候选）。

**不改后端**：这里只是把 ``broca-web/backend/app/api/config.py`` 已暴露的端点按 TUI
需要的形状包一层（``GET`` 直接返回配置整份，``PUT`` 的 body 是 ``{"config": {...}}``）。

为什么配置面板不直接拼 payload：4 个分区的保存语义都是「**以服务端最新值为基底合并
表单差异**」（见 :mod:`broca_tui.widgets.dialogs.settings_panels`）。合并需要的
「服务端最新值」只能从这里拿，否则用户会在 Web 侧刚加上的字段，TUI 一保存就被整份
覆盖掉（G8 / F3）。
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from broca_tui.api.client import APIClient

__all__ = ["ConfigAPI", "PANEL_ENDPOINTS"]

#: 分区 id → 后端路径（与 ``app/api/config.py`` 的路由一一对应）。
PANEL_ENDPOINTS: Dict[str, str] = {
    "general": "/config/general",
    "llm": "/config/llm",
    "toolPermission": "/config/tool-permission",
    "mcp": "/config/mcp",
}


class ConfigAPI:
    """``/api/config/*`` 的薄客户端。"""

    def __init__(self, client: Optional[APIClient] = None) -> None:
        """Args: ``client`` 复用调用方的 ``APIClient``；省略时新建一个。"""
        self._client = client or APIClient()

    # -- 通用 -------------------------------------------------------------

    async def get_config(self, panel: str) -> Dict[str, Any]:
        """读取某个分区的服务端配置整份。

        Raises:
            KeyError: 未知分区 id。
            aiohttp.ClientResponseError: 网络/HTTP 错误（调用方负责显示「无法加载」）。
        """
        payload = await self._client.get(PANEL_ENDPOINTS[panel])
        return payload if isinstance(payload, dict) else {}

    async def save_config(self, panel: str, config: Dict[str, Any]) -> Any:
        """保存某个分区的配置（**调用方负责合并**，这里原样提交）。"""
        return await self._client.put(PANEL_ENDPOINTS[panel], data={"config": config})

    # -- LLM 分区附加的候选数据 -------------------------------------------

    async def get_providers(self) -> List[Dict[str, Any]]:
        """``GET /config/llm/providers`` → 可选提供商列表。"""
        payload = await self._client.get("/config/llm/providers")
        return [item for item in payload or [] if isinstance(item, dict)]

    async def get_models(self, provider: str) -> List[Dict[str, Any]]:
        """``GET /config/llm/models/{provider}`` → 该提供商的模型候选。"""
        payload = await self._client.get(f"/config/llm/models/{provider}")
        return [item for item in payload or [] if isinstance(item, dict)]

    # -- 生命周期 ---------------------------------------------------------

    async def close(self) -> None:
        """关闭底层 ``APIClient`` 的 aiohttp session。

        不关会漏 session：GC 时报 ``Unclosed client session``（在 TUI 里还会糊到
        界面上，见 :mod:`broca_tui.core.terminal_logs`）。
        """
        await self._client.close()
