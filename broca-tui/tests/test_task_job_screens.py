"""任务 / 定时任务管理屏（列表 + 整屏详情）。

守的是「TUI 对齐 Web 版」这件事实的可机械判定部分：

1. 列表不是空壳：卡片数量、状态/优先级标签、计数、「会话: xxx」标签都来自 store；
2. 筛选真的会打到后端（``?status=`` / ``?job_type=`` / ``?keyword=``），
   不是只改本地 ref；
3. 详情是**整屏**（``Screen`` 压栈，列表还在栈下方），不是抽屉 / 浮层；
4. 详情里的动作（改状态、发表评论、立即执行、暂停）会发正确的请求；
5. 卡片上的快捷动作（切换状态 / 暂停 / 删除确认）可用；
6. 两个入口（右栏 Session Info 两行、会话列表页头两按钮）都能进管理屏。
"""

from __future__ import annotations

import pytest
from textual.widgets import Button, Input, Label, Select

from broca_tui.screens.job_detail import JobDetailScreen
from broca_tui.screens.job_list import JobListScreen
from broca_tui.screens.task_detail import TaskDetailScreen
from broca_tui.screens.task_dialogs import CreateTaskDialog
from broca_tui.screens.task_list import TaskListScreen
from broca_tui.stores.job_store import JobStore
from broca_tui.stores.task_store import TaskStore
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio


def _text(widget) -> str:
    """取 Label / Static 当前显示的文本（Textual 8 用 ``.content``，旧版是 ``.renderable``）。"""
    content = getattr(widget, "content", None)
    if content is not None:
        return str(content)
    return str(widget.render())


async def _settle(pilot, predicate=None, attempts=80):
    """等到 predicate 成立（或超时）后再多给两帧，避免读半渲染状态。"""
    for _ in range(attempts):
        if predicate is None or predicate():
            break
        await pilot.pause(0.05)
    await pilot.pause(0.1)
    await pilot.pause(0.1)


class _ScreenHost(ThemedApp):
    """只挂一个屏幕的最小宿主（生产用 ``BrocaTUIApp``，这里不要落地决策/插件）。"""

    CSS_PATH = str(
        __import__("pathlib").Path(__file__).parent.parent
        / "broca_tui"
        / "theme"
        / "app.tcss"
    )

    def __init__(self, screen):
        super().__init__()
        self._screen = screen

    def on_mount(self) -> None:
        self.push_screen(self._screen)


def _host(screen):
    return _ScreenHost(screen)


# ---------------------------------------------------------------------------
# 任务列表
# ---------------------------------------------------------------------------


async def test_task_list_renders_cards_badges_and_count(offline_backend):
    """三张卡片 + 状态/优先级标签 + 「共 3 个任务」；紧急标记只出现在高优先级上。"""
    app = _host(TaskListScreen())
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, lambda: len(app.screen.query(".work-card")) == 3)

        assert offline_backend.called("/task/tasks")
        assert len(app.screen.query(".work-card")) == 3, "任务卡片没有渲染出来"
        assert _text(app.screen.query_one("#task-count", Label)) == "共 3 个任务"

        badges = [_text(label) for label in app.screen.query(".work-badge")]
        assert "进行中" in badges and "待处理" in badges and "已完成" in badges
        assert "高" in badges and "中" in badges and "低" in badges

        # 只有 priority=high 的 task-alpha 带「紧急」
        urgent = app.screen.query(".work-urgent")
        assert len(urgent) == 1, "紧急标记应当只出现在高优先级任务上"

        # 子任务 / 依赖标记都能从卡片上看到
        texts = " ".join(_text(label) for label in app.screen.query(Label))
        assert "🔗 1 个依赖" in texts
        assert "↳ 子任务" in texts


async def test_task_list_session_filter_greets_and_clears(offline_backend):
    """带 ``session_id`` 进屏 → 请求按会话收窄，并显示可清除的「会话: xxx」标签。"""
    app = _host(TaskListScreen(session_id="sess-alpha"))
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, lambda: len(app.screen.query(".work-card")) == 2)

        calls = [c for c in offline_backend.calls if c[1] == "/task/tasks"]
        assert calls and calls[-1][2].get("session_id") == "sess-alpha", (
            "进屏没有把会话筛选带给后端"
        )

        tag = app.screen.query_one("#task-session-tag", Label)
        assert tag.display is True and "sess-alp" in _text(tag)

        # 清除 → 请求不再带 session_id（回到全量）
        app.screen.query_one("#btn-clear-session", Button).press()
        await _settle(pilot, lambda: len(app.screen.query(".work-card")) == 3)
        assert "session_id" not in offline_backend.calls[-1][2]
        assert app.screen.query_one("#task-session-tag", Label).display is False


async def test_task_status_filter_reaches_backend(offline_backend):
    """状态下拉 → 请求带 ``status=pending``，列表只剩待处理任务。"""
    app = _host(TaskListScreen())
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, lambda: len(app.screen.query(".work-card")) == 3)

        select = app.screen.query_one("#task-status-filter", Select)
        select.value = "pending"
        await _settle(pilot, lambda: len(app.screen.query(".work-card")) == 1)

        calls = [c for c in offline_backend.calls if c[1] == "/task/tasks"]
        assert calls[-1][2].get("status") == "pending"
        assert _text(app.screen.query_one("#task-count", Label)) == "共 1 个任务"


async def test_task_keyword_filter_on_enter(offline_backend):
    """搜索框回车才发请求（逐字符请求会把后端打满）。"""
    app = _host(TaskListScreen())
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, lambda: len(app.screen.query(".work-card")) == 3)

        search = app.screen.query_one("#task-search", Input)
        search.value = "定时任务卡片"
        await pilot.pause(0.2)
        # 只改 value（未提交）→ 不应产生新的请求
        before = len([c for c in offline_backend.calls if c[1] == "/task/tasks"])
        search.post_message(Input.Submitted(search, search.value))
        await _settle(pilot, lambda: len(app.screen.query(".work-card")) == 1)

        after = [c for c in offline_backend.calls if c[1] == "/task/tasks"]
        assert len(after) == before + 1
        assert after[-1][2].get("keyword") == "定时任务卡片"


async def test_task_pagination_next_page_uses_skip(offline_backend):
    """分页条：第 2 页用 ``skip = page_size`` 请求（与 Web 同一公式）。"""
    store = TaskStore()
    store.set_page_size(2)
    app = _host(TaskListScreen(store=store))
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, lambda: len(app.screen.query(".work-card")) == 2)
        assert _text(app.screen.query_one("#page-info", Label)) == "第 1/2 页 · 共 3 条"

        app.screen.query_one("#page-next", Button).press()
        await _settle(
            pilot,
            lambda: _text(app.screen.query_one("#page-info", Label))
            == "第 2/2 页 · 共 3 条",
        )
        calls = [c for c in offline_backend.calls if c[1] == "/task/tasks"]
        assert calls[-1][2].get("skip") == 2
        assert len(app.screen.query(".work-card")) == 1


# ---------------------------------------------------------------------------
# 任务详情（整屏）
# ---------------------------------------------------------------------------


async def test_task_detail_is_a_full_screen_not_a_drawer(offline_backend):
    """点卡片 → 详情是**压栈的整屏**，列表仍在栈下方（不是抽屉 / 浮层）。"""
    app = _host(TaskListScreen())
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, lambda: len(app.screen.query(".work-card")) == 3)

        app.screen.query_one("#task-open-task-alpha", Button).press()
        await _settle(
            pilot,
            lambda: isinstance(app.screen, TaskDetailScreen)
            and bool(app.screen.query("#task-children")),
        )

        assert isinstance(app.screen, TaskDetailScreen)
        assert not app.screen.is_modal, "详情不该是模态浮层"
        assert any(isinstance(s, TaskListScreen) for s in app.screen_stack), (
            "列表应留在屏幕栈下方，返回时不必重新请求"
        )
        # 详情里能看到任务名与各区块标题
        texts = " ".join(_text(label) for label in app.screen.query(Label))
        assert "整理回归测试" in texts
        for title in ("详细描述", "验收标准", "关联文件", "关联链接", "上下文笔记", "任务报告", "依赖任务"):
            assert title in texts, f"详情缺少「{title}」区块"
        assert "子任务 (1)" in texts and "评论 (2)" in texts


async def test_task_detail_status_change_persists(offline_backend):
    """详情里改状态 → ``PUT /task/{id}``，列表请求同步刷新。"""
    app = _host(TaskDetailScreen(task_id="task-alpha"))
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, lambda: bool(app.screen.query("#task-detail-status")))

        status_select = app.screen.query_one("#task-detail-status", Select)
        status_select.value = "completed"
        await _settle(
            pilot,
            lambda: offline_backend.last_payload("/task/task-alpha", "PUT") is not None,
        )

        assert offline_backend.last_payload("/task/task-alpha", "PUT") == {
            "status": "completed"
        }
        updated = next(t for t in offline_backend.tasks if t["task_id"] == "task-alpha")
        assert updated["status"] == "completed"


async def test_task_detail_comment_submit(offline_backend):
    """评论回车 → ``POST /task/{id}/comments``（作者是 ``tui-user``）。"""
    app = _host(TaskDetailScreen(task_id="task-alpha"))
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, lambda: bool(app.screen.query("#task-comment-input")))

        comment_input = app.screen.query_one("#task-comment-input", Input)
        comment_input.value = "回归用例已补上"
        comment_input.post_message(Input.Submitted(comment_input, comment_input.value))
        await _settle(
            pilot,
            lambda: offline_backend.last_payload("/task/task-alpha/comments", "POST")
            is not None,
        )

        assert offline_backend.last_payload("/task/task-alpha/comments", "POST") == {
            "author": "tui-user",
            "content": "回归用例已补上",
        }
        await _settle(
            pilot,
            lambda: any(
                "回归用例已补上" in _text(label)
                for label in app.screen.query(".work-comment-body")
            ),
        )


async def test_task_detail_edit_form_saves_three_fields(offline_backend):
    """编辑态保存 → 名称 / 描述 / 详细描述一起提交。"""
    app = _host(TaskDetailScreen(task_id="task-alpha", start_editing=True))
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, lambda: bool(app.screen.query("#task-edit-name")))

        app.screen.query_one("#task-edit-name", Input).value = "整理回归测试（改）"
        app.screen.query_one("#task-edit-description", Input).value = "新的描述"
        app.screen.query_one("#btn-save-edit", Button).press()
        await _settle(
            pilot,
            lambda: offline_backend.last_payload("/task/task-alpha", "PUT") is not None,
        )

        payload = offline_backend.last_payload("/task/task-alpha", "PUT")
        assert payload["name"] == "整理回归测试（改）"
        assert payload["description"] == "新的描述"
        assert "details" in payload


# ---------------------------------------------------------------------------
# 任务卡片快捷动作 / 新建
# ---------------------------------------------------------------------------


async def test_task_card_cycle_status(offline_backend):
    """卡片「切换状态」→ 按 pending → in_progress → blocked → completed 循环。"""
    app = _host(TaskListScreen())
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, lambda: len(app.screen.query(".work-card")) == 3)

        # task-beta 是 pending → 下一步应该是 in_progress
        app.screen.query_one("#task-cycle-task-beta", Button).press()
        await _settle(
            pilot,
            lambda: offline_backend.last_payload("/task/task-beta", "PUT") is not None,
        )
        assert offline_backend.last_payload("/task/task-beta", "PUT") == {
            "status": "in_progress"
        }


async def test_task_card_delete_asks_for_confirmation(offline_backend):
    """删除必须先确认：点「取消」不发 DELETE，点「确认」才删。"""
    app = _host(TaskListScreen())
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, lambda: len(app.screen.query(".work-card")) == 3)

        app.screen.query_one("#task-del-task-gamma", Button).press()
        await _settle(pilot, lambda: bool(app.screen.query("#btn-cancel")))
        app.screen.query_one("#btn-cancel", Button).press()
        await _settle(pilot)
        assert not any(c[0] == "DELETE" for c in offline_backend.calls)

        app.screen.query_one("#task-del-task-gamma", Button).press()
        await _settle(pilot, lambda: bool(app.screen.query("#btn-confirm")))
        app.screen.query_one("#btn-confirm", Button).press()
        await _settle(pilot, lambda: len(app.screen.query(".work-card")) == 2)

        assert any(c[0] == "DELETE" for c in offline_backend.calls)
        assert all(t["task_id"] != "task-gamma" for t in offline_backend.tasks)


async def test_create_task_dialog_validates_then_creates(offline_backend):
    """名称/描述必填：空表单不发请求；填好后才 ``POST /task/``。"""
    app = _host(TaskListScreen())
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, lambda: len(app.screen.query(".work-card")) == 3)

        app.screen.query_one("#btn-create-task", Button).press()
        await _settle(pilot, lambda: isinstance(app.screen, CreateTaskDialog))

        app.screen.query_one("#btn-task-create", Button).press()
        await _settle(pilot)
        assert _text(app.screen.query_one("#error-task-name", Label)) == "任务名称不能为空"
        assert not any(c[1] == "/task/" and c[0] == "POST" for c in offline_backend.calls)

        app.screen.query_one("#input-task-name", Input).value = "新任务"
        app.screen.query_one("#input-task-description", Input).value = "新任务的描述"
        app.screen.query_one("#btn-task-create", Button).press()
        await _settle(
            pilot,
            lambda: any(c[1] == "/task/" and c[0] == "POST" for c in offline_backend.calls),
        )
        payload = offline_backend.last_payload("/task/", "POST")
        assert payload["name"] == "新任务"
        assert payload["description"] == "新任务的描述"


# ---------------------------------------------------------------------------
# 定时任务列表 / 详情
# ---------------------------------------------------------------------------


async def test_job_list_renders_and_filters(offline_backend):
    """两个 Job 卡片 + 触发规则 + 类型筛选打到后端。"""
    app = _host(JobListScreen())
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, lambda: len(app.screen.query(".work-card")) == 2)

        assert _text(app.screen.query_one("#job-count", Label)) == "共 2 个任务"
        texts = " ".join(_text(label) for label in app.screen.query(Label))
        assert "Cron: 0 * * * *" in texts
        assert "间隔: 1小时30分钟" in texts
        assert "⚡" in texts and "🔔" in texts

        app.screen.query_one("#job-type-filter", Select).value = "reminder"
        await _settle(pilot, lambda: len(app.screen.query(".work-card")) == 1)

        calls = [c for c in offline_backend.calls if c[1] == "/job/jobs"]
        assert calls[-1][2].get("job_type") == "reminder"


async def test_job_card_pause_and_execute(offline_backend):
    """卡片上的暂停 / 立即执行各发一个 POST，并刷新列表状态。"""
    app = _host(JobListScreen())
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, lambda: len(app.screen.query(".work-card")) == 2)

        app.screen.query_one("#job-pause-job-alpha", Button).press()
        await _settle(
            pilot,
            lambda: offline_backend.called("/job/job-alpha/pause"),
        )
        await _settle(
            pilot,
            lambda: any(j["job_id"] == "job-alpha" and j["status"] == "paused"
                        for j in offline_backend.jobs),
        )
        # 暂停后卡片上应该出现「恢复」而不是「暂停」
        await _settle(pilot, lambda: bool(app.screen.query("#job-resume-job-alpha")))

        app.screen.query_one("#job-resume-job-alpha", Button).press()
        await _settle(pilot, lambda: offline_backend.called("/job/job-alpha/resume"))
        await _settle(pilot, lambda: bool(app.screen.query("#job-pause-job-alpha")))

        app.screen.query_one("#job-exec-job-alpha", Button).press()
        await _settle(pilot, lambda: offline_backend.called("/job/job-alpha/execute"))


async def test_job_detail_shows_executions_and_full_result(offline_backend):
    """详情：默认 5 条执行记录 + 「查看全部」；单条可打开完整输出。"""
    app = _host(JobDetailScreen(job_id="job-alpha"))
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, lambda: len(app.screen.query(".work-exec-row")) == 5)

        texts = " ".join(_text(label) for label in app.screen.query(Label))
        assert "执行历史 (6)" in texts
        assert "触发器" in texts and "执行内容" in texts

        app.screen.query_one("#btn-show-all-executions", Button).press()
        await _settle(pilot, lambda: len(app.screen.query(".work-exec-row")) == 6)

        app.screen.query_one("#job-result-exec-0", Button).press()
        await _settle(pilot, lambda: bool(app.screen.query(".job-result")))
        assert "第 0 次巡检输出" in " ".join(
            _text(widget) for widget in app.screen.query(".work-text-block")
        )


async def test_job_detail_is_full_screen_and_can_pause(offline_backend):
    """Job 详情同样是整屏；「暂停」走 ``POST /job/{id}/pause``。"""
    app = _host(JobListScreen())
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, lambda: len(app.screen.query(".work-card")) == 2)

        app.screen.query_one("#job-open-job-alpha", Button).press()
        await _settle(
            pilot,
            lambda: isinstance(app.screen, JobDetailScreen)
            and bool(app.screen.query("#job-executions")),
        )

        assert not app.screen.is_modal
        assert any(isinstance(s, JobListScreen) for s in app.screen_stack)

        app.screen.query_one("#btn-pause-job", Button).press()
        await _settle(pilot, lambda: offline_backend.called("/job/job-alpha/pause"))


# ---------------------------------------------------------------------------
# 入口
# ---------------------------------------------------------------------------


async def test_info_sidebar_task_and_job_rows_open_managers(offline_backend):
    """右栏「Agent Task / 后台Job」两行可点击（对齐 Web 的两个 nav 按钮）。"""
    from broca_tui.widgets.layout.info_sidebar import InfoSidebar

    class _SidebarHost(ThemedApp):
        CSS_PATH = _ScreenHost.CSS_PATH

        def compose(self):
            yield InfoSidebar(session_id="sess-alpha", id="info-sidebar")

        def on_info_sidebar_navigate_to_tasks(self, event) -> None:
            self.push_screen(TaskListScreen(session_id=event.session_id))

        def on_info_sidebar_navigate_to_jobs(self, event) -> None:
            self.push_screen(JobListScreen(session_id=event.session_id))

    app = _SidebarHost()
    async with app.run_test(size=(60, 40)) as pilot:
        await _settle(pilot, lambda: bool(app.query("#row-tasks")))

        await pilot.click("#row-tasks")
        await _settle(pilot, lambda: isinstance(app.screen, TaskListScreen))
        assert app.screen._session_id == "sess-alpha"

        app.pop_screen()
        await _settle(pilot, lambda: not isinstance(app.screen, TaskListScreen))

        await pilot.click("#row-jobs")
        await _settle(pilot, lambda: isinstance(app.screen, JobListScreen))
        assert app.screen._session_id == "sess-alpha"


async def test_entry_points_live_only_in_right_sidebar(offline_backend):
    """管理页入口**只在右侧栏**（对齐 Web）；会话列表页头不带这两个入口。"""
    from broca_tui.screens.session_list import SessionListScreen

    app = _host(SessionListScreen())
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, lambda: isinstance(app.screen, SessionListScreen))
        assert len(app.screen.query("#btn-open-tasks")) == 0
        assert len(app.screen.query("#btn-open-jobs")) == 0


# ---------------------------------------------------------------------------
# store 级：筛选 / 分页 / 删除后回退页码
# ---------------------------------------------------------------------------


async def test_stores_reset_page_on_filter_and_step_back_when_empty(offline_backend):
    """筛选变化把页码归 1；删光某页时自动回退一页（不留空白页）。"""
    task_store = TaskStore()
    task_store.set_page_size(2)
    await task_store.load_tasks()
    assert task_store.page == 1 and len(task_store.tasks) == 2

    task_store.set_page(2)
    await task_store.load_tasks()
    assert len(task_store.tasks) == 1

    task_store.set_status_filter("pending")
    assert task_store.page == 1, "筛选变化后页码应归 1"

    job_store = JobStore()
    job_store.set_page_size(1)
    await job_store.load_jobs()
    assert job_store.total == 2 and job_store.page == 1
    job_store.set_page(2)
    await job_store.load_jobs()
    assert len(job_store.jobs) == 1

    # 删掉第 2 页唯一的那条 → 回退到第 1 页，列表不为空
    await job_store.delete_job(str(job_store.jobs[0]["job_id"]))
    assert job_store.page == 1
    assert job_store.jobs, "删到本页空了应该回退一页，而不是停在空白页"


# ---------------------------------------------------------------------------
# 焦点残留（规则 5）：新屏幕上的按钮点完不能留下 hover 沾粘
# ---------------------------------------------------------------------------


# ---------------------------------------------------------------------------
# 页头留白（四个管理屏共用 .work-header）
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("screen_factory", "title_text"),
    [
        (lambda: TaskListScreen(), "任务管理"),
        (lambda: JobListScreen(), "定时任务管理"),
        (lambda: TaskDetailScreen(task_id="task-alpha"), "任务详情"),
        (lambda: JobDetailScreen(job_id="job-alpha"), "任务详情"),
    ],
    ids=["task-list", "job-list", "task-detail", "job-detail"],
)
async def test_work_header_keeps_one_blank_line_above(
    offline_backend, screen_factory, title_text
):
    """页头文字统一离终端顶部空一行。

    历史 bug：``.work-header`` 只高 3 行且 ``align: middle`` 居中的是**子控件包围盒**
    ——「← 返回」按钮的 ``min-height: 3`` 把包围盒撑满 3 行，居中偏移变成 0，标题
    直接贴在第 0 行；同时按钮文字比标题低一行。这里同时守住两件事：
    第 0 行留白、以及页头内所有控件的文字落在同一行。
    """
    app = _host(screen_factory())
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, lambda: bool(app.screen.query(".work-header")))

        header = app.screen.query_one(".work-header")
        children = list(header.children)
        assert header.region.y == 0 and header.region.height == 4
        assert children, "页头不该是空壳"
        assert {child.region.y for child in children} == {1}, (
            "页头内所有控件（标题 / 计数 / 按钮）必须同处第 1 行："
            f"{[(c.id, c.region.y) for c in children]}"
        )

        strips = app.screen._compositor.render_strips()
        assert strips[0].text.strip() == "", "页头之上的第 0 行必须留白"
        top_line = strips[1].text
        assert title_text in top_line
        assert "返回" in top_line, "「返回」按钮的文字应与标题同一行，而不是低一行"


async def test_work_buttons_leave_no_focus_residue(offline_backend):
    """列表页的「刷新」「切换状态」按钮：点击 + 移开鼠标后必须回到静止态。"""
    from tests.test_focus_visible import _assert_no_residue

    app = _host(TaskListScreen())
    async with app.run_test(size=(140, 40)) as pilot:
        await _settle(pilot, lambda: len(app.screen.query(".work-card")) == 3)

        await _assert_no_residue(
            app, pilot, app.screen.query_one("#btn-refresh-tasks", Button)
        )
        await _settle(pilot, lambda: len(app.screen.query(".work-card")) == 3)
        await _assert_no_residue(
            app, pilot, app.screen.query_one("#task-cycle-task-alpha", Button)
        )


# ---------------------------------------------------------------------------
# 真宿主：ChatScreen 的消息接线（右栏两行 → 管理屏）
# ---------------------------------------------------------------------------


async def test_chat_screen_opens_task_manager_from_info_row(offline_backend):
    """``BrocaTUIApp`` 里点右栏「Agent Task」→ ChatScreen 的 handler 真的挂上了。

    为什么单独测：宿主 App 里的 handler 名（``on_info_sidebar_navigate_to_tasks``）
    是 Textual 由 namespace + 类名推导出来的，写错会静默不响应（点击毫无反应）。
    """
    from broca_tui.app import BrocaTUIApp
    from broca_tui.screens.chat import ChatScreen

    app = BrocaTUIApp()
    async with app.run_test(size=(140, 45)) as pilot:
        await _settle(
            pilot,
            lambda: isinstance(app.screen, ChatScreen)
            and bool(app.screen.query("#row-tasks")),
        )

        await pilot.click("#row-tasks")
        await _settle(pilot, lambda: isinstance(app.screen, TaskListScreen))
        assert isinstance(app.screen, TaskListScreen)
        assert app.screen._session_id == "sess-alpha"

        app.pop_screen()
        await _settle(pilot, lambda: isinstance(app.screen, ChatScreen))
        await pilot.click("#row-jobs")
        await _settle(pilot, lambda: isinstance(app.screen, JobListScreen))
        assert app.screen._session_id == "sess-alpha"
