"""设置屏 + 三态主题 + 全区域重绘 + 跟随双路触发 + 探测降级（Task 1.2.3 验收）。

覆盖计划里 G7 / F2 / F5 / F6 / F8 / F9 / F10 / F13 的可机械判定部分：

* **入口**：``ctrl+,`` 无论在哪个屏（含输入框/弹窗有焦点时）都能打开设置屏，
  再按一次关闭——不依赖 header 的 ⚙️，也不假设鼠标可用（G8 / F5）。
* **重绘**：切主题后屏幕背景、面板背景、边框、正文、次要文本、状态色、滚动条
  **同时**变化；判据既查变量解析值（含历史被遮蔽的 13 个名字），也查真实渲染
  （SVG 里的实际 fill 集合）——只查一层的测试都能被「声明了但不生效」骗过。
* **跟随**：``CSI ? 997`` 报告走字节流剥离层即时生效；不支持的终端靠
  ``AppFocus`` 重探（G7 / F6 / F8）。
* **降级**：终端不回应时启动不卡、不抛、回落上次主题（G7 / F4 / F13）。
"""

from __future__ import annotations

import re
import time
from pathlib import Path

import pytest
from textual._xterm_parser import XTermParser
from textual.events import AppFocus

from broca_tui.app import BrocaTUIApp
from broca_tui.core.preferences import Preferences
from broca_tui.screens.chat import ChatScreen
from broca_tui.screens.settings import SettingsScreen
from broca_tui.theme import runtime as runtime_module
from broca_tui.theme import tokens as theme_tokens
from broca_tui.theme.detect import DARK, LIGHT
from broca_tui.theme.follow import uninstall_feed_wrapper
from broca_tui.theme.protocol import ProbeReply, ThemeReport
from broca_tui.theme.runtime import ThemeRuntime
from broca_tui.widgets.dialogs.agent_query_dialog import AgentQueryDialog
from broca_tui.widgets.dialogs.permission_dialog import PermissionDialog

THEME_LIGHT = LIGHT
THEME_DARK = DARK

PACKAGE_ROOT = Path(__file__).resolve().parent.parent / "broca_tui"

#: 计划 G7 / F1 点名的 13 个「曾被 app.tcss 遮蔽」的名字：切主题时必须真的变。
FORMER_SHADOWED_NAMES = (
    "error",
    "error-darken-1",
    "error-darken-2",
    "error-darken-3",
    "success",
    "warning",
    "scrollbar",
    "scrollbar-hover",
    "scrollbar-active",
    "scrollbar-background",
    "scrollbar-background-hover",
    "scrollbar-background-active",
    "scrollbar-corner-color",
)

#: ``auto`` 型颜色（Textual 按背景明度自动反色）：两套主题下源码字面量相同，
#: 实际渲染必然相反，因此不比字符串，改由「渲染证据」用例兜住。
AUTO_COLOR_VARIABLES = frozenset({"text", "text-muted", "text-disabled", "auto"})

#: 刻意跨主题一致的变量：尺寸度量（不是颜色）与品牌主色（sky 色板）。
_THEME_INVARIANT_PATTERNS = (
    re.compile(r"^broca-space-\d+$"),
    re.compile(r"^broca-fs-"),
    re.compile(r"^broca-radius"),
    re.compile(r"^broca-(header|input)-height$"),
    re.compile(r"^broca-sidebar-(min-)?width$"),
    re.compile(r"^broca-primary-\d+$"),
)

_COMMENT_RE = re.compile(r"/\*.*?\*/", re.DOTALL)
_VAR_USE_RE = re.compile(r"\$([A-Za-z][A-Za-z0-9_-]*)")
_SVG_FILL_RE = re.compile(r'fill="#([0-9a-fA-F]{6})"')


# ---------------------------------------------------------------------------
# 辅助
# ---------------------------------------------------------------------------


def _no_reply() -> ProbeReply:
    """终端「不回应」：探测窗口到期，什么也没读到。"""
    return ProbeReply(ok=False, reason="no_reply_timeout", elapsed_ms=1.0)


def _scheme_reply(mode: str) -> ProbeReply:
    """终端用 ``CSI ? 997`` 声明自己当前是浅色/深色。"""
    scheme = "2" if mode == LIGHT else "1"
    raw = f"\x1b[?997;{scheme}n".encode()
    return ProbeReply(
        ok=True,
        raw=raw,
        reports=(ThemeReport(kind="color-scheme", raw=raw, scheme=mode, payload=scheme),),
        reason="ok",
        elapsed_ms=1.0,
    )


def _make_app(*, prefs: Preferences, probe=_no_reply, live_follow: bool = False,
              reprobe_cooldown: float = 0.0, timeout_ms: float = 100.0) -> BrocaTUIApp:
    """构造注入了假探测的 App（不碰真实终端、不写真实偏好）。"""

    def _factory(app: BrocaTUIApp) -> ThemeRuntime:
        return ThemeRuntime(
            app,
            prefs=prefs,
            env={},
            probe=probe,
            write_prefs=lambda _prefs: True,
            live_follow=live_follow,
            timeout_ms=timeout_ms,
            reprobe_cooldown=reprobe_cooldown,
        )

    return BrocaTUIApp(theme_runtime_factory=_factory)


async def _settle(pilot, seconds: float = 0.2) -> None:
    """推进消息循环，直到 UI 稳定（不依赖固定次数，避免机器快慢导致假绿）。"""
    steps = max(2, int(seconds / 0.05))
    for _ in range(steps):
        await pilot.pause(0.05)


async def _wait_until(pilot, predicate, timeout: float = 2.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        await pilot.pause(0.05)
    return predicate()


def _resolved_colors(theme_name: str) -> dict[str, str]:
    """一个主题的**全部**可解析颜色（Textual 语义变量 + ``broca-*`` 私有变量）。"""
    theme = theme_tokens.builtin_themes()[theme_name]
    values = {name: str(value) for name, value in theme.to_color_system().generate().items()}
    values.update({name: str(value) for name, value in (theme.variables or {}).items()})
    return values


def _css_used_variables() -> set[str]:
    """全部样式来源（``*.tcss`` + 各 widget 的 ``DEFAULT_CSS``）引用到的变量名。

    只扫 ``app.tcss`` 会漏掉 widget 自带样式里引用的变量（例如弹窗用 ``$border``），
    那样「切主题时弹窗不动」就测不出来。
    """
    # .tcss 逐文件去注释（跨文件合并后再去注释会被一处 `/*` 吞掉后面所有文件）；
    # .py 里的 CSS 字符串自带完整注释，直接扫原文更安全。
    chunks = [
        _COMMENT_RE.sub("", path.read_text(encoding="utf-8"))
        for path in sorted(PACKAGE_ROOT.rglob("*.tcss"))
    ]
    chunks.extend(
        path.read_text(encoding="utf-8") for path in sorted(PACKAGE_ROOT.rglob("*.py"))
    )
    return set(_VAR_USE_RE.findall("\n".join(chunks)))


def _is_theme_invariant(name: str) -> bool:
    return any(pattern.search(name) for pattern in _THEME_INVARIANT_PATTERNS)


def _hex_of(theme_name: str, variable: str) -> str:
    """取某个主题某个变量的 ``#RRGGBB`` 值（断言渲染结果用）。"""
    value = _resolved_colors(theme_name)[variable]
    return value.lstrip("#").lower()


def _static_text(widget) -> str:
    """取 ``Static`` 的纯文本（``render()`` 返回 rich ``Content``，不能直接比字符串）。"""
    rendered = widget.render()
    return getattr(rendered, "plain", str(rendered))


def _svg_fills(svg: str) -> set[str]:
    return {match.lower() for match in _SVG_FILL_RE.findall(svg)}


def _region_snapshot(app: BrocaTUIApp, screen) -> dict[str, str]:
    """真实渲染取证：屏幕背景 + 各面板背景 + 滚动条颜色 + SVG 里出现的 fill 集合。

    ``screen`` 显式传入：切主题时设置屏在栈顶，聊天屏不是 ``app.screen``，
    但它的样式同样会被重新解析，取证要看它。
    """
    sidebars = {
        selector: str(screen.query_one(selector).styles.background)
        for selector in ("#agent-sidebar", "#info-sidebar")
    }
    return {
        "screen": str(screen.styles.background),
        "scrollbar": str(app.styles.scrollbar_color),
        "scrollbar-background": str(app.styles.scrollbar_background),
        # 输入框自身背景是透明的（由容器透出），它的可判定颜色是边框 token
        "#chat-input-border": str(screen.query_one("#chat-input").styles.border_top),
        **sidebars,
        "fills": ",".join(sorted(_svg_fills(app.export_screenshot()))),
    }


# ---------------------------------------------------------------------------
# 1. 入口：ctrl+, 打开/关闭设置屏
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_ctrl_comma_opens_settings(offline_backend):
    """``ctrl+,`` 打开设置屏并展示三态；再按一次关闭（入口即出口）。"""
    app = _make_app(prefs=Preferences(theme_mode=THEME_DARK, detected_theme=THEME_DARK))
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        assert isinstance(app.screen, ChatScreen)

        await pilot.press("ctrl+comma")
        assert await _wait_until(pilot, lambda: isinstance(app.screen, SettingsScreen))
        screen = app.screen

        # 三个分区项齐备，顺序与 Web 一致，选中项 = 当前偏好
        mode_ids = [button.id for button in screen.query("#theme-mode-set RadioButton")]
        assert mode_ids == ["theme-mode-follow", "theme-mode-light", "theme-mode-dark"]
        assert screen.query_one("#theme-mode-set").pressed_index == 2

        # 能力/状态提示必须显示（不是空壳设置屏）
        assert "当前生效" in _static_text(screen.query_one("#theme-mode-hint"))
        assert "实时跟随" in _static_text(screen.query_one("#theme-follow-hint"))

        # 再按一次关闭，且不会叠出第二份设置屏
        await pilot.press("ctrl+comma")
        assert await _wait_until(pilot, lambda: not isinstance(app.screen, SettingsScreen))
        assert not any(isinstance(item, SettingsScreen) for item in app.screen_stack)


@pytest.mark.asyncio
async def test_settings_header_keeps_one_blank_line_above(offline_backend):
    """设置屏页头文字顶部空一行（与四个管理屏的 ``.work-header`` 一致）。

    历史 bug：``#settings-title`` 只是个 1 行高的 Label，在 3 行高的 header 里默认
    贴顶渲染 —— 标题顶在第 0 行没有呼吸感；右侧「关闭」按钮（``min-height: 3``）
    却落在第 1 行，两者还错开一行。修法是让标题撑满 header 并垂直居中。
    """
    app = _make_app(prefs=Preferences(theme_mode=THEME_DARK, detected_theme=THEME_DARK))
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        await pilot.press("ctrl+comma")
        assert await _wait_until(pilot, lambda: isinstance(app.screen, SettingsScreen))
        await pilot.pause(0.05)

        strips = app.screen._compositor.render_strips()
        assert strips[0].text.strip() == "", "页头之上的第 0 行必须留白"
        top_line = strips[1].text
        assert "设置" in top_line, top_line
        assert "关闭" in top_line, "标题与「关闭」按钮应落在同一行（不低一行）"


@pytest.mark.asyncio
async def test_settings_screen_is_reachable_while_modal_open(offline_backend):
    """弹窗打开时 ``ctrl+,`` 依然可达（全局快捷键，不被模态屏吞掉）。"""
    app = _make_app(prefs=Preferences(theme_mode=THEME_DARK, detected_theme=THEME_DARK))
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        app.push_screen(PermissionDialog(message="rm -rf /tmp/x", request_type="tool"))
        assert await _wait_until(pilot, lambda: isinstance(app.screen, PermissionDialog))

        await pilot.press("ctrl+comma")
        assert await _wait_until(pilot, lambda: isinstance(app.screen, SettingsScreen))


# ---------------------------------------------------------------------------
# 2. 切主题后「全区域」同时重绘
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_theme_switch_repaints_all_regions(offline_backend):
    """变量层 + 渲染层双重取证：切主题后没有任何一区域停留在旧配色。"""
    light = _resolved_colors(theme_tokens.LIGHT_THEME_NAME)
    dark = _resolved_colors(theme_tokens.DARK_THEME_NAME)

    # -- 变量层：app.tcss 引用的每个**颜色**变量都必须随主题变化 --------------
    used = _css_used_variables()
    checked: list[str] = []
    for name in sorted(used):
        if name not in light or name not in dark or _is_theme_invariant(name):
            continue
        if name in AUTO_COLOR_VARIABLES:
            # auto 型：两套主题都必须是 auto 语法（实际渲染按背景反色）
            assert light[name].startswith("auto") and dark[name].startswith("auto"), name
            continue
        assert light[name] != dark[name], f"{name} 在 light/dark 下解析值相同（切主题不动）"
        checked.append(name)

    # 13 个历史被遮蔽的名字 + 关键语义色必须在受检集合里
    for name in FORMER_SHADOWED_NAMES:
        assert name in light and name in dark, f"{name} 未注册进主题"
        assert light[name] != dark[name], f"{name} 切主题不动（历史 bug 复发）"
    # AC 点名的区域 ↔ 变量对照：屏幕背景 / 面板背景 / 边框 / 状态色 / 滚动条
    for name in ("background", "surface", "border", "accent", "scrollbar",
                 "error", "success", "warning"):
        assert name in checked, f"{name} 没被 app.tcss 引用，切主题时对应区域不会变"
    # 正文与次要文本走 auto 反色：必须被引用（否则文字不随主题走对比度）
    assert {"text", "text-muted"} <= used

    # -- 渲染层：真实界面在设置屏里切一次，全部区域同时变 --------------------
    app = _make_app(prefs=Preferences(theme_mode=THEME_LIGHT, detected_theme=THEME_LIGHT))
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        assert app.theme == theme_tokens.LIGHT_THEME_NAME
        chat = app.screen
        before = _region_snapshot(app, chat)

        await pilot.press("ctrl+comma")
        assert await _wait_until(pilot, lambda: isinstance(app.screen, SettingsScreen))
        assert await pilot.click("#theme-mode-dark")
        assert await _wait_until(pilot, lambda: app.theme == theme_tokens.DARK_THEME_NAME)
        await _settle(pilot)

        after = _region_snapshot(app, chat)

        for region in ("screen", "scrollbar", "scrollbar-background", "#agent-sidebar",
                       "#info-sidebar", "#chat-input-border"):
            assert before[region] != after[region], f"{region} 没有随主题重绘"

        # 渲染证据：两套主题各自的背景色真的画出来了
        assert _hex_of(theme_tokens.LIGHT_THEME_NAME, "background") in before["fills"].split(",")
        assert _hex_of(theme_tokens.DARK_THEME_NAME, "background") in after["fills"].split(",")
        assert before["fills"] != after["fills"]


@pytest.mark.asyncio
async def test_open_modal_recolors_on_theme_switch(offline_backend):
    """先开弹窗再切主题：弹窗里没有任何一块还是旧配色（消灭「残留深色块」）。"""
    app = _make_app(prefs=Preferences(theme_mode=THEME_DARK, detected_theme=THEME_DARK))
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        app.push_screen(PermissionDialog(message="需要写文件权限", request_type="tool"))
        assert await _wait_until(pilot, lambda: isinstance(app.screen, PermissionDialog))
        await _settle(pilot)

        modal = app.screen
        boxes = [
            modal.query_one(".dialog"),
            modal.query_one(".permission-message"),
            modal.query_one(".permission-btn"),
        ]
        before = [(str(box.styles.background), str(box.styles.border_top),
                   str(box.styles.color)) for box in boxes]
        before.append(str(modal.styles.background))

        app.theme_runtime.select_mode(THEME_LIGHT)
        assert await _wait_until(pilot, lambda: app.theme == theme_tokens.LIGHT_THEME_NAME)
        await _settle(pilot)

        after = [(str(box.styles.background), str(box.styles.border_top),
                  str(box.styles.color)) for box in boxes]
        after.append(str(modal.styles.background))

        assert before != after
        for index, (old, new) in enumerate(zip(before, after, strict=True)):
            assert old != new, f"弹窗第 {index} 块没有随主题重绘：{old}"


@pytest.mark.asyncio
async def test_agent_query_dialog_recolors_too(offline_backend):
    """第二种模态弹窗同样随主题重绘（避免只修了一条路径）。"""
    app = _make_app(prefs=Preferences(theme_mode=THEME_LIGHT, detected_theme=THEME_LIGHT))
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        app.push_screen(AgentQueryDialog(question="用哪个模型？"))
        assert await _wait_until(pilot, lambda: isinstance(app.screen, AgentQueryDialog))
        await _settle(pilot)

        dialog = app.screen.query_one(".dialog")
        question = app.screen.query_one(".query-question")
        before = (str(dialog.styles.background), str(dialog.styles.border_top),
                  str(question.styles.background))

        app.theme_runtime.select_mode(THEME_DARK)
        assert await _wait_until(pilot, lambda: app.theme == theme_tokens.DARK_THEME_NAME)
        await _settle(pilot)

        after = (str(dialog.styles.background), str(dialog.styles.border_top),
                 str(question.styles.background))
        assert before != after
        assert all(old != new for old, new in zip(before, after, strict=True))


# ---------------------------------------------------------------------------
# 3. 跟随终端：两条触发路径
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_follow_mode_applies_terminal_scheme_within_2s(offline_backend):
    """终端用 ``CSI ? 997`` 声明切到浅色 → 2 秒内生效，且不产生可见按键。"""
    app = _make_app(
        prefs=Preferences(theme_mode="follow", detected_theme=THEME_DARK),
        live_follow=True,
    )
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        runtime = app.theme_runtime
        runtime.start_terminal_session()
        assert runtime.has_live_follow, "字节流剥离层没装上，实时跟随即失效"

        parser = XTermParser()
        started = time.monotonic()
        try:
            events = list(parser.feed("\x1b[?997;2n"))
            assert events == [], f"终端报告变成了可见事件：{events}"
            applied = await _wait_until(
                pilot, lambda: app.theme == theme_tokens.LIGHT_THEME_NAME, timeout=2.0
            )
            elapsed = time.monotonic() - started
        finally:
            uninstall_feed_wrapper()

        assert applied, f"2 秒内没有跟随到浅色（当前 {app.theme}）"
        assert elapsed < 2.0
        assert runtime.preferences.detected_theme == LIGHT


@pytest.mark.asyncio
async def test_follow_mode_can_return_to_dark(offline_backend):
    """反向也要生效：浅色 → 深色（单向实现会漏掉这条）。"""
    app = _make_app(
        prefs=Preferences(theme_mode="follow", detected_theme=THEME_LIGHT),
        live_follow=True,
    )
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        assert app.theme == theme_tokens.LIGHT_THEME_NAME
        app.theme_runtime.start_terminal_session()
        parser = XTermParser()
        try:
            list(parser.feed("\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\"))
            assert await _wait_until(
                pilot, lambda: app.theme == theme_tokens.DARK_THEME_NAME, timeout=2.0
            )
        finally:
            uninstall_feed_wrapper()


@pytest.mark.asyncio
async def test_manual_mode_ignores_terminal_reports(offline_backend):
    """手动选的主题不被终端自动事件改掉（G7 / F7：detach）。"""
    app = _make_app(
        prefs=Preferences(theme_mode=THEME_DARK, detected_theme=THEME_DARK),
        live_follow=True,
    )
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        app.theme_runtime.start_terminal_session()
        parser = XTermParser()
        try:
            list(parser.feed("\x1b[?997;2n"))
            await _settle(pilot)
        finally:
            uninstall_feed_wrapper()

        assert app.theme == theme_tokens.DARK_THEME_NAME
        assert app.theme_runtime.preferences.theme_mode == THEME_DARK


@pytest.mark.asyncio
async def test_focus_reprobe_path_covers_terminals_without_2031(offline_backend):
    """不支持 ``CSI ? 2031`` 的终端：切走改配色再切回，靠 AppFocus 重探。"""
    probes: list[ProbeReply] = []

    def _probe() -> ProbeReply:
        reply = _scheme_reply(LIGHT) if len(probes) >= 1 else _scheme_reply(DARK)
        probes.append(reply)
        return reply

    app = _make_app(
        prefs=Preferences(theme_mode="follow", detected_theme=THEME_DARK),
        probe=_probe,
    )
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        runtime = app.theme_runtime
        runtime.start_terminal_session()
        assert app.theme == theme_tokens.DARK_THEME_NAME
        assert len(probes) == 1

        # 用户切到别的窗口改配色，再切回来 → AppFocus
        app.post_message(AppFocus())
        assert await _wait_until(pilot, lambda: app.theme == theme_tokens.LIGHT_THEME_NAME)
        assert len(probes) == 2

        # 手动模式下重探不再生效（detach 到焦点路径上同样成立）
        runtime.select_mode(THEME_LIGHT)
        app.post_message(AppFocus())
        await _settle(pilot, 0.6)
        assert app.theme == theme_tokens.LIGHT_THEME_NAME
        assert len(probes) == 2, "手动模式不该再打终端查询"


@pytest.mark.asyncio
async def test_startup_probe_applies_detected_theme(offline_backend):
    """启动探测拿到的明暗会落盘并立刻渲染（follow 模式）。"""
    writes: list[Preferences] = []

    def _factory(app: BrocaTUIApp) -> ThemeRuntime:
        return ThemeRuntime(
            app,
            prefs=Preferences(theme_mode="follow", detected_theme=THEME_DARK),
            env={},
            probe=lambda: _scheme_reply(LIGHT),
            write_prefs=lambda prefs: (writes.append(prefs), True)[1],
            live_follow=False,
        )

    app = BrocaTUIApp(theme_runtime_factory=_factory)
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        state = app.theme_runtime.start_terminal_session()
        assert await _wait_until(pilot, lambda: app.theme == theme_tokens.LIGHT_THEME_NAME)
        assert state.detected_theme == LIGHT
        assert writes and writes[-1].detected_theme == LIGHT
        assert state.degraded is False


# ---------------------------------------------------------------------------
# 4. 探测失败 / 终端不回应：不卡、不抛、回落
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_unresponsive_terminal_starts_without_delay(offline_backend):
    """终端永不回应：探测在硬超时内返回，启动不卡、不抛，回落上次主题。"""
    app = _make_app(
        prefs=Preferences(theme_mode="follow", detected_theme=THEME_DARK),
        probe=_no_reply,
        timeout_ms=100.0,
    )
    async with app.run_test(size=(120, 40)) as pilot:
        await _settle(pilot)
        started = time.monotonic()
        state = app.theme_runtime.start_terminal_session()
        elapsed = time.monotonic() - started

        assert elapsed <= 0.5, f"不回应终端的启动探测耗时 {elapsed:.2f}s，超出上限"
        assert state.degraded is True
        assert state.probe_source == "fallback"
        assert app.theme == theme_tokens.DARK_THEME_NAME


def test_probe_never_raises_when_terminal_missing(monkeypatch):
    """探测实现整体不可用时也只是降级（非 TTY / 无 termios / 平台无该能力）。"""
    def _boom() -> ProbeReply:
        raise RuntimeError("terminal exploded")

    runtime = ThemeRuntime(
        None,
        prefs=Preferences(theme_mode="follow", detected_theme=THEME_DARK),
        env={},
        probe=_boom,
        write_prefs=lambda _prefs: True,
        live_follow=False,
    )
    state = runtime.start_terminal_session()
    assert state.degraded is True
    assert state.effective_theme == THEME_DARK
    assert "probe_raised" in state.probe_reason


def test_probe_can_be_disabled_by_env(monkeypatch):
    """``BROCA_TUI_NO_PROBE=1``：完全不碰终端（自动化/不可探测环境的安全阀）。"""
    called: list[int] = []

    def _probe() -> ProbeReply:
        called.append(1)
        return _no_reply()

    runtime = ThemeRuntime(
        None,
        prefs=Preferences(theme_mode="follow", detected_theme=THEME_LIGHT),
        env={"BROCA_TUI_NO_PROBE": "1"},
        probe=_probe,
        write_prefs=lambda _prefs: True,
        live_follow=False,
    )
    state = runtime.start_terminal_session()
    assert called == []
    assert state.probe_source == "skipped"
    assert state.effective_theme == THEME_LIGHT


def test_live_follow_unavailable_is_reported(monkeypatch):
    """包装失败时状态里说清楚「当前终端不支持实时跟随」，而不是静默失灵。"""
    monkeypatch.setattr(runtime_module, "install_feed_wrapper", lambda *a, **k: False)
    monkeypatch.setattr(runtime_module, "last_install_error", lambda: "XTermParser not found")

    runtime = ThemeRuntime(
        None,
        prefs=Preferences(theme_mode="follow", detected_theme=THEME_DARK),
        env={"BROCA_TUI_NO_PROBE": "1"},
        write_prefs=lambda _prefs: True,
    )
    state = runtime.start_terminal_session()
    assert state.live_follow is False
    assert state.live_follow_status == "failed"
    hint = SettingsScreen.follow_hint(state)
    assert "不支持" in hint and "手动切换" in hint


# ---------------------------------------------------------------------------
# 5. 三态写盘
# ---------------------------------------------------------------------------


def test_select_mode_persists_and_switches_theme():
    """设置屏的选择会写盘并立刻应用；回 follow 时用探测缓存渲染。"""
    writes: list[Preferences] = []
    runtime = ThemeRuntime(
        None,
        prefs=Preferences(theme_mode="follow", detected_theme=THEME_DARK),
        write_prefs=lambda prefs: (writes.append(prefs), True)[1],
        live_follow=False,
    )
    runtime.select_mode(THEME_LIGHT)
    assert writes[-1].theme_mode == THEME_LIGHT
    assert writes[-1].effective_theme == THEME_LIGHT

    runtime.select_mode("follow")
    assert writes[-1].theme_mode == "follow"
    # 手动选浅色时 recorded detected_theme 同步为 light，切回 follow 不闪回深色
    assert writes[-1].effective_theme == THEME_LIGHT


def test_manual_mode_report_is_ignored_without_app():
    """无 App 的纯运行时也要遵守三态（手动模式不吃自动事件）。"""
    runtime = ThemeRuntime(
        None,
        prefs=Preferences(theme_mode=THEME_DARK, detected_theme=THEME_DARK),
        write_prefs=lambda _prefs: True,
        live_follow=False,
    )
    report = ThemeReport(kind="color-scheme", raw=b"", scheme=LIGHT, payload="2")
    runtime.on_reports([report])
    assert runtime.preferences.detected_theme == THEME_DARK

    runtime.select_mode("follow")
    runtime.on_reports([report])
    assert runtime.preferences.detected_theme == LIGHT



# ---------------------------------------------------------------------------
# 6. 时序：探测/包装必须发生在 Textual 接管 stdin 之前，且失败不挡启动
# ---------------------------------------------------------------------------


def test_run_starts_terminal_session_before_textual(monkeypatch):
    """``App.run()`` 里先接主题运行时、再进 Textual。

    这是硬时序：``linux_driver.run_input_thread`` 提前绑定 ``parser.feed``，
    放进 ``super().run()`` 之后包装就失效了（G7 / F11）。
    """
    order: list[str] = []
    monkeypatch.setattr(
        runtime_module.ThemeRuntime,
        "start_terminal_session",
        lambda self: order.append("theme"),
    )
    monkeypatch.setattr(runtime_module.ThemeRuntime, "state", lambda self: None)
    from textual.app import App as TextualApp

    monkeypatch.setattr(TextualApp, "run", lambda self, *a, **k: order.append("textual"))

    BrocaTUIApp().run()
    assert order == ["theme", "textual"]


def test_run_survives_theme_runtime_failure(monkeypatch):
    """主题接线抛异常也必须照常进入 Textual（主题只是外观）。"""
    order: list[str] = []

    def _boom(self):
        raise RuntimeError("theme runtime exploded")

    monkeypatch.setattr(runtime_module.ThemeRuntime, "start_terminal_session", _boom)
    from textual.app import App as TextualApp

    monkeypatch.setattr(TextualApp, "run", lambda self, *a, **k: order.append("textual"))

    BrocaTUIApp().run()
    assert order == ["textual"]
