"""扩展 REST 端点（TUI 侧的类型化客户端）。

分工（**别把两条路径混起来**）：

* **状态与启停**走 :class:`broca_tui.plugins.host.TuiExtensionHost` —— 它才知道
  「激活/停用要撤销哪些贡献」「后端不可达时用哪份缓存」。设置屏直接调宿主，
  不自己发 ``PUT /extensions/{id}``，否则本地状态与后端会各说各话（G3 / F9）。
* **没有本地状态**的调用（配置文本读写、只读列举）才用本模块。配置文本天生是
  「服务端文件原文」，TUI 只做文本编辑 + 提交前校验（G3 / F6）。

后端契约（**不改后端**）：

* ``GET  /api/extensions``                 → ``{extensions: [...]}``
* ``PUT  /api/extensions/{id}``            → ``{id, enabled, restartRequired, applied, error}``
* ``GET  /api/extensions/{id}/config``     → ``{id, path, content}``
* ``PUT  /api/extensions/{id}/config``     → ``{id, path}``（body ``{content}``）
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from broca_tui.api.client import APIClient

__all__ = ["ExtensionAPI"]


class ExtensionAPI:
    """``/api/extensions*`` 的薄客户端。"""

    def __init__(self, client: Optional[APIClient] = None) -> None:
        """Args: ``client`` 复用调用方的 ``APIClient``；省略时新建一个。"""
        self._client = client or APIClient()

    async def list_extensions(self) -> List[Dict[str, Any]]:
        """``GET /extensions`` → 扩展行列表（形状与后端 ``_summary`` 一致）。"""
        payload = await self._client.get("/extensions")
        rows = payload.get("extensions") if isinstance(payload, dict) else None
        return [row for row in rows or [] if isinstance(row, dict)]

    async def set_enabled(self, extension_id: str, enabled: bool) -> Dict[str, Any]:
        """``PUT /extensions/{id}``：**只改后端状态**，不动本地贡献。

        设置屏不要直接用它 —— 用宿主的 ``set_enabled()``，那里才会同步撤销/挂载
        本地 UI。本方法保留给「只需要落服务端状态」的场景与契约测试。
        """
        return await self._client.put(
            f"/extensions/{extension_id}", data={"enabled": bool(enabled)}
        )

    async def get_config_text(self, extension_id: str) -> Dict[str, Any]:
        """``GET /extensions/{id}/config`` → ``{id, path, content}``。

        Raises:
            aiohttp.ClientResponseError: 404 = 该扩展没有配置文件（``has_config`` 为假）。
        """
        return await self._client.get(f"/extensions/{extension_id}/config")

    async def put_config_text(self, extension_id: str, content: str) -> Dict[str, Any]:
        """``PUT /extensions/{id}/config``：提交**原文**（校验在调用方做）。"""
        return await self._client.put(
            f"/extensions/{extension_id}/config", data={"content": content}
        )

    # -- 生命周期 ---------------------------------------------------------

    async def close(self) -> None:
        """关闭底层 ``APIClient`` 的 aiohttp session。

        不关会漏 session：GC 时报 ``Unclosed client session``（在 TUI 里还会糊到
        界面上，见 :mod:`broca_tui.core.terminal_logs`）。
        """
        await self._client.close()
