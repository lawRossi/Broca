"""明细模式渲染对齐 Web ``MessageItem.vue`` 的回归。

对齐基准（``packages/features/src/components/message/``）：

* ``messageModel.ts`` —— 五类家族 / 图标 / 发送者标签 / 时间格式 / 正文提取 /
  工具状态与参数结果策略 / 内联 diff；
* ``MessageItem.vue`` —— 头部（``system`` 不显示）、思考折叠、工具三段折叠、
  用户消息 300 字符折叠 + 附件 chips、错误严重度 + 恢复建议、其余走 Markdown。

分两层取证：纯函数（``core/message_view.py`` / ``message_card_sections.py``）逐个
断言口径，再由真实 widget 断言「折叠 / 展开 / 显隐」这类只能看 DOM 的行为。
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta
from pathlib import Path

import pytest
from textual.app import ComposeResult
from textual.widgets import Button, Label, Static

from broca_tui.core.message_diff import build_line_diff, fold_text, tool_diff
from broca_tui.core.message_view import (
    DEFAULT_TOOL_DISPLAY,
    error_severity,
    file_icon,
    format_file_size,
    format_message_time,
    message_icon,
    message_kind,
    message_text,
    parse_tool_args,
    reasoning_text,
    recovery_hint,
    sender_label,
    tool_display_policy,
    tool_file_path,
    tool_result_text,
    tool_status,
    user_files,
)
from broca_tui.core.tool_payload import CUSTOM_PREVIEW_LINES
from broca_tui.widgets.message.message_card import MessageCard
from broca_tui.widgets.message.message_card_model import custom_tool_text
from broca_tui.widgets.message.message_card_sections import (
    body_section,
    card_icon,
    card_title,
    error_section,
    files_text,
    tool_section,
    user_section,
)
from broca_tui.widgets.message.message_list import MessageList
from tests._themed_app import ThemedApp

CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")


def _text(widget) -> str:
    """取 widget 的纯文本（``Static.render()`` 可能返回 rich ``Content`` 或 ``RichVisual``）。"""
    rendered = widget.render()
    for candidate in (rendered, getattr(rendered, "_renderable", None)):
        if candidate is None:
            continue
        plain = getattr(candidate, "plain", None)
        if isinstance(plain, str):
            return plain
        markup = getattr(candidate, "markup", None)
        if isinstance(markup, str):
            return markup
        source = getattr(candidate, "markup", None)
        if isinstance(source, str):
            return source
        try:
            text = str(candidate)
        except Exception:
            continue
        if not text.startswith("<") and "RichVisual(" not in text:
            return text
    return str(rendered)


def _msg(msg_type: str, data: dict | None = None, **extra) -> dict:
    message = {"message_type": msg_type, "message_id": extra.pop("message_id", "m-1"), "data": data or {}}
    message.update(extra)
    return message


# ---------------------------------------------------------------------------
# 1. 五类家族（messageKind）
# ---------------------------------------------------------------------------


def test_five_kinds_match_web():
    assert message_kind(_msg("user_message")) == "user"
    assert message_kind(_msg("x", role="user")) == "user"
    assert message_kind(_msg("agent_response")) == "agent"
    assert message_kind(_msg("agent_notify")) == "agent"
    assert message_kind(_msg("tool_call")) == "tool"
    assert message_kind(_msg("error")) == "error"
    assert message_kind(_msg("agent_error")) == "error"
    assert message_kind(_msg("task_error")) == "error"
    # 系统通告：压缩提示 / 命令结果 / role=system
    assert message_kind(_msg("agent_system_message")) == "system"
    assert message_kind(_msg("command_result")) == "system"
    assert message_kind(_msg("x", role="system")) == "system"
    assert message_kind(_msg("x", role="agent_system")) == "system"


# ---------------------------------------------------------------------------
# 2. 图标 / 发送者标签 / 时间
# ---------------------------------------------------------------------------


def test_tool_icon_carries_call_status():
    assert message_icon("tool", "running") == "🔧⏳"
    assert message_icon("tool", "success") == "🔧✅"
    assert message_icon("tool", "error") == "🔧❌"
    assert message_icon("tool") == "🔧"
    assert message_icon("user") == "👤"
    assert message_icon("error") == "⚠️"


def test_agent_sourced_user_message_uses_robot_icon():
    human = _msg("user_message", {"content": "hi"})
    agent = _msg("user_message", {"content": "[Request from @alice]: hi", "from_agent": True})
    assert card_icon(human) == "👤"
    assert card_icon(agent) == "🤖"


def test_sender_label_matches_web():
    names = {"agent-main": "Broca", "agent-b": "Bob"}
    # 人类输入，发给「当前 agent」→ You
    own = _msg("user_message", {"content": "hi"}, receiver_id="agent-main")
    assert sender_label(own, "user", names, current_agent_id="agent-main") == "You"
    # 发给别的 agent → You → @name
    other = _msg("user_message", {"content": "hi"}, receiver_id="agent-b")
    assert sender_label(other, "user", names, current_agent_id="agent-main") == "You → @Bob"
    # agent 来源的 user_message
    from_agent = _msg("user_message", {"content": "[Request from @alice]: 看下", "from_agent": True})
    assert sender_label(from_agent, "user", names) == "Agent · @alice"
    # 系统组件（不是 agent）
    system_src = _msg(
        "user_message", {"content": "[Notify from process_manager] done", "from_agent": True}
    )
    assert sender_label(system_src, "user", names) == "process_manager"
    # 工具 / 错误 / 系统 / 助手
    assert sender_label(_msg("tool_call"), "tool", names) == "Tool"
    assert sender_label(_msg("tool_call", sender_id="agent-main"), "tool", names) == "@Broca - Tool"
    assert sender_label(_msg("error"), "error", names) == "Error"
    assert sender_label(_msg("system_message"), "system", names) == "System"
    assert sender_label(_msg("agent_response", sender_id="agent-main"), "agent", names) == "@Broca"
    assert sender_label(_msg("agent_response"), "agent", names) == "Assistant"


def test_format_message_time_three_granularities():
    now = datetime(2026, 5, 4, 12, 0, 0)
    assert format_message_time("2026-05-04T09:08:07", now) == "09:08:07"
    assert format_message_time("2026-03-01T09:08:07", now) == "03-01 09:08"
    assert format_message_time("2024-03-01T09:08:07", now) == "2024-03-01 09:08"
    assert format_message_time("", now) == ""
    # 解析不了的字符串原样输出，不能把时间吞成空
    assert format_message_time("not-a-time", now) == "not-a-time"
    # epoch 秒
    just_before = (now - timedelta(minutes=3)).timestamp()
    assert format_message_time(just_before, now) == "11:57:00"


# ---------------------------------------------------------------------------
# 3. 正文提取（command_result / 多模态 / 双层 JSON / 附件尾巴）
# ---------------------------------------------------------------------------


def test_message_text_handles_backend_shapes():
    assert message_text(_msg("user_message", {"content": "你好", "raw_input": "你好"})) == "你好"
    # command_result：data.result 是对象时取 message / value，再退化到 JSON
    command = _msg("command_result", {"result": {"message": "已清理"}})
    assert message_text(command) == "已清理"
    assert message_text(_msg("command_result", {"result": "纯文本结果"})) == "纯文本结果"
    # 多模态分片
    parts = _msg("agent_response", {"content": [{"type": "text", "text": "分段"}, {"type": "text", "text": "文本"}]})
    assert message_text(parts) == "分段文本"
    # 双层编码
    nested = json.dumps({"content": json.dumps({"content": "内层"})})
    assert message_text(_msg("agent_response", {"content": nested})) == "内层"
    # 用户消息的附件尾巴被切掉（附件另走 chips）
    with_files = _msg("user_message", {"content": "看图[附件文件]: mock.png (1.2 KB)"})
    assert message_text(with_files) == "看图"
    # 工具调用正文就是工具名
    assert message_text(_msg("tool_call", {"tool_name": "read_file"})) == "read_file"


def test_reasoning_text_prefers_data_then_json_content():
    direct = _msg("agent_response", {"content": "答案", "reasoning_content": "直接给的"})
    assert reasoning_text(direct) == "直接给的"
    embedded = _msg("agent_response", {"content": json.dumps({"content": "答案", "reasoning_content": "JSON 里的"})})
    assert reasoning_text(embedded) == "JSON 里的"
    assert reasoning_text(_msg("agent_response", {"content": "纯文本"})) == ""
    # 只有 agent 家族才渲染思考
    assert card_title(_msg("tool_call", {"tool_name": "x"}), {}, "") == "Tool"


# ---------------------------------------------------------------------------
# 4. 工具：状态 / 路径 / 参数结果策略（DEFAULT_TOOL_DISPLAY）
# ---------------------------------------------------------------------------


def test_tool_status_and_path():
    running = _msg("tool_call", {"tool_name": "read_file", "arguments": {"path": "/repo/a.py"}})
    assert tool_status(running) == "running"
    assert tool_file_path(running) == "/repo/a.py"
    ok = _msg("tool_call", {"tool_name": "read_file", "result": "done"})
    assert tool_status(ok) == "success"
    failed = _msg("tool_call", {"tool_name": "read_file", "status": "failed"})
    assert tool_status(failed) == "error"
    # 参数可以是 JSON 字符串（后端常见形态）
    assert parse_tool_args(_msg("tool_call", {"tool_name": "x", "arguments": '{"a": 1}'})) == {"a": 1}
    assert tool_file_path(_msg("tool_call", {"tool_name": "x"})) is None


def test_tool_display_policy_matches_shared_defaults():
    def policy(name: str, args: dict, result: str = "ok") -> dict:
        message = _msg("tool_call", {"tool_name": name, "arguments": args, "result": result})
        return tool_display_policy(message)

    # read_file：不显示参数（Web `hideParameters`），结果要显示
    read = policy("read_file", {"path": "README.md"})
    assert read["show_parameters"] is False and read["show_result"] is True
    # 编辑类：显示参数（含 old/new），结果隐藏（Web `hideResult`）
    write = policy("write_file", {"path": "a.py", "content": "x"}, result="")
    assert write["show_parameters"] is True and write["show_result"] is False
    # ask_user / todo_management：默认展开
    assert policy("ask_user", {"question": "?"})["expand_parameters"] is True
    assert policy("todo_management", {"todos": []})["expand_parameters"] is True
    # 普通工具：默认都收起
    shell = policy("bash", {"command": "ls"})
    assert shell["expand_parameters"] is False and shell["expand_result"] is False
    # 策略常量本身与共享层一致
    assert DEFAULT_TOOL_DISPLAY["hide_parameters"] == ("read_file",)
    assert set(DEFAULT_TOOL_DISPLAY["hide_result"]) == {"todo_management", "edit_file", "write_file"}


def test_tool_result_text_handles_object_payload():
    assert tool_result_text(_msg("tool_call", {"tool_name": "x", "result": "纯文本"})) == "纯文本"
    assert tool_result_text(_msg("tool_call", {"tool_name": "x", "result": {"message": "已写入"}})) == "已写入"
    assert tool_result_text(_msg("tool_call", {"tool_name": "x"})) == ""


def test_tool_section_shows_head_and_segments():
    edit = _msg(
        "tool_call",
        {
            "tool_name": "edit_file",
            "arguments": {"path": "/repo/a.py", "old_text": "old line", "new_text": "new line"},
            "result": "已修改",
        },
    )
    section = tool_section(edit)
    assert section["head"] == "edit_file   /repo/a.py"
    # edit_file 走 Web `tool-edit_file` 专用槽：行级 diff 直接铺开，
    # 参数 / 结果 / 折叠式 diff 三段都被顶掉（Web 的槽同样替换掉兜底内容）
    assert section["custom"]["visible"] is True
    assert section["custom"]["kind"] == "diff"
    assert section["custom"]["lines"] == [
        ("removed", "old line"),
        ("added", "new line"),
    ]
    assert section["params"]["visible"] is False
    assert section["result"]["visible"] is False
    assert section["diff"]["visible"] is False


def test_tool_section_keeps_generic_fallback_without_custom_body():
    """没有专用槽的工具照旧走「参数 / 结果 / 折叠式 diff」三段。"""
    patched = _msg(
        "tool_call",
        {
            "tool_name": "apply_patch",
            "arguments": {"path": "/repo/a.py", "old_text": "old", "new_text": "new"},
            "result": "ok",
        },
    )
    section = tool_section(patched)
    assert section["custom"]["visible"] is False
    assert section["params"]["visible"] is True
    assert section["result"]["visible"] is True
    assert section["diff"]["visible"] is True
    assert section["diff"]["preview_lines"] == 40


def test_tool_section_custom_bodies_match_web_slots():
    """三个专用正文逐条对齐 Web ``ChatWorkspace.vue`` 的 ``tool-*`` 槽。"""
    write = tool_section(
        _msg(
            "tool_call",
            {"tool_name": "write_file", "arguments": {"path": "b.py", "content": "print(1)\n"}},
        )
    )
    assert write["custom"] == {
        "visible": True,
        "kind": "content",
        "lines": [],
        "text": "print(1)\n",
        "items": [],
        # 单行正文不触发折叠（元数据总是带上，显隐由 `collapsible` 决定）
        "total_lines": 1,
        "preview_lines": 15,
        "collapsible": False,
    }
    assert (write["params"]["visible"], write["result"]["visible"]) == (False, False)

    todo = tool_section(
        _msg(
            "tool_call",
            {
                "tool_name": "todo_management",
                "arguments": {
                    "action": "create",
                    "todos": [
                        {"name": "写计划", "status": "completed"},
                        {"name": "写代码", "status": "in_progress"},
                    ],
                },
            },
        )
    )
    assert todo["custom"]["kind"] == "todos"
    assert todo["custom"]["items"] == [
        {"name": "写计划", "status": "completed"},
        {"name": "写代码", "status": "in_progress"},
    ]
    # todo_management 的参数段默认展开，但专用正文顶掉它
    assert todo["params"]["expanded"] is True and todo["params"]["visible"] is False

    # 没有 todos 的调用（action=read）回落通用分区，而不是画一张空卡
    read = tool_section(
        _msg(
            "tool_call",
            {"tool_name": "todo_management", "arguments": {"action": "read", "todo_id": "1"}, "result": "[]"},
        )
    )
    assert read["custom"]["visible"] is False
    assert read["params"]["visible"] is True
    # 结果段仍受 Web `hideResult` 约束（todo_management 本来就不显示结果原文）
    assert read["result"]["visible"] is False


def test_custom_bodies_fold_when_too_long():
    """超长专用正文折叠（Web 侧是 ``max-height: 24rem`` 滚动框，TUI 折叠成前 N 行）。"""
    old_text = "\n".join(f"old-{i}" for i in range(30))
    new_text = "\n".join(f"new-{i}" for i in range(30))
    edit = tool_section(
        _msg(
            "tool_call",
            {"tool_name": "edit_file", "arguments": {"path": "a.py", "old_text": old_text, "new_text": new_text}},
        )
    )
    assert edit["custom"]["collapsible"] is True
    assert edit["custom"]["total_lines"] == len(edit["custom"]["lines"]) == 60
    assert edit["custom"]["preview_lines"] == CUSTOM_PREVIEW_LINES == 15

    write = tool_section(
        _msg(
            "tool_call",
            {"tool_name": "write_file", "arguments": {"path": "b.py", "content": old_text}},
        )
    )
    assert write["custom"]["collapsible"] is True
    assert write["custom"]["total_lines"] == 30

    # 短正文不折叠：按钮不出现，正文原样铺开
    short = tool_section(
        _msg("tool_call", {"tool_name": "write_file", "arguments": {"path": "b.py", "content": "a\nb"}})
    )
    assert short["custom"]["collapsible"] is False
    assert short["custom"]["total_lines"] == 2

    # 待办清单天生很短，长清单也不折叠（少一次点击）
    todos = tool_section(
        _msg(
            "tool_call",
            {
                "tool_name": "todo_management",
                "arguments": {"action": "create", "todos": [{"name": f"T{i}", "status": "pending"} for i in range(40)]},
            },
        )
    )
    assert todos["custom"]["total_lines"] == 40
    assert todos["custom"]["collapsible"] is False


def test_ask_user_custom_body_matches_web_slot():
    """``ask_user`` 对齐 Web ``tool-ask_user`` 槽：问题 + 选项 + 用户回答。"""
    asked = tool_section(
        _msg(
            "tool_call",
            {
                "tool_name": "ask_user",
                "arguments": {
                    "question": "用哪种方案？",
                    "options": [
                        {"name": "方案 A", "description": "改动小"},
                        {"name": "方案 B"},
                    ],
                },
                "result": "方案 A",
                "status": "success",
            },
        )
    )
    assert asked["custom"]["visible"] is True
    assert asked["custom"]["kind"] == "ask"
    assert asked["custom"]["question"] == "用哪种方案？"
    assert asked["custom"]["options"] == [
        {"name": "方案 A", "description": "改动小"},
        {"name": "方案 B", "description": ""},
    ]
    assert asked["custom"]["answer"] == "方案 A"
    # 专用正文顶掉通用三段（Web 的槽同样替换兜底内容）
    assert asked["params"]["visible"] is False
    assert asked["result"]["visible"] is False

    # 超时 / 投递失败的结果不是「用户回答」，不能画成用户答过
    failed = tool_section(
        _msg(
            "tool_call",
            {
                "tool_name": "ask_user",
                "arguments": {"question": "在吗"},
                "result": "No answer received from user.",
                "status": "error",
            },
        )
    )
    assert failed["custom"]["answer"] == ""
    assert failed["custom"]["question"] == "在吗"

    # 三者全空（比如参数丢了）回落通用分区，不画空卡
    empty = tool_section(_msg("tool_call", {"tool_name": "ask_user"}))
    assert empty["custom"]["visible"] is False


def test_custom_tool_text_folds_diff_and_content():
    """``custom_tool_text`` 的 ``limit`` 只截断 diff / 正文，待办与问答不折叠。"""
    lines = [("removed", f"old-{i}") for i in range(20)]
    assert custom_tool_text({"kind": "diff", "lines": lines}, 3).plain.splitlines() == [
        "- old-0",
        "- old-1",
        "- old-2",
    ]
    assert len(custom_tool_text({"kind": "diff", "lines": lines}, None).plain.splitlines()) == 20
    body = "\n".join(f"line-{i}" for i in range(20))
    assert custom_tool_text({"kind": "content", "text": body}, 2).plain == "line-0\nline-1"
    assert custom_tool_text({"kind": "content", "text": body}, None).plain == body
    assert custom_tool_text({"kind": "todos", "items": [{"name": f"T{i}", "status": "pending"} for i in range(20)]}, 2).plain.count("\n") == 19


def test_read_file_has_no_custom_body():
    """``read_file`` 没有专用槽：无参数段 + 结果段折叠，通用渲染本来就与 Web 一致。"""
    read = tool_section(
        _msg(
            "tool_call",
            {"tool_name": "read_file", "arguments": {"path": "README.md"}, "result": "# 标题"},
        )
    )
    assert read["custom"]["visible"] is False
    assert read["params"]["visible"] is False
    assert read["result"]["visible"] is True


# ---------------------------------------------------------------------------
# 5. 内联 diff（有界 LCS）
# ---------------------------------------------------------------------------


def test_build_line_diff_marks_added_removed_and_context():
    lines = build_line_diff("a\nb\nc", "a\nB\nc")
    assert lines == [("unchanged", "a"), ("removed", "b"), ("added", "B"), ("unchanged", "c")]
    assert tool_diff(_msg("tool_call", {"tool_name": "read_file", "arguments": {"path": "a"}})) is None


def test_build_line_diff_falls_back_for_huge_inputs():
    old = "\n".join(str(i) for i in range(600))
    new = "\n".join(str(i + 1) for i in range(600))
    lines = build_line_diff(old, new)
    kinds = {kind for kind, _ in lines}
    assert kinds <= {"added", "removed", "unchanged"}
    # 超限时退化成整块替换：不再逐行对齐（否则会算 36 万个单元格）
    assert sum(1 for kind, _ in lines if kind == "added") == 600


def test_fold_text_chars_and_lines():
    text, truncated = fold_text("x" * 400, 300)
    assert truncated is True and text.endswith("…") and len(text) == 301
    same, truncated = fold_text("x" * 10, 300)
    assert same == "x" * 10 and truncated is False
    body, truncated = fold_text("\n".join("l" for _ in range(30)), 25, mode="lines")
    assert truncated is True and body.endswith("l")


# ---------------------------------------------------------------------------
# 6. 用户消息：折叠 + 附件 chips
# ---------------------------------------------------------------------------


def test_user_files_and_chips():
    message = _msg(
        "user_message",
        {
            "content": "看这两张",
            "files": [
                {"name": "mock.png", "type": "image/png", "size": 2048},
                {"name": "notes.md", "type": "text/markdown", "size": 12},
            ],
        },
    )
    files = user_files(message)
    assert [f["name"] for f in files] == ["mock.png", "notes.md"]
    assert file_icon("image/png", "mock.png") == "🖼️"
    assert file_icon(None, "notes.md") == "📃"
    assert format_file_size(2048) == "2.0 KB"
    assert format_file_size(0) == ""
    text = files_text(files)
    assert "🖼️ mock.png  2.0 KB · image/png" in text
    assert "📃 notes.md  12 B · text/markdown" in text


def test_user_section_flags_long_text():
    short = user_section(_msg("user_message", {"content": "短消息"}))
    assert short["is_long"] is False and short["limit"] == 300
    long = user_section(_msg("user_message", {"content": "字" * 301}))
    assert long["is_long"] is True


# ---------------------------------------------------------------------------
# 7. 错误：严重度 + 恢复建议
# ---------------------------------------------------------------------------


def test_error_section_severity_and_hint():
    critical = _msg(
        "agent_error",
        {"content": "连接断开", "severity": "critical", "recovery_hint": "重连后再试"},
    )
    assert error_severity(critical) == "critical"
    assert recovery_hint(critical) == "重连后再试"
    section = error_section(critical)
    assert section["severity_label"] == "严重"
    assert section["text"] == "连接断开"
    assert section["hint"] == "重连后再试"
    warning = error_section(_msg("error", {"content": "慢", "severity": "warning"}))
    assert warning["severity_label"] == "警告"
    assert error_section(_msg("error", {"content": "无严重度"}))["severity_label"] == ""


# ---------------------------------------------------------------------------
# 8. 正文渲染方式：Markdown vs 纯文本
# ---------------------------------------------------------------------------


def test_body_section_markdown_flags():
    assert body_section(_msg("agent_response", {"content": "**粗体**"})) == {
        "markdown": True,
        "text": "**粗体**",
    }
    assert body_section(_msg("command_result", {"result": "ok"}))["markdown"] is True
    assert body_section(_msg("system_message", {"content": "提示"}))["markdown"] is True
    # user / tool / error 走各自的分支，正文不由 Markdown 渲染
    assert body_section(_msg("user_message", {"content": "hi"}))["text"] == ""
    assert body_section(_msg("tool_call", {"tool_name": "x"}))["text"] == ""
    assert body_section(_msg("error", {"content": "boom"}))["text"] == ""


# ---------------------------------------------------------------------------
# 9. Widget：折叠 / 展开 / 显隐
# ---------------------------------------------------------------------------


class _ListHost(ThemedApp):
    CSS_PATH = CSS_PATH

    def compose(self) -> ComposeResult:
        yield MessageList(id="message-list")


def _cards(app) -> list[MessageCard]:
    ml = app.query_one("#message-list", MessageList)
    return [c for c in ml.query_one("#turn-area").children if isinstance(c, MessageCard)]


async def _settle(pilot, predicate=None, attempts: int = 40) -> bool:
    for _ in range(attempts):
        if predicate is not None and predicate():
            await pilot.pause()
            return True
        await pilot.pause(0.05)
    return predicate() if predicate is not None else True


@pytest.mark.asyncio
async def test_widget_collapses_sections_until_clicked():
    """工具参数/结果、思考都默认收起；点按钮就地展开（不重建卡片）。"""
    app = _ListHost()
    async with app.run_test(size=(120, 40)) as pilot:
        ml = app.query_one("#message-list", MessageList)
        ml.set_display_mode("detail")
        ml.set_messages(
            [
                _msg(
                    "tool_call",
                    {"tool_name": "bash", "arguments": {"command": "ls -la"}, "result": "a b c"},
                    message_id="m-tool",
                ),
                _msg(
                    "agent_response",
                    {"content": json.dumps({"content": "答案", "reasoning_content": "先想一想"})},
                    message_id="m-agent",
                ),
            ]
        )
        await _settle(pilot, lambda: len(_cards(app)) == 2)
        tool_card, agent_card = (c for c in _cards(app))

        # 默认收起：正文不存在于可见区域，按钮是「▶」
        assert tool_card.query_one("#tool-args", Static).display is False
        assert tool_card.query_one("#tool-result", Static).display is False
        assert agent_card.query_one("#reasoning-text", Static).display is False
        assert "▶ 参数" in str(tool_card.query_one("#btn-message-params", Button).label)
        assert "▶ 思考" in str(agent_card.query_one("#btn-message-reasoning", Button).label)

        await pilot.click(tool_card.query_one("#btn-message-params", Button))
        await _settle(pilot, lambda: tool_card.query_one("#tool-args", Static).display)
        assert "ls -la" in _text(tool_card.query_one("#tool-args", Static))
        assert "▼ 参数" in str(tool_card.query_one("#btn-message-params", Button).label)

        await pilot.click(agent_card.query_one("#btn-message-reasoning", Button))
        await _settle(pilot, lambda: agent_card.query_one("#reasoning-text", Static).display)
        assert "先想一想" in _text(agent_card.query_one("#reasoning-text", Static))


@pytest.mark.asyncio
async def test_widget_tool_sections_follow_per_tool_policy():
    """通用三段的显隐 / 默认展开照 ``DEFAULT_TOOL_DISPLAY`` 逐条生效。

    ``ask_user`` 已改走专用正文（Web ``tool-ask_user`` 槽），这里用 ``bash`` 验证
    「默认收起」这一侧，``read_file`` 验证「无参数段」那一侧。
    """
    app = _ListHost()
    async with app.run_test(size=(120, 40)) as pilot:
        ml = app.query_one("#message-list", MessageList)
        ml.set_display_mode("detail")
        ml.set_messages(
            [
                _msg(
                    "tool_call",
                    {"tool_name": "read_file", "arguments": {"path": "README.md"}, "result": "内容"},
                    message_id="m-read",
                ),
                _msg(
                    "tool_call",
                    {"tool_name": "bash", "arguments": {"command": "ls"}, "result": "a.py"},
                    message_id="m-bash",
                ),
            ]
        )
        await _settle(pilot, lambda: len(_cards(app)) == 2)
        read_card, bash_card = (c for c in _cards(app))

        assert read_card.query_one("#message-params-section").display is False, "read_file 不显示参数段"
        assert bash_card.query_one("#message-params-section").display is True
        assert bash_card.query_one("#tool-args", Static).display is False, "参数段默认收起"
        assert bash_card.query_one("#message-result-section").display is True
        assert bash_card.query_one("#tool-result", Static).display is False, "结果段默认收起"


@pytest.mark.asyncio
async def test_widget_user_text_folds_and_expands():
    """用户消息超过 300 字符 → 折叠 + 「展开 ▼」；展开后原文完整可见。"""
    long_text = "详情" * 200
    app = _ListHost()
    async with app.run_test(size=(120, 40)) as pilot:
        ml = app.query_one("#message-list", MessageList)
        ml.set_display_mode("detail")
        ml.set_messages([_msg("user_message", {"content": long_text}, message_id="m-user")])
        await _settle(pilot, lambda: len(_cards(app)) == 1)
        card = _cards(app)[0]

        shown = _text(card.query_one("#user-text", Static))
        assert shown.endswith("…") and len(shown) <= 301
        expand = card.query_one("#btn-message-expand", Button)
        assert expand.display is True and "展开" in str(expand.label)

        await pilot.click(expand)
        await _settle(pilot, lambda: len(_text(card.query_one("#user-text", Static))) > 301)
        assert "收起" in str(expand.label)


@pytest.mark.asyncio
async def test_widget_error_card_shows_severity_and_hint():
    """错误卡片：严重度标签 + 原文 + 💡 恢复建议，且没有头部时间以外的拥挤。"""
    app = _ListHost()
    async with app.run_test(size=(120, 40)) as pilot:
        ml = app.query_one("#message-list", MessageList)
        ml.set_display_mode("detail")
        ml.set_messages(
            [
                _msg(
                    "agent_error",
                    {"content": "模型超时", "severity": "warning", "recovery_hint": "稍后重试"},
                    message_id="m-err",
                    timestamp="2026-01-01T10:00:00",
                )
            ]
        )
        await _settle(pilot, lambda: len(_cards(app)) == 1)
        card = _cards(app)[0]
        assert _text(card.query_one("#error-severity", Label)) == "警告"
        assert "模型超时" in _text(card.query_one("#error-text", Static))
        assert "稍后重试" in _text(card.query_one("#recovery-hint", Label))
        # 头部照常存在（error 不是 system）
        assert card.query_one("#message-card-header").display is True


@pytest.mark.asyncio
async def test_widget_system_message_has_no_header():
    """``system`` 家族不显示头部（Web ``v-if="kind !== 'system'"``）。"""
    app = _ListHost()
    async with app.run_test(size=(120, 40)) as pilot:
        ml = app.query_one("#message-list", MessageList)
        ml.set_display_mode("detail")
        ml.set_messages([_msg("agent_system_message", {"content": "上下文已压缩"}, message_id="m-sys")])
        await _settle(pilot, lambda: len(_cards(app)) == 1)
        card = _cards(app)[0]
        assert card.query_one("#message-card-header").display is False
        assert "上下文已压缩" in _text(card.query_one("#message-card-body", Static))


@pytest.mark.asyncio
async def test_widget_tool_diff_preview_and_expand_all():
    """通用工具带 old/new 参数时仍有折叠 diff 段：默认收起，展开后先给 40 行。

    ``edit_file`` 自己走专用正文（见下一条用例），所以这里用一个**没有专用槽**的
    工具名，守住 Web ``MessageItem`` 的兜底 diff 渲染。
    """
    old_text = "\n".join(f"line-{i}" for i in range(60))
    new_text = "\n".join(f"LINE-{i}" for i in range(60))
    app = _ListHost()
    async with app.run_test(size=(120, 40)) as pilot:
        ml = app.query_one("#message-list", MessageList)
        ml.set_display_mode("detail")
        ml.set_messages(
            [
                _msg(
                    "tool_call",
                    {
                        "tool_name": "apply_patch",
                        "arguments": {"path": "a.py", "old_text": old_text, "new_text": new_text},
                    },
                    message_id="m-patch",
                )
            ]
        )
        await _settle(pilot, lambda: len(_cards(app)) == 1)
        card = _cards(app)[0]
        diff_block = card.query_one("#tool-diff", Static)
        assert diff_block.display is False, "diff 默认收起"

        await pilot.click(card.query_one("#btn-message-diff", Button))
        await _settle(pilot, lambda: card.query_one("#tool-diff", Static).display)
        rendered = _text(diff_block)
        lines = rendered.splitlines()
        assert len(lines) == 40, f"预览最多 40 行，实际 {len(lines)}"
        assert lines[0] == "- line-0"

        all_button = card.query_one("#btn-message-diff-all", Button)
        assert all_button.display is True
        assert "显示全部 120 行" == str(all_button.label)

        # 内容高于视口，按钮可能不在可见区域 → 直接触发 Pressed（等价点击）
        all_button.press()
        await _settle(pilot, lambda: "+ LINE-59" in _text(card.query_one("#tool-diff", Static)))
        assert len(_text(card.query_one("#tool-diff", Static)).splitlines()) == 120


@pytest.mark.asyncio
async def test_widget_edit_file_renders_inline_diff_without_toggles():
    """``edit_file`` 走 Web ``tool-edit_file`` 槽：diff 直接铺开，参数/结果/diff 折叠段都不出现。"""
    app = _ListHost()
    async with app.run_test(size=(120, 40)) as pilot:
        ml = app.query_one("#message-list", MessageList)
        ml.set_display_mode("detail")
        ml.set_messages(
            [
                _msg(
                    "tool_call",
                    {
                        "tool_name": "edit_file",
                        "arguments": {"path": "a.py", "old_text": "a = 1", "new_text": "a = 2"},
                        "result": "Successfully edited a.py",
                    },
                    message_id="m-edit",
                )
            ]
        )
        await _settle(pilot, lambda: len(_cards(app)) == 1)
        card = _cards(app)[0]

        custom = card.query_one("#tool-custom", Static)
        assert custom.display is True, "专用 diff 正文必须可见（Web 的槽不折叠）"
        rendered = _text(custom)
        assert rendered.splitlines() == ["- a = 1", "+ a = 2"]
        for selector in ("#message-params-section", "#message-result-section", "#message-diff-section"):
            assert card.query_one(selector).display is False, f"{selector} 应被专用正文顶掉"


@pytest.mark.asyncio
async def test_widget_write_file_renders_content():
    """``write_file`` 走 Web ``tool-write_file`` 槽：直接显示写入的文件正文。"""
    content = "print('hi')\nprint('bye')"
    app = _ListHost()
    async with app.run_test(size=(120, 40)) as pilot:
        ml = app.query_one("#message-list", MessageList)
        ml.set_display_mode("detail")
        ml.set_messages(
            [
                _msg(
                    "tool_call",
                    {
                        "tool_name": "write_file",
                        "arguments": {"path": "b.py", "content": content},
                        "result": "Successfully wrote content to b.py",
                    },
                    message_id="m-write",
                )
            ]
        )
        await _settle(pilot, lambda: len(_cards(app)) == 1)
        card = _cards(app)[0]

        custom = card.query_one("#tool-custom", Static)
        assert custom.display is True
        assert _text(custom) == content
        assert card.query_one("#message-params-section").display is False
        assert card.query_one("#message-result-section").display is False


@pytest.mark.asyncio
async def test_widget_long_edit_file_diff_folds_until_expanded():
    """超长 ``edit_file`` diff 折叠成前 15 行，「显示全部 / 收起」按钮原地进出。"""
    old_text = "\n".join(f"old-{i}" for i in range(20))
    new_text = "\n".join(f"new-{i}" for i in range(20))
    app = _ListHost()
    async with app.run_test(size=(120, 40)) as pilot:
        ml = app.query_one("#message-list", MessageList)
        ml.set_display_mode("detail")
        ml.set_messages(
            [
                _msg(
                    "tool_call",
                    {
                        "tool_name": "edit_file",
                        "arguments": {"path": "a.py", "old_text": old_text, "new_text": new_text},
                        "result": "Successfully edited a.py",
                    },
                    message_id="m-edit-long",
                )
            ]
        )
        await _settle(pilot, lambda: len(_cards(app)) == 1)
        card = _cards(app)[0]
        custom = card.query_one("#tool-custom", Static)
        all_button = card.query_one("#btn-tool-custom-all", Button)

        assert custom.display is True
        assert all_button.display is True, "超长正文必须给出「显示全部」入口"
        assert str(all_button.label) == "显示全部 40 行"
        folded = _text(custom).splitlines()
        assert len(folded) == 15, "折叠成前 15 行"
        assert folded[0] == "- old-0"

        # 内容高于视口时按钮可能不在可见区域 → 直接触发 Pressed（等价点击）
        all_button.press()
        await _settle(pilot, lambda: len(_text(custom).splitlines()) == 40)
        assert len(_text(custom).splitlines()) == 40, "展开后铺开全部行"
        assert str(all_button.label) == "收起 ▲"

        all_button.press()
        await _settle(pilot, lambda: len(_text(custom).splitlines()) == 15)
        assert len(_text(custom).splitlines()) == 15, "可以再收回去"


@pytest.mark.asyncio
async def test_widget_long_write_file_content_folds():
    """超长 ``write_file`` 正文同样折叠；短正文不出现折叠按钮。"""
    long_content = "\n".join(f"line-{i}" for i in range(30))
    app = _ListHost()
    async with app.run_test(size=(120, 40)) as pilot:
        ml = app.query_one("#message-list", MessageList)
        ml.set_display_mode("detail")
        ml.set_messages(
            [
                _msg(
                    "tool_call",
                    {"tool_name": "write_file", "arguments": {"path": "b.py", "content": long_content}},
                    message_id="m-write-long",
                ),
                _msg(
                    "tool_call",
                    {"tool_name": "write_file", "arguments": {"path": "c.py", "content": "x = 1"}},
                    message_id="m-write-short",
                ),
            ]
        )
        await _settle(pilot, lambda: len(_cards(app)) == 2)
        long_card, short_card = (c for c in _cards(app))

        long_custom = long_card.query_one("#tool-custom", Static)
        long_button = long_card.query_one("#btn-tool-custom-all", Button)
        assert len(_text(long_custom).splitlines()) == 15
        assert str(long_button.label) == "显示全部 30 行"
        long_button.press()
        await _settle(pilot, lambda: len(_text(long_custom).splitlines()) == 30)

        short_custom = short_card.query_one("#tool-custom", Static)
        assert _text(short_custom) == "x = 1"
        assert short_card.query_one("#btn-tool-custom-all", Button).display is False


@pytest.mark.asyncio
async def test_widget_ask_user_renders_question_options_and_answer():
    """``ask_user`` 走 Web ``tool-ask_user`` 槽：问题 + 选项 + 「用户回答：」。"""
    app = _ListHost()
    async with app.run_test(size=(120, 40)) as pilot:
        ml = app.query_one("#message-list", MessageList)
        ml.set_display_mode("detail")
        ml.set_messages(
            [
                _msg(
                    "tool_call",
                    {
                        "tool_name": "ask_user",
                        "arguments": {
                            "question": "用哪种方案？",
                            "options": [
                                {"name": "方案 A", "description": "改动小"},
                                {"name": "方案 B"},
                            ],
                        },
                        "result": "方案 A",
                        "status": "success",
                    },
                    message_id="m-ask",
                )
            ]
        )
        await _settle(pilot, lambda: len(_cards(app)) == 1)
        card = _cards(app)[0]
        custom = card.query_one("#tool-custom", Static)

        assert custom.display is True
        assert _text(custom).splitlines() == [
            "用哪种方案？",
            "• 方案 A - 改动小",
            "• 方案 B",
            "用户回答：方案 A",
        ]
        # 参数 / 结果 / diff 三段被专用正文顶掉（不再把参数对象当 JSON 铺出来）
        for selector in ("#message-params-section", "#message-result-section", "#message-diff-section"):
            assert card.query_one(selector).display is False, f"{selector} 应被专用正文顶掉"
        assert card.query_one("#btn-tool-custom-all", Button).display is False


@pytest.mark.asyncio
async def test_widget_todo_management_renders_checklist():
    """``todo_management`` 走 Web ``tool-todo_management`` 槽：✅ / ⏳ / ⬜️ + 名称。"""
    app = _ListHost()
    async with app.run_test(size=(120, 40)) as pilot:
        ml = app.query_one("#message-list", MessageList)
        ml.set_display_mode("detail")
        ml.set_messages(
            [
                _msg(
                    "tool_call",
                    {
                        "tool_name": "todo_management",
                        "arguments": {
                            "action": "create",
                            "name": "任务组",
                            "todos": [
                                {"name": "写计划", "status": "completed"},
                                {"name": "写代码", "status": "in_progress"},
                                {"name": "写测试", "status": "pending"},
                            ],
                        },
                        "result": "Todo group created successfully with ID: 1",
                    },
                    message_id="m-todo",
                )
            ]
        )
        await _settle(pilot, lambda: len(_cards(app)) == 1)
        card = _cards(app)[0]

        custom = card.query_one("#tool-custom", Static)
        assert custom.display is True
        assert _text(custom).splitlines() == ["✅ 写计划", "⏳ 写代码", "⬜️ 写测试"]
        # 参数段（默认展开）被专用清单顶掉：不能再把整个参数对象当 JSON 铺出来
        assert card.query_one("#message-params-section").display is False
        assert card.query_one("#message-result-section").display is False


@pytest.mark.asyncio
async def test_widget_read_file_keeps_result_section_only():
    """``read_file`` 无专用槽：只有可折叠的「结果」段（Web 无参数段）。"""
    app = _ListHost()
    async with app.run_test(size=(120, 40)) as pilot:
        ml = app.query_one("#message-list", MessageList)
        ml.set_display_mode("detail")
        ml.set_messages(
            [
                _msg(
                    "tool_call",
                    {"tool_name": "read_file", "arguments": {"path": "README.md"}, "result": "# 标题"},
                    message_id="m-read",
                )
            ]
        )
        await _settle(pilot, lambda: len(_cards(app)) == 1)
        card = _cards(app)[0]

        assert card.query_one("#tool-custom", Static).display is False
        assert card.query_one("#message-params-section").display is False
        assert card.query_one("#message-result-section").display is True
        assert card.query_one("#tool-result", Static).display is False, "结果默认收起"

        await pilot.click(card.query_one("#btn-message-result", Button))
        await _settle(pilot, lambda: card.query_one("#tool-result", Static).display)
        assert "# 标题" in _text(card.query_one("#tool-result", Static))


@pytest.mark.asyncio
async def test_widget_sender_label_reflects_current_agent():
    """发给别的 agent 的用户消息渲染成 ``You → @name``（Web ``currentAgentId``）。"""
    app = _ListHost()
    async with app.run_test(size=(120, 40)) as pilot:
        ml = app.query_one("#message-list", MessageList)
        ml.set_display_mode("detail")
        ml.set_messages(
            [
                _msg(
                    "user_message",
                    {"content": "帮我看下", "raw_input": "帮我看下"},
                    message_id="m-user",
                    receiver_id="agent-b",
                )
            ],
            {"agent-main": "Broca", "agent-b": "Bob"},
        )
        ml.set_current_agent("agent-main")
        await _settle(pilot, lambda: len(_cards(app)) == 1)
        card = _cards(app)[0]
        assert _text(card.query_one("#message-card-title", Label)) == "You → @Bob"

        # 切到 Bob 视角 → 变回 You（就地更新，不重建卡片）
        ml.set_current_agent("agent-b")
        await _settle(pilot, lambda: "You" == _text(card.query_one("#message-card-title", Label)))
