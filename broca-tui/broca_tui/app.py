"""
Broca TUI - Terminal User Interface for Broca Agent Framework

Main application entry point using the Textual framework.
"""

import asyncio
import logging
import warnings
from pathlib import Path
from typing import Callable, Optional

from textual.app import App
from textual.binding import Binding
from textual.events import AppBlur, AppFocus, Event
from textual.reactive import reactive

from broca_tui.api.client import APIClient
from broca_tui.api.session import SessionAPI
from broca_tui.config import (
    get_config,
    get_extension_cache_path,
    get_preferences,
    update_preferences,
)
from broca_tui.core.landing import Landing, decide_landing, extract_session_ids
from broca_tui.core.terminal_logs import terminal_output_guard
from broca_tui.plugins import TuiExtensionHost
from broca_tui.screens.chat import ChatScreen
from broca_tui.screens.crew_executions import CrewExecutionsScreen
from broca_tui.screens.session_list import SessionListScreen
from broca_tui.screens.settings import SettingsScreen
from broca_tui.theme import tokens as theme_tokens
from broca_tui.theme.runtime import ThemeRuntime
from broca_tui.widgets.common.focus_origin import KEYBOARD_FOCUS_CLASS, FocusOrigin

# Suppress aiohttp resource warnings on app exit.
# We close sessions cleanly in _quit(), but some short-lived or leftover sessions
# can trigger "Unclosed client session/connector" during GC.
# These are harmless since the process is terminating.
warnings.filterwarnings(
    "ignore", category=ResourceWarning, message=".*[Uu]nclosed.*", append=False
)


class BrocaTUIApp(App):
    """Main Broca TUI application."""

    TITLE = "Broca"
    SUB_TITLE = "Agent Framework Terminal UI"

    # CSS_PATH must be set as a CLASS variable.
    # Setting it in __init__ has no effect because Textual reads it
    # during super().__init__() which runs before instance attribute assignment.
    # Textual（含 8.x）不支持 @import / 跨文件 CSS 变量，
    # 所以主题变量直接合并在 app.tcss 里。
    CSS_PATH = str(Path(__file__).parent / "theme" / "app.tcss")

    # Global key bindings
    BINDINGS = [
        Binding("ctrl+c", "quit_app", "退出", priority=True),
        Binding("ctrl+s", "go_to_sessions", "会话列表", priority=False),
        # 设置入口不依赖 header 图标、也不依赖鼠标（G8 / F5）；priority=True
        # 保证输入框/弹窗获得焦点时依然可达。
        Binding("ctrl+comma", "open_settings", "设置", priority=True),
        Binding("question_mark", "show_help", "帮助", priority=False),
    ]

    # Connection state reactive
    connection_status = reactive("disconnected")

    def __init__(
        self,
        session_id: Optional[str] = None,
        *,
        theme_runtime_factory: Optional[Callable[["BrocaTUIApp"], ThemeRuntime]] = None,
        **kwargs,
    ):
        """Initialize the TUI application.

        Args:
            session_id: Optional session ID to navigate to directly.
            theme_runtime_factory: Optional factory building the theme runtime.
                ``None`` builds the production one (读真实偏好 + 探测真实终端）。
                测试注入假探测 / 临时偏好目录，从而完全不碰终端。
        """
        super().__init__(**kwargs)
        self._config = get_config()
        self._session_id = session_id
        self._runner_stopped = False

        # 焦点来源（键盘 / 指针）：鼠标点击给的焦点不留「跟 hover 一样」的高亮。
        # 机制见 widgets/common/focus_origin.py，样式门禁见 theme/app.tcss 文件头规则 5。
        self._focus_origin = FocusOrigin()

        # 主题：注册 broca-light / broca-dark 并按落盘偏好应用。
        # 注册必须在挂载（stylesheet 解析）之前完成，否则 `.tcss` 里的 `$broca-*`
        # 会被当成未定义变量；__init__ 就是最早的可注入点。
        # 终端探测与字节流包装推迟到 run()（见 run 的 docstring）。
        self._theme_runtime = (
            theme_runtime_factory(self) if theme_runtime_factory else ThemeRuntime(self)
        )

        # 插件宿主：**只装配、不联网**（发现/同步在 on_mount 的 worker 里）。
        # HTTP 端口与主题管理器在这里注入，所以 plugins/ 既不 import api/ 也不认识
        # ThemeRuntime（依赖方向由 tests/test_architecture.py 守卫）。
        self._extensions = TuiExtensionHost(
            self,
            cache_path=get_extension_cache_path(),
            http_factory=APIClient,
            theme_manager=self._theme_runtime.manager,
        )
        # 服务基址给插件拼 WebSocket 地址用（TUI 本机 loopback 免鉴权，令牌留空）
        self._extensions.context_options["api_base_url"] = self._config.api_server_url

    @property
    def theme_runtime(self) -> ThemeRuntime:
        """主题运行时（设置屏与测试的唯一入口）。"""
        return self._theme_runtime

    @property
    def extensions(self) -> TuiExtensionHost:
        """插件宿主（界面挂载点 / 设置屏的唯一入口）。"""
        return self._extensions

    def get_theme_variable_defaults(self) -> dict[str, str]:
        """``$broca-*`` 的兜底值（当前主题不是 broca-* 时也不会解析失败）。"""
        return theme_tokens.default_variable_defaults()

    def run(self, *args, **kwargs):  # noqa: ANN002, ANN401 - 透传 Textual 签名
        """启动前完成终端探测 + 日志隔离 + 运行期跟随接线。

        时序是硬约束：``linux_driver.run_input_thread`` 里 ``feed = parser.feed``
        是提前绑定的，晚于 ``super().run()`` 就包不上（G7 / F11）。``run_test()``
        不经过本方法，因此 headless 测试不会写终端、不探测、不改日志去向。

        日志隔离（``terminal_output_guard``）同样是硬需求：Textual 接管终端后，
        loguru 的 stderr sink / stdlib lastResort / asyncio 的
        "Unclosed client session" 都会直接打在界面上。guard 在 ``super().run()``
        返回（或抛异常）后还原，命令行后续输出不受影响。
        """
        try:
            self._theme_runtime.start_terminal_session()
        except Exception:
            # 主题只是外观：任何问题都不能挡住 TUI 启动（G7 / F4）
            pass
        with terminal_output_guard():
            return super().run(*args, **kwargs)


    def on_mount(self) -> None:
        """Called when the app is mounted."""
        self.title = self.TITLE
        self.sub_title = self.SUB_TITLE
        # 落地决策要读会话列表（可能要发一次请求），放到 worker 里跑，
        # 避免 on_mount 同步阻塞首帧渲染。
        self.run_worker(self._resolve_landing(), group="landing", exclusive=True)
        # 扩展状态同步 + 激活同样不能挡住首帧：后端不可达时要降级到缓存并继续启动。
        self.run_worker(self._bootstrap_extensions(), group="extensions", exclusive=True)

    async def _bootstrap_extensions(self) -> None:
        """同步扩展状态并激活已启用的扩展（任何异常都不影响 TUI 启动）。

        顺序是契约：**先 sync 拿到真源，再按真源激活**。sync 失败时宿主回落缓存并
        标记 ``synced=False``（界面据此提示「扩展状态未同步」），而不是静默全开。
        """
        try:
            await self._extensions.sync()
        except Exception:
            pass
        try:
            self._extensions.activate_enabled()
        except Exception:
            pass

    async def _load_available_session_ids(self) -> list[str] | None:
        """取「当前可用会话 id」列表；取不到时返回 ``None``（表示**未知**）。

        注意与「空列表」的区别：``[]`` 表示后端明确说没有会话，
        ``None`` 表示本次没查到（网络/服务异常），此时不应做二次猜测。
        """
        api = SessionAPI()
        try:
            payload = await api.list_sessions(skip=0, limit=50)
        except Exception:
            return None
        finally:
            try:
                await api.close()
            except Exception:
                pass
        return extract_session_ids(payload)

    async def _decide_landing(self, *, requested: Optional[str]) -> tuple[Landing, bool]:
        """跑一次落地决策（启动与「空态刷新」共用这一处）。

        Args:
            requested: ``--session`` 指定的 id；空态刷新时传 ``None``（不做二次猜测）。

        Returns:
            ``(landing, fetched)``。``fetched=False`` 表示这次**没拿到**会话列表
            （网络/服务异常），调用方不该把「查不到」当成「没有会话」提示用户。
        """
        available = await self._load_available_session_ids()
        landing = decide_landing(
            requested=requested,
            last_session_id=get_preferences().last_session_id,
            available_session_ids=available,
        )
        if landing.clear_last_session:
            # 记录指向的会话已经被删除 → 清掉，避免下次再探测一遍
            try:
                update_preferences(last_session_id=None)
            except Exception:
                # 偏好写盘失败不影响落点决策
                pass
        return landing, available is not None

    async def _resolve_landing(self) -> None:
        """三态落地：``--session`` 直达 → 上次会话 → 第一个会话 → 空态。

        语义与 Web ``stores/sessionLanding.ts`` 等价（本地记录在 ``tui.json``）。
        """
        landing, _ = await self._decide_landing(requested=self._session_id)
        if landing.should_open:
            self._open_chat(landing.session_id)
            return

        # 没有任何可用会话（或 --session 指向已删除会话）：
        # 落在 chat 页的空态上，给「新建会话」入口，而不是白屏或会话列表。
        self.push_screen(ChatScreen(session_id="", empty_state=True))

    def refresh_landing(self) -> None:
        """空态页的「刷新」（header 的 🔄）：重新跑一次落地决策。

        空态页没有 session_id，没有 store 可重连、也没有三栏控件，所以「刷新」
        只能刷新**数据来源**：再问一次后端有没有可用会话（用户可能在别处刚建好）。

        与启动时的落地决策差两点：用 ``switch_screen`` **替换**空态页（否则空态
        一直压在栈底），并且结果没变化时给一句提示——用户点了按钮必须有反馈。
        """
        self.run_worker(self._refresh_landing(), group="landing", exclusive=True)

    async def _refresh_landing(self) -> None:
        landing, fetched = await self._decide_landing(requested=None)
        if landing.should_open:
            self.switch_screen(self._make_chat_screen(landing.session_id))
            return
        if not fetched:
            # 「查不到」≠「没有会话」：一次网络抖动不该告诉用户「你没有会话」
            self.notify(
                "刷新失败：拿不到会话列表（后端可能不可用）",
                severity="warning",
                timeout=5,
                markup=False,
            )
            return
        self.notify("仍然没有可用的会话", severity="information", timeout=3, markup=False)

    async def on_event(self, event: Event) -> None:
        """在 Textual 转发输入事件**之前**刷新「焦点来源」标记类。

        顺序是硬约束：``MouseDown`` 的 ``set_focus()`` 发生在
        ``super().on_event()`` 内部，标记类必须已经先摘掉；晚一步就会先用键盘
        样式画一帧焦点高亮（点击时闪一下）。

        只做一件事：把 ``-kbd-nav`` 挂在 App 上，供 ``theme/app.tcss``
        里的 ``App.-kbd-nav …:focus`` 规则判定「该不该画焦点高亮」。
        """
        changed = self._focus_origin.feed(event)
        if changed is not None:
            self.set_class(changed, KEYBOARD_FOCUS_CLASS)
        await super().on_event(event)

    async def _on_app_focus(self, event: AppFocus) -> None:
        """Terminal 窗口恢复焦点（从其他 App 切回来）。

        这也是**不支持 ``CSI ? 2031`` 的终端**的降级路径：用户切走 → 改配色 →
        切回，这里重探一次（带冷却，见 ``ThemeRuntime.reprobe``）。
        放在 App 层而不是 ChatScreen：设置屏/会话列表上同样要能重探。
        """
        await super()._on_app_focus(event)
        self._reprobe_theme()
        from broca_tui.screens.chat import ChatScreen

        if isinstance(self.screen, ChatScreen):
            self.screen.on_terminal_focus()

    def _reprobe_theme(self) -> None:
        """按当时状态重探主题；任何异常都不影响焦点处理。"""
        try:
            self._theme_runtime.reprobe(trigger="app_focus")
        except Exception:  # pragma: no cover - 主题问题不能打断 UI
            pass

    async def _on_app_blur(self, event: AppBlur) -> None:
        """Terminal 窗口失去焦点（切到其他 App）。"""
        await super()._on_app_blur(event)
        from broca_tui.screens.chat import ChatScreen
        if isinstance(self.screen, ChatScreen):
            self.screen.on_terminal_blur()

    def on_session_list_screen_session_selected(self, event):
        """Handle session selection from SessionListScreen."""
        self._open_chat(event.session_id)

    def _make_chat_screen(
        self, session_id: str, execution_id: Optional[str] = None
    ) -> ChatScreen:
        """Create a ChatScreen instance.

        Args:
            session_id: Session ID
            execution_id: Optional execution ID for filtering

        Returns:
            ChatScreen instance
        """
        return ChatScreen(session_id=session_id, execution_id=execution_id)

    def _make_crew_screen(self, session_id: str) -> CrewExecutionsScreen:
        """Create a CrewExecutionsScreen instance.

        Args:
            session_id: Session ID

        Returns:
            CrewExecutionsScreen instance
        """
        return CrewExecutionsScreen(session_id=session_id)

    def _open_chat(self, session_id: str, execution_id: Optional[str] = None):
        """Open a chat screen for a session.

        「上次会话」的记录发生在 ``ChatScreen.on_mount``（唯一入口），
        这样从会话列表、空态新建、落地决策三条路径都会记到，不会漏。

        Args:
            session_id: Session ID
            execution_id: Optional execution ID for filtering
        """
        screen = self._make_chat_screen(session_id, execution_id)
        self.push_screen(screen)

    def _open_crew_screen(self, session_id: str):
        """Open a crew execution screen for a session.

        Args:
            session_id: Session ID
        """
        screen = self._make_crew_screen(session_id)
        self.push_screen(screen)

    def _pop_to_sessions(self):
        """Pop back to session list screen."""
        # Find session_list screen in the stack
        for screen in self.screen_stack:
            if screen.name == "session_list" or isinstance(screen, SessionListScreen):
                return

        # Not found, push a new one
        self.push_screen(SessionListScreen())

    def action_go_to_sessions(self) -> None:
        """Navigate to session list."""
        # Only works if we're not already on session list
        current = self.screen
        if isinstance(current, SessionListScreen):
            return
        if hasattr(current, "disconnect_all"):

            async def _go():
                await current.disconnect_all()
                self.pop_screen()

            asyncio.create_task(_go())
        else:
            self.pop_screen()

    async def _quit(self):
        """Internal async quit routine with proper error handling."""
        logger = logging.getLogger(__name__)

        current_screen = self.screen

        # 1. Disconnect Socket.IO
        if hasattr(current_screen, "disconnect_all"):
            try:
                await current_screen.disconnect_all()
            except Exception as e:
                logger.warning(f"断开 Socket 连接失败: {e}")

        # 2. Close all API sessions — check all possible store/API attribute names
        # (avoids "Unclosed client session" warnings on exit)
        stores_to_close = []
        for attr_name in (
            "_chat_store",
            "_agent_store",
            "_store",
            "_session_store",
            "_crew_store",
            "_api",
        ):
            obj = getattr(current_screen, attr_name, None)
            if obj and hasattr(obj, "close"):
                stores_to_close.append(obj)

        for store in stores_to_close:
            try:
                await store.close()
            except Exception as e:
                logger.warning(f"关闭 {type(store).__name__} API 失败: {e}")

        # 3. 停用全部扩展：撤 widget / 停定时器 / 注销主题与 on_dispose 回调
        try:
            self._extensions.dispose()
        except Exception as e:
            logger.warning(f"停用扩展失败: {e}")

        self.exit()

    def action_quit_app(self) -> None:
        """Handle Ctrl+C / global quit."""
        asyncio.create_task(self._quit())

    def action_show_help(self) -> None:
        """Show help screen."""
        pass

    def action_open_settings(self) -> None:
        """打开/关闭设置屏（``ctrl+,``）。

        已在设置屏时再按一次就关掉：`ctrl+,` 既是入口也是出口，
        这样「手滑多按一次」不会叠出一摞设置屏。
        """
        current = self.screen
        if isinstance(current, SettingsScreen):
            self.pop_screen()
            return
        self.push_screen(SettingsScreen())

    def get_config(self):
        """Get the application configuration."""
        return self._config


def main():
    """Entry point for running the TUI."""
    import argparse

    parser = argparse.ArgumentParser(description="Broca TUI")
    parser.add_argument("--session", "-s", help="Session ID to open directly")
    parser.add_argument("--server", help="Socket.IO server URL")
    args = parser.parse_args()

    app = BrocaTUIApp(session_id=args.session)
    app.run()


if __name__ == "__main__":
    main()
