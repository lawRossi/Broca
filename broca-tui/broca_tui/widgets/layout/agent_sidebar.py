"""左侧 Agent 侧栏（从 widgets/agent_sidebar.py 拆出）。"""

from __future__ import annotations

from typing import Any, Dict, Optional

from textual.app import ComposeResult
from textual.containers import Horizontal, ScrollableContainer, Vertical
from textual.widget import Widget
from textual.widgets import Button, Label, Static

from broca_tui.stores.agent_store import AgentStore
from broca_tui.widgets.common.slots import attach_extension_slot, detach_extension_slot
from broca_tui.widgets.dialogs.agent_config import AgentConfigDialog
from broca_tui.widgets.layout.agent_card import AgentCard
from broca_tui.widgets.layout.agent_filter_menu import AgentFilterMenu


class AgentSidebar(Widget):
    """Left sidebar showing agent list and management."""

    def __init__(self, store: Optional[AgentStore] = None, **kwargs):
        """Initialize agent sidebar.

        Args:
            store: AgentStore instance
        """
        super().__init__(**kwargs)
        self._store = store or AgentStore()
        self._session_id: str = ""
        # 当前会话的 workspace。Agent 字典本身**不含** workspace（后端 Agent DB
        # 模型没有这个字段），而配置弹窗的 `/tools` `/skills` 取数必须带上它才能
        # 并入 workspace 级自定义工具 / skill —— 由 ChatScreen 从会话信息里透传。
        self._workspace: str = ""
        self._polling: bool = False
        self._poll_timer: Optional[Any] = None

    def set_workspace(self, workspace: str) -> None:
        """Set the session workspace (used to scope the config dialog's tool/skill lists).

        Args:
            workspace: Session workspace path (may be empty → no workspace scope)
        """
        self._workspace = workspace or ""

    def compose(self) -> ComposeResult:
        """Create the sidebar layout."""
        # NOTE: sidebar width is controlled by the outer Widget's .sidebar class in TCSS.
        # The inner Vertical must NOT carry the .sidebar class, otherwise it gets
        # width: 25% of the outer 25%, becoming only 6.25% of the screen.
        with Vertical():
            # Agent 可见性下拉菜单（Web 的 🎛️ dropdown 等价物）。
            # 放在 Vertical 的**首位**是有意的：`overlay: screen` 的浮层仍然按流式位置
            # 摆放，首位意味着它的流式原点恒为容器内容区左上角，`_place_at` 因此能
            # 直接把「想要的绝对位置」换算成 offset，不必等一帧布局再回填。
            # 默认 display: none，不参与布局也不可见。
            yield AgentFilterMenu(id="agent-filter-menu")

            # Title bar（只保留过滤按钮，图标与 Web 一致：🎛️）
            with Horizontal(classes="sidebar-title-bar"):
                yield Label("Session Agents", classes="sidebar-title")
                yield Button("🎛️", id="btn-filter-agents", classes="icon-button")

            # Agent list (scrollable)
            with ScrollableContainer(id="agent-list", classes="agent-list"):
                yield Static("Loading agents...", classes="loading")

            # 扩展 `left` 槽（Phase 3）：插件往左栏底部注入卡片。
            # 空容器高度为 0 —— 但这**依赖 `theme/app.tcss` 的 `.left-slot { height: auto }`**：
            # Vertical 默认 `height: 1fr`，漏了那条 CSS 空槽就会和 #agent-list 平分侧栏
            # 高度，列表只剩半屏（表现为「侧栏只有 1~2 张 Agent 卡片」）。
            # 见 tests/test_agent_sidebar_height.py。
            yield Vertical(id="left-slot", classes="left-slot")

    def on_mount(self) -> None:
        """Register store callback and start polling after mount."""
        # 监听 store 变化（来自 ChatScreen 的即时状态更新），实时重渲染
        self._store.on_change(self._render_agents)
        attach_extension_slot(self, "left", "#left-slot")
        if self._session_id:
            self._start_polling()



    async def load_agents(self, session_id: str):
        """Load agents for a session.

        Args:
            session_id: Session ID
        """
        self._session_id = session_id
        await self._store.fetch_agents(session_id)
        self._render_agents()
        self._start_polling()

    def _start_polling(self):
        """Start periodic agent list refresh (10s interval)."""
        if self._polling or not self._session_id:
            return
        self._polling = True
        self._poll_timer = self.set_interval(10, self._poll_agents)

    def _stop_polling(self):
        """Stop agent polling."""
        self._polling = False
        if self._poll_timer:
            try:
                self._poll_timer.stop()
            except Exception:
                pass
            self._poll_timer = None

    async def _poll_agents(self):
        """Poll agents from API and re-render."""
        if not self._session_id:
            return
        try:
            await self._store.fetch_agents(self._session_id)
            self._render_agents()
        except Exception:
            pass

    def _ordered_agents(self) -> list[Dict[str, Any]]:
        """Agent 列表按「主 Agent 置顶」排序（同 Web 的 ``sortedAgents``）。"""
        agents = list(self._store.agents)
        main_id = self._store.current_agent_id
        if main_id:
            agents.sort(key=lambda a: a.get("agent_id") != main_id)
        return agents

    def _render_agents(self):
        """Render or update the agent list.

        Only rebuilds the DOM for structural changes (agent added/removed).
        For status-only changes, updates the existing AgentCards in-place.
        """
        try:
            container = self.query_one("#agent-list", ScrollableContainer)
        except Exception:
            return

        agents = self._ordered_agents()
        self._sync_filter_menu()
        existing_cards = list(container.children)

        # If card count matches, update in-place (avoid flickering)
        if len(existing_cards) == len(agents) and all(
            isinstance(c, AgentCard) for c in existing_cards
        ):
            # 上面的 len() 相等分支保证等长，strict=True 让「不等长」立刻炸而不是静默截断
            for card, agent in zip(existing_cards, agents, strict=True):
                card._agent = agent  # Update the underlying data
                card._update_status_display()
            return

        # Structural change: full rebuild
        container.remove_children()

        if not agents:
            container.mount(Static("No agents available", classes="empty-state"))
            return

        for agent in agents:
            card = AgentCard(agent)
            container.mount(card)

    def on_button_pressed(self, event: Button.Pressed) -> None:
        """Handle button presses (non-abort buttons only; abort is handled by AgentCard)."""
        button_id = event.button.id or ""

        if button_id == "btn-filter-agents":
            self._toggle_filter_menu()

    def on_unmount(self) -> None:
        """Clean up on unmount（含摘掉扩展 left 槽的容器登记）。"""
        detach_extension_slot(self, "left")
        self._stop_polling()

    def on_agent_card_clicked(self, event: AgentCard.Clicked) -> None:
        """Handle agent card click to show config dialog.

        Args:
            event: Clicked event with agent_id
        """
        agent = self._store.get_agent(event.agent_id)
        if agent:
            self.run_worker(self._show_config_dialog(agent))

    async def _show_config_dialog(self, agent: Dict[str, Any]):
        """Show the agent config edit dialog and handle save via API.

        Args:
            agent: Agent dict
        """
        # 优先用本地 store 中已保存的配置（_apply_saved_config 更新后的数据），
        # 没有时才从 API 拉取（首次打开）。
        agent_config = agent.get("agent_config")
        if agent_config is None:
            from broca_tui.api.session import SessionAPI

            api = SessionAPI()
            try:
                config_data = await api.get_agent_config(
                    self._session_id, agent.get("agent_id", "")
                )
                agent_config = config_data.get("config_content", {})
            except Exception:
                agent_config = {}
            finally:
                await api.close()

        # `session_id` 必须带上：弹窗里「保存前重取最新服务端配置」和
        # `/tools` `/skills` 的取数都按 session 定位。
        # `workspace` 也必须带上：Agent 字典本身不含 workspace（后端 Agent DB 模型
        # 没有这个字段），缺了它 `/tools` `/skills` 就不带 `?workspace=`，workspace
        # 级自定义工具与 skill（`{ws}/.broca/tools.py` / `{ws}/skills`）会从列表里消失。
        agent_with_config = {
            **agent,
            "session_id": agent.get("session_id") or self._session_id,
            "workspace": agent.get("workspace") or self._workspace,
            "agent_config": agent_config,
        }
        dialog = AgentConfigDialog(agent_with_config)
        result = await self.app.push_screen_wait(dialog)
        if result and result.get("action") == "save_config":
            # 弹窗仅在保存成功后关闭（真正的 API 保存在弹窗内完成），
            # 此处只需同步本地 store 并给出提示。
            self._apply_saved_config(result)

    def _apply_saved_config(self, config_data: Dict[str, Any]) -> None:
        """保存成功回调：更新本地 store 并提示。

        实际的 API 保存由 AgentConfigDialog 完成（保证保存失败时不关闭弹窗），
        这里只负责同步本地缓存与用户提示。

        Args:
            config_data: Dict with agent_id, provider, model, config(parsed dict)
        """
        agent_id = config_data.get("agent_id", "")
        provider = config_data.get("provider", "")
        model = config_data.get("model", "")
        parsed_config = config_data.get("config") or {}
        if not isinstance(parsed_config, dict):
            parsed_config = {}

        # 同步更新本地 store
        agent = self._store.get_agent(agent_id)
        if agent:
            agent["provider"] = provider
            agent["model"] = model
            agent["agent_config"] = parsed_config
            self._store._notify_change()

        self.notify(
            "已保存，重启后生效",
            severity="information",
            timeout=5,
            markup=False,
        )

    # ------------------------------------------------------------------
    # Agent 可见性过滤下拉（对齐 Web 的 🎛️ dropdown）
    # ------------------------------------------------------------------

    def _filter_menu(self) -> Optional[AgentFilterMenu]:
        """取下拉菜单控件（未挂载时返回 None）。"""
        try:
            return self.query_one("#agent-filter-menu", AgentFilterMenu)
        except Exception:
            return None

    def _toggle_filter_menu(self) -> None:
        """🎛️ 按钮：菜单开着就收起，否则在按钮下方展开。"""
        menu = self._filter_menu()
        if menu is None:
            return
        if menu.display:
            menu.close(restore_focus=False)
        else:
            self._open_filter_menu(menu)

    def watch_display(self, display: bool) -> None:
        """侧栏被隐藏（``Ctrl+L`` / 窄屏断点重排）时收起下拉。

        浮层是 ``overlay: screen`` 的，父容器隐藏后焦点可能还留在看不见的菜单上，
        键盘输入会全部喂给一个用户看不见的控件。

        Args:
            display: 侧栏是否可见
        """
        if display:
            return
        menu = self._filter_menu()
        if menu is not None:
            menu.close(restore_focus=False)

    def _open_filter_menu(self, menu: AgentFilterMenu) -> None:
        """按触发按钮的位置展开菜单（无 Agent 时不展开，与 Web 的 ``v-if`` 一致）。

        Args:
            menu: 下拉菜单控件
        """
        agents = self._ordered_agents()
        if not agents:
            return
        button = self.query_one("#btn-filter-agents", Button)
        title_bar = self.query_one(".sidebar-title-bar", Horizontal)
        menu.open(
            agents,
            self._store.visible_agent_ids,
            trigger=button,
            anchor_right=button.region.right,
            # 按钮在标题栏里垂直居中（region 高度可能小于标题栏），锚点取两者下边界，
            # 菜单才会紧贴标题栏掉下来、不压住标题文字
            anchor_top=max(button.region.bottom, title_bar.region.bottom),
        )

    def _sync_filter_menu(self) -> None:
        """把 store 的最新 Agent 列表 / 可见性同步给打开着的菜单。"""
        menu = self._filter_menu()
        if menu is not None and menu.display:
            menu.sync_state(self._ordered_agents(), self._store.visible_agent_ids)

    def on_agent_filter_menu_toggled(self, event: AgentFilterMenu.Toggled) -> None:
        """勾选一行 → 立刻生效（与 Web 一样没有「确定」按钮）。

        Args:
            event: 勾选变化事件，带新的可见 Agent id 列表
        """
        event.stop()
        self._store.set_visible_agent_ids(event.visible_ids)

    def on_agent_filter_menu_closed(self, event: AgentFilterMenu.Closed) -> None:
        """菜单收起：Esc 收起时把焦点还给触发按钮。

        Args:
            event: 收起事件
        """
        event.stop()
        if not event.restore_focus:
            return
        try:
            self.query_one("#btn-filter-agents", Button).focus()
        except Exception:
            pass

    def update_agent_status(self, agent_id: str, status: str):
        """Update an agent's status display.

        Args:
            agent_id: Agent ID
            status: New status
        """
        if self._store:
            self._store.update_agent_status(agent_id, status)
            self._render_agents()

    def on_mount_extra(self) -> None:
        """Set up after mount (extra setup for subclasses)."""
        if self._store:
            self._store.on_change(self._render_agents)
