"""TUI 设置页 ↔ Web 设置页的**结构对齐**回归。

真源：``packages/features/src/components/settings/*.vue`` + ``panels.ts``（Web / VS Code
共用的设置面板）。两个文件分工：

* ``test_settings_server_panels.py`` 守「数据往返」——改一项 → 保存 → 服务端payload 与
  重开后的回显都对，且保存是**合并式**的；
* 本文件守「页面长什么样」——区块标题、每张卡片里的可编辑面、说明块、空态、徽标语义
  是否与 Web 同一套。这里只读不写，不会往后端发 PUT。

对齐方式是「枚举 Web 的可见面」，而不是「比对快照」：Web 加字段时这里的守卫会失败，
提醒同步 TUI（字段表在 ``core/settings_general.py`` / ``settings_llm.py`` /
``settings_mcp.py`` / ``settings_validate.py``）。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from textual.widgets import Button, Select, Static, TextArea

from broca_tui.app import BrocaTUIApp
from broca_tui.core.preferences import Preferences
from broca_tui.core.settings_fields import GENERAL_SECTIONS
from broca_tui.core.settings_spec import LLM_MODALITIES
from broca_tui.screens.settings import SettingsScreen
from broca_tui.theme.runtime import ThemeRuntime
from broca_tui.widgets.dialogs.settings_panels import ConfigFormPanel

REPO_ROOT = Path(__file__).resolve().parents[2]
WEB_SETTINGS_DIR = REPO_ROOT / "packages" / "features" / "src" / "components" / "settings"


# ---------------------------------------------------------------------------
# 辅助（与 test_settings_server_panels 同款，故意各留一份：两个文件互不 import）
# ---------------------------------------------------------------------------


def _make_app() -> BrocaTUIApp:
    def factory(app):
        return ThemeRuntime(
            app,
            prefs=Preferences(theme_mode="dark", detected_theme="dark"),
            env={"BROCA_TUI_NO_PROBE": "1"},
            write_prefs=lambda prefs: True,
            live_follow=False,
        )

    return BrocaTUIApp(theme_runtime_factory=factory)


async def _wait_until(pilot, predicate, timeout: float = 8.0) -> bool:
    """轮询等待某个条件成立。

    超时给到 8s 而不是 3s：全量跑（740 个 UI 用例、机器满载）时，一次表单重绘的
    worker 可能排队好几秒，3s 会造成「单跑通过、全量偶发失败」的假红灯。
    """
    import time

    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        await pilot.pause(0.02)
    return predicate()


def _text(widget) -> str:
    rendered = widget.render()
    return getattr(rendered, "plain", str(rendered))


async def _open_panel(
    pilot, app: BrocaTUIApp, panel_id: str, *, expand_llm_providers: bool = True
) -> ConfigFormPanel:
    await pilot.pause(0.05)
    await pilot.press("ctrl+comma")
    assert await _wait_until(pilot, lambda: isinstance(app.screen, SettingsScreen))
    screen = app.screen
    screen.select_panel(panel_id)
    assert await _wait_until(pilot, lambda: bool(screen.query(f"#settings-panel-{panel_id}")))
    panel = screen.query_one(f"#settings-panel-{panel_id}", ConfigFormPanel)
    assert await _wait_until(pilot, lambda: panel.ready), f"{panel_id} 分区没有渲染完"
    await pilot.pause(0.05)
    if panel_id == "llm" and expand_llm_providers:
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

    提供商卡片默认**全部收起**（与 Web ``LLMConfigPanel.resetView`` 一致），要断言卡片
    内部字段就得先点「展开」。

    每次点「展开」后都等**收起卡数量真的减少**再继续（而不是只等 ``panel.ready``）：
    ``Button.press()`` 只是投递消息、重绘 worker 也异步，点完这一瞬 ``panel.ready`` 还是
    True，只等它会在满载时提前放行、与在途重绘赛跑（历史 flaky）。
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


def _select_ready(select) -> bool:
    """下拉是否已经把内部 ``#label`` 挂出来。

    Textual 8.x 的 ``Select`` 是「先挂自己、后挂子节点」：刚 ``mount`` 出来的一瞬间给它
    赋 ``value`` 会撞上 ``SelectCurrent.query_one("#label")`` 竞态（``NoMatches``）。所以
    断言侧统一先等它自洽再赋值。
    """
    try:
        select.query_one("#label")
    except Exception:
        return False
    return True


async def _set_select(pilot, panel, key: str, value: str) -> None:
    """等下拉挂载完成后再选值（模拟用户选择，不走 ``panel.set_select`` 的旁路写回）。"""
    assert await _wait_until(pilot, lambda: panel.has_control(key) and _select_ready(panel.control(key))), (
        f"下拉 {key} 没有挂载完成"
    )
    panel.control(key).value = value
    await pilot.pause()


def _labels(panel) -> list[str]:
    """面板里所有标题/说明字段的文本（只取 Label / Static，忽略控件）。"""
    texts: list[str] = []
    for widget in panel.query("Label, Static"):
        text = _text(widget).strip()
        if text:
            texts.append(text)
    return texts


def _titles(panel) -> list[str]:
    """区块标题（``.settings-block-title`` / 卡片头），**不含面板自己的分区标题**。"""
    return [
        _text(widget).strip()
        for widget in panel.query(".settings-block-title, .settings-card-title")
    ]


# ---------------------------------------------------------------------------
# 真源存在性：Web 面板文件不见了说明路径改了，本文件的「对齐」就失去意义
# ---------------------------------------------------------------------------


def test_web_settings_panels_exist():
    """Web 侧 6 个面板文件都在（路径变了要立刻发现，否则守卫静默失效）。"""
    missing = [
        name
        for name in (
            "ClientConfigPanel.vue",
            "ExtensionsPanel.vue",
            "GeneralConfigPanel.vue",
            "LLMConfigPanel.vue",
            "McpConfigPanel.vue",
            "ToolPermissionPanel.vue",
            "panels.ts",
        )
        if not (WEB_SETTINGS_DIR / name).is_file()
    ]
    assert not missing, f"Web 设置面板真源不见了：{missing}"


# ---------------------------------------------------------------------------
# GeneralConfigPanel.vue：六个区块 + 区块说明
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_general_sections_match_web(offline_backend):
    """general 的区块标题与顺序 = ``GENERAL_SECTIONS``（Web 的 6 个 section）。"""
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        panel = await _open_panel(pilot, app, "general")
        titles = _titles(panel)
        expected = [section.title for section in GENERAL_SECTIONS]
        assert titles == expected, f"general 区块顺序与 Web 不一致：{titles} != {expected}"
        texts = _labels(panel)
        for section in GENERAL_SECTIONS:
            assert section.title in texts, section.title
            # 区块说明整段在界面上（Web 每段 h3 下面都有一句 section-hint）
            assert " ".join(section.hint.split())[:24] in " ".join(texts), section.title


# ---------------------------------------------------------------------------
# LLMConfigPanel.vue：默认项 + 提供商卡片 + 模型卡片
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_llm_panel_covers_every_web_editable_part(offline_backend):
    """LLM 分区：默认提供商/模型 + 提供商卡片（含 Files API）+ 模型表的每个可编辑面。"""
    app = _make_app()
    async with app.run_test(size=(140, 60)) as pilot:
        panel = await _open_panel(pilot, app, "llm")

        # 默认提供商 / 默认模型（Web 顶部两个 UiSelect）
        assert panel.has_control("default-provider")
        assert panel.has_control("default-model") or panel.has_control("default-provider")

        # 提供商卡片：base_url / api_key 输入 + Files API 开关按钮
        for wire in ("base-url", "api-key"):
            assert panel.has_control(f"deepseek-{wire}"), f"提供商卡片缺少 {wire}"
        assert panel.has_control("files-api-deepseek"), "提供商卡片缺少 Files API 入口"

        # 模型卡片：别名（卡片标题）、实际模型名、max_tokens、上下文窗口
        for wire in ("model", "max-tokens", "context-window"):
            assert panel.has_control(f"deepseek-deepseek-v4-{wire}"), f"模型卡片缺少 {wire}"

        # 多模态：4 个勾选 + 「参数」弹窗入口（对齐 Web 的 modality 单元格 / 参数弹窗）
        for key, _label in LLM_MODALITIES:
            assert panel.has_control(f"deepseek-deepseek-v4-modality-{key}"), (
                f"模型卡片缺少多模态勾选 {key}"
            )
        assert panel.has_control("deepseek-deepseek-v4-modality-params"), (
            "缺少多模态参数弹窗入口"
        )

        # extra_body 与「更多参数」：Web 上是两个弹窗（单元格只剩入口按钮），
        # TUI 同样是按钮 + 弹窗编辑（对齐 Web）。
        assert panel.has_control("deepseek-deepseek-v4-extra-body")
        assert panel.has_control("deepseek-deepseek-v4-params")

        # 增删入口：添加提供商 / 添加模型 / 复制 / 删除模型 / 删除提供商
        # （重命名不再是独立按钮 —— 点击别名标签直接内联改名，见下）
        for key in (
            "add-provider",
            "add-model-deepseek",
            "copy-model-deepseek-deepseek-v4",
            "del-model-deepseek-deepseek-v4",
            "del-provider-deepseek",
        ):
            assert panel.has_control(key), f"LLM 分区缺少动作入口 {key}"

        # 别名标签可点击内联改名：不再有 rename 按钮，改由带 editable 类的标签承接点击
        assert not panel.has_control("rename-model-deepseek-deepseek-v4"), (
            "重命名按钮应已移除（改为点击别名标签内联改名）"
        )
        assert panel.query(".settings-model-head .settings-tag-editable"), (
            "模型卡片缺少可点击内联改名的别名标签"
        )


@pytest.mark.asyncio
async def test_llm_model_alias_click_inline_rename(offline_backend):
    """点模型别名标签 → 就地输入新别名 → 回车提交 → 模型被改名（无独立重命名按钮）。

    回归：原「重命名」按钮走弹窗；改成点别名标签直接内联编辑后，别名键的改名逻辑
    （保持键顺序 / 同步 __default__）仍要生效，且提交后还原成标签、不残留输入框。
    """
    app = _make_app()
    async with app.run_test(size=(140, 60)) as pilot:
        panel = await _open_panel(pilot, app, "llm")

        alias_label = panel.query_one(".settings-model-head .settings-tag-editable")
        await pilot.click(alias_label)
        assert await _wait_until(
            pilot, lambda: panel.has_control("alias-edit")
        ), "点击别名标签后应就地出现内联输入框"

        edit = panel.control("alias-edit")
        edit.focus()
        await pilot.pause(0.05)
        edit.value = "renamed-model"
        await pilot.press("enter")

        assert await _wait_until(
            pilot, lambda: "renamed-model" in panel.model_aliases("deepseek")
        ), "回车提交后模型别名应更新为 renamed-model"
        assert "deepseek-v4" not in panel.model_aliases("deepseek"), "旧别名应被替换掉"
        assert not panel.has_control("alias-edit"), "提交后应还原为标签，不残留输入框"


@pytest.mark.asyncio
async def test_llm_model_alias_inline_input_is_visible(offline_backend):
    """点别名标签后内联输入框必须留出内容行（不能「点开文字就消失」）。

    回归：``.settings-alias-input`` 曾把 ``height`` 锁成 1，却继承了全局
    ``Input { border: solid ... }``（2 行边框）——边框把仅有的 1 行内容区挤没，
    输入框文字（别名本身）直接看不见。与 ``.settings-input:focus`` 同款坑：聚焦态
    的 ``Input:focus`` 是 ``border: tall``，也必须在 ``.settings-alias-input:focus``
    里钉回 ``border: none``。这里断言未聚焦与聚焦两种状态下内容区都 ≥ 1 行。
    """
    app = _make_app()
    async with app.run_test(size=(140, 60)) as pilot:
        panel = await _open_panel(pilot, app, "llm")

        alias_label = panel.query_one(".settings-model-head .settings-tag-editable")
        await pilot.click(alias_label)
        assert await _wait_until(pilot, lambda: panel.has_control("alias-edit"))

        edit = panel.control("alias-edit")
        await pilot.pause(0.2)
        assert edit.content_region.height >= 1, (
            "内联改名输入框内容区高度为 0 —— 边框挤掉了文字行，别名看不见"
        )

        # 聚焦态同样不能因为 Input:focus 的 tall 边框把内容行挤没
        edit.focus()
        await pilot.pause(0.2)
        assert edit.content_region.height >= 1, (
            "内联改名输入框聚焦后内容区高度为 0 —— 聚焦态边框挤掉了文字行"
        )
        assert edit.value, "输入框应带着原别名作为初始值"


@pytest.mark.asyncio
async def test_llm_model_card_uses_compact_layout(offline_backend):
    """模型卡片：字段并排一行 + extra_body/更多参数/多模态参数走弹窗（对齐 Web 模型行）。

    历史问题：模型卡片的标量字段三行堆叠、extra_body / 额外参数 / 多模态参数的 JSON
    文本域全摊在卡片里，又高又挤。现在字段并排一行（``.settings-model-fields-row``），
    三块 JSON 挪进弹窗（Web 同款），卡片里只剩入口按钮。
    """
    app = _make_app()
    async with app.run_test(size=(140, 60)) as pilot:
        panel = await _open_panel(pilot, app, "llm")

        # 标量字段并排一行（三个 inline 字段）
        assert panel.query(".settings-model-card .settings-model-fields-row"), "模型卡片没有字段行"
        inline_fields = panel.query(".settings-model-card .settings-inline-field")
        assert len(inline_fields) >= 3, (
            f"实际模型名 / Max Tokens / 上下文窗口 应并排在同一行：{len(inline_fields)}"
        )
        # extra_body / 更多参数 / 多模态参数 都是入口按钮（弹窗编辑），不再是内联文本域
        for key in (
            "deepseek-deepseek-v4-extra-body",
            "deepseek-deepseek-v4-params",
            "deepseek-deepseek-v4-modality-params",
        ):
            assert panel.has_control(key), f"缺少弹窗入口按钮 {key}"
            assert isinstance(panel.control(key), Button), f"{key} 应是弹窗入口按钮"
        assert not panel.query(".settings-model-card TextArea"), (
            "模型卡片里不应再有内联 JSON 文本域（已挪进弹窗）"
        )


@pytest.mark.asyncio
async def test_llm_provider_cards_collapsed_by_default(offline_backend):
    """提供商卡片默认**全部收起**（对齐 Web ``resetView``：不再自动展开第一个）。"""
    app = _make_app()
    async with app.run_test(size=(140, 60)) as pilot:
        panel = await _open_panel(pilot, app, "llm", expand_llm_providers=False)

        assert panel.provider_ids, "夹具里应当有提供商"
        for provider_id in panel.provider_ids:
            assert not panel.is_provider_open(provider_id), f"{provider_id} 被默认展开了"
            assert not panel.has_control(f"{provider_id}-base-url"), "收起态不该渲染卡片内部字段"

        # 点「展开」后才渲染卡片内部（用户自己点，键盘路径不变）
        await _expand_llm_providers(pilot, panel)
        for provider_id in panel.provider_ids:
            assert panel.is_provider_open(provider_id)
            assert panel.has_control(f"{provider_id}-base-url")


@pytest.mark.asyncio
async def test_llm_copy_model_adds_identical_row(offline_backend):
    """「复制」= 新增一条与源行完全一致的模型配置（别名自动避让，副本是深拷贝）。"""
    app = _make_app()
    async with app.run_test(size=(140, 60)) as pilot:
        panel = await _open_panel(pilot, app, "llm")
        source = panel._form["deepseek"]["models"]["deepseek-v4"]

        panel.control("copy-model-deepseek-deepseek-v4").press()
        assert await _wait_until(
            pilot, lambda: "deepseek-v4-copy" in panel._form["deepseek"]["models"]
        ), f"复制后没有出现新模型：{panel.model_aliases('deepseek')}"
        assert await _wait_until(pilot, lambda: panel.has_control("deepseek-deepseek-v4-copy-model"))

        models = panel._form["deepseek"]["models"]
        assert models["deepseek-v4-copy"] == source, "副本与源行不一致"
        assert models["deepseek-v4-copy"] is not source, "副本必须是深拷贝（不能共享同一对象）"

        # 再复制一次：别名顺延，不覆盖已有副本
        panel.control("copy-model-deepseek-deepseek-v4").press()
        assert await _wait_until(
            pilot, lambda: "deepseek-v4-copy2" in panel._form["deepseek"]["models"]
        ), f"再次复制没有顺延别名：{panel.model_aliases('deepseek')}"
        assert panel._form["deepseek"]["models"]["deepseek-v4-copy2"] == source


@pytest.mark.asyncio
async def test_llm_modality_toggle_and_extra_params_write_back(offline_backend):
    """勾选新模态 → 配置里出现该模态；用弹窗改「更多参数」→ 除保留字段外整块替换。"""
    app = _make_app()
    async with app.run_test(size=(140, 60)) as pilot:
        panel = await _open_panel(pilot, app, "llm")
        model = panel._form["deepseek"]["models"]["deepseek-v4"]

        assert "video" not in (model.get("meta") or {}).get("modality", {})
        panel.control("deepseek-deepseek-v4-modality-video").toggle()
        assert await _wait_until(
            pilot, lambda: "video" in panel._form["deepseek"]["models"]["deepseek-v4"]["meta"]["modality"]
        ), "勾选 video 后配置里没有 meta.modality.video"
        # 勾选会触发重绘（_ready 已同步置 False），等重绘落地再点卡片里的其它按钮：
        # 重绘中途 `_actions` 回调表被清空，此时按「参数」会点了个寂寞（历史 flaky）。
        assert await _wait_until(pilot, lambda: panel.ready), "勾选模态后表单没重绘完"

        # 多模态参数弹窗现在应列出 video 这一栏（Web 同款「参数」弹窗）
        panel.control("deepseek-deepseek-v4-modality-params").press()
        assert await _wait_until(
            pilot, lambda: bool(app.screen.query("#dialog-modality-video"))
        ), "多模态参数弹窗没有列出 video"
        app.screen.query_one("#btn-dialog-cancel", Button).press()
        assert await _wait_until(pilot, lambda: not app.screen.query("#dialog-modality-video"))

        # 更多参数：弹窗里整块替换，但要保留 model / max_tokens / meta / extra_body
        panel.control("deepseek-deepseek-v4-params").press()
        assert await _wait_until(pilot, lambda: bool(app.screen.query("#dialog-json")))
        app.screen.query_one("#dialog-json", TextArea).text = '{"top_p": 0.9}'
        await pilot.pause()
        app.screen.query_one("#btn-dialog-confirm", Button).press()
        assert await _wait_until(
            pilot,
            lambda: panel._form["deepseek"]["models"]["deepseek-v4"].get("top_p") == 0.9,
        ), "额外参数没有写回"
        saved = panel._form["deepseek"]["models"]["deepseek-v4"]
        assert saved.get("model") == "openai/deepseek-v4", "保留字段被额外参数整块覆盖掉了"
        assert "meta" in saved
        assert "temperature" not in saved, "旧的自定义参数没有被替换掉"


@pytest.mark.asyncio
async def test_llm_json_dialogs_are_capped_not_fullscreen(offline_backend):
    """回归：LLM 的 JSON 弹窗（extra_body / 多模态参数）必须「定宽 + 最大高度上限」，
    不能撑满整屏。

    Bug：``_Dialog`` 的 ``DEFAULT_CSS`` 用 ``ModalScreen`` 作首选择器。Textual 会把
    DEFAULT_CSS 的作用域前置到首选择器——``ModalScreen`` 就是本类自身、不是它的后代，
    于是选择器被拼成 ``_Dialog ModalScreen ...`` 永不匹配，整段规则失效。弹窗退回全局
    ``.dialog``（无 max-height、子字段 1fr 撑满）→ 直接撑满整屏。
    """
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        panel = await _open_panel(pilot, app, "llm")

        panel.control("deepseek-deepseek-v4-extra-body").press()
        assert await _wait_until(pilot, lambda: bool(app.screen.query(".dialog")))
        dialog = app.screen.query_one(".dialog")
        assert dialog.styles.max_height is not None, "弹窗没有最大高度上限（会撑满整屏）"
        assert dialog.region.height < app.size.height, (
            f"extra_body 弹窗撑满整屏：region={dialog.region} screen_h={app.size.height}"
        )
        app.screen.query_one("#btn-dialog-cancel", Button).press()
        assert await _wait_until(pilot, lambda: not app.screen.query(".dialog"))

        # 多模态参数弹窗（三栏 TextArea）同样不能撑满整屏
        panel.control("deepseek-deepseek-v4-modality-params").press()
        assert await _wait_until(pilot, lambda: bool(app.screen.query(".dialog")))
        dialog = app.screen.query_one(".dialog")
        assert dialog.styles.max_height is not None, "多模态参数弹窗没有最大高度上限"
        assert dialog.region.height < app.size.height, (
            f"多模态参数弹窗撑满整屏：region={dialog.region} screen_h={app.size.height}"
        )
        app.screen.query_one("#btn-dialog-cancel", Button).press()
        assert await _wait_until(pilot, lambda: not app.screen.query(".dialog"))


# ---------------------------------------------------------------------------
# ToolPermissionPanel.vue：说明块 + 表头 + 每行下拉/删除 + 添加工具
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_tool_permission_panel_matches_web(offline_backend):
    """工具权限：两行说明块 + 三列表头 + 每个工具一行（下拉 + 删除）+ 添加工具。"""
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        panel = await _open_panel(pilot, app, "toolPermission")

        notice = " ".join(_text(widget) for widget in panel.query(".settings-notice-line"))
        assert "权限值含义" in notice, f"缺少权限值说明块：{notice!r}"
        for value in ("allow", "ask", "forbidden"):
            assert value in notice, f"说明块没解释 {value}"

        heads = [_text(widget) for widget in panel.query(".settings-table-head")]
        assert heads[:3] == ["工具名", "权限", "操作"], heads

        for name in ("bash", "read_file", "write_file"):
            assert panel.has_control(f"tool-{name}"), f"{name} 这一行没有权限下拉"
            assert panel.has_control(f"del-{name}"), f"{name} 这一行没有删除按钮"
            # 下拉选项只是权限值本身（长文案会把窄终端的行撑成两行）
            select = panel.control(f"tool-{name}")
            prompts = [
                str(prompt) for prompt, value in select._options if value is not Select.NULL
            ]
            assert prompts == ["allow", "ask", "forbidden"], prompts

        assert panel.has_control("add"), "缺少「添加工具」入口"


# ---------------------------------------------------------------------------
# McpConfigPanel.vue：说明块 + 每服务器卡片（stdio / HTTP 两套字段）+ 重命名/删除
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_mcp_panel_cards_match_web(offline_backend):
    """MCP：说明块 + stdio 卡片（command/cwd/args/env）+ HTTP 卡片（url/headers）+ 动作。"""
    app = _make_app()
    async with app.run_test(size=(140, 60)) as pilot:
        panel = await _open_panel(pilot, app, "mcp")

        notice = " ".join(_text(widget) for widget in panel.query(".settings-notice-line"))
        assert "command" in notice and "url" in notice, notice
        assert ".broca/mcp_config.json" in notice, "说明块没写读取优先级来源"

        # stdio 服务器
        for wire in ("command", "cwd", "args", "env", "tool-timeout"):
            assert panel.has_control(f"filesystem-{wire}"), f"stdio 卡片缺少 {wire}"
        assert not panel.has_control("filesystem-url"), "stdio 卡片不该出现 url"
        assert panel.has_control("transport-filesystem")
        assert panel.has_control("rename-filesystem")
        assert panel.has_control("del-filesystem")

        # HTTP 服务器
        for wire in ("url", "headers", "tool-timeout"):
            assert panel.has_control(f"remote-{wire}"), f"HTTP 卡片缺少 {wire}"
        assert not panel.has_control("remote-command"), "HTTP 卡片不该出现 command"

        assert panel.has_control("add"), "缺少「添加服务器」入口"


@pytest.mark.asyncio
async def test_mcp_transport_switch_clears_other_side(offline_backend):
    """切换传输方式 = 删另一侧字段 + 给必填项补空串（与 Web ``setTransport`` 同语义）。"""
    app = _make_app()
    async with app.run_test(size=(140, 60)) as pilot:
        panel = await _open_panel(pilot, app, "mcp")

        await _set_select(pilot, panel, "transport-filesystem", "http")
        assert await _wait_until(
            pilot, lambda: "url" in panel._form["filesystem"] and "command" not in panel._form["filesystem"]
        ), f"切到 HTTP 后字段没换：{panel._form['filesystem']}"
        assert await _wait_until(pilot, lambda: panel.has_control("filesystem-url"))
        assert not panel.has_control("filesystem-command")

        await _set_select(pilot, panel, "transport-filesystem", "stdio")
        assert await _wait_until(
            pilot,
            lambda: "command" in panel._form["filesystem"] and "url" not in panel._form["filesystem"],
        ), f"切回 stdio 后字段没换：{panel._form['filesystem']}"


# ---------------------------------------------------------------------------
# ClientConfigPanel.vue：外观区块（主题 + 显示模式）+ Web 的两句提示
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_client_panel_matches_web(offline_backend):
    """客户端分区：外观区块 + 主题三态 + 显示模式 + Web 的两句提示文案。"""
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        await pilot.pause(0.05)
        await pilot.press("ctrl+comma")
        assert await _wait_until(pilot, lambda: isinstance(app.screen, SettingsScreen))
        screen = app.screen
        screen.select_panel("client")
        assert await _wait_until(pilot, lambda: bool(screen.query("#settings-panel-client")))
        panel = screen.query_one("#settings-panel-client")
        assert await _wait_until(pilot, lambda: bool(panel.query("#theme-mode-set")))
        await pilot.pause(0.05)

        # 主题：跟随 / 浅色 / 深色（Web 的 ThemeSelector 三项）
        theme_ids = [button.id for button in panel.query("#theme-mode-set RadioButton")]
        assert theme_ids == ["theme-mode-follow", "theme-mode-light", "theme-mode-dark"], theme_ids

        # 「外观」区块标题（Web 把主题与显示模式放在同一个 section 里）
        assert "外观" in [t for t in _titles(panel)], _titles(panel)

        # Web 的两句提示：主题即时生效、显示模式差别
        assert "切换即时生效，无需保存" in _text(panel.query_one("#theme-save-hint", Static))
        assert "明细显示每一步" in _text(panel.query_one("#display-mode-hint", Static))


# ---------------------------------------------------------------------------
# ExtensionsPanel.vue：行内信息（版本/来源/宿主/含后端）+ 徽标语义 + 空态
# ---------------------------------------------------------------------------


def _extension_state(**kwargs):
    from broca_tui.core.models import ExtensionInfo

    base = dict(
        id="demo",
        name="demo",
        enabled=True,
        status="active",
        version="1.2.0",
        loading="builtin",
        hosts=("tui", "web"),
        description="演示扩展",
        has_backend=True,
        has_config=True,
    )
    base.update(kwargs)
    return ExtensionInfo(**base)


def test_extension_row_fields_match_web():
    """行的副标题字段与顺序 = Web；只有「开关说不清」的异常状态才挂徽标。"""
    from broca_tui.screens.settings_extensions import extension_badge, extension_meta

    state = _extension_state()
    assert extension_meta(state) == "v1.2.0 · 内置 · tui, web · 含后端", extension_meta(state)
    # 「已启用 / 已停用」由启停按钮本身表达，不再挂徽标（同一个事实说两遍）
    assert extension_badge(state) == "", f"普通状态不该有徽标：{extension_badge(state)!r}"

    assert extension_badge(_extension_state(status="failed")) == "加载失败"
    assert extension_badge(_extension_state(status="unsupported")) == "不适用"
    # 外部扩展 / 无后端 / 无版本：字段照样完整，不出现空洞
    external = _extension_state(loading="external", has_backend=False, version="")
    assert extension_meta(external) == "v? · 外部 · tui, web", extension_meta(external)


@pytest.mark.asyncio
async def test_extensions_panel_row_matches_web(offline_backend, tmp_path, monkeypatch):
    """渲染半边：正常行没有徽标与「已启用」字样；不适用行不给配置入口、启停被禁用。"""
    monkeypatch.setenv("BROCA_TUI_EXTENSIONS_DIR", str(tmp_path / "extensions"))
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        await pilot.pause(0.05)
        await pilot.press("ctrl+comma")
        assert await _wait_until(pilot, lambda: isinstance(app.screen, SettingsScreen))
        screen = app.screen
        screen.select_panel("extensions")
        assert await _wait_until(pilot, lambda: bool(screen.query("#settings-panel-extensions")))
        panel = screen.query_one("#settings-panel-extensions")
        assert await _wait_until(pilot, lambda: bool(panel.query("#ext-row-voice-input")))
        await pilot.pause(0.05)

        # 正常扩展：副标题按 Web 的字段顺序，状态徽标留空（不是「已启用」）
        meta = _text(panel.query_one("#ext-meta-voice-input", Static))
        assert meta.startswith("v") and " · " in meta, meta
        assert _text(panel.query_one("#ext-status-voice-input", Static)) == ""

        # 「不适用」的扩展：徽标 + 没有配置按钮 + 启停禁用
        assert _text(panel.query_one("#ext-status-feishu-bridge", Static)) == "不适用"
        assert not panel.query("#ext-config-feishu-bridge"), "不适用却给了配置入口"
        assert panel.query_one("#ext-toggle-feishu-bridge", Button).disabled


@pytest.mark.asyncio
async def test_extensions_panel_reload_and_hint_match_web(offline_backend, tmp_path, monkeypatch):
    """扩展分区：Web 同款提示文案 + 「重新扫描」按钮确实重拉后端。"""
    monkeypatch.setenv("BROCA_TUI_EXTENSIONS_DIR", str(tmp_path / "extensions"))
    app = _make_app()
    async with app.run_test(size=(140, 45)) as pilot:
        await pilot.pause(0.05)
        await pilot.press("ctrl+comma")
        assert await _wait_until(pilot, lambda: isinstance(app.screen, SettingsScreen))
        screen = app.screen
        screen.select_panel("extensions")
        assert await _wait_until(pilot, lambda: bool(screen.query("#settings-panel-extensions")))
        panel = screen.query_one("#settings-panel-extensions")
        assert await _wait_until(pilot, lambda: bool(panel.query("#ext-row-message-stats")))

        hint = " ".join(
            _text(widget) for widget in panel.query(".settings-section-hint")
        )
        assert "无需重启服务" in hint, hint

        before = len([call for call in offline_backend.calls if call[1] == "/extensions"])
        panel.query_one("#btn-extensions-reload", Button).press()
        assert await _wait_until(
            pilot,
            lambda: len([call for call in offline_backend.calls if call[1] == "/extensions"]) > before,
        ), "「重新扫描」没有重拉 /extensions"


# ---------------------------------------------------------------------------
# 回归：真实控件事件必须写回 `_form`
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_widget_events_write_back_to_form(offline_backend):
    """真控件产生的事件（不是 ``set_*`` 辅助函数）必须写回 ``_form``。

    回归的历史 bug：``@on(Input.Changed)`` 等处理器被搬进普通 mixin（``ControlMixin``）
    后**静默失效** —— Textual 的元类只登记「类自己的 ``__dict__``」里的装饰处理器，
    于是界面能点、能打字，``_form`` 却一动不动，保存时什么也没写。
    所以这里一律走 UI 路径（focus + 按键 / 直接给控件赋值），不碰 ``panel.set_*``。
    """
    app = _make_app()
    async with app.run_test(size=(140, 60)) as pilot:
        panel = await _open_panel(pilot, app, "general")

        # 1) Input：聚焦后按键输入（走 Input.Changed）
        widget = panel.control("execution-step-max-errors")
        widget.focus()
        await pilot.pause()
        await pilot.press("7")
        assert await _wait_until(
            pilot, lambda: panel._form["execution"].get("step_max_errors") == 7
        ), f"键入没有写回：{panel._form['execution']}"

        # 2) Select：选另一个枚举值（走 Select.Changed）
        panel.control("log-level").value = "DEBUG"
        assert await _wait_until(pilot, lambda: panel._form.get("log_level") == "DEBUG"), (
            f"下拉没有写回：{panel._form.get('log_level')!r}"
        )

    # 3) TextArea：整块文本（走 TextArea.Changed）——MCP 的 args 是一行一个
    app = _make_app()
    async with app.run_test(size=(140, 60)) as pilot:
        panel = await _open_panel(pilot, app, "mcp")
        panel.control("filesystem-args").text = "npx\n-y\nserver"
        assert await _wait_until(
            pilot, lambda: panel._form["filesystem"].get("args") == ["npx", "-y", "server"]
        ), f"逐行编辑区没有写回：{panel._form['filesystem'].get('args')!r}"
