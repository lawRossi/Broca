"""Headless（Textual Pilot）冒烟回归 —— TUI 主流程功能不回退的门禁。

背景：``textual`` 升级到 8.x 后，若干变化是**静默**的，纯单元测试查不出来：

- ``Select.BLANK`` 改名 ``Select.NULL``；旧名不再抛 AttributeError，而是解析到
  新增的 ``Widget.BLANK = False`` → "未选择" 判断永远失效，会把 NoSelection
  哨兵对象当成真实 provider/model 塞进请求体（JSON 序列化直接失败）。
- 切屏新增 50ms 延迟、``dismiss`` 语义调整 → 模态框流程（权限/问答/新建会话）
  可能"点了没反应"。
- DOM 弱引用、文本选择、resize 时序调整 → 布局可能塌陷。

因此这里用真实 ``App`` + ``Pilot`` 驱动完整界面（REST/Socket 由 conftest 的
``offline_backend`` 离线桩替代），断言"用户能看到 / 能点到 / 数据能到后端"。

注意：Textual 8 起 ``push_screen`` 后 DOM 不是立刻可用（新增 50ms 切屏延迟），
所以所有断言都通过 ``_wait_widget`` 等待，而不是假设同步挂载完成。
"""

from __future__ import annotations

import ast
from pathlib import Path

import pytest
from textual.widgets import Input, Label, Select

from broca_tui.app import BrocaTUIApp
from broca_tui.screens.chat import ChatScreen
from broca_tui.screens.crew_executions import CrewExecutionsScreen
from broca_tui.screens.session_list import CreateSessionDialog, SessionListScreen
from broca_tui.widgets.common.select_utils import is_null, select_value_or_none
from broca_tui.widgets.dialogs.permission_dialog import PermissionDialog
from broca_tui.widgets.message.diff_viewer import DiffViewer
from broca_tui.widgets.message.turn_card import TurnCard

pytestmark = pytest.mark.asyncio


# ============================================================================
# 工具函数
# ============================================================================


async def _wait_for(pilot, predicate, attempts: int = 60) -> bool:
    """Pump Textual's event loop until predicate() is true."""
    for _ in range(attempts):
        if predicate():
            return True
        await pilot.pause(0.05)
    return predicate()


async def _wait_widget(pilot, selector: str, scope=None, attempts: int = 60):
    """等待（并返回）第一个匹配 selector 的 widget。"""
    for _ in range(attempts):
        target = scope if scope is not None else pilot.app.screen
        found = target.query(selector)
        if len(found) > 0:
            return found.first()
        await pilot.pause(0.05)
    raise AssertionError(f"等待超时：{selector} 未出现（scope={type(scope).__name__}）")


async def _wait_top_screen(pilot, screen, attempts: int = 60):
    """等待**指定实例**成为栈顶（且已挂载）。

    为什么需要它：Task 1.3 之后落地本身就会 push 一个 ``ChatScreen``，
    只按类型等（``_wait_screen``）可能返回落地那一层，随后对它的 store 打桩
    就落到了错误的实例上——断言会以「没有回传」的形式静默失败。
    """
    for _ in range(attempts):
        if pilot.app.screen is screen and len(screen.children) > 0:
            return screen
        await pilot.pause(0.05)
    raise AssertionError(
        f"等待超时：栈顶是 {type(pilot.app.screen).__name__}，期望指定实例 {type(screen).__name__}"
    )


async def _wait_screen(pilot, screen_type, attempts: int = 60):
    """等待顶层 screen 变成指定类型（且其 DOM 至少有一个子节点）。"""
    for _ in range(attempts):
        screen = pilot.app.screen
        if isinstance(screen, screen_type) and len(screen.children) > 0:
            return screen
        await pilot.pause(0.05)
    raise AssertionError(
        f"等待超时：当前 screen 是 {type(pilot.app.screen).__name__}，期望 {screen_type.__name__}"
    )


# ============================================================================
# 1. App 启动落点（chat）+ 显式导航到会话列表
#
# Task 1.3 之后 ``broca tui`` 裸启动落在 **chat 页**（G1），会话列表不再是入口。
# 所以本文件里所有「会话列表」断言都改成**显式导航**（两次 push 都要断言），
# 断言本身一条不删——只把「裸启动即列表」这个前提换掉。
# ============================================================================


class TestAppBoot:
    async def test_bare_launch_lands_on_chat(self, offline_backend):
        """裸启动（无参数）直接落在 chat 页，不再是会话列表（G1）。"""
        app = BrocaTUIApp()
        async with app.run_test(size=(140, 45)) as pilot:
            chat = await _wait_screen(pilot, ChatScreen)
            # 三栏与输入框都在（Phase 2 再改布局，这里先钉住「不是会话列表」）
            for selector in ("#chat-header", "#message-list", "#chat-input"):
                await _wait_widget(pilot, selector, chat)
            assert not isinstance(app.screen, SessionListScreen)
            # 落点来自会话列表的第一个会话（无 --session、无上次会话记录时）
            assert await _wait_for(
                pilot, lambda: chat._chat_store.session_id == "sess-alpha"
            ), f"落点会话异常: {chat._chat_store.session_id!r}"

    async def test_app_boots_to_session_list(self, offline_backend):
        """显式导航到会话列表后，卡片与计数按后端数据渲染。"""
        app = BrocaTUIApp()
        async with app.run_test(size=(140, 45)) as pilot:
            # 裸启动落在 chat 页 → 显式导航到会话列表（断言语义不变）
            await _wait_screen(pilot, ChatScreen)
            app.push_screen(SessionListScreen())
            screen = await _wait_screen(pilot, SessionListScreen)
            await _wait_widget(pilot, "#session-sess-alpha", screen)
            await _wait_widget(pilot, "#session-sess-beta", screen)

            count = screen.query_one("#session-count", Label)
            assert "2" in str(count.render()), f"会话计数异常: {count.render()!r}"
            assert offline_backend.called("/session/sessions")

    async def test_session_card_shows_key_fields(self, offline_backend):
        """卡片包含名称、ID、工作空间、时间、Runner 状态与操作按钮。"""
        app = BrocaTUIApp()
        async with app.run_test(size=(140, 45)) as pilot:
            # 裸启动落在 chat 页 → 显式导航到会话列表（断言语义不变）
            await _wait_screen(pilot, ChatScreen)
            app.push_screen(SessionListScreen())
            screen = await _wait_screen(pilot, SessionListScreen)
            await _wait_widget(pilot, "#session-sess-alpha", screen)
            await pilot.pause()

            card = screen.query_one("#session-sess-alpha")
            texts = " ".join(str(w.render()) for w in card.query(Label))
            assert "Alpha 会话" in texts
            assert "ID: sess-alpha" in texts
            # workspace 列显示会话的真实目录（卡片按 20 列截断；样本会随 cwd
            # 重定位到临时项目下，所以这里按当前项目前缀断言，而不是写死 /tmp）
            from broca_tui.config import current_workspace

            assert f"📁 {current_workspace()[:20]}..." in texts

            # Runner 控制 + 删除按钮都在
            assert len(card.query("#runner-sess-alpha")) > 0
            assert len(card.query("#delete-sess-alpha")) > 0

    async def test_search_filters_session_cards(self, offline_backend):
        """搜索框输入关键词 → 只保留匹配的会话。"""
        app = BrocaTUIApp()
        async with app.run_test(size=(140, 45)) as pilot:
            # 裸启动落在 chat 页 → 显式导航到会话列表（断言语义不变）
            await _wait_screen(pilot, ChatScreen)
            app.push_screen(SessionListScreen())
            screen = await _wait_screen(pilot, SessionListScreen)
            await _wait_widget(pilot, "#session-sess-alpha", screen)

            search = screen.query_one("#search-input", Input)
            search.value = "Beta"
            assert await _wait_for(
                pilot, lambda: len(screen.query("#session-sess-alpha")) == 0
            ), "搜索未生效：Alpha 卡片没有被过滤掉"
            await _wait_widget(pilot, "#session-sess-beta", screen)


# ============================================================================
# 2. 新建会话对话框 —— Select.NULL 哨兵（Textual 8 破坏性变更）
# ============================================================================


class TestCreateSessionDialog:
    async def _open_dialog(self, pilot) -> tuple[CreateSessionDialog, Select]:
        await pilot.click("#btn-create-session")
        dialog = await _wait_screen(pilot, CreateSessionDialog)
        provider_select = await _wait_widget(pilot, "#input-provider", dialog)
        # 等 provider 列表从后端加载完成（"默认" 之外还有 OpenAI）
        assert await _wait_for(
            pilot, lambda: Select.NULL not in provider_select._legal_values
            or len(provider_select._legal_values) > 1
        ), "provider 选项没有加载"
        return dialog, provider_select

    async def test_unselected_provider_sends_none(self, offline_backend):
        """未选 provider/model（值仍是 Select.NULL）→ 请求体里不能出现哨兵。"""
        app = BrocaTUIApp()
        async with app.run_test(size=(140, 45)) as pilot:
            # 裸启动落在 chat 页 → 显式导航到会话列表（断言语义不变）
            await _wait_screen(pilot, ChatScreen)
            app.push_screen(SessionListScreen())
            await _wait_screen(pilot, SessionListScreen)
            dialog, provider_select = await self._open_dialog(pilot)

            model_select = dialog.query_one("#input-model", Select)
            # 前置条件：两个 Select 都处于 NoSelection 状态
            assert provider_select.value is Select.NULL
            assert is_null(model_select.value)

            dialog.query_one("#input-name", Input).value = "冒烟会话"
            await pilot.click("#btn-create")

            assert await _wait_for(
                pilot,
                lambda: offline_backend.last_payload("/session/sessions", "POST")
                is not None,
            ), "没有向后端提交创建请求"
            payload = offline_backend.last_payload("/session/sessions", "POST")
            assert payload.get("description") == "冒烟会话"
            # 关键断言：哨兵不能被塞进请求体（否则 aiohttp JSON 序列化会炸）
            assert "provider" not in payload
            assert "model" not in payload

    async def test_selecting_provider_loads_models_and_sends_values(
        self, offline_backend
    ):
        """选择 provider → 自动加载 models → 创建请求带上 provider/model。"""
        app = BrocaTUIApp()
        async with app.run_test(size=(140, 45)) as pilot:
            # 裸启动落在 chat 页 → 显式导航到会话列表（断言语义不变）
            await _wait_screen(pilot, ChatScreen)
            app.push_screen(SessionListScreen())
            await _wait_screen(pilot, SessionListScreen)
            dialog, provider_select = await self._open_dialog(pilot)
            model_select = dialog.query_one("#input-model", Select)

            # 赋值成功即证明 "openai" 在合法选项里（否则抛 InvalidSelectValueError）
            provider_select.value = "openai"
            assert await _wait_for(
                pilot, lambda: "gpt-4o-mini" in model_select._legal_values
            ), f"选择 provider 后 model 列表没有加载: {model_select._legal_values}"

            model_select.value = "gpt-4o-mini"
            dialog.query_one("#input-name", Input).value = "指定模型会话"
            await pilot.click("#btn-create")

            assert await _wait_for(
                pilot,
                lambda: offline_backend.last_payload("/session/sessions", "POST")
                is not None,
            )
            payload = offline_backend.last_payload("/session/sessions", "POST")
            assert payload.get("provider") == "openai"
            assert payload.get("model") == "gpt-4o-mini"

    async def test_single_model_provider_is_autofilled(self, offline_backend):
        """provider 只有一个模型 → 选完直接回填（对齐 Web/VS Code 的 ``loadModels``）。

        回归：终端里选完 provider 后 Model 还是个空/「默认」，用户得再点一次
        那个唯一项；与网页/插件的手感不一致。
        """
        offline_backend.models = [{"id": "only-model", "name": "Only Model"}]
        app = BrocaTUIApp()
        async with app.run_test(size=(140, 45)) as pilot:
            await _wait_screen(pilot, ChatScreen)
            app.push_screen(SessionListScreen())
            await _wait_screen(pilot, SessionListScreen)
            dialog, provider_select = await self._open_dialog(pilot)
            model_select = dialog.query_one("#input-model", Select)

            provider_select.value = "openai"
            assert await _wait_for(
                pilot, lambda: not is_null(model_select.value)
            ), "唯一模型没有被自动选上"
            assert select_value_or_none(model_select.value) == "only-model"

            await pilot.click("#btn-create")
            assert await _wait_for(
                pilot,
                lambda: offline_backend.last_payload("/session/sessions", "POST")
                is not None,
            )
            payload = offline_backend.last_payload("/session/sessions", "POST")
            assert payload.get("provider") == "openai"
            assert payload.get("model") == "only-model"


# ============================================================================
# 3. 模态框：权限 / diff 查看器
# ============================================================================


class TestModalScreens:
    async def test_permission_dialog_returns_response(self, offline_backend):
        """权限弹窗（工具权限 4 按钮网格）点"单次允许"后 dismiss 出正确结果。"""
        app = BrocaTUIApp()
        results: list[dict] = []

        async with app.run_test(size=(140, 45)) as pilot:
            # 裸启动落在 chat 页 → 显式导航到会话列表（断言语义不变）
            await _wait_screen(pilot, ChatScreen)
            app.push_screen(SessionListScreen())
            await _wait_screen(pilot, SessionListScreen)

            dialog = PermissionDialog(
                message="写入 /tmp/x.txt",
                request_id="req-1",
                sender_id="agent-main",
                request_type="tool",
            )
            app.push_screen(dialog, callback=lambda r: results.append(r or {}))
            await _wait_screen(pilot, PermissionDialog)
            await _wait_widget(pilot, "#btn-allow-once", dialog)

            await pilot.click("#btn-allow-once")
            assert await _wait_for(pilot, lambda: bool(results)), "弹窗未回传结果"
            assert results[0]["granted"] is True
            assert results[0]["request_id"] == "req-1"
            assert results[0]["session_action"] is None
            assert await _wait_for(pilot, lambda: app.screen is not dialog)

    async def test_diff_viewer_escape_closes(self, offline_backend):
        """DiffViewer 渲染 diff 行并能用 Esc 关闭（切屏延迟后仍生效）。"""
        app = BrocaTUIApp()
        async with app.run_test(size=(140, 45)) as pilot:
            # 裸启动落在 chat 页 → 显式导航到会话列表（断言语义不变）
            await _wait_screen(pilot, ChatScreen)
            app.push_screen(SessionListScreen())
            await _wait_screen(pilot, SessionListScreen)

            diff = "--- a/x.py\n+++ b/x.py\n@@ -1 +1 @@\n-old\n+new"
            viewer = DiffViewer("x.py", diff)
            app.push_screen(viewer)
            await _wait_screen(pilot, DiffViewer)
            await _wait_widget(pilot, ".diff-line", viewer)

            await pilot.press("escape")
            assert await _wait_for(
                pilot, lambda: app.screen is not viewer
            ), "Esc 未能关闭 DiffViewer"


# ============================================================================
# 4. ChatScreen：进入、渲染、发送、权限弹窗联动
# ============================================================================


class TestChatScreenFlows:
    async def test_click_session_card_opens_chat(self, offline_backend):
        """点击会话卡片 → 进入 ChatScreen → 三栏与 TurnCard 渲染完成。"""
        app = BrocaTUIApp()
        async with app.run_test(size=(140, 45)) as pilot:
            # 裸启动落在 chat 页 → 显式导航到会话列表（断言语义不变）
            await _wait_screen(pilot, ChatScreen)
            app.push_screen(SessionListScreen())
            screen = await _wait_screen(pilot, SessionListScreen)
            await _wait_widget(pilot, "#session-sess-alpha", screen)
            await pilot.pause()

            # 点非 session-name 区域（点名字会进入内联重命名）
            await pilot.click("#session-sess-alpha .session-meta")
            chat = await _wait_screen(pilot, ChatScreen)

            area = await _wait_widget(pilot, "#turn-area", chat)
            assert await _wait_for(pilot, lambda: len(area.children) == 2), (
                f"TurnCard 未渲染，children={len(area.children)}"
            )
            assert all(isinstance(c, TurnCard) for c in area.children)

            await pilot.pause()
            await pilot.pause()
            assert area.size.height > 0, "turn 区域高度为 0（页面空白）"

    async def test_orchestration_session_uses_banner_not_input(self, offline_backend):
        """编排类会话：中央区域是 OrchestrationBanner，而不是 ChatInput。"""
        app = BrocaTUIApp()
        async with app.run_test(size=(140, 45)) as pilot:
            # 先等落地 worker 完成（否则它稍后 push 的 ChatScreen 会压到我们上面）
            await _wait_screen(pilot, ChatScreen)
            chat = ChatScreen(session_id="sess-alpha", category="agent-orchestration")
            app.push_screen(chat)
            await _wait_top_screen(pilot, chat)
            await _wait_widget(pilot, "#orchestration-banner", chat)
            assert len(chat.query("#chat-input")) == 0

    async def test_send_message_round_trip(self, offline_backend):
        """ChatInput 回车 → socket 收到用户消息；卡片只由 turn_start 创建（不做乐观建卡）。"""
        sent: list[dict] = []

        class _FakeSocket:
            async def send_user_message(self, content, receiver_id, subscription):
                sent.append(
                    {
                        "content": content,
                        "receiver_id": receiver_id,
                        "subscription": subscription,
                    }
                )

        app = BrocaTUIApp()
        async with app.run_test(size=(140, 45)) as pilot:
            # 先等落地 worker 完成（否则它稍后 push 的 ChatScreen 会压到我们上面）
            await _wait_screen(pilot, ChatScreen)
            chat = ChatScreen(session_id="sess-alpha")
            app.push_screen(chat)
            await _wait_top_screen(pilot, chat)
            area = await _wait_widget(pilot, "#turn-area", chat)
            assert await _wait_for(pilot, lambda: len(area.children) == 2)

            chat._chat_store._socket = _FakeSocket()

            field = await _wait_widget(pilot, "#chat-input-field", chat)
            field.text = "你好，Broca"
            field.focus()
            # ChatInput 只有在 store.connected + runner_alive 时才可聚焦（否则 disabled）
            assert await _wait_for(pilot, lambda: app.focused is field), (
                "ChatInput 未能获得焦点（可能处于 disabled：连接/Runner 状态不对）"
            )
            await pilot.press("enter")

            assert await _wait_for(pilot, lambda: bool(sent)), "消息没有发送到 socket"
            assert sent[0]["content"] == "你好，Broca"
            assert sent[0]["subscription"] == "sess-alpha"
            assert field.text == "", "发送后输入框未清空"
            # 不做乐观建卡：发送本身不能凭空多出一张卡片（那会和中途输入共用同一
            # turn_id 的真实卡片重复渲染同一条用户消息）
            await pilot.pause()
            assert len(area.children) == 2, (
                f"发送后不应出现乐观卡片，children={len(area.children)}"
            )
            # 权威的 turn_start 到货才是建卡时机（与 socket handler 同一入口）
            chat._chat_store.create_turn_summary("turn-3", "agent-main", "Broca")
            assert await _wait_for(pilot, lambda: len(area.children) == 3), (
                f"turn_start 后未出现卡片，children={len(area.children)}"
            )

    async def test_permission_request_opens_modal_and_responds(
        self, offline_backend, monkeypatch
    ):
        """收到权限请求 → 自动弹窗 → 用户允许 → store.respond_permission 被调用。"""
        responded: list[tuple] = []

        app = BrocaTUIApp()
        async with app.run_test(size=(140, 45)) as pilot:
            # 先等落地 worker 完成（否则它稍后 push 的 ChatScreen 会压到我们上面）
            await _wait_screen(pilot, ChatScreen)
            chat = ChatScreen(session_id="sess-alpha")
            app.push_screen(chat)
            await _wait_top_screen(pilot, chat)
            await _wait_widget(pilot, "#turn-area", chat)

            async def _fake_respond(granted, session_action=None):
                responded.append((granted, session_action))

            store = chat._chat_store
            monkeypatch.setattr(store, "respond_permission", _fake_respond)

            # 模拟 socket "permission_request" 事件（复用 store 的事件处理路径）
            store.permission_dialog.update(
                {
                    "visible": True,
                    "request_id": "req-42",
                    "sender_id": "agent-main",
                    "message": "执行 bash: rm -rf build/",
                    "request_type": "tool",
                }
            )
            store._on_permission(store.permission_dialog)

            dialog = await _wait_screen(pilot, PermissionDialog)
            await _wait_widget(pilot, "#btn-allow-session", dialog)
            # 等弹窗完成布局再点：``_wait_widget`` 只保证 widget 进了 DOM，
            # region 还没算出来时 pilot.click 会落在 (0,0) 上，点击**静默丢失**
            # （表现为「弹窗还在、responded 为空」——本次排查出的 flake 根因）。
            await pilot.pause()
            await pilot.pause()

            assert await pilot.click("#btn-allow-session"), "点击没有落在按钮上"
            assert await _wait_for(pilot, lambda: bool(responded)), (
                "权限响应没有回传给 store"
            )
            assert responded[0] == (True, "allow")
            assert await _wait_for(pilot, lambda: app.screen is chat)


# ============================================================================
# 5. 编排执行页
# ============================================================================


class TestCrewExecutionsScreen:
    async def test_mounts_and_switches_tabs(self, offline_backend):
        """编排页正常挂载，标签页切换与空态渲染正常。"""
        app = BrocaTUIApp()
        async with app.run_test(size=(140, 45)) as pilot:
            # 裸启动落在 chat 页 → 显式导航到会话列表（断言语义不变）
            await _wait_screen(pilot, ChatScreen)
            app.push_screen(SessionListScreen())
            await _wait_screen(pilot, SessionListScreen)
            screen = CrewExecutionsScreen(session_id="sess-alpha")
            app.push_screen(screen)
            screen = await _wait_screen(pilot, CrewExecutionsScreen)

            status_filter = await _wait_widget(pilot, "#status-filter", screen)
            assert status_filter.value == "all"
            assert screen.query_one("#configs-tab").display is False

            await pilot.click("#tab-configs")
            assert await _wait_for(
                pilot, lambda: screen.query_one("#configs-tab").display is True
            ), "标签页切换失效"
            assert screen.query_one("#executions-tab").display is False

            await pilot.click("#tab-executions")
            assert await _wait_for(
                pilot, lambda: screen.query_one("#executions-tab").display is True
            )

    async def test_status_filter_triggers_reload(self, offline_backend):
        """状态筛选（Select.Changed）触发按状态重新拉取。"""
        app = BrocaTUIApp()
        async with app.run_test(size=(140, 45)) as pilot:
            # 裸启动落在 chat 页 → 显式导航到会话列表（断言语义不变）
            await _wait_screen(pilot, ChatScreen)
            app.push_screen(SessionListScreen())
            await _wait_screen(pilot, SessionListScreen)
            app.push_screen(CrewExecutionsScreen(session_id="sess-alpha"))
            screen = await _wait_screen(pilot, CrewExecutionsScreen)
            assert await _wait_for(pilot, lambda: offline_backend.called("/crews"))

            offline_backend.calls.clear()
            screen.query_one("#status-filter", Select).value = "completed"
            assert await _wait_for(
                pilot,
                lambda: any(
                    path == "/crews" and (params or {}).get("status") == "completed"
                    for _m, path, params, _d in offline_backend.calls
                ),
            ), f"未携带 status 重新请求: {offline_backend.paths()}"


# ============================================================================
# 6. Select 哨兵契约（防 Select.BLANK 回归）
# ============================================================================


class TestSelectSentinelContract:
    def test_select_null_is_the_no_selection_sentinel(self):
        """Select.NULL 是 NoSelection 哨兵；Select.BLANK 已不是它（8.0 起）。"""
        assert is_null(Select.NULL)
        assert not is_null(Select.BLANK), (
            "Textual 8.0 起 Select.BLANK 解析到 Widget.BLANK(False)，"
            "不再是 NoSelection 哨兵"
        )
        # 记录事实：哨兵为真值，不能用 if value: 判断
        assert bool(Select.NULL) is True

    def test_select_value_or_none(self):
        """NULL 与空字符串都归一化为 None，真实值原样返回。"""
        assert select_value_or_none(Select.NULL) is None
        assert select_value_or_none("") is None
        assert select_value_or_none("openai") == "openai"

    def test_no_executable_select_blank_reference(self):
        """源码不得再**使用** Select.BLANK（注释/文档字符串说明原因可以）。

        升级到 Textual 8 后 ``Select.BLANK`` 不再抛错，而是静默变成 ``False``，
        因此用 AST 检查真实的属性访问，防止悄悄回退。
        """
        root = Path(__file__).resolve().parent.parent / "broca_tui"
        offenders: list[str] = []
        for py in root.rglob("*.py"):
            tree = ast.parse(py.read_text(encoding="utf-8"), filename=str(py))
            for node in ast.walk(tree):
                if (
                    isinstance(node, ast.Attribute)
                    and node.attr == "BLANK"
                    and isinstance(node.value, ast.Name)
                    and node.value.id == "Select"
                ):
                    offenders.append(f"{py.relative_to(root)}:{node.lineno}")
        assert not offenders, (
            "发现 Select.BLANK 属性访问（应改用 Select.NULL / broca_tui.select_utils）："
            + ", ".join(offenders)
        )
