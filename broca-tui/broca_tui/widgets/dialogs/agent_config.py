"""Agent 配置弹窗 —— 与 Web `AgentConfigDialog.vue` 的 **7 个分区**等价。

::

    ⚙️ LLM 配置          provider | model（两列栅格）
    👤 基本信息           name（只读）| role（只读）
    🛠️ 工具与技能         tools 多选 + 全选/全不选 · skills 多选 + 「全选=all」哨兵 · MCP JSON
    🎛️ 行为开关           interactive / save_history / 压缩 / 快照 / bash 检查 /
                          工具执行方式（留空=全局）/ 最大并行数（留空=全局）/ skill 加载模式
    🔌 运行环境           system_prompt_template（6 行，可编辑）/ environment（3 行，只读）
    🧠 持久化记忆配置     auto_extract + 4 个阈值（2×2）
    🗜️ 上下文压缩配置     strategy + sliding_window_turns / trunc_threshold /
                          trunc_percentage / keep_steps（2×2，互斥项按策略让位）

布局与 Web 逐项对齐（卡片 / 标题 chip / 标签在上 / 两列栅格 / 行内批量按钮 /
页脚「关闭 | 保存」），样式在 `widgets/dialogs/agent_config_css.py`，
几何判据在 `tests/test_agent_config_layout.py`。

三条硬合同（计划 G5）：

1. **分区字段集与 Web 等价**，终端高度不够时整体滚动，不砍分区；
2. **保存 = ``{**最新服务端配置, **表单}``** —— 弹窗没展示过的字段（以及弹窗打开期间
   别处新增的字段）必须还在（``F1`` / ``F4``）；
3. ``skills`` 全选保存为 ``"all"`` 哨兵，部分选择保存为逗号串（``F2``）；``name`` 为空
   必须拦截且不关窗（``F5``）。

纯逻辑（默认值映射、合并、哨兵判定、name 校验）在
`widgets/dialogs/agent_config_form.py`，本模块只负责控件与装配。
"""

from __future__ import annotations

from typing import Any, Dict

from textual.screen import ModalScreen
from textual.widgets import Button, Select, Static

from broca_tui.api.agent import AgentAPI
from broca_tui.core.llm_selection import only_model_id
from broca_tui.widgets.common.select_utils import select_value_or_none
from broca_tui.widgets.dialogs.agent_config_bindings import AgentConfigBindingsMixin
from broca_tui.widgets.dialogs.agent_config_css import AGENT_CONFIG_CSS
from broca_tui.widgets.dialogs.agent_config_form import (
    apply_from_config,
    build_config_content,
    expand_all_skills,
    validate_name,
)
from broca_tui.widgets.dialogs.agent_config_sections import (
    AGENT_CONFIG_SECTION_TITLES,
    AgentConfigSectionsMixin,
)

__all__ = ["AGENT_CONFIG_SECTION_TITLES", "AgentConfigDialog"]

class AgentConfigDialog(AgentConfigSectionsMixin, AgentConfigBindingsMixin, ModalScreen):
    """Agent 配置详情弹窗（7 分区可滚动表单）。"""

    # 样式全部在 `agent_config_css.py`（对齐 Web 的卡片/栅格/行内按钮）
    DEFAULT_CSS = AGENT_CONFIG_CSS

    def __init__(self, agent: Dict[str, Any], **kwargs):
        """Initialize config dialog.

        Args:
            agent: Agent dict（必须含 ``agent_id``；``agent_config`` 作为**打开时**的兜底，
                真正的最新配置在 on_mount 里重新取一次）
        """
        super().__init__(**kwargs)
        self._agent = agent
        self._api = AgentAPI()
        self._form: dict[str, Any] = apply_from_config(agent.get("agent_config"))
        #: 打开时的原始配置（保存前会以「服务端最新值」为基底重建，见 _handle_save）
        self._raw_config: dict[str, Any] = dict(agent.get("agent_config") or {})
        self._available_tools: list[str] = []
        self._available_skills: list[str] = []
        # 初始化期间屏蔽 Select 的 Changed 副作用：程序化 `.value = ...` 也会发
        # Changed，而 provider 的处理会清空 model —— 会把刚灌进去的 model 抹掉。
        self._suppress_select_events = False

    # ------------------------------------------------------------------ 取数

    async def on_mount(self) -> None:
        """加载 provider / model / tools / skills / 配置，然后把值灌进控件。"""
        # 整个初始化期间屏蔽 Select 的 Changed 副作用（`set_options` 也会发事件，
        # 而 provider 的处理会把 model 清空 —— 初始化时会抹掉刚灌进去的值）
        self._suppress_select_events = True
        try:
            await self._load_remote()
            self._apply_form_to_widgets()
        except Exception as exc:  # 取数失败不能把弹窗卡成空白
            self._set_error(f"加载配置失败: {exc}")
        finally:
            self._suppress_select_events = False
        self._sync_strategy_rows(
            str((self._form.get("compact_config") or {}).get("strategy") or "")
        )

    async def _load_remote(self) -> None:
        session_id = self._agent.get("session_id") or ""
        agent_id = self._agent.get("agent_id") or ""
        workspace = (self._agent.get("workspace") or "").strip() or None

        providers = await self._api.get_llm_providers()
        provider_options = [
            (str(p.get("name") or p.get("id")), str(p.get("id")))
            for p in providers or []
            if p.get("id")
        ]
        current_provider = str(self._form.get("provider") or "")
        if current_provider and current_provider not in [o[1] for o in provider_options]:
            provider_options.append((current_provider, current_provider))
        provider_select = self.query_one("#provider-select", Select)
        provider_select.set_options(provider_options)
        provider_select.prompt = "选择提供商..."

        tools_payload = await self._api.get_available_tools(workspace)
        self._available_tools = [
            str(name) for name in (tools_payload or {}).get("tools", []) or []
        ]
        skills_payload = await self._api.get_available_skills(workspace)
        self._available_skills = [
            str(name) for name in (skills_payload or {}).get("skills", []) or []
        ]

        if session_id and agent_id:
            content = await self._api.get_agent_config_content(session_id, agent_id)
            if content:
                # 服务端配置优先于 Sidebar 传来的缓存（打开时的权威值）
                self._raw_config = dict(content)
                self._form = apply_from_config(content)
        self._form = expand_all_skills(self._form, self._available_skills)

        if current_provider or self._form.get("provider"):
            await self._load_models(str(self._form.get("provider") or ""))

    async def _load_models(self, provider: str) -> None:
        """按 provider 拉模型列表并预选当前 model。

        **只有一个模型时直接回填**（对齐 Web/VS Code ``AgentConfigDialog.loadModels``）：
        换完 provider 后 Model 不该停在空值上让用户再点一次那个唯一项。
        """
        model_select = self.query_one("#model-select", Select)
        if not provider:
            model_select.set_options([])
            model_select.disabled = True
            return
        models = await self._api.get_llm_models(provider)
        options = [
            (str(m.get("name") or m.get("id")), str(m.get("id")))
            for m in models or []
            if m.get("id")
        ]
        current_model = str(self._form.get("model") or "")
        if current_model and current_model not in [o[1] for o in options]:
            # 配置里的 model 已不在该 provider 的列表里：仍补一条，避免「打开弹窗模型就没了」
            options.append((current_model, current_model))
        model_select.set_options(options)
        model_select.prompt = "选择模型..."
        model_select.disabled = False

        only = only_model_id(models)
        if only and current_model != only:
            # 唯一模型就是该 provider 能用的模型：直接回填并把表单态同步过去，
            # 否则保存时会把「旧的/空的 model」写回后端。
            self._form["model"] = only
            model_select.value = only

    # ------------------------------------------------------------------ 交互

    async def on_select_changed(self, event: Select.Changed) -> None:
        """provider 变了就重拉模型；压缩策略变了就切换显隐。"""
        if self._suppress_select_events:
            return
        if event.select.id == "provider-select":
            provider = select_value_or_none(event.value) or ""
            if provider == str(self._form.get("provider") or ""):
                # 程序化回填（打开弹窗时把配置写进下拉）也会发 Changed。
                # 只有**真的换了** provider 才清空 model 并重拉模型列表，
                # 否则会把刚灌进去的 model 抹掉（表现为「Model 一直是空的」）。
                return
            self._form["provider"] = provider
            self._form["model"] = ""
            try:
                await self._load_models(provider)
            except Exception:
                pass
        elif event.select.id == "compact-strategy":
            self._sync_strategy_rows(
                select_value_or_none(event.value) or "session_memory"
            )

    async def on_button_pressed(self, event: Button.Pressed) -> None:
        button_id = event.button.id or ""
        if button_id == "btn-save":
            await self._handle_save()
        elif button_id == "btn-cancel":
            self.dismiss({"action": "cancel"})
        elif button_id == "btn-tools-all":
            self._rebuild_selection("#config-tools", self._available_tools, self._available_tools)
        elif button_id == "btn-tools-none":
            self._rebuild_selection("#config-tools", self._available_tools, [])
        elif button_id == "btn-skills-all":
            self._rebuild_selection(
                "#config-skills", self._available_skills, self._available_skills
            )
        elif button_id == "btn-skills-none":
            self._rebuild_selection("#config-skills", self._available_skills, [])

    def _set_error(self, message: str) -> None:
        """写错误文案；空串时整行隐藏（与 Web「无错误就不占位」一致）。"""
        try:
            widget = self.query_one("#config-error", Static)
        except Exception:
            return
        widget.update(message)
        widget.display = bool(message)  # 默认 `display: none`，有文案才占位

    async def _handle_save(self) -> None:
        """保存：校验 → 以**最新服务端配置**为基底合并 → PUT → 成功才关窗。"""
        form = self._collect_form()

        error = validate_name(form)
        if error:
            # 空名称直接拦截，弹窗不关（F5）
            self._set_error(error)
            return
        if not self._validate_numbers(form):
            return
        self._set_error("")

        save_button = self.query_one("#btn-save", Button)
        cancel_button = self.query_one("#btn-cancel", Button)
        save_button.disabled = True
        cancel_button.disabled = True
        save_button.label = "保存中..."
        try:
            # 保存前重取：弹窗打开期间别的端可能改了同一份配置（F4）。
            # 以最新值为基底，表单里编辑过的字段覆盖它。
            session_id = self._agent.get("session_id") or ""
            agent_id = self._agent.get("agent_id") or ""
            latest = self._raw_config
            if session_id and agent_id:
                try:
                    fetched = await self._api.get_agent_config_content(
                        session_id, agent_id
                    )
                    if fetched:
                        latest = fetched
                except Exception:
                    latest = self._raw_config

            payload = build_config_content(latest, form, self._available_skills)
            await self._api.update_agent_config(
                session_id, agent_id, {"config_content": payload}
            )
        except Exception:
            save_button.disabled = False
            cancel_button.disabled = False
            save_button.label = "保存"
            self._set_error("保存配置失败，请重试。")
            return

        self.dismiss(
            {
                "action": "save_config",
                "agent_id": self._agent.get("agent_id"),
                "session_id": self._agent.get("session_id"),
                "provider": form.get("provider") or "",
                "model": form.get("model") or "",
                "config": build_config_content(latest, form, self._available_skills),
            }
        )

    def on_unmount(self) -> None:
        """关闭 HTTP 客户端（失败不影响退出）。"""
        try:
            import asyncio

            asyncio.ensure_future(self._api.close())
        except Exception:
            pass
