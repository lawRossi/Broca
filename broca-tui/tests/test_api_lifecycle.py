"""连接生命周期回归测试：自建的 aiohttp session 必须被关掉。

## 历史 bug

``ConfigAPI`` / ``ExtensionAPI`` 没有 ``close()``，设置屏分区与扩展配置弹窗用完的
``aiohttp.ClientSession`` 只能等 GC，asyncio 于是报：

    Unclosed client session
    client_session: <aiohttp.client.ClientSession object at 0x...>

这条是 ``logger.error``：既污染日志，又在 TUI 里糊到界面上（见
:mod:`broca_tui.core.terminal_logs`）。修复分两层：

1. 门面暴露 ``close()``（转发给 ``APIClient``）；
2. widget 在 ``on_unmount`` 里用 :func:`broca_tui.core.lifecycle.close_api_soon`
   关掉**自建**的连接 —— 注入的归调用方管，不能关（会打断调用方后续使用）。
"""

from __future__ import annotations

import asyncio
import warnings
from unittest.mock import AsyncMock, MagicMock

import pytest

# ---------------------------------------------------------------------------
# 连接生命周期：自建的 aiohttp session 必须能关掉
# ---------------------------------------------------------------------------


class TestApiFacadeClose:
    """``ConfigAPI`` / ``ExtensionAPI`` 必须暴露 ``close()``。

    原 bug：这两个门面没有 ``close()``，设置屏 / 扩展配置弹窗用完的
    ``aiohttp.ClientSession`` 只能等 GC，asyncio 于是报
    ``Unclosed client session``（日志还会糊在 TUI 界面上）。
    """

    @pytest.mark.asyncio
    async def test_config_api_close_delegates_to_client(self):
        from broca_tui.api.config import ConfigAPI

        client = MagicMock()
        client.close = AsyncMock()
        await ConfigAPI(client=client).close()
        client.close.assert_awaited_once()

    @pytest.mark.asyncio
    async def test_extension_api_close_delegates_to_client(self):
        from broca_tui.api.extension import ExtensionAPI

        client = MagicMock()
        client.close = AsyncMock()
        await ExtensionAPI(client=client).close()
        client.close.assert_awaited_once()


class TestCloseApiSoon:
    """``core.lifecycle.close_api_soon``：卸载路径上「不阻塞、不抛、不漏协程」。"""

    @pytest.mark.asyncio
    async def test_schedules_async_close(self):
        from broca_tui.core.lifecycle import close_api_soon

        closed = []

        class _Api:
            async def close(self):
                closed.append(True)

        assert close_api_soon(_Api()) is True
        await asyncio.sleep(0)  # 让 task 跑起来
        assert closed == [True]

    def test_sync_close_called_immediately(self):
        from broca_tui.core.lifecycle import close_api_soon

        closed = []

        class _Api:
            def close(self):
                closed.append(True)

        assert close_api_soon(_Api()) is True
        assert closed == [True]

    def test_missing_close_is_noop(self):
        from broca_tui.core.lifecycle import close_api_soon

        assert close_api_soon(object()) is False

    def test_without_running_loop_discards_coroutine(self):
        """没有事件循环时丢弃协程，不抛 ``RuntimeError``、不留未 await 的警告。"""
        from broca_tui.core.lifecycle import close_api_soon

        class _Api:
            async def close(self):
                return None

        async def _never_runs():
            raise AssertionError("这个协程不该被调度")

        api = _Api()
        api.close = _never_runs  # type: ignore[method-assign]
        with warnings.catch_warnings():
            warnings.simplefilter("error", RuntimeWarning)
            assert close_api_soon(api) is False


@pytest.mark.asyncio
async def test_panel_closes_only_self_built_api(monkeypatch):
    """分区卸载时关掉**自建**的 ``ConfigAPI``；注入的归调用方管，不能关。"""
    import broca_tui.widgets.dialogs.settings_panels.base as base_module
    from broca_tui.widgets.dialogs.settings_panels.general import GeneralPanel

    closed: list[str] = []

    class _FakeAPI:
        def __init__(self):
            self.name = "self-built"

        async def get_config(self, panel):  # pragma: no cover - 不触发加载
            return {}

        async def close(self):
            closed.append(self.name)

    monkeypatch.setattr(base_module, "ConfigAPI", _FakeAPI)

    panel = GeneralPanel()
    panel.on_unmount()
    await asyncio.sleep(0)
    assert closed == ["self-built"], "自建的 ConfigAPI 必须在卸载时关闭"

    injected = _FakeAPI()
    injected.name = "injected"
    GeneralPanel(api=injected).on_unmount()
    await asyncio.sleep(0)
    assert closed == ["self-built"], "注入的 ConfigAPI 不能由面板关闭"


@pytest.mark.asyncio
async def test_extension_dialog_closes_only_self_built_api(monkeypatch):
    """扩展配置弹窗同理：自建的关，注入的不关。"""
    import broca_tui.widgets.dialogs.extension_config as ext_module
    from broca_tui.widgets.dialogs.extension_config import ExtensionConfigDialog

    closed: list[str] = []

    class _FakeAPI:
        def __init__(self):
            self.name = "self-built"

        async def get_config_text(self, extension_id):  # pragma: no cover - 不触发加载
            return {}

        async def close(self):
            closed.append(self.name)

    monkeypatch.setattr(ext_module, "ExtensionAPI", _FakeAPI)

    ExtensionConfigDialog("message-stats").on_unmount()
    await asyncio.sleep(0)
    assert closed == ["self-built"], "自建的 ExtensionAPI 必须在卸载时关闭"

    injected = _FakeAPI()
    injected.name = "injected"
    ExtensionConfigDialog("message-stats", api=injected).on_unmount()
    await asyncio.sleep(0)
    assert closed == ["self-built"], "注入的 ExtensionAPI 不能由弹窗关闭"
