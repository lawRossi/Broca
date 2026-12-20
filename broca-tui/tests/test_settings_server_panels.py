"""设置屏 4 个服务端分区（G8 / F1 / F2 / F3 / F4）。

覆盖计划 Task 3.4 的 5 条 AC：

1. 6 个分区的名称与顺序与 Web 一一对应（AC1）
2. 每个分区「看到当前值 → 改一项 → 保存 → 退出重开仍是新值」，重置不写盘（AC2）
3. 保存以服务端最新值为基底合并（TUI 未展示 / 后在 Web 新增的字段不丢）（AC3）
4. 非法 JSON 拦在本地 + 工具权限保存后回读一致（AC4）
5. 后端不可达时逐分区显式报错、**不渲染伪默认值表单**（AC5）

外加字段映射守卫：TUI 展示的每个 wire key 必须来自
``packages/features/src/components/settings/generatedFieldMap.ts``；漏掉的 key 必须
写进 ``*_OMITTED`` 并给出理由（漏字段无人发现的唯一拦法）。
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from textual.widgets import Button, Input, Select, Static

from broca_tui.app import BrocaTUIApp
from broca_tui.core.preferences import Preferences
from broca_tui.core.settings_fields import (
    CLIENT_OMITTED,
    GENERAL_EXTRA,
    GENERAL_FIELDS,
    GENERAL_OMITTED,
    LLM_EXTRA,
    LLM_MODALITIES,
    LLM_OMITTED,
    MCP_EXTRA,
    MCP_OMITTED,
    MCP_SHOWN,
    TOOL_PERMISSION_OMITTED,
    TOOL_PERMISSION_SHOWN,
)
from broca_tui.screens.settings import SettingsScreen
from broca_tui.theme.runtime import ThemeRuntime
from broca_tui.widgets.dialogs.settings_panels import ConfigFormPanel

REPO_ROOT = Path(__file__).resolve().parents[2]
GENERATED_FIELD_MAP = (
    REPO_ROOT / "packages" / "features" / "src" / "components" / "settings" / "generatedFieldMap.ts"
)

#: Web 设置页的分区顺序（来源：``packages/features/src/components/settings/panels.ts``
#: 的 ``SettingsPanel`` 顺序 + ``SettingsPanels.vue`` 的 6 个 tab）。
WEB_PANEL_ORDER: tuple[tuple[str, str], ...] = (
    ("general", "基础配置"),
    ("llm", "LLM 配置"),
    ("toolPermission", "工具权限"),
    ("mcp", "MCP 配置"),
    ("client", "客户端"),
    ("extensions", "扩展"),
)

#: 每个分区一个「改一项」的操作：字段 id、新值、以及 PUT payload 里应出现的新值。
#: 字段 id 的规则见 ``ConfigFormPanel.wid``（点号/冒号都会被 slug 成连字符）。
PANEL_EDITS = {
    "general": ("execution-max-parallel-tools", "8", ("execution", "max_parallel_tools"), 8),
    "llm": (
        "deepseek-deepseek-v4-model",
        "openai/deepseek-v4-flash",
        ("deepseek", "models", "deepseek-v4", "model"),
        "openai/deepseek-v4-flash",
    ),
    "toolPermission": ("tool-read-file", "forbidden", ("tools", "read_file"), "forbidden"),
    "mcp": (
        "filesystem-command",
        "uvx",
        ("filesystem", "command"),
        "uvx",
    ),
}

#: 「重置」用例里的临时改动值（下拉要用合法取值，否则 Textual 直接拒绝赋值）。
PANEL_TEMP_VALUES = {
    "general": "999",
    "llm": "temp-model-name",
    "toolPermission": "ask",
    "mcp": "temp-command",
}

_PANEL_PATHS = {
    "general": "/config/general",
    "llm": "/config/llm",
    "toolPermission": "/config/tool-permission",
    "mcp": "/config/mcp",
}


# ---------------------------------------------------------------------------
# 辅助
# ---------------------------------------------------------------------------


def _make_app() -> BrocaTUIApp:
    """注入假主题运行时的 App（不探测真实终端、不写真实偏好）。"""

    def _factory(app: BrocaTUIApp) -> ThemeRuntime:
        return ThemeRuntime(
            app,
            prefs=Preferences(theme_mode="dark", detected_theme="dark"),
            env={"BROCA_TUI_NO_PROBE": "1"},
            write_prefs=lambda _prefs: True,
            live_follow=False,
        )

    return BrocaTUIApp(theme_runtime_factory=_factory)


async def _wait_until(pilot, predicate, timeout: float = 8.0) -> bool:
    """轮询等待条件成立。

    超时给到 8s（而不是 3s）：全量跑时 UI 用例排队、机器满载，一次分区重绘的 worker
    可能要等好几秒，3s 会制造「单跑绿、全量偶发红」的假失败。
    """
    import time

    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        await pilot.pause(0.02)
    return predicate()


def _select_ready(select) -> bool:
    """下拉内部 ``#label`` 是否已挂出来（Textual 的 Select 先挂自己、后挂子节点）。"""
    try:
        select.query_one("#label")
    except Exception:
        return False
    return True


def _text(widget) -> str:
    rendered = widget.render()
    return getattr(rendered, "plain", str(rendered))


async def _open_settings(pilot, app: BrocaTUIApp) -> SettingsScreen:
    await pilot.pause(0.05)
    await pilot.press("ctrl+comma")
    assert await _wait_until(pilot, lambda: isinstance(app.screen, SettingsScreen))
    screen = app.screen
    assert isinstance(screen, SettingsScreen)
    return screen


async def _open_panel(pilot, app: BrocaTUIApp, panel_id: str) -> ConfigFormPanel:
    """打开设置屏并切到某个服务端分区，等表单加载完成。"""
    screen = app.screen if isinstance(app.screen, SettingsScreen) else await _open_settings(
        pilot, app
    )
    screen.select_panel(panel_id)
    assert await _wait_until(
        pilot, lambda: bool(screen.query(f"#settings-panel-{panel_id}"))
    )
    panel = screen.query_one(f"#settings-panel-{panel_id}", ConfigFormPanel)
    # 加载完成 = 要么有表单行，要么已经给出「无法加载」错误（AC5 的场景）
    assert await _wait_until(
        pilot,
        lambda: bool(panel.field_rows()) or "无法加载" in panel.error_text(),
    ), f"{panel_id} 分区既没渲染表单也没报错"
    # 渲染完毕（挂载中的 Select 会有一帧 `value is NULL`，此时读值会读到哨兵）
    assert await _wait_until(pilot, lambda: panel.ready), f"{panel_id} 分区没有渲染完"
    await pilot.pause(0.05)
    assert await _wait_until(pilot, lambda: panel.ready), f"{panel_id} 分区渲染被打断"
    # 下拉自洽后才能赋值：给刚 mount 的 Select 赋 value 会撞 `NoMatches('#label')`
    assert await _wait_until(
        pilot, lambda: all(_select_ready(select) for select in panel.query(Select))
    ), f"{panel_id} 分区里还有下拉没挂载完成"
    if panel_id == "llm":
        await _expand_llm_providers(pilot, panel)
    return panel


def _collapsed_toggles(panel) -> list:
    """当前仍显示「展开」的提供商开关（= 还没点开的卡片数）。"""
    return [
        button
        for button in panel.query(Button)
        if str(button.id or "").startswith(f"cfg-{panel.id_prefix}-toggle-")
        and _text(button).strip() == "展开"
    ]


async def _expand_llm_providers(pilot, panel) -> None:
    """点开所有收起的提供商卡片。

    提供商卡片默认**全部收起**（与 Web ``LLMConfigPanel.resetView`` 一致），要操作卡片
    内部字段（``<provider>-base-url`` / ``<provider>-<alias>-model`` …）得先点「展开」。

    每次点「展开」后都等**收起卡数量真的减少**再继续（而不是只等 ``panel.ready``）：
    ``Button.press()`` 只是投递消息、重绘 worker 也异步，点完这一瞬 ``panel.ready`` 还是
    True，只等它会在满载时提前放行、与在途重绘赛跑（历史 flaky：展开后立刻改默认模型，
    偶发「改了没生效」）。收起数减少 = 这次重绘确实落地了。
    """
    for _ in range(20):  # 防御：按一次必须少一张收起卡，否则立刻失败而不是死循环
        collapsed = _collapsed_toggles(panel)
        if not collapsed:
            break
        before = len(collapsed)
        collapsed[0].press()
        assert await _wait_until(
            pilot, lambda: len(_collapsed_toggles(panel)) < before
        ), "展开提供商后表单没重绘完"
    else:
        raise AssertionError("提供商卡片一直点不开")
    # 循环结束可能还有一次重绘在途（ready 已被 _schedule_rerender 同步置 False），等它落地
    assert await _wait_until(pilot, lambda: panel.ready), "展开提供商后表单没重绘完"
    await pilot.pause(0.05)


def _set_field(panel: ConfigFormPanel, panel_id: str, field_id: str, value: str) -> None:
    """按分区类型写字段（工具权限是下拉，其余是输入框）。"""
    if panel_id == "toolPermission":
        panel.set_select(field_id, value)
    else:
        panel.set_input(field_id, value)


def _dig(config, parts):
    node = config
    for part in parts:
        node = node[part]
    return node


async def _save(pilot, panel: ConfigFormPanel) -> None:
    panel.query_one(f"#cfg-{panel.id_prefix}-save", Button).press()
    assert await _wait_until(
        pilot,
        lambda: "已保存" in panel.status_text() or bool(panel.error_text()),
    ), f"保存既没成功也没报错：status={panel.status_text()!r} error={panel.error_text()!r}"


# ---------------------------------------------------------------------------
# AC1：6 个分区、名称与顺序 = Web
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_six_panels_order_matches_web(offline_backend):
    """AC1：导航项文案与顺序逐字等于 Web；每个分区都能点开且内容标题随之切换。"""
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        screen = await _open_settings(pilot, app)

        nav = [button for button in screen.query(".settings-nav-item")]
        assert [(str(button.id).removeprefix("settings-nav-"), _text(button)) for button in nav] == [
            (panel_id, label) for panel_id, label in WEB_PANEL_ORDER
        ], f"分区顺序与 Web 不一致：{[(b.id, _text(b)) for b in nav]}"

        for panel_id, label in WEB_PANEL_ORDER:
            screen.select_panel(panel_id)
            assert await _wait_until(
                pilot, lambda pid=panel_id: screen.current_panel_id == pid
            )
            assert await _wait_until(
                pilot, lambda pid=panel_id: bool(screen.query(f"#settings-panel-{pid}"))
            ), f"{panel_id} 分区点不开"
            titles = [
                _text(widget)
                for widget in screen.query(f"#settings-panel-{panel_id} .settings-section-title")
            ]
            assert label in titles, f"{panel_id} 分区内容标题不是「{label}」：{titles}"


@pytest.mark.asyncio
async def test_focused_settings_input_keeps_its_text_row(offline_backend):
    """聚焦服务端分区的输入框后，文字不能消失（回归：``Input:focus`` 的 tall 边框挤掉内容行）。

    历史 bug：``.settings-input`` 把 ``height`` 锁成 1、``border: none``，但 Textual 的
    ``Input:focus { border: tall $border; }``（(0,1,1)）压过了 ``.settings-input``（(0,1,0)）。
    聚焦后凭空长出的 2 行 tall 边框把仅有的 1 行内容区挤没 —— 输入框变成上下两条边框、
    值一个字符都看不见。修法是在 ``.settings-input:focus``（(0,2,0)）里显式钉回
    ``border: none``。这里用「聚焦前后 region 高度不变 + 渲染行里仍有值」来取证。
    """
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        panel = await _open_panel(pilot, app, "general")
        inp = panel.query_one("Input.settings-input", Input)
        value = inp.value
        assert value, "用例需要非空输入框，才能验证聚焦后文字仍在"

        before = inp.region
        strips_before = app.screen._compositor.render_strips()
        row_before = strips_before[before.y].text

        inp.focus()
        assert await _wait_until(pilot, lambda: inp.has_focus)
        await pilot.pause(0.1)

        after = inp.region
        assert after.height == before.height == 1, (
            f"聚焦后输入框高度被撑开了：{before.height} → {after.height}"
        )
        assert inp.styles.border.top[0] in ("", "none"), (
            f"聚焦后不应有边框：{inp.styles.border}"
        )

        strips_after = app.screen._compositor.render_strips()
        row_after = strips_after[after.y].text
        assert value in row_after, f"聚焦后输入框里的值消失了：{row_after!r}"
        assert value in row_before  # 聚焦前本来就在（对照）


@pytest.mark.asyncio
async def test_llm_provider_cards_start_collapsed(offline_backend):
    """LLM 分区的提供商卡片默认**全部收起**（对齐 Web ``resetView``，不自动展开第一个）。"""
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        screen = await _open_settings(pilot, app)
        screen.select_panel("llm")
        assert await _wait_until(pilot, lambda: bool(screen.query("#settings-panel-llm")))
        panel = screen.query_one("#settings-panel-llm", ConfigFormPanel)
        assert await _wait_until(pilot, lambda: panel.ready and panel.field_rows())

        provider_ids = panel.provider_ids
        assert provider_ids, "夹具里应当有提供商"
        for provider_id in provider_ids:
            assert not panel.is_provider_open(provider_id), f"{provider_id} 被默认展开了"
            assert not panel.has_control(f"{provider_id}-base-url"), "收起态不该渲染卡片内部字段"

        # 点「展开」才出现卡片内部字段
        await _expand_llm_providers(pilot, panel)
        for provider_id in provider_ids:
            assert panel.is_provider_open(provider_id)
            assert panel.has_control(f"{provider_id}-base-url")


# ---------------------------------------------------------------------------
# AC2：逐分区「改一项 → 保存 → 重开仍是新值」+ 重置不写盘
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("panel_id", ["general", "llm", "toolPermission", "mcp"])
async def test_server_panels_roundtrip_and_reset(panel_id, offline_backend):
    """AC2：4 个分区各自保存后重开仍是新值；重置回到服务端当前值且**不发 PUT**。"""
    field_id, new_value, path, expected = PANEL_EDITS[panel_id]


    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        panel = await _open_panel(pilot, app, panel_id)
        before = panel.input_value(field_id)
        assert before != new_value, f"{panel_id} 的初始值与新值相同，测不出保存"

        _set_field(panel, panel_id, field_id, new_value)
        await _save(pilot, panel)
        assert "已保存" in panel.status_text(), panel.error_text()

        saved = offline_backend.server_configs[panel_id]
        assert _dig(saved, path) == expected, f"{panel_id} 保存后服务端值不对：{saved}"

        # 退出设置屏再重开：读到的是服务端的新值
        await pilot.press("escape")
        assert await _wait_until(pilot, lambda: not isinstance(app.screen, SettingsScreen))
        panel = await _open_panel(pilot, app, panel_id)
        assert panel.input_value(field_id) != before, f"{panel_id} 重开后没有显示新值"

        # 重置 = 重新拉服务端当前值（不写盘）
        puts_before = len([call for call in offline_backend.calls if call[0] == "PUT"])
        offline_backend.server_configs[panel_id] = json.loads(
            json.dumps({**offline_backend.server_configs[panel_id]})
        )
        temp = PANEL_TEMP_VALUES[panel_id]
        _set_field(panel, panel_id, field_id, temp)
        panel.query_one(f"#cfg-{panel.id_prefix}-reset", Button).press()
        assert await _wait_until(pilot, lambda: "重置" in panel.status_text())
        puts_after = len([call for call in offline_backend.calls if call[0] == "PUT"])
        assert puts_after == puts_before, "重置按钮发出了 PUT（应只重读）"
        if panel_id == "llm":
            # 重置 = 重新加载配置 → 提供商卡片回到全收起态（同 Web），再点开才能读字段
            await _expand_llm_providers(pilot, panel)
        assert panel.input_value(field_id) != temp, "重置没有把服务端值填回表单"


# ---------------------------------------------------------------------------
# AC3：保存 = 以服务端最新值合并表单差异
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("panel_id", ["general", "llm", "toolPermission", "mcp"])
async def test_save_merges_over_latest_server_config(panel_id, offline_backend):
    """AC3：面板加载后服务端又多了 TUI 未展示的键 → TUI 保存不能把它抹掉。"""
    field_id, new_value, _, _ = PANEL_EDITS[panel_id]

    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        panel = await _open_panel(pilot, app, panel_id)

        # 「Web 侧新增了一个 TUI 不认识/未展示的字段」——发生在面板加载之后
        server = offline_backend.server_configs[panel_id]
        if panel_id == "general":
            server["execution"]["dead_loop_window"] = 7  # TUI 不展示
            server["search"]["log_level"] = "DEBUG"  # TUI 不展示
        elif panel_id == "llm":
            server["cn-new-provider"] = {  # TUI 不展示（模态行里没有它）
                "base_url": "https://example.invalid/v1",
                "api_key": "sk-new",
                "models": {},
            }
        elif panel_id == "toolPermission":
            server["_description"] = "被 Web 改过的说明"
            server["tools"]["web_search"] = "ask"  # 面板加载后才出现的工具
        else:
            server["new-server"] = {"url": "https://mcp.example.com/new"}  # 面板加载后才加

        _set_field(panel, panel_id, field_id, new_value)
        await _save(pilot, panel)
        assert "已保存" in panel.status_text(), panel.error_text()

        saved = offline_backend.server_configs[panel_id]
        if panel_id == "general":
            assert saved["execution"]["dead_loop_window"] == 7, saved["execution"]
            assert saved["search"]["log_level"] == "DEBUG", saved["search"]
        elif panel_id == "llm":
            assert "cn-new-provider" in saved, f"新提供商被整份覆盖掉了：{list(saved)}"
        elif panel_id == "toolPermission":
            assert saved["tools"]["web_search"] == "ask", saved["tools"]
            assert saved["_description"] == "被 Web 改过的说明"
            assert saved["_permission_values"], "只读元数据被抹掉了"
        else:
            assert "new-server" in saved, f"服务端新增的 MCP 服务器被抹掉了：{list(saved)}"


# ---------------------------------------------------------------------------
# AC4：非法 JSON 拦在本地 + 工具权限保存后回读一致
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_mcp_invalid_json_blocked_with_hint(offline_backend):
    """AC4①：MCP 提交非法 JSON → 不发 PUT，且在该字段处提示解析错误。"""
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        panel = await _open_panel(pilot, app, "mcp")
        panel.set_text("filesystem-env", "{bad")
        panel.query_one("#cfg-mcp-save", Button).press()
        assert await _wait_until(pilot, lambda: "JSON" in panel.error_text()), panel.error_text()
        assert not any("PUT" == method and path == "/config/mcp" for method, path, _, _ in
                       offline_backend.calls), "非法 JSON 被提交到后端"
        assert isinstance(app.screen, SettingsScreen)


@pytest.mark.asyncio
async def test_tool_permission_saved_and_persisted(offline_backend):
    """AC4②：改一个工具的权限 → 保存 → 重开保持；payload 里其余工具未丢。"""
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        panel = await _open_panel(pilot, app, "toolPermission")
        panel.set_select("tool-bash", "forbidden")
        await _save(pilot, panel)

        payload = offline_backend.last_payload("/config/tool-permission", "PUT")
        assert payload["config"]["tools"]["bash"] == "forbidden"
        assert payload["config"]["tools"]["read_file"] == "allow"
        assert payload["config"]["tools"]["write_file"] == "allow"

        await pilot.press("escape")
        assert await _wait_until(pilot, lambda: not isinstance(app.screen, SettingsScreen))
        panel = await _open_panel(pilot, app, "toolPermission")
        assert panel.permission_of("bash") == "forbidden"


# ---------------------------------------------------------------------------
# AC5：后端不可达 → 逐分区显式错误，不给伪默认值
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("panel_id", ["general", "llm", "toolPermission", "mcp"])
async def test_unreachable_backend_shows_error_per_panel(panel_id, offline_backend):
    """AC5：读不到配置时显示「无法加载<分区>」，且**不渲染表单控件**（无伪默认值）。"""
    offline_backend.fail_paths.add(_PANEL_PATHS[panel_id])

    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        panel = await _open_panel(pilot, app, panel_id)
        error = panel.error_text()
        assert "无法加载" in error, error
        assert panel.panel_id == panel_id
        assert panel.field_rows() == [], f"{panel_id} 在错误态下仍渲染了表单：{panel.field_rows()}"
        assert not panel.query(Input), "错误态下不该有任何输入框（用户会把伪默认值当真值保存）"
        status = _text(panel.query_one(f"#cfg-{panel.id_prefix}-status", Static))
        assert status == "" or "无法加载" in status


# ---------------------------------------------------------------------------
# 字段映射守卫
# ---------------------------------------------------------------------------


def _generated_wires() -> dict[str, set[str]]:
    """解析 ``generatedFieldMap.ts`` → ``{panel: {wire, ...}}``。"""
    text = GENERATED_FIELD_MAP.read_text(encoding="utf-8")
    pattern = re.compile(r"\{ panel: '([^']+)', wire: '([^']+)'")
    wires: dict[str, set[str]] = {}
    for panel, wire in pattern.findall(text):
        wires.setdefault(panel, set()).add(wire)
    return wires


def test_field_map_keys_come_from_generated_field_map():
    """TUI 展示的每个 wire key 必须来自生成文件；漏掉的 key 必须显式登记理由。"""
    generated = _generated_wires()
    assert generated, "没能从 generatedFieldMap.ts 解析出字段表"

    shown = {
        "general": {spec.wire for spec in GENERAL_FIELDS},
        "llm": {modality for modality, _ in LLM_MODALITIES} | set(LLM_EXTRA),
        "toolPermission": set(TOOL_PERMISSION_SHOWN),
        "mcp": set(MCP_SHOWN) | set(MCP_EXTRA),
    }
    omitted = {
        "client": CLIENT_OMITTED,
        "general": GENERAL_OMITTED,
        "llm": LLM_OMITTED,
        "toolPermission": TOOL_PERMISSION_OMITTED,
        "mcp": MCP_OMITTED,
    }
    #: Web 面板展示、但生成表没抽到的键（没挂 data-testid）：登记理由后必须一致。
    extras = {"general": GENERAL_EXTRA, "llm": LLM_EXTRA, "mcp": MCP_EXTRA}

    for panel, wires in generated.items():
        unknown = shown.get(panel, set()) - wires - set(extras.get(panel, {}))
        assert not unknown, f"{panel} 展示了生成文件里没有的 key：{sorted(unknown)}"
        missing = wires - shown.get(panel, set()) - set(omitted.get(panel, {}))
        assert not missing, f"{panel} 漏掉且没写理由的 key：{sorted(missing)}"
        for wire, reason in omitted.get(panel, {}).items():
            assert wire in wires, f"{panel} 的白名单理由指向了不存在的 key：{wire}"
            assert reason.strip(), f"{panel}.{wire} 的省略理由为空"


def test_extra_registry_points_at_keys_the_generated_map_misses():
    """EXTRA 只能登记「生成表里没有」的键：否则它就是重复账本，早晚和生成表打架。"""
    generated = _generated_wires()
    for panel, extra in (("general", GENERAL_EXTRA), ("llm", LLM_EXTRA), ("mcp", MCP_EXTRA)):
        overlap = set(extra) & generated.get(panel, set())
        assert not overlap, f"{panel} 的 EXTRA 里混进了生成表已有的键：{sorted(overlap)}"
        for wire, reason in extra.items():
            assert reason.strip(), f"{panel}.{wire} 没有写明它来自 Web 的哪个区块"


def test_general_sections_cover_every_shown_field():
    """基础配置的区块必须把 GENERAL_FIELDS 全部收进去（字段不能「漏渲染」）。"""
    from broca_tui.core.settings_fields import GENERAL_SECTIONS

    sectioned = {spec.wire for section in GENERAL_SECTIONS for spec in section.fields}
    assert sectioned == {spec.wire for spec in GENERAL_FIELDS}
    assert len(GENERAL_SECTIONS) == 4, [section.title for section in GENERAL_SECTIONS]
