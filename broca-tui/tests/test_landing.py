"""默认落点测试 —— 计划 Task 1.3 的四条 AC。

分两层：

* **纯函数层**（``core/landing.py``）：last → first → create 三态，语义对齐 Web
  ``stores/sessionLanding.ts``；「不知道」与「不存在」必须区分（后端不可达时不做二次猜测）。
* **UI 层**：``broca tui`` 裸启动落 chat 页、``--session <已删除 id>`` 落空态而不是白屏、
  空态里能真的创建会话并进入。

UI 层全部走 ``offline_backend``（HTTP + Socket 都不联网），不碰真实 ``~/.broca/``。
"""

from __future__ import annotations

from unittest.mock import patch

import pytest

from broca_tui.app import BrocaTUIApp
from broca_tui.config import (
    current_workspace,
    get_last_session_id,
    remember_last_session,
)
from broca_tui.core.landing import (
    LANDING_CREATE,
    LANDING_OPEN,
    SOURCE_CLI,
    SOURCE_CLI_MISSING,
    SOURCE_EMPTY,
    SOURCE_FIRST,
    SOURCE_LAST,
    SOURCE_WORKSPACE_EMPTY,
    SOURCE_WORKSPACE_FIRST,
    Landing,
    decide_landing,
    extract_session_ids,
    extract_sessions,
)
from broca_tui.screens.chat import ChatScreen
from broca_tui.screens.session_list import SessionListScreen

pytestmark = pytest.mark.asyncio


def _last_session() -> str | None:
    """本项目（cwd）记录的「上次会话」——偏好按项目分键，见 ``Preferences``。"""
    return get_last_session_id(current_workspace())


async def _wait_for(pilot, predicate, attempts: int = 60) -> bool:
    for _ in range(attempts):
        if predicate():
            return True
        await pilot.pause(0.05)
    return predicate()


async def _wait_screen(pilot, screen_type, attempts: int = 60):
    for _ in range(attempts):
        screen = pilot.app.screen
        if isinstance(screen, screen_type) and len(screen.children) > 0:
            return screen
        await pilot.pause(0.05)
    raise AssertionError(
        f"等待超时：当前 screen 是 {type(pilot.app.screen).__name__}，期望 {screen_type.__name__}"
    )


# ============================================================================
# 1. 纯函数：三态落点
# ============================================================================


def test_landing_last_first_create_three_states():
    """① 上次会话仍存在 → 进它；② 记录失效 → 第一个；③ 一个都没有 → 空态（提示创建）。"""
    sessions = ["sess-newest", "sess-older"]

    # ① 有记录且有效 → 上次会话（即便它不是第一个）
    landing = decide_landing(
        last_session_id="sess-older", available_session_ids=sessions
    )
    assert landing == Landing(kind=LANDING_OPEN, session_id="sess-older", source=SOURCE_LAST)

    # ② 记录失效 → 第一个（列表按 created_at desc，即最新的）
    fallback = decide_landing(
        last_session_id="sess-deleted", available_session_ids=sessions
    )
    assert fallback.kind == LANDING_OPEN
    assert fallback.session_id == "sess-newest"
    assert fallback.source == SOURCE_FIRST
    assert fallback.clear_last_session is True, "失效记录必须被清除，否则每次启动都白探测一次"

    # ③ 一个会话都没有 → 空态（chat 页给「新建会话」入口）
    empty = decide_landing(last_session_id=None, available_session_ids=[])
    assert empty == Landing(kind=LANDING_CREATE, session_id=None, source=SOURCE_EMPTY)


def test_landing_with_deleted_session_shows_empty_state():
    """``--session <已删除 id>`` → 空态（``create``），不是白屏的 chat 页。"""
    landing = decide_landing(
        requested="sess-gone",
        last_session_id="sess-gone",
        available_session_ids=["sess-alpha", "sess-beta"],
    )
    assert landing.kind == LANDING_CREATE
    assert landing.session_id is None
    assert landing.source == SOURCE_CLI_MISSING
    assert landing.clear_last_session is True

    # 命令行指定且存在 → 直达（优先级高于「上次会话」）
    direct = decide_landing(
        requested="sess-beta",
        last_session_id="sess-alpha",
        available_session_ids=["sess-alpha", "sess-beta"],
    )
    assert direct == Landing(kind=LANDING_OPEN, session_id="sess-beta", source=SOURCE_CLI)


def test_landing_falls_back_to_first_session():
    """记录已删除 / 从未记录 → 落在会话列表第一个会话。"""
    sessions = ["sess-alpha", "sess-beta"]
    assert decide_landing(last_session_id=None, available_session_ids=sessions).session_id == "sess-alpha"
    assert decide_landing(last_session_id="", available_session_ids=sessions).session_id == "sess-alpha"
    stale = decide_landing(last_session_id="nope", available_session_ids=sessions)
    assert stale.session_id == "sess-alpha"
    assert stale.clear_last_session is True


def test_unknown_session_list_does_not_second_guess():
    """拿不到会话列表（``None``）时不做二次猜测：既不空态也不清记录。

    这条防的是「重启时后端正好没起来 → ``--session <id>`` 被打成空态、
    用户的『上次会话』记录被抹掉」。
    """
    unknown = decide_landing(
        requested="sess-alpha", last_session_id="sess-older", available_session_ids=None
    )
    assert unknown == Landing(kind=LANDING_OPEN, session_id="sess-alpha", source=SOURCE_CLI)

    unknown_last = decide_landing(
        requested=None, last_session_id="sess-older", available_session_ids=None
    )
    assert unknown_last.session_id == "sess-older"
    assert unknown_last.clear_last_session is False


@pytest.mark.parametrize(
    ("payload", "expected"),
    [
        ({"sessions": [{"session_id": "a"}, {"session_id": "b"}], "total": 2}, ["a", "b"]),
        ([{"session_id": "a"}, {"id": "b"}], ["a", "b"]),
        (["a", "b"], ["a", "b"]),
        ([{"session_id": ""}, {"nope": 1}, "c"], ["c"]),
        ([], []),
        ({"sessions": []}, []),
        (None, None),
        ("not-a-list", None),
        ({"total": 0}, None),
    ],
)
def test_extract_session_ids(payload, expected):
    """兼容 ``{"sessions": [...]}`` 信封、字典列表与裸 id 列表；无法识别返回 ``None``。"""
    assert extract_session_ids(payload) == expected


# ============================================================================
# 2. UI：裸启动落点 / --session 直达 / 空态
# ============================================================================


async def test_bare_launch_opens_chat_with_first_session(offline_backend):
    """裸启动 → chat 页，且落点是会话列表第一个会话（无记录时）。"""
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        chat = await _wait_screen(pilot, ChatScreen)
        assert not isinstance(app.screen, SessionListScreen)
        # session_id 由 connect() 写入（延迟连接），所以要等一拍
        assert await _wait_for(pilot, lambda: chat._chat_store.session_id == "sess-alpha"), (
            f"落点会话异常: {chat._chat_store.session_id!r}"
        )
        # 进入会话即记录「上次会话」（下次裸启动回到这里）
        assert _last_session() == "sess-alpha"


async def test_cli_session_opens_directly(offline_backend):
    """``--session <已存在 id>`` → 直达该会话（覆盖「上次会话」记录）。"""
    remember_last_session("sess-alpha", current_workspace())
    app = BrocaTUIApp(session_id="sess-beta")
    async with app.run_test(size=(140, 45)) as pilot:
        chat = await _wait_screen(pilot, ChatScreen)
        assert await _wait_for(pilot, lambda: chat._chat_store.session_id == "sess-beta"), (
            f"--session 未直达: {chat._chat_store.session_id!r}"
        )
        assert _last_session() == "sess-beta"


async def test_deleted_session_falls_to_empty_state(offline_backend):
    """``--session <已删除 id>`` → chat 页空态 +「新建会话」，不是白屏也不是会话列表。"""
    app = BrocaTUIApp(session_id="00000000-0000-0000-0000-000000000000")
    async with app.run_test(size=(140, 45)) as pilot:
        chat = await _wait_screen(pilot, ChatScreen)
        assert chat._empty_state is True
        assert await _wait_for(pilot, lambda: bool(chat.query("#chat-empty-state"))), (
            "空态占位没有渲染"
        )
        assert bool(chat.query("#btn-empty-create")), "空态必须有「新建会话」入口"
        assert bool(chat.query("#btn-empty-sessions")), "空态必须有「会话列表」入口"
        # 空态不去连 store，也不渲染消息区
        assert not chat.query("#message-list")


async def test_empty_state_create_session_enters_chat(offline_backend):
    """一个会话都没有 → 空态 →「新建会话」→ 创建成功并进入该会话。"""
    offline_backend.sessions = []

    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        empty = await _wait_screen(pilot, ChatScreen)
        assert empty._empty_state is True
        await _wait_for(pilot, lambda: bool(empty.query("#btn-empty-create")))

        await pilot.click("#btn-empty-create")
        from broca_tui.screens.session_list_dialogs import CreateSessionDialog

        dialog = await _wait_screen(pilot, CreateSessionDialog)
        dialog.query_one("#input-name").value = "空态新建的会话"
        await pilot.click("#btn-create")

        # 创建成功后直接切到该会话的 chat 页（不是回到空态）
        chat = await _wait_screen(pilot, ChatScreen)
        assert await _wait_for(pilot, lambda: chat._chat_store.session_id == "sess-new"), (
            f"没有进入新建会话: {chat._chat_store.session_id!r}"
        )
        assert chat._empty_state is False
        payload = offline_backend.last_payload("/session/sessions", "POST")
        assert payload is not None, "没有向后端提交创建请求"
        assert payload.get("description") == "空态新建的会话"


async def test_empty_state_session_list_button_opens_list(offline_backend):
    """空态 →「会话列表」按钮进入会话列表（会话列表仍可达，只是不再是入口）。"""
    offline_backend.sessions = []
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        empty = await _wait_screen(pilot, ChatScreen)
        await _wait_for(pilot, lambda: bool(empty.query("#btn-empty-sessions")))
        await pilot.click("#btn-empty-sessions")
        await _wait_screen(pilot, SessionListScreen)


async def test_chat_navigates_to_session_list_and_switches_session(offline_backend):
    """chat 页 → 会话列表 → 选另一个会话 → 再回列表：行为与重构前一致。

    回归点：chat 现在是**落点**而不是压在会话列表上的一层，
    所以「回会话列表」不能再用 ``pop_screen()``（会退到 App 的空白默认屏）。
    这里同时钉住栈深度不增长（每来回一次不叠一层空屏）。
    """
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        chat = await _wait_screen(pilot, ChatScreen)
        assert await _wait_for(pilot, lambda: chat._chat_store.session_id == "sess-alpha")

        # 与 ctrl+s / header「☰ 会话列表」按钮同一条 action
        chat.action_go_to_sessions()
        listing = await _wait_screen(pilot, SessionListScreen)
        assert await _wait_for(pilot, lambda: bool(listing.query("#session-sess-beta")))
        depth_after_first_switch = len(app.screen_stack)

        # 选另一个会话 → 进入该会话的 chat
        await pilot.click("#session-sess-beta .session-meta")
        new_chat = await _wait_screen(pilot, ChatScreen)
        assert await _wait_for(
            pilot, lambda: new_chat._chat_store.session_id == "sess-beta"
        ), f"没有切到另一个会话: {new_chat._chat_store.session_id!r}"
        assert _last_session() == "sess-beta"

        # 再回列表：栈深度不增长（不会每次多叠一层）
        new_chat.action_go_to_sessions()
        await _wait_screen(pilot, SessionListScreen)
        assert len(app.screen_stack) == depth_after_first_switch


# ============================================================================
# 空态页的「刷新」（header 🔄）
# ============================================================================


async def _empty_state_screen(pilot, app):
    """等到落点稳定在「空态 chat 页」。"""
    assert await _wait_for(
        pilot, lambda: isinstance(app.screen, ChatScreen)
        and len(app.screen.query("#chat-empty-state")) > 0
    ), f"没有落到空态：{type(app.screen).__name__}"


async def test_empty_state_refresh_keeps_page_without_crashing(offline_backend):
    """空态页点 🔄 不许崩（历史 bug：worker 抛 NoMatches('#message-list') 后界面变 traceback）。

    根因：空态页 ``ChatScreen`` 不建三栏，而 header 的刷新走
    ``_refresh_on_return() → _connect()``，后者第一个 ``query_one("#message-list")``
    就抛 ``NoMatches``；worker 异常直接把整个界面换成 traceback 页。
    修复后：空态把刷新语义退化为「重跑落地决策」，仍然没有会话时保持原页面。
    """

    async def _no_sessions(self):
        return []

    # 拦截「取会话行」这一处缝（落地决策的唯一数据源）
    with patch.object(BrocaTUIApp, "_load_landing_sessions", new=_no_sessions):
        app = BrocaTUIApp()
        async with app.run_test(size=(140, 45)) as pilot:
            await _empty_state_screen(pilot, app)

            await pilot.click("#btn-refresh")
            await pilot.pause(0.3)

            assert isinstance(app.screen, ChatScreen), (
                f"空态页刷新把界面换掉了：{type(app.screen).__name__}"
            )
            assert len(app.screen.query("#chat-empty-state")) == 1, "空态页被刷没了"
            assert app.screen._empty_state is True
            failed = [w for w in app.workers if w.error is not None]
            assert not failed, f"刷新产生了失败 worker: {[w.error for w in failed]}"


async def test_empty_state_refresh_opens_session_created_elsewhere(offline_backend):
    """空态页点 🔄：若后端此时已有会话（用户在别处刚建好），应该直接进那个会话。"""
    available: list[dict] = []

    async def _rows(self):
        return list(available)

    with patch.object(BrocaTUIApp, "_load_landing_sessions", new=_rows):
        app = BrocaTUIApp()
        async with app.run_test(size=(140, 45)) as pilot:
            empty = await _empty_state_screen(pilot, app)
            # 别处刚建好一个会话（workspace = 当前项目，才在落点范围内）
            available.append(
                {
                    "session_id": "sess-alpha",
                    "workspace": current_workspace(),
                    "category": "normal",
                }
            )

            await pilot.click("#btn-refresh")

            assert await _wait_for(
                pilot,
                lambda: isinstance(app.screen, ChatScreen)
                and not app.screen._empty_state,
                attempts=80,
            ), "空态页刷新后没有进入新建好的会话"
            chat = app.screen
            assert chat._session_id == "sess-alpha"
            assert empty not in app.screen_stack, "空态页应被 switch_screen 替换掉，而不是压在栈底"
            assert await _wait_for(pilot, lambda: chat._chat_store.session_id == "sess-alpha")
