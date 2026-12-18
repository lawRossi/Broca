"""设置屏「客户端 / 扩展」分区（G2 / G3 / F5 / F6 / F9）。

覆盖计划 Task 3.3 的 5 条 AC 里可机械判定的部分，以及两条「渲染半边」的 AC
（``test_row_shows_load_failure_reason`` 承接 3.1 AC4、``test_unsupported_row_shows_label``
承接 3.2.2 AC1）。

共同的判据原则（沿用本仓测试约定）：**不信界面自述，信外部证据**。
启停看 ``PUT`` 的 payload 与宿主状态表；配置看后端手里的原文；
「不适用的扩展没被激活」看它的槽位计数。
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from textual.containers import ScrollableContainer
from textual.widgets import Button, RadioButton, Static, TextArea

from broca_tui.app import BrocaTUIApp
from broca_tui.config import get_preferences
from broca_tui.core.preferences import Preferences
from broca_tui.plugins.status import SYNC_NOTICE
from broca_tui.screens.chat import ChatScreen
from broca_tui.screens.settings import SettingsScreen
from broca_tui.theme.runtime import ThemeRuntime
from broca_tui.widgets.dialogs.extension_config import (
    ExtensionConfigDialog,
    validate_config_text,
)
from tests.conftest import SAMPLE_EXTENSIONS, write_extension_cache, write_tui_extension

#: 只注入 right 槽、类名可区分（用来证明「停用 A 不影响 B」）。
VOICE_BODY = '''
from textual.widgets import Static


def activate(context):
    context.contributions.slot("right", lambda: Static("voice-hi", classes="voice-hi"))
'''


# ---------------------------------------------------------------------------
# 辅助
# ---------------------------------------------------------------------------


def _make_app() -> BrocaTUIApp:
    """构造注入了假主题运行时的 App（不 probing 真实终端、不写真实偏好）。"""

    def _factory(app: BrocaTUIApp) -> ThemeRuntime:
        return ThemeRuntime(
            app,
            prefs=Preferences(theme_mode="dark", detected_theme="dark"),
            env={"BROCA_TUI_NO_PROBE": "1"},
            write_prefs=lambda _prefs: True,
            live_follow=False,
        )

    return BrocaTUIApp(theme_runtime_factory=_factory)


async def _wait_until(pilot, predicate, timeout: float = 3.0) -> bool:
    """推进消息循环直到条件成立（不靠固定 sleep，避免机器快慢假绿/假红）。"""
    import time

    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        await pilot.pause(0.02)
    return predicate()


async def _open_settings(pilot, app: BrocaTUIApp, panel: str | None = None) -> SettingsScreen:
    """打开设置屏并（可选）切到指定分区。"""
    await pilot.pause(0.05)  # 让 chat 屏先挂稳，避免 ctrl+, 落在启动中间态上
    await pilot.press("ctrl+comma")
    assert await _wait_until(pilot, lambda: isinstance(app.screen, SettingsScreen))
    if not isinstance(app.screen, SettingsScreen):  # 极少数时序：再按一次
        await pilot.press("ctrl+comma")
        assert await _wait_until(pilot, lambda: isinstance(app.screen, SettingsScreen))
    screen = app.screen
    assert isinstance(screen, SettingsScreen)
    if panel is not None:
        screen.select_panel(panel)
        # 等到该分区的内容 widget 挂上（不假设一定有扩展行：后端不可达且无缓存时没有行）
        assert await _wait_until(
            pilot,
            lambda: screen.current_panel_id == panel
            and bool(screen.query(f"#settings-panel-{panel}")),
        )
    return screen


async def _wait_rows(pilot, screen, extension_id: str) -> None:
    """等到某个扩展的行真的渲染出来（避免「行还没挂上就查询」的偶发失败）。"""
    assert await _wait_until(pilot, lambda: bool(screen.query(f"#ext-row-{extension_id}"))), (
        f"{extension_id} 的行没有渲染出来：{[r.id for r in screen.query('.extension-row')]}"
    )


def _text(widget) -> str:
    rendered = widget.render()
    return getattr(rendered, "plain", str(rendered))


def _chat_screen(app: BrocaTUIApp):
    """栈里的聊天屏（设置屏在栈顶时 ``app.screen`` 不是它）。"""
    for screen in app.screen_stack:
        if isinstance(screen, ChatScreen):
            return screen
    return None


def _slot_classes(app: BrocaTUIApp) -> list[str]:
    """聊天屏 right 槽里所有 widget 的 class 名（会随扩展启停变化）。"""
    screen = _chat_screen(app)
    if screen is None:
        return []
    slots = screen.query("#right-slot")
    if not slots:
        return []
    return [cls for widget in slots.first().children for cls in widget.classes]


# ---------------------------------------------------------------------------
# AC1：分区导航 + 列表 + 关闭即时生效
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_toggle_off_removes_injected_ui_without_restart(
    tmp_path, offline_backend, monkeypatch
):
    """AC1：关掉一个扩展 → 命中 PUT、状态变 disabled、回 chat 后它的 UI 已经消失。"""
    root = tmp_path / "extensions"
    write_tui_extension(root, "message-stats", hosts=["web", "vscode", "tui"])
    write_tui_extension(root, "voice-input", hosts=["web", "vscode", "tui"], body=VOICE_BODY)
    monkeypatch.setenv("BROCA_TUI_EXTENSIONS_DIR", str(root))

    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        host = app.extensions
        # 启动期 bootstrap：先 sync 再激活（拿不到激活结果就等于后端不可用）
        assert await _wait_until(
            pilot, lambda: host.state("message-stats") is not None
            and host.state("message-stats").status == "active"
        ), f"启动期没有激活任何扩展：{[s.status for s in host.states()]}"
        assert await _wait_until(pilot, lambda: "plugin-hi" in _slot_classes(app))

        screen = await _open_settings(pilot, app, panel="extensions")
        await _wait_rows(pilot, screen, "message-stats")

        # 三个扩展都列出来了（含只面向 web 的那个）
        listed = {str(row.id).removeprefix("ext-row-") for row in screen.query(".extension-row")}
        assert {"message-stats", "voice-input", "feishu-bridge"} <= listed, listed

        screen.query_one("#ext-toggle-message-stats", Button).press()
        assert await _wait_until(
            pilot, lambda: host.state("message-stats").status == "disabled"
        )
        assert offline_backend.last_payload("/extensions/message-stats", "PUT") == {"enabled": False}
        assert "plugin-hi" not in _slot_classes(app), "停用后它的 UI 还留在 chat 里"
        assert "voice-hi" in _slot_classes(app), "停用 A 影响到了 B"

        await pilot.press("escape")
        assert await _wait_until(pilot, lambda: not isinstance(app.screen, SettingsScreen))
        assert "plugin-hi" not in _slot_classes(app), "返回 chat 后注入的 UI 没有消失"


@pytest.mark.asyncio
async def test_unsupported_row_shows_label(tmp_path, offline_backend, monkeypatch):
    """渲染半边：``hosts`` 不含 tui 的行显示「不适用」，且切换按钮被禁用。"""
    monkeypatch.setenv("BROCA_TUI_EXTENSIONS_DIR", str(tmp_path / "extensions"))
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        screen = await _open_settings(pilot, app, panel="extensions")
        await _wait_rows(pilot, screen, "feishu-bridge")
        badge = screen.query_one("#ext-status-feishu-bridge", Static)
        assert _text(badge) == "不适用", _text(badge)
        toggle = screen.query_one("#ext-toggle-feishu-bridge", Button)
        assert toggle.disabled, "不适用的扩展不该给可点的启停按钮"
        assert screen.query_one("#ext-toggle-voice-input", Button).disabled is False


@pytest.mark.asyncio
async def test_row_shows_load_failure_reason(tmp_path, offline_backend, monkeypatch):
    """渲染半边（承接 Task 3.1 AC4）：加载失败的行必须显示原因，不是一个孤零零的徽标。"""
    for row in offline_backend.extensions:
        if row["id"] == "message-stats":
            row["error"] = "ImportError: boom"
    monkeypatch.setenv("BROCA_TUI_EXTENSIONS_DIR", str(tmp_path / "extensions"))

    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        screen = await _open_settings(pilot, app, panel="extensions")
        await _wait_rows(pilot, screen, "message-stats")
        assert _text(screen.query_one("#ext-status-message-stats", Static)) == "加载失败"
        reason = _text(screen.query_one("#ext-reason-message-stats", Static))
        assert "boom" in reason, reason


# ---------------------------------------------------------------------------
# AC3：扩展配置读写 + 非法 JSON 拦在本地
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_extension_config_edit_roundtrip_and_invalid_json(
    tmp_path, offline_backend, monkeypatch
):
    """AC3：改一个值 → 保存 → 重开看到新值；非法 JSON 不提交且就地提示。"""
    monkeypatch.setenv("BROCA_TUI_EXTENSIONS_DIR", str(tmp_path / "extensions"))
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        screen = await _open_settings(pilot, app, panel="extensions")
        await _wait_rows(pilot, screen, "voice-input")

        # ``has_config=false`` 的扩展没有配置入口（后端会 404 且不建文件）
        assert not screen.query("#ext-config-message-stats")
        assert screen.query_one("#ext-config-voice-input", Button)

        screen.query_one("#ext-config-voice-input", Button).press()
        assert await _wait_until(
            pilot, lambda: isinstance(app.screen, ExtensionConfigDialog)
        )
        dialog = app.screen
        assert isinstance(dialog, ExtensionConfigDialog)
        assert await _wait_until(pilot, lambda: "paraformer" in dialog.text())

        dialog.query_one(TextArea).text = json.dumps(
            {"provider": "funasr", "language": "zh", "sample_rate": 16000},
            ensure_ascii=False,
            indent=2,
        )
        dialog.query_one("#btn-ext-config-save", Button).press()
        assert await _wait_until(pilot, lambda: not isinstance(app.screen, ExtensionConfigDialog))
        assert "funasr" in offline_backend.extension_configs["voice-input"]
        assert len(offline_backend.extension_config_puts) == 1

        # 重开弹窗：读到的是刚保存的新值
        screen.query_one("#ext-config-voice-input", Button).press()
        assert await _wait_until(pilot, lambda: isinstance(app.screen, ExtensionConfigDialog))
        dialog = app.screen
        assert await _wait_until(pilot, lambda: "funasr" in dialog.text())

        # 非法 JSON：不发 PUT、就地提示
        dialog.query_one(TextArea).text = "{bad"
        dialog.query_one("#btn-ext-config-save", Button).press()
        assert await _wait_until(pilot, lambda: "JSON" in dialog.error_text())
        assert len(offline_backend.extension_config_puts) == 1, "非法 JSON 被提交到后端"
        assert isinstance(app.screen, ExtensionConfigDialog), "校验失败不该关闭弹窗"


def test_validate_config_text_contract():
    """校验函数的三类输入（合法对象 / 语法错 / 顶层非对象）。"""
    assert validate_config_text('{"a": 1}') is None
    assert "JSON" in (validate_config_text("{bad") or "")
    assert "顶层必须是对象" in (validate_config_text("[]") or "")
    assert "顶层必须是对象" in (validate_config_text("42") or "")


# ---------------------------------------------------------------------------
# AC4：后端不可达 → 缓存行 + 明确提示（不是空列表、不是静默全开）
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_unreachable_backend_shows_cached_rows_and_error(
    tmp_path, offline_backend, monkeypatch
):
    """AC4：有缓存时列出缓存行 + 「扩展状态未同步」；无缓存时显示「未知」，不是「没有扩展」。"""
    monkeypatch.setenv("BROCA_TUI_EXTENSIONS_DIR", str(tmp_path / "extensions"))
    write_extension_cache(SAMPLE_EXTENSIONS)
    offline_backend.fail_paths.add("/extensions")

    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        screen = await _open_settings(pilot, app, panel="extensions")
        await _wait_rows(pilot, screen, "message-stats")
        rows = screen.query(".extension-row")
        assert len(rows) >= 2, f"后端不可达时列表为空（用户会以为没装扩展）：{rows}"
        assert _text(screen.query_one("#extensions-sync-notice", Static)) == SYNC_NOTICE
        assert "fake backend failure" in _text(screen.query_one("#extensions-error", Static))
        # 缓存里 enabled=True，但「未同步」时不能假装激活成功
        assert not any(
            _text(screen.query_one(f"#ext-status-{str(row.id).removeprefix('ext-row-')}", Static))
            == "已启用"
            for row in rows
        )

    # 缓存也没有：明确「未知/未同步」，而不是「没有扩展」
    from broca_tui.config import get_extension_cache_path

    get_extension_cache_path().unlink(missing_ok=True)
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        screen = await _open_settings(pilot, app, panel="extensions")
        empty = screen.query_one("#extensions-empty", Static)
        assert "未同步" in _text(empty) or "未知" in _text(empty), _text(empty)


# ---------------------------------------------------------------------------
# AC5：applied=false → 开关回滚 + 原因提示
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_partial_apply_rolls_back_toggle_with_reason(
    tmp_path, offline_backend, monkeypatch
):
    """AC5：后端说没完全生效 → 开关停在真实状态、原因可见、状态表里不是 active。"""
    for row in offline_backend.extensions:
        if row["id"] == "voice-input":
            row["enabled"] = False
    offline_backend.extension_applied = False
    offline_backend.extension_error = "加载失败: boom"
    monkeypatch.setenv("BROCA_TUI_EXTENSIONS_DIR", str(tmp_path / "extensions"))

    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        host = app.extensions
        screen = await _open_settings(pilot, app, panel="extensions")
        await _wait_rows(pilot, screen, "voice-input")
        toggle = screen.query_one("#ext-toggle-voice-input", Button)
        assert _text(toggle) == "启用"

        toggle.press()
        assert await _wait_until(
            pilot, lambda: "boom" in _text(screen.query_one("#extensions-action-error", Static))
        )
        state = host.state("voice-input")
        assert state is not None and state.status != "active", "未生效却显示成已启用（假绿）"
        assert await _wait_until(
            pilot,
            lambda: _text(screen.query_one("#ext-toggle-voice-input", Button)) == "启用",
        ), "开关没有回滚到真实状态"


# ---------------------------------------------------------------------------
# 客户端分区：显示模式（G2 / G8）
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_client_panel_has_display_mode_section(offline_backend):
    """「客户端」分区必须有显示模式（与 header 按钮同一份偏好）。"""
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        screen = await _open_settings(pilot, app)
        ids = [button.id for button in screen.query("#display-mode-set RadioButton")]
        assert ids == ["display-mode-concise", "display-mode-detail"], ids
        assert "简洁模式" in _text(screen.query_one("#display-mode-hint", Static))

        screen.query_one("#display-mode-detail", RadioButton).value = True
        assert await _wait_until(pilot, lambda: get_preferences().display_mode == "detail")
        assert "明细模式" in _text(screen.query_one("#display-mode-hint", Static))


# ---------------------------------------------------------------------------
# 回归：扩展分区必须能滚动（行容器不能被 1fr 压成视口高度）
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_extensions_panel_scrolls_when_rows_overflow(
    tmp_path, offline_backend, monkeypatch
):
    """回归：扩展一多就看不全、整屏滚不动。

    历史 bug：``#extensions-rows`` 是个 ``Vertical``（默认 ``height: 1fr``），在
    ``height:auto`` 的分区里被压成一屏高，于是 ``#settings-panel`` 的 virtual_size
    永远等于视口、``max_scroll_y=0`` —— 用户看到的是「插件 tab 不能滚动，看不全」。

    判据（外部证据，不信界面自述）：行容器高度要 >= 所有行高度之和；滚动容器的
    virtual_size 要真的超出视口；滚到底后 ``scroll_y`` 要变化、最后一行要进入视口。
    """
    monkeypatch.setenv("BROCA_TUI_EXTENSIONS_DIR", str(tmp_path / "extensions"))
    # 追加若干行，保证列表在 24 行高的终端里必然溢出（不依赖某几个扩展的恰好行高）
    for index in range(12):
        offline_backend.extensions.append(
            {
                "id": f"extra-{index}",
                "name": f"额外扩展 {index}",
                "version": "1.0.0",
                "loading": "builtin",
                "hosts": ["web", "tui"],
                "description": "用来撑出滚动条",
                "enabled": True,
                "error": None,
                "has_backend": False,
                "has_config": False,
            }
        )

    app = _make_app()
    async with app.run_test(size=(120, 24)) as pilot:
        screen = await _open_settings(pilot, app, panel="extensions")
        await _wait_rows(pilot, screen, "extra-0")
        await pilot.pause(0.1)

        scroll = screen.query_one("#settings-panel", ScrollableContainer)
        rows_container = screen.query_one("#extensions-rows")
        rows = list(screen.query(".extension-row"))
        assert len(rows) >= 13, f"扩展行没渲染全：{len(rows)}"

        # 1) 行容器按内容撑高（被 1fr 压扁时它会小于所有行高度之和）
        content_height = sum(row.size.height for row in rows)
        assert rows_container.size.height >= content_height, (
            f"#extensions-rows 被压扁了：{rows_container.size.height} < {content_height}"
        )

        # 2) 滚动容器的内容真的超出视口 → 能滚
        assert scroll.virtual_size.height > scroll.size.height, (
            f"内容没超出视口，滚不动：virtual={scroll.virtual_size} size={scroll.size}"
        )
        assert scroll.max_scroll_y > 0, "max_scroll_y=0：整屏滚不动（旧 bug 的回归）"

        # 3) 滚到底：scroll_y 变化，最后一行进入视口
        scroll.scroll_end(animate=False)
        await pilot.pause(0.1)
        assert scroll.scroll_y > 0, "滚到底后 scroll_y 没变，滚动没生效"
        last = rows[-1]
        viewport_bottom = scroll.region.y + scroll.size.height
        assert last.region.y + last.region.height <= viewport_bottom, (
            f"最后一行仍被裁在视口外：{last.region} vs 视口底 {viewport_bottom}"
        )


# ---------------------------------------------------------------------------
# 客户端契约：api/extension.py 的 4 个端点
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_extension_api_contract(offline_backend):
    """``ExtensionAPI`` 的 4 个方法走的是后端真实路径与 payload 形状。"""
    from broca_tui.api.extension import ExtensionAPI

    api = ExtensionAPI()
    rows = await api.list_extensions()
    assert {row["id"] for row in rows} >= {"message-stats", "voice-input"}

    await api.set_enabled("voice-input", False)
    assert offline_backend.last_payload("/extensions/voice-input", "PUT") == {"enabled": False}

    payload = await api.get_config_text("voice-input")
    assert payload["content"] and payload["path"].endswith("config.json")

    await api.put_config_text("voice-input", '{"a": 1}')
    assert offline_backend.last_payload("/extensions/voice-input/config", "PUT") == {
        "content": '{"a": 1}'
    }


def test_settings_screen_does_not_write_backend_state_file():
    """TUI 不碰后端状态文件（真源在服务端）：本地只允许写缓存与偏好。"""
    package_root = Path(__file__).resolve().parent.parent / "broca_tui"
    offenders = [
        path.name
        for path in package_root.rglob("*.py")
        if '"extensions.json"' in path.read_text(encoding="utf-8")
        or "'extensions.json'" in path.read_text(encoding="utf-8")
    ]
    assert offenders == [], f"TUI 源码出现对后端状态文件的直接读写：{offenders}"
