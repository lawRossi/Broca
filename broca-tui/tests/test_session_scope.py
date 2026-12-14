"""「当前项目」范围对齐 VS Code：默认落点 + 会话管理页筛选。

两条产品规则（与 ``broca-vscode/src/extension/sessionLanding.ts`` /
``App.vue`` 的 ``filterByWorkspace`` 同口径，TUI 的「当前项目」= **启动目录**）：

1. **默认落点只在本项目内**：上次会话（按项目分键）→ 本项目第一个**普通**会话 →
   空态。绝不跨项目兜底（回归：「点一下就在新项目里打开了别的项目的会话」）。
2. **会话列表默认「只看当前项目」**：过滤在服务端（``GET /session/sessions?workspace=``），
   开关关掉才看全库；筛选开着且列表为空时，空态文案必须点明「只是本项目没有」。

这里同时钉住三件容易退化的细节：

* 编排会话（``agent-orchestration``）不占 chat 落点，普通会话优先；
* 「上次会话」按项目分键，A 项目的记录不会漏到 B 项目；
* 「不知道」（请求失败）与「不存在」必须区分，否则一次抖动就抹掉用户的记录。
"""

from __future__ import annotations

import pytest
from textual.widgets import Checkbox, Label, Static

from broca_tui.app import BrocaTUIApp
from broca_tui.config import current_workspace, get_last_session_id, remember_last_session
from broca_tui.core.landing import (
    LANDING_CREATE,
    LANDING_OPEN,
    SOURCE_LAST,
    SOURCE_WORKSPACE_EMPTY,
    SOURCE_WORKSPACE_FIRST,
    decide_landing,
)
from broca_tui.core.workspace import (
    is_same_or_inside_workspace,
    normalize_workspace_path,
)
from broca_tui.screens.chat import ChatScreen
from broca_tui.screens.session_list import SessionListScreen

pytestmark = pytest.mark.asyncio


#: 「别的项目」——不在 cwd 下，落点与筛选都必须把它排除。
OTHER_PROJECT = "/tmp/other-project"


def _row(session_id: str, workspace: str, category: str = "normal") -> dict:
    return {
        "session_id": session_id,
        "workspace": workspace,
        "category": category,
        "description": session_id,
        "created_at": "2026-01-01T10:00:00Z",
        "updated_at": "2026-01-01T10:00:00Z",
        "is_active": True,
        "agent_status": "idle",
    }


def _inside(session_id: str, category: str = "normal", sub: str = "") -> dict:
    """在当前项目下造一个会话（``sub`` 是项目内的子目录名）。"""
    base = current_workspace()
    workspace = f"{base}/{sub}" if sub else base
    return _row(session_id, workspace, category)


async def _wait_for(pilot, predicate, attempts: int = 80) -> bool:
    for _ in range(attempts):
        if predicate():
            return True
        await pilot.pause(0.05)
    return predicate()


async def _wait_screen(pilot, screen_type, attempts: int = 80):
    for _ in range(attempts):
        screen = pilot.app.screen
        if isinstance(screen, screen_type) and len(screen.children) > 0:
            return screen
        await pilot.pause(0.05)
    raise AssertionError(
        f"等待超时：当前 screen 是 {type(pilot.app.screen).__name__}，期望 {screen_type.__name__}"
    )


# ============================================================================
# 1. 纯函数：workspace 归属判定（与后端 / VS Code 同一口径）
# ============================================================================


@pytest.mark.parametrize(
    ("session_workspace", "workspace", "expected"),
    [
        ("/ws/project", "/ws/project", True),
        ("/ws/project/sub", "/ws/project", True),
        ("/ws/project/", "/ws/project", True),
        ("/ws/project", "/ws/project/", True),
        (r"C:\ws\project\sub", r"C:\ws\project", True),
        # 裸 startswith 会把这些判成「同一个项目」——所以必须带分隔符比较
        ("/ws/project2", "/ws/project", False),
        ("/ws/other", "/ws/project", False),
        ("", "/ws/project", False),
        ("/ws/project", "", False),
    ],
)
def test_workspace_scope_matches_backend_semantics(
    session_workspace: str, workspace: str, expected: bool
) -> None:
    assert is_same_or_inside_workspace(session_workspace, workspace) is expected


def test_normalize_workspace_path_keeps_root() -> None:
    assert normalize_workspace_path("  /ws/project/ ") == "/ws/project"
    assert normalize_workspace_path("/") == "/"
    assert normalize_workspace_path(None) == ""


# ============================================================================
# 2. 纯函数：落点只在当前项目内
# ============================================================================


def test_landing_does_not_cross_projects() -> None:
    """本项目没有会话、别的项目有 → 空态，绝不打开别人项目的会话。"""
    rows = [_row("sess-other", OTHER_PROJECT)]
    landing = decide_landing(sessions=rows, workspace="/ws/project")
    assert landing == decide_landing(sessions=rows, workspace="/ws/project")
    assert landing.kind == LANDING_CREATE
    assert landing.session_id is None
    assert landing.source == SOURCE_WORKSPACE_EMPTY


def test_landing_prefers_workspace_session_over_newer_foreign_one() -> None:
    """列表第一个是别的项目的会话也不能选它（回归：被别项目的新会话挤掉落点）。"""
    rows = [
        _row("sess-foreign", OTHER_PROJECT),
        _inside("sess-mine"),
    ]
    landing = decide_landing(sessions=rows, workspace=current_workspace())
    assert landing.kind == LANDING_OPEN
    assert landing.session_id == "sess-mine"
    assert landing.source == SOURCE_WORKSPACE_FIRST


def test_landing_prefers_chat_session_over_orchestration() -> None:
    """编排会话进的是编排面板，chat 落点要让位给普通会话。"""
    rows = [
        _inside("sess-orch", category="agent-orchestration"),
        _inside("sess-chat"),
    ]
    landing = decide_landing(sessions=rows, workspace=current_workspace())
    assert landing.session_id == "sess-chat"

    # 本项目只有编排会话 → 仍落它（避免「什么都不开」）
    only_orch = decide_landing(
        sessions=[_inside("sess-orch", category="agent-orchestration")],
        workspace=current_workspace(),
    )
    assert only_orch.session_id == "sess-orch"


def test_landing_last_session_must_belong_to_workspace() -> None:
    """「上次会话」若已不属于本项目 → 视为失效、清记录，并退回本项目第一个会话。"""
    rows = [_inside("sess-mine")]
    workspace = current_workspace()

    valid = decide_landing(
        last_session_id="sess-mine",
        last_session_valid=True,
        sessions=rows,
        workspace=workspace,
    )
    assert valid == type(valid)(
        kind=LANDING_OPEN, session_id="sess-mine", source=SOURCE_LAST
    )

    stale = decide_landing(
        last_session_id="sess-mine",
        last_session_valid=False,
        sessions=rows,
        workspace=workspace,
    )
    assert stale.session_id == "sess-mine"  # 本项目第一个
    assert stale.source == SOURCE_WORKSPACE_FIRST
    assert stale.clear_last_session is True, "失效记录必须清掉，否则每次启动都白探测一次"


def test_landing_without_workspace_falls_back_to_global_first() -> None:
    """没有「当前项目」概念（cwd 不可用）时退回全库第一个，行为与改造前一致。"""
    rows = [_row("sess-other", OTHER_PROJECT)]
    landing = decide_landing(sessions=rows, workspace="")
    assert landing.kind == LANDING_OPEN
    assert landing.session_id == "sess-other"


def test_landing_unknown_data_never_clears_record() -> None:
    """拿不到会话列表（``None``）时不做二次猜测，也不清记录。"""
    landing = decide_landing(
        last_session_id="sess-unknown",
        sessions=None,
        workspace=current_workspace(),
    )
    assert landing.kind == LANDING_OPEN
    assert landing.clear_last_session is False


# ============================================================================
# 3. UI：裸启动不跨项目
# ============================================================================


async def test_bare_launch_does_not_open_other_projects_session(offline_backend):
    """只有别的项目的会话 → 落到空态（并提示当前项目下没有会话）。"""
    offline_backend.sessions = [_row("sess-other", OTHER_PROJECT)]
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        chat = await _wait_screen(pilot, ChatScreen)
        assert await _wait_for(pilot, lambda: chat._empty_state is True), (
            "跨项目兜底了：本应落在空态"
        )
        await _wait_for(pilot, lambda: bool(chat.query("#chat-empty-state")))
        hint = str(chat.query_one(".chat-empty-hint", Static).render())
        assert "当前项目" in hint and "只看当前项目" in hint, (
            f"空态必须说明「只是本项目没有」，实际文案：{hint!r}"
        )


async def test_bare_launch_skips_newer_foreign_session(offline_backend):
    """别的项目的会话更新（列表更靠前），也必须落本项目自己的会话。"""
    offline_backend.sessions = [
        _row("sess-foreign", OTHER_PROJECT),
        _inside("sess-mine"),
    ]
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        chat = await _wait_screen(pilot, ChatScreen)
        assert await _wait_for(
            pilot, lambda: chat._chat_store.session_id == "sess-mine"
        ), f"落点会话异常: {chat._chat_store.session_id!r}"


async def test_landing_uses_workspace_scoped_request(offline_backend):
    """落地决策的列表请求必须带 ``workspace``（服务端收窄，语义与 VS Code 一致）。"""
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        await _wait_screen(pilot, ChatScreen)
        await _wait_for(
            pilot,
            lambda: any(
                path == "/session/sessions" and (params or {}).get("workspace")
                for _method, path, params, _data in offline_backend.calls
            ),
        )
        requested = [
            params.get("workspace")
            for _method, path, params, _data in offline_backend.calls
            if path == "/session/sessions" and params and params.get("workspace")
        ]
        assert requested, "落地决策没有按当前项目收窄请求"
        assert all(path == current_workspace() for path in requested)


# ============================================================================
# 4. 会话管理页：「只看当前项目」开关
# ============================================================================


async def _open_session_list(pilot) -> SessionListScreen:
    app = pilot.app
    await _wait_screen(pilot, ChatScreen)
    app.push_screen(SessionListScreen())
    return await _wait_screen(pilot, SessionListScreen)


async def test_session_list_defaults_to_current_project(offline_backend):
    """默认只显示本项目会话；关掉开关才看全库（列表由服务端按 workspace 过滤）。"""
    offline_backend.sessions = [
        _inside("sess-mine"),
        _row("sess-other", OTHER_PROJECT),
    ]
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        screen = await _open_session_list(pilot)
        checkbox = screen.query_one("#filter-workspace", Checkbox)
        assert checkbox.value is True, "「只看当前项目」默认应开启（对齐 VS Code）"

        await _wait_for(pilot, lambda: len(screen.query("#session-sess-mine")) > 0)
        assert len(screen.query("#session-sess-other")) == 0, "默认不该显示别的项目的会话"
        # 范围提示可见（让用户知道筛选到了哪个目录）
        scope_label = screen.query_one("#session-scope", Label)
        assert scope_label.display is True
        assert current_workspace() in str(scope_label.render())

        # 关掉筛选 → 全库
        checkbox.value = False
        await _wait_for(pilot, lambda: len(screen.query("#session-sess-other")) > 0)
        assert len(screen.query("#session-sess-mine")) > 0
        assert screen.query_one("#session-scope", Label).display is False

        # 过滤参数确实发给了后端（服务端过滤，不是前端筛）
        workspaces = [
            (params or {}).get("workspace")
            for _method, path, params, _data in offline_backend.calls
            if path == "/session/sessions"
        ]
        assert current_workspace() in workspaces
        assert None in workspaces, "关掉开关后必须按全库重新拉一次"


async def test_session_list_empty_state_explains_workspace_filter(offline_backend):
    """筛选开着且本项目没有会话 → 文案要说明「关闭开关可看全部」。"""
    offline_backend.sessions = [_row("sess-other", OTHER_PROJECT)]
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        # 落点是空态（本项目没有会话）→ 从空态进会话列表
        chat = await _wait_screen(pilot, ChatScreen)
        await _wait_for(pilot, lambda: bool(chat.query("#btn-empty-sessions")))
        await pilot.click("#btn-empty-sessions")
        screen = await _wait_screen(pilot, SessionListScreen)

        assert await _wait_for(
            pilot, lambda: len(screen.query(".empty-state")) > 0
        ), "空项目下应显示空态"
        text = str(screen.query_one(".empty-state", Static).render())
        assert "只看当前项目" in text, f"空态文案没说清筛选范围：{text!r}"


# ============================================================================
# 5. 「上次会话」按项目分键（不会漏到别的项目）
# ============================================================================


def test_last_session_record_is_per_workspace(tmp_path) -> None:
    """A 项目记录不会被 B 项目读到（VS Code 的 globalState 分键同款回归）。"""
    from broca_tui.core.preferences import Preferences, read_preferences, write_preferences

    project_a = str(tmp_path / "project-a")
    project_b = str(tmp_path / "project-b")
    prefs = Preferences().with_last_session("sess-a", project_a)
    assert prefs.last_session_for(project_a) == "sess-a"
    assert prefs.last_session_for(project_b) is None
    # 没有项目概念时读旧的全局单键（老文件兼容）
    assert prefs.last_session_for("") is None

    path = tmp_path / "tui.json"
    assert write_preferences(path, prefs) is True
    assert read_preferences(path).last_session_for(project_a) == "sess-a"

    # 记住 B 项目不会影响 A 项目
    both = read_preferences(path).with_last_session("sess-b", project_b)
    assert both.last_session_for(project_a) == "sess-a"
    assert both.last_session_for(project_b) == "sess-b"

    # 传空 id = 清除本项目的记录（落点失效时清理）
    cleared = both.with_last_session(None, project_a)
    assert cleared.last_session_for(project_a) is None
    assert cleared.last_session_for(project_b) == "sess-b"


async def test_switching_project_does_not_reuse_last_session(offline_backend):
    """上次会话属于本项目 → 直达；记录指向别的项目的会话 → 不打开它。"""
    workspace = current_workspace()
    offline_backend.sessions = [_inside("sess-mine"), _row("sess-other", OTHER_PROJECT)]

    remember_last_session("sess-mine", workspace)
    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        chat = await _wait_screen(pilot, ChatScreen)
        assert await _wait_for(
            pilot, lambda: chat._chat_store.session_id == "sess-mine"
        ), f"没有回到上次会话: {chat._chat_store.session_id!r}"
