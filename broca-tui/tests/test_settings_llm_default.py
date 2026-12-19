"""LLM 全局默认（``__default__``）回归：TUI 保存不能再发出半截配置。

历史 bug（用户报障）：TUI 配置页保存失败 ——
``PUT /api/config/llm`` 返回 400
``Reserved key '__default__': 'provider' and 'model' must be set together``。

根因：后端要求 ``__default__`` 的 provider 与 model **成对出现**（或同时留空），
而 TUI 的 LLM 面板：
  * 选了「默认提供商」却没有默认模型（用户没选 / 提供商无模型）→ ``{"provider": ...}``；
  * 删掉当前默认模型 → ``{"provider": ..., "model": ""}``；
  * 清空「默认提供商」→ 只剩 ``{"model": ...}``；
这些半截状态都被 ``validate_llm`` 放过，一路发到后端被 400 拒绝。

修复：对齐 Web 的 ``watch(defaults.provider)`` 在切换默认提供商时自动收敛默认模型
（``_sync_default_model``），并在 ``validate_llm`` 里补上与后端同判据的成对校验兜底。
"""

from __future__ import annotations

import pytest

from broca_tui.core.settings_fields import LLM_DEFAULT_KEY, validate_llm, validate_llm_default
from tests.test_settings_server_panels import (
    _make_app,
    _open_panel,
    _save,
    _wait_until,
)

# ---------------------------------------------------------------------------
# 纯函数：validate_llm_default 与后端 _validate_llm_default 同判据
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "default, expected_error",
    [
        (None, None),  # 没有 __default__ 键
        ({"provider": "deepseek", "model": "deepseek-v4"}, None),  # 成对
        ({"provider": "", "model": ""}, None),  # 同时留空 = 未设置
        ({"provider": "  ", "model": "  "}, None),  # 空白视为空
        ({"provider": "deepseek"}, "同时设置"),  # 只设 provider
        ({"model": "deepseek-v4"}, "同时设置"),  # 只设 model
        ({"provider": "deepseek", "model": ""}, "同时设置"),  # 空串 model
        ("not-a-dict", "必须是对象"),
    ],
)
def test_validate_llm_default_pairing(default, expected_error):
    config = {} if default is None else {LLM_DEFAULT_KEY: default}
    error = validate_llm_default(config)
    if expected_error is None:
        assert error is None, f"{default!r} 应通过校验，却报：{error}"
    else:
        assert error is not None and expected_error in error, f"{default!r} → {error!r}"


def test_validate_llm_catches_half_set_default():
    """validate_llm 必须把半截 __default__ 拦在本地（不再漏到后端 400）。"""
    base = {
        "deepseek": {
            "base_url": "https://api.deepseek.com/v1",
            "api_key": "sk",
            "models": {"deepseek-v4": {"model": "openai/deepseek-v4", "meta": {"modality": {"text": ""}}}},
        }
    }
    assert validate_llm({**base, LLM_DEFAULT_KEY: {"provider": "deepseek"}}) is not None
    assert validate_llm({**base, LLM_DEFAULT_KEY: {"provider": "deepseek", "model": "deepseek-v4"}}) is None


# ---------------------------------------------------------------------------
# 集成：默认提供商 / 默认模型联动（对齐 Web watch）
# ---------------------------------------------------------------------------


async def _set_default_provider(pilot, panel, provider_id: str) -> None:
    panel.set_select("default-provider", provider_id)
    assert await _wait_until(pilot, lambda: panel.ready), "切换默认提供商后表单没重绘完"
    await pilot.pause(0.05)


@pytest.mark.asyncio
async def test_selecting_default_provider_autoselects_first_model(offline_backend):
    """只选默认提供商 → 自动带上该提供商的第一个模型，保存的 __default__ 是成对的。"""
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        panel = await _open_panel(pilot, app, "llm")
        await _set_default_provider(pilot, panel, "deepseek")

        assert panel.validate_form() is None
        await _save(pilot, panel)
        assert "已保存" in panel.status_text(), panel.error_text()

        saved = offline_backend.server_configs["llm"]
        assert saved[LLM_DEFAULT_KEY] == {"provider": "deepseek", "model": "deepseek-v4"}


@pytest.mark.asyncio
async def test_changing_default_provider_picks_valid_model(offline_backend):
    """默认提供商从 deepseek 换到 z-ai → 默认模型自动落到 z-ai 的模型（不残留旧模型）。"""
    offline_backend.server_configs["llm"][LLM_DEFAULT_KEY] = {
        "provider": "deepseek",
        "model": "deepseek-v4",
    }
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        panel = await _open_panel(pilot, app, "llm")
        await _set_default_provider(pilot, panel, "z-ai")

        assert panel.validate_form() is None
        await _save(pilot, panel)
        assert "已保存" in panel.status_text(), panel.error_text()

        saved = offline_backend.server_configs["llm"]
        assert saved[LLM_DEFAULT_KEY] == {"provider": "z-ai", "model": "glm-4.7"}


@pytest.mark.asyncio
async def test_clearing_default_provider_clears_default_block(offline_backend):
    """清空默认提供商 → 整个 __default__ 一起清掉（不能只剩 {"model": ...}）。"""
    offline_backend.server_configs["llm"][LLM_DEFAULT_KEY] = {
        "provider": "deepseek",
        "model": "deepseek-v4",
    }
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        panel = await _open_panel(pilot, app, "llm")
        await _set_default_provider(pilot, panel, "")  # 选「（未指定）」

        assert panel.validate_form() is None
        await _save(pilot, panel)
        assert "已保存" in panel.status_text(), panel.error_text()

        saved = offline_backend.server_configs["llm"]
        assert LLM_DEFAULT_KEY not in saved, saved.get(LLM_DEFAULT_KEY)


@pytest.mark.asyncio
async def test_removing_default_model_resyncs_to_remaining_model(offline_backend):
    """删掉当前默认模型（该提供商还有别的模型）→ 默认模型自动切到剩下的第一个。"""
    llm = offline_backend.server_configs["llm"]
    llm["deepseek"]["models"]["deepseek-v4-flash"] = {
        "model": "openai/deepseek-v4-flash",
        "meta": {"modality": {"text": ""}},
    }
    llm[LLM_DEFAULT_KEY] = {"provider": "deepseek", "model": "deepseek-v4"}

    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        panel = await _open_panel(pilot, app, "llm")
        panel.remove_model("deepseek", "deepseek-v4")
        assert await _wait_until(pilot, lambda: panel.ready)

        assert panel.validate_form() is None
        await _save(pilot, panel)
        assert "已保存" in panel.status_text(), panel.error_text()

        saved = offline_backend.server_configs["llm"]
        assert saved[LLM_DEFAULT_KEY] == {
            "provider": "deepseek",
            "model": "deepseek-v4-flash",
        }, saved[LLM_DEFAULT_KEY]


@pytest.mark.asyncio
async def test_removing_only_default_model_clears_default_block(offline_backend):
    """删掉该提供商唯一的模型（且它是默认模型）→ 整个 __default__ 清掉，不再半截。"""
    offline_backend.server_configs["llm"][LLM_DEFAULT_KEY] = {
        "provider": "deepseek",
        "model": "deepseek-v4",
    }
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        panel = await _open_panel(pilot, app, "llm")
        panel.remove_model("deepseek", "deepseek-v4")
        assert await _wait_until(pilot, lambda: panel.ready)

        assert panel.validate_form() is None
        await _save(pilot, panel)
        assert "已保存" in panel.status_text(), panel.error_text()

        saved = offline_backend.server_configs["llm"]
        assert LLM_DEFAULT_KEY not in saved, saved.get(LLM_DEFAULT_KEY)


@pytest.mark.asyncio
async def test_clearing_default_model_blocks_save_with_friendly_error(offline_backend):
    """把默认模型选回「（未指定）」→ 半截状态被本地校验拦住，不再发 400。"""
    offline_backend.server_configs["llm"][LLM_DEFAULT_KEY] = {
        "provider": "deepseek",
        "model": "deepseek-v4",
    }
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        panel = await _open_panel(pilot, app, "llm")
        # 只清默认模型（保留默认提供商）→ 故意造出半截状态
        panel.set_select("default-model", "")
        assert await _wait_until(pilot, lambda: panel.ready)
        await pilot.pause(0.05)

        error = panel.validate_form()
        assert error is not None and "同时设置" in error, error
