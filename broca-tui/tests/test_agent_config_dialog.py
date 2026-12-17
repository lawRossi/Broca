"""Agent 配置弹窗对齐 Web（计划 G5 / F1–F5）回归。

五条合同（每条至少一个用例）：

1. **7 个分区与 Web 等价**，终端不够高时整体滚动，不砍分区（``F3``）；
2. 改开关 → 保存 → 重开为新值，且**弹窗没展示过的字段仍在**（``F1``）；
3. 弹窗打开期间别处新增的字段，保存后仍在（以最新服务端配置为基底，``F4``）；
4. ``skills`` 全选保存为 ``"all"`` 哨兵，部分选择保存为具体列表（``F2``）；
5. ``name`` 为空 → 拦截保存、不关窗、名称处出现 ``Agent name is required.``（``F5``）。

重构前的形态：provider/model 两个下拉 + 一个整份 JSON TextArea，没有分区、
没有字段级合并（``_handle_save`` 提交 ``{provider, model, **json 全文}``）。
"""

from __future__ import annotations

from typing import Any

import pytest
from textual.app import ComposeResult
from textual.widgets import (
    Button,
    Input,
    Select,
    SelectionList,
    Static,
    Switch,
)

from broca_tui.api.agent import AgentAPI
from broca_tui.stores.agent_store import AgentStore
from broca_tui.widgets.dialogs.agent_config import AgentConfigDialog
from broca_tui.widgets.layout.agent_sidebar import AgentSidebar
from broca_tui.widgets.dialogs.agent_config_form import (
    apply_from_config,
    build_config_content,
    is_all_skills_selected,
    validate_name,
)
from broca_tui.widgets.dialogs.agent_config_sections import (
    AGENT_CONFIG_SECTION_TITLES,
)
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio


AGENT = {
    "agent_id": "agent-main",
    "session_id": "sess-alpha",
    "name": "Broca",
    "role": "main",
    "workspace": "/tmp/ws-alpha",
    "agent_config": {},
}


class _DialogApp(ThemedApp):
    """把弹窗推到栈顶，并记录 dismiss 结果。"""

    def __init__(self, agent: dict[str, Any] | None = None) -> None:
        super().__init__()
        self._agent = dict(agent or AGENT)
        self.result: Any = None

    def on_mount(self) -> None:
        self.push_screen(AgentConfigDialog(self._agent), callback=self._remember)

    def _remember(self, result: Any) -> None:
        self.result = result


async def _open(pilot, app: _DialogApp, dialog: AgentConfigDialog) -> None:
    """等 on_mount 的取数完成（provider/model/tools/skills/config 都到位）。"""
    for _ in range(60):
        try:
            ready = dialog.query_one("#config-skills", SelectionList).option_count > 0
        except Exception:  # 还没 mount 完（重新 push 的场景）
            ready = False
        if ready:
            await pilot.pause()
            return
        await pilot.pause(0.05)
    raise AssertionError("弹窗取数未在超时内完成")


def _saved_payload(backend) -> dict[str, Any]:
    payload = backend.last_payload("/agents/agent-main/config", method="PUT")
    assert isinstance(payload, dict), "没有发出 PUT 请求"
    return payload["config_content"]


def _section_titles(dialog: AgentConfigDialog) -> list[str]:
    return [
        str(label.render())
        for label in dialog.query(".config-section-title")
    ]


# ---------------------------------------------------------------------------
# 1. 7 个分区 + 可滚动到最后
# ---------------------------------------------------------------------------


async def test_seven_sections_present_and_scrollable(offline_backend):
    """7 个分区标题按顺序出现，且能滚到最后看到上下文压缩字段。"""
    app = _DialogApp()
    async with app.run_test(size=(100, 24)) as pilot:
        dialog = app.screen
        assert isinstance(dialog, AgentConfigDialog)
        await _open(pilot, app, dialog)

        assert _section_titles(dialog) == list(AGENT_CONFIG_SECTION_TITLES), (
            "分区标题/顺序必须与 Web 一致"
        )
        # 每类关键控件都在（不是「只有标题的空壳分区」）
        for selector in (
            "#provider-select",
            "#model-select",
            "#config-name",
            "#config-role",
            "#config-tools",
            "#config-skills",
            "#config-mcp",
            "#sw-interactive",
            "#sel-tool-exec-mode",
            "#config-max-parallel",
            "#sel-skill-loading-mode",
            "#config-system-prompt",
            "#config-environment",
            "#sw-auto-extract",
            "#compact-strategy",
            "#compact-trunc-threshold",
        ):
            assert dialog.query_one(selector) is not None, f"缺少 {selector}"

        scroll = dialog.query_one("#config-scroll")
        assert scroll.max_scroll_y > 0, "内容应高于视口（整体滚动，不砍分区）"
        scroll.scroll_end(animate=False)
        await pilot.pause()
        assert scroll.scroll_y == scroll.max_scroll_y

        # 最后一个分区的控件真的可见（滚动命中）
        strategy = dialog.query_one("#compact-strategy", Select)
        assert strategy.region.height > 0
        assert strategy.region.y < dialog.size.height, "滚动到底应看到压缩策略控件"


# ---------------------------------------------------------------------------
# 2. 改开关保存 → 重开为新值 + 未展示字段仍在
# ---------------------------------------------------------------------------


async def test_toggle_save_roundtrip_keeps_unknown_fields(offline_backend):
    """``save_history`` 改成 False 保存后：payload 两处都在，重开为新值。"""
    app = _DialogApp()
    top: AgentConfigDialog | None = None
    async with app.run_test(size=(100, 30)) as pilot:
        dialog = app.screen
        await _open(pilot, app, dialog)

        assert offline_backend.agent_config["unknown_field"] == "keep-me"
        assert dialog.query_one("#sw-save-history", Switch).value is True

        dialog.query_one("#sw-save-history", Switch).value = False
        await pilot.pause()
        await pilot.click("#btn-save")
        for _ in range(40):
            if app.result is not None:
                break
            await pilot.pause(0.05)

        payload = _saved_payload(offline_backend)
        assert payload["save_history"] is False, "表单改的值必须写进去"
        assert payload["unknown_field"] == "keep-me", "弹窗没展示的字段不得被抹掉"
        assert payload["system_prompt_template"] == "You are Broca."

        # 重开：开关保持新值（配置真的落到了后端）
        top = AgentConfigDialog(dict(AGENT))
        app.push_screen(top)
        await _open(pilot, app, top)
        assert top.query_one("#sw-save-history", Switch).value is False
        assert offline_backend.agent_config["unknown_field"] == "keep-me"


# ---------------------------------------------------------------------------
# 3. 打开期间别处新增字段 → 保存后仍在
# ---------------------------------------------------------------------------


async def test_save_rebases_on_latest_server_config(offline_backend):
    """弹窗打开后 Web 侧新增 ``new_field``：保存后它必须还在。"""
    app = _DialogApp()
    async with app.run_test(size=(100, 30)) as pilot:
        dialog = app.screen
        await _open(pilot, app, dialog)

        # 模拟「弹窗打开期间，Web 给同一个 agent 加了字段」
        offline_backend.agent_config["new_field"] = "from-web"

        dialog.query_one("#sw-save-history", Switch).value = False
        await pilot.pause()
        await pilot.click("#btn-save")
        for _ in range(40):
            if app.result is not None:
                break
            await pilot.pause(0.05)

        payload = _saved_payload(offline_backend)
        assert payload["new_field"] == "from-web", (
            "必须以最新服务端配置为基底合并，而不是用打开时的陈旧快照覆盖"
        )
        assert payload["save_history"] is False
        # 取数确实发生了两次（打开时一次 + 保存前一次）
        assert offline_backend.paths().count("/session/sess-alpha/agents/agent-main/config") >= 2


# ---------------------------------------------------------------------------
# 4. skills 的 "all" 哨兵
# ---------------------------------------------------------------------------


async def test_skills_all_sentinel_roundtrip(offline_backend):
    """全选 → payload ``skills == "all"``；只留 2 项 → payload 为这 2 项。"""
    app = _DialogApp()
    async with app.run_test(size=(100, 30)) as pilot:
        dialog = app.screen
        await _open(pilot, app, dialog)

        skills = dialog.query_one("#config-skills", SelectionList)
        assert skills.option_count == len(offline_backend.skills) == 3

        # 全选（配置里本来就是 "all"，应已全部勾上）
        assert list(skills.selected) == offline_backend.skills, (
            "skills: all 要展开成具体技能，多选框里才看得见勾选状态"
        )
        await pilot.click("#btn-save")
        for _ in range(40):
            if app.result is not None:
                break
            await pilot.pause(0.05)
        assert _saved_payload(offline_backend)["skills"] == "all", (
            "全选必须写回哨兵 all（保持「跟随新增」语义）"
        )

        # 只留 2 项 → 写具体列表
        app.result = None
        reopened = AgentConfigDialog(dict(AGENT))
        app.push_screen(reopened)
        await _open(pilot, app, reopened)

        reopened.query_one("#btn-skills-none", Button).press()
        await pilot.pause()
        kept = ["create-plan", "execute-tasks"]
        reopened.query_one("#config-skills", SelectionList).select_all()
        await pilot.pause()
        selection = reopened.query_one("#config-skills", SelectionList)
        for name in selection.selected:
            if name not in kept:
                selection.deselect(name)
        await pilot.pause()

        await pilot.click("#btn-save")
        for _ in range(40):
            if app.result is not None:
                break
            await pilot.pause(0.05)

        saved = _saved_payload(offline_backend)["skills"]
        assert saved == ",".join(kept), f"部分选择应写具体列表，实际 {saved!r}"


# ---------------------------------------------------------------------------
# 5. 空 name 拦截
# ---------------------------------------------------------------------------


async def test_empty_name_blocks_save(offline_backend):
    """``name`` 为空 → 保存被拦截：弹窗还在、文案出现、不发 PUT。"""
    agent = dict(AGENT)
    agent["agent_config"] = {"name": "", "role": "main", "provider": "openai"}
    offline_backend.agent_config = {"name": "", "role": "main", "provider": "openai"}

    app = _DialogApp(agent)
    async with app.run_test(size=(100, 30)) as pilot:
        dialog = app.screen
        await _open(pilot, app, dialog)

        assert isinstance(app.screen, AgentConfigDialog), "弹窗不能被顶掉"
        await pilot.click("#btn-save")
        for _ in range(20):
            await pilot.pause(0.05)

        assert isinstance(app.screen, AgentConfigDialog), "校验失败时弹窗必须保持打开"
        assert app.result is None
        error_text = str(dialog.query_one("#config-error", Static).render())
        assert "Agent name is required." in error_text
        assert not offline_backend.called("/agents/agent-main/config") or (
            offline_backend.last_payload("/agents/agent-main/config", method="PUT") is None
        ), "空名称不得发出保存请求"
        # Name / Role 只读（与 Web 一致）：Textual 的 Input 没有 readonly，
        # 用 disabled 表达「不可编辑」（TextArea 才有 read_only）
        assert dialog.query_one("#config-name", Input).disabled is True
        assert dialog.query_one("#config-role", Input).disabled is True


# ---------------------------------------------------------------------------
# 6. 纯逻辑：合并 / 哨兵 / 校验（不点 UI 也能锁住的合同）
# ---------------------------------------------------------------------------


def test_build_config_content_merges_and_strips_empty_globals():
    """空 = 跟随全局的两个字段必须**删除**，而不是写空串/0。"""
    raw = {
        "unknown_field": "keep-me",
        "tool_execution_mode": "parallel",
        "max_parallel_tools": 4,
        "mcp_servers": [{"name": "srv"}],
    }
    form = apply_from_config(raw)
    form["tool_execution_mode"] = ""
    form["max_parallel_tools"] = ""
    form["name"] = "Broca"

    content = build_config_content(raw, form, ["a", "b"])
    assert content["unknown_field"] == "keep-me"
    assert "tool_execution_mode" not in content
    assert "max_parallel_tools" not in content
    assert content["mcp_servers"] == [{"name": "srv"}], "空文本 = 保留原值，不是删掉"


def test_build_config_content_handles_bad_mcp_json():
    """MCP JSON 写错 → 退回原始值（不能因为手滑把配置清空）。"""
    raw = {"mcp_servers": {"name": "srv"}}
    form = apply_from_config(raw)
    form["mcp_servers"] = "{not valid json"
    content = build_config_content(raw, form, [])
    assert content["mcp_servers"] == {"name": "srv"}


def test_skills_sentinel_semantics():
    """``all`` ↔ 具体列表的双向转换（跟随新增 vs 固定集合）。"""
    form = apply_from_config({"skills": "all"})
    assert form["skills"] == ["all"]
    assert is_all_skills_selected(form, ["a", "b"]) is True

    form = apply_from_config({"skills": "a,b"})
    assert form["skills"] == ["a", "b"]
    assert is_all_skills_selected(form, ["a", "b"]) is True, "恰好等于全集也算全选"
    assert is_all_skills_selected(form, ["a", "b", "c"]) is False
    assert build_config_content({}, form, ["a", "b", "c"])["skills"] == "a,b"


def test_validate_name_message():
    """必填文案与 Web 一字不差。"""
    assert validate_name({"name": "  "}) == "Agent name is required."
    assert validate_name({"name": "Broca"}) == ""


def test_default_form_matches_web_defaults():
    """默认值必须与 Web ``defaultForm()`` 一致（否则「没配的字段」语义就变了）。"""
    form = apply_from_config({})
    assert form["interactive"] is True
    assert form["save_history"] is True
    assert form["enable_context_compression"] is False
    assert form["enable_snapshot_tracking"] is True
    assert form["bash_security_check"] is True
    assert form["skill_loading_mode"] == "eager"
    assert form["compact_config"] == {
        "strategy": "session_memory",
        "sliding_window_turns": 1,
        "session_trunc_threshold": 250000,
        "session_trunc_percentage": 0.5,
        "keep_steps": 5,
    }


# ---------------------------------------------------------------------------
# 7. 取数：tools / skills 带 workspace
# ---------------------------------------------------------------------------


async def test_tools_and_skills_requested_with_workspace(offline_backend):
    """``/tools`` 与 ``/skills`` 必须带 workspace（否则漏掉 workspace 级自定义项）。"""
    api = AgentAPI()
    try:
        tools = await api.get_available_tools("/tmp/ws-alpha")
        skills = await api.get_available_skills("/tmp/ws-alpha")
    finally:
        await api.close()

    assert tools["tools"] == offline_backend.tools
    assert skills["skills"] == offline_backend.skills
    params = [
        call_params
        for _method, path, call_params, _data in offline_backend.calls
        if path in ("/tools", "/skills")
    ]
    assert params and all(p and p.get("workspace") == "/tmp/ws-alpha" for p in params)


class _ConfigSidebarApp(ThemedApp):
    """只挂左栏的最小宿主，用来驱动 ``_show_config_dialog`` → 弹窗取数路径。

    关键：Agent 字典**不含** ``workspace`` —— 这正是后端
    ``GET /session/{id}/agents`` 的真实形状（Agent DB 模型没有 workspace 字段，
    workspace 挂在 Session 上）。
    """

    def __init__(self) -> None:
        super().__init__()
        self.store = AgentStore()
        self.store.agents = [
            {
                "agent_id": "agent-main",
                "name": "Broca",
                "role": "main",
                "session_id": "sess-alpha",
                "agent_config": {},
                # 注意：这里刻意没有 "workspace" 键（真实后端不返回它）
            }
        ]

    def compose(self) -> ComposeResult:
        yield AgentSidebar(store=self.store, id="agent-sidebar", classes="sidebar")


async def _wait_for_dialog(pilot, app: Any) -> AgentConfigDialog:
    """等 ``_show_config_dialog`` 把配置弹窗推到栈顶。"""
    for _ in range(150):
        if isinstance(app.screen, AgentConfigDialog):
            return app.screen
        await pilot.pause(0.05)
    raise AssertionError("配置弹窗未在超时内出现")


async def test_config_dialog_passes_sidebar_workspace_to_tools_and_skills(
    offline_backend,
):
    """回归：Agent 字典不含 workspace 时，弹窗仍要用侧栏的 session workspace 取列表。

    历史 bug：``AgentSidebar._show_config_dialog`` 只给 agent 字典补了
    ``session_id``，**没补** ``workspace``；而 Agent 字典（后端
    ``GET /session/{id}/agents`` 的真实形状）根本没有 workspace 字段。
    于是弹窗里 ``self._agent.get("workspace")`` 恒为 ``None`` → ``/tools`` ``/skills``
    不带 ``?workspace=`` → workspace 级自定义工具 / skill 从列表里消失。
    """
    app = _ConfigSidebarApp()
    async with app.run_test(size=(100, 30)) as pilot:
        sidebar = app.query_one("#agent-sidebar", AgentSidebar)
        # ChatScreen 会从会话信息里取出 workspace 透传给侧栏
        # （见 chat_connection._connect）
        sidebar.set_workspace("/tmp/ws-alpha")

        # 走真实交互路径：点 Agent 卡片 → run_worker(_show_config_dialog)
        app.run_worker(sidebar._show_config_dialog(app.store.agents[0]))
        dialog = await _wait_for_dialog(pilot, app)
        await _open(pilot, app, dialog)

        # 关掉弹窗让 `_show_config_dialog` 的 push_screen_wait 返回
        dialog.dismiss({"action": "cancel"})
        await pilot.pause()

    params = [
        call_params
        for _method, path, call_params, _data in offline_backend.calls
        if path in ("/tools", "/skills")
    ]
    assert params, "弹窗没有请求 /tools 或 /skills"
    assert all(
        p and p.get("workspace") == "/tmp/ws-alpha" for p in params
    ), f"tools/skills 取数没带上侧栏的 workspace: {params}"


# ---------------------------------------------------------------------------
# 6. 回填保真 + 弹窗撑满高度（视觉回归）
# ---------------------------------------------------------------------------


async def test_config_values_backfilled_into_widgets(offline_backend):
    """服务端配置必须真的落进控件。

    回归：``Select.set_options`` / 程序化 ``.value = ...`` 也会发 ``Changed``，
    而 provider 的处理会 ``self._form["model"] = ""``，于是打开弹窗时
    **Model 下拉一直是空的**（provider 却正常）—— 表现为「模型没读出来」。
    """
    app = _DialogApp()
    async with app.run_test(size=(100, 40)) as pilot:
        dialog = app.screen
        assert isinstance(dialog, AgentConfigDialog)
        await _open(pilot, app, dialog)

        provider = dialog.query_one("#provider-select", Select)
        model = dialog.query_one("#model-select", Select)
        assert provider.value == "openai"
        assert model.value == "gpt-4o", "打开弹窗时必须回填服务端 model"
        assert dialog._form.get("model") == "gpt-4o", "表单态不能被回填副作用清空"
        # 其余分区也真的灌进去了（不是只有 LLM 分区生效）
        assert dialog.query_one("#config-name", Input).value == "Broca"
        assert dialog.query_one("#config-tools", SelectionList).selected, "tools 未回填"
        assert dialog.query_one("#config-skills", SelectionList).selected, "skills 未回填"


async def test_changing_provider_clears_model_and_reloads(offline_backend):
    """用户**真的**换 provider 时仍然要清空 model（回填保护不能过度吸住）。

    这里刻意给多个模型：只有一个模型时会被自动回填（见下一条用例），
    「清空」只应发生在「有得选」的时候。
    """
    offline_backend.models = [
        {"id": "claude-sonnet-4", "name": "Claude Sonnet 4"},
        {"id": "claude-haiku-4", "name": "Claude Haiku 4"},
    ]
    app = _DialogApp()
    async with app.run_test(size=(100, 40)) as pilot:
        dialog = app.screen
        assert isinstance(dialog, AgentConfigDialog)
        await _open(pilot, app, dialog)

        dialog.query_one("#provider-select", Select).value = "anthropic"
        for _ in range(20):
            await pilot.pause(0.05)
            if dialog.query_one("#model-select", Select).value is Select.NULL:
                break
        assert dialog._form.get("model") == ""
        values = dialog._select_values(dialog.query_one("#model-select", Select))
        assert "claude-sonnet-4" in values, "换 provider 后应重新拉该 provider 的模型"


async def test_single_model_provider_autofills_model(offline_backend):
    """provider 只有一个模型 → 换完 provider 直接回填（对齐 Web/VS Code）。

    回归（VS Code 端曾报过）：选完 provider 后 Model 框还是空的，用户得再点一次
    那个唯一项；保存时还会把空 model 写回后端。
    """
    offline_backend.models = [{"id": "only-model", "name": "Only Model"}]
    app = _DialogApp()
    async with app.run_test(size=(100, 40)) as pilot:
        dialog = app.screen
        assert isinstance(dialog, AgentConfigDialog)
        await _open(pilot, app, dialog)

        dialog.query_one("#provider-select", Select).value = "anthropic"
        for _ in range(40):
            await pilot.pause(0.05)
            if dialog._form.get("model") == "only-model":
                break
        assert dialog.query_one("#model-select", Select).value == "only-model"
        assert dialog._form.get("model") == "only-model", "表单态必须同步，否则保存会写空"

        # 保存时写回的是这个唯一模型（不是空/旧值）
        await pilot.click("#btn-save")
        for _ in range(40):
            if app.result is not None:
                break
            await pilot.pause(0.05)
        assert _saved_payload(offline_backend)["model"] == "only-model"


async def test_dialog_fills_available_height(offline_backend):
    """弹窗必须撑满可用高度（7 分区整体滚动，而不是缩在上半屏）。"""
    from broca_tui.app import BrocaTUIApp

    class _RealCssApp(BrocaTUIApp):
        """用生产 ``theme/app.tcss`` 的 app（布局规则写在那里）。"""

        def __init__(self) -> None:
            super().__init__()
            self.dialog_result: Any = None

        def on_mount(self) -> None:
            super().on_mount()
            self.push_screen(
                AgentConfigDialog(dict(AGENT)), callback=self._remember
            )

        def _remember(self, result: Any) -> None:
            self.dialog_result = result

    app = _RealCssApp()
    async with app.run_test(size=(110, 34)) as pilot:
        dialog = next(
            (
                screen
                for screen in app.screen_stack
                if isinstance(screen, AgentConfigDialog)
            ),
            None,
        )
        assert isinstance(dialog, AgentConfigDialog), "配置弹窗没被 push"
        await _open(pilot, app, dialog)
        inner = dialog.query_one(".dialog")
        # margin 1 2 → 高度应吃掉除上下 margin 外的全部空间
        assert inner.region.height >= 30, (
            f"弹窗高度 {inner.region.height} 没撑满（屏幕 34 行）"
        )
        scroll = dialog.query_one("#config-scroll")
        assert scroll.region.height >= 16, "滚动区应占满弹窗剩余高度"
