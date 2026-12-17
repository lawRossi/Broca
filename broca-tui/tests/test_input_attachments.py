"""ChatInput 的附件能力（粘贴 / Ctrl+V / ``!`` 选择 / 发送门禁）。

对齐 Web ``ChatInput.vue`` 的四个判据，逐条在这里钉住：

1. **粘贴文件路径 → 变附件**（Web 的 ``onPaste`` + ``onDrop``）：终端只能给文本，
   所以「拖文件进终端」粘出来的是路径；原样插进输入框等于把附件变成一句话。
2. **粘贴普通文本 → 照原样插入**（不能吞掉用户贴进来的正文）。
3. **``Ctrl+V`` 去问系统剪贴板要图片**（终端不会把图片交给应用，Web 里最常用的
   「截图粘贴」在 TUI 里只能自己实现）。
4. **附件生命周期门禁**：上传中不许发、有失败项不许发、只有附件也能发。

上传一律走 ``FilesAPI`` 替身（``tests/conftest.py`` 的 FakeBackend 只覆盖 JSON 接口，
multipart 上传在 ``test_files_api.py`` 里单独测），因此这里不碰网络。
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from textual import events
from textual.app import ComposeResult
from textual.widgets import ListView

from broca_tui.api.session import SessionAPI
from broca_tui.core.clipboard_files import ClipboardImage
from broca_tui.widgets.input.attachment_bar import AttachmentBar
from broca_tui.widgets.input.chat_input import ChatInput
from broca_tui.widgets.input.text_area import _ChatTextArea
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio
CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")


# ---------------------------------------------------------------------------
# 测试替身
# ---------------------------------------------------------------------------


class FakeFilesAPI:
    """``FilesAPI`` 替身：记录调用、按需失败/挂起。"""

    instances: list["FakeFilesAPI"] = []
    #: 下一次上传的异常（消费后清空）
    fail_with: Exception | None = None
    #: 非 None 时上传会阻塞到它被 set（造「上传中」状态）
    gate: asyncio.Event | None = None

    def __init__(self, client: Any = None) -> None:
        self.path_calls: list[str] = []
        self.byte_calls: list[tuple[str, bytes, str | None]] = []
        self.closed = False
        FakeFilesAPI.instances.append(self)

    async def upload_path(self, path: str | Path) -> dict[str, Any]:
        self.path_calls.append(str(path))
        if FakeFilesAPI.gate is not None:
            await FakeFilesAPI.gate.wait()
        if FakeFilesAPI.fail_with is not None:
            error, FakeFilesAPI.fail_with = FakeFilesAPI.fail_with, None
            raise error
        return _meta(Path(path).name, str(path))

    async def upload_bytes(
        self, name: str, content: bytes, mime: str | None = None
    ) -> dict[str, Any]:
        self.byte_calls.append((name, content, mime))
        if FakeFilesAPI.gate is not None:
            await FakeFilesAPI.gate.wait()
        if FakeFilesAPI.fail_with is not None:
            error, FakeFilesAPI.fail_with = FakeFilesAPI.fail_with, None
            raise error
        return _meta(name, f"/uploads/{name}", mime or "image/png", size=len(content))

    async def close(self) -> None:
        self.closed = True


def _meta(
    name: str,
    path: str,
    mime: str = "image/png",
    size: int = 1234,
) -> dict[str, Any]:
    """后端 ``/files/upload`` 返回的形状（``local_path`` 是 ref 的取数依据）。"""
    return {
        "name": name,
        "url": f"/api/files/raw?path={path}",
        "path": path,
        "local_path": path,
        "size": size,
        "type": mime,
        "sha256": "deadbeef",
    }


@pytest.fixture(autouse=True)
def _reset_fake_api():
    FakeFilesAPI.instances.clear()
    FakeFilesAPI.fail_with = None
    FakeFilesAPI.gate = None
    with patch(
        "broca_tui.widgets.input.input_attachments.FilesAPI", FakeFilesAPI
    ):
        yield


def _api() -> FakeFilesAPI:
    assert FakeFilesAPI.instances, "没有发起上传"
    return FakeFilesAPI.instances[-1]


class ChatInputApp(ThemedApp):
    """只挂一个 ChatInput 的宿主，并记录发送回调。"""

    CSS_PATH = CSS_PATH

    def __init__(self) -> None:
        super().__init__()
        self.sent: list[tuple[str, str | None, list[dict]]] = []
        self._input = ChatInput(id="chat-input")
        self._input.set_agents([{"name": "Broca", "agent_id": "agent-main"}], "agent-main")
        self._input.set_on_send(self._on_send)

    def _on_send(self, text: str, target: str | None, files: Any = None) -> None:
        self.sent.append((text, target, list(files or [])))

    def compose(self) -> ComposeResult:
        yield self._input

    @property
    def chat_input(self) -> ChatInput:
        return self._input


async def _wait_until(pilot, predicate, attempts: int = 40) -> None:
    """泵事件循环直到条件成立（上传是 worker 里的协程，不能靠固定 sleep）。"""
    for _ in range(attempts):
        if predicate():
            return
        await pilot.pause()
        await asyncio.sleep(0.02)
    raise AssertionError("等待条件超时")


def _bar_text(app: ChatInputApp) -> str:
    bar = app.chat_input.query_one("#attachment-bar", AttachmentBar)
    return str(bar.content)


@pytest.fixture
def png_file(tmp_path: Path) -> Path:
    path = tmp_path / "shot.png"
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 64)
    return path


# ---------------------------------------------------------------------------
# 1. 粘贴文件路径 → 附件
# ---------------------------------------------------------------------------


async def test_paste_file_path_becomes_attachment(png_file: Path):
    """粘贴「纯文件路径」→ 变待发送附件，且**不**往输入框塞路径文本。"""
    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        ci = app.chat_input
        text_area = ci.query_one("#chat-input-field", _ChatTextArea)

        await text_area._on_paste(events.Paste(str(png_file)))
        await _wait_until(pilot, lambda: "✓" in _bar_text(app))

        assert text_area.text == "", "路径文本不该被插进输入框"
        assert _api().path_calls == [str(png_file)]
        assert "shot.png" in _bar_text(app)
        assert ci.attachment_files()[0]["local_path"] == str(png_file)


async def test_paste_plain_text_is_inserted(png_file: Path):
    """普通文本照常插入（不能被附件判定吞掉）。"""
    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        ci = app.chat_input
        text_area = ci.query_one("#chat-input-field", _ChatTextArea)

        await text_area._on_paste(events.Paste("帮我看下这段代码"))
        await pilot.pause()

        assert text_area.text == "帮我看下这段代码"
        assert _bar_text(app) == ""
        assert not FakeFilesAPI.instances, "纯文本不该触发上传"


async def test_paste_plain_text_inserted_once_via_real_dispatch():
    """走**真实消息分发**粘贴普通文本只插一次（守「粘贴重复两遍」）。

    历史 bug：``_ChatTextArea._on_paste`` 里调了 ``super()._on_paste()``，而 Textual
    的 ``MessagePump._get_dispatch_methods`` 会沿 MRO 再独立调一次
    ``TextArea._on_paste`` —— 于是文本被插两遍。上面那几个用例都是**直接**调
    ``text_area._on_paste(...)``，绕过了分发循环，所以没能拦住它。

    这里必须把 ``Paste`` 投给 App（走 ``App.on_event`` → 转发给聚焦的文本域 → MRO
    分发），才能覆盖到那条真实路径。粘贴内容用「非路径文本」，确保走的是普通插入分支。
    """
    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        text_area = app.chat_input.query_one("#chat-input-field", _ChatTextArea)

        app.post_message(events.Paste("帮我看下这段代码"))
        await pilot.pause(0.2)

        assert text_area.text == "帮我看下这段代码", (
            f"粘贴内容重复或被吞：{text_area.text!r}"
        )


async def test_paste_unsupported_type_falls_back_to_path_text(tmp_path: Path):
    """不在白名单里的源码文件：不白跑一次必然 400 的上传，改为把路径插进正文。"""
    source = tmp_path / "main.py"
    source.write_text("print('hi')\n")

    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        ci = app.chat_input
        text_area = ci.query_one("#chat-input-field", _ChatTextArea)

        await text_area._on_paste(events.Paste(str(source)))
        await pilot.pause()

        assert str(source) in text_area.text, "路径必须落到正文，Agent 才能 read_file"
        assert _bar_text(app) == ""
        assert not FakeFilesAPI.instances


# ---------------------------------------------------------------------------
# 2. Ctrl+V → 系统剪贴板图片
# ---------------------------------------------------------------------------


async def test_ctrl_v_uploads_clipboard_image():
    """Ctrl+V：终端拿不到图片，主动问系统剪贴板，取到后按 pasted-<ts>.png 上传。"""
    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        ci = app.chat_input
        with patch(
            "broca_tui.widgets.input.input_attachments.grab_image",
            lambda: ClipboardImage(data=b"pngbytes", tool="test"),
        ), patch(
            "broca_tui.widgets.input.input_attachments.grab_text", lambda: ""
        ):
            ci.query_one("#chat-input-field", _ChatTextArea).focus()
            await pilot.press("ctrl+v")
            await _wait_until(pilot, lambda: "✓" in _bar_text(app))

        calls = _api().byte_calls
        assert calls and calls[0][0].startswith("pasted-") and calls[0][0].endswith(".png")
        assert calls[0][1] == b"pngbytes"
        assert ci.attachment_files()[0]["type"] == "image/png"


async def test_ctrl_v_with_empty_clipboard_notifies():
    """剪贴板既没图也不是文件 → 明确提示，而不是「按了没反应」。"""
    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        ci = app.chat_input
        with patch(
            "broca_tui.widgets.input.input_attachments.grab_image", lambda: None
        ), patch(
            "broca_tui.widgets.input.input_attachments.grab_text", lambda: "   "
        ):
            ci.query_one("#chat-input-field", _ChatTextArea).focus()
            await pilot.press("ctrl+v")
            await pilot.pause()

        assert not FakeFilesAPI.instances


async def test_super_v_also_probes_clipboard():
    """⌘V 兜底：只在终端把该键透传上来时才走得到（macOS 默认被终端吞掉）。"""
    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        ci = app.chat_input
        with patch(
            "broca_tui.widgets.input.input_attachments.grab_image",
            lambda: ClipboardImage(data=b"pngbytes", tool="test"),
        ), patch(
            "broca_tui.widgets.input.input_attachments.grab_text", lambda: ""
        ):
            ci.query_one("#chat-input-field", _ChatTextArea).focus()
            await pilot.press("super+v")
            await _wait_until(pilot, lambda: "✓" in _bar_text(app))

        assert _api().byte_calls[0][1] == b"pngbytes"


# ---------------------------------------------------------------------------
# 3. ! 触发文件补全 → 选中即上传
# ---------------------------------------------------------------------------


async def _type_and_wait(pilot, text_area, text: str) -> None:
    text_area.text = text
    await pilot.pause()
    await asyncio.sleep(0.2)
    await pilot.pause()


@pytest.fixture
def mock_complete_files(tmp_path: Path):
    """``/files/complete`` 替身：返回一个目录 + 一个真实存在的 png。"""
    (tmp_path / "shots").mkdir()
    target = tmp_path / "logo.png"
    target.write_bytes(b"png")

    async def _fake(base: str, prefix: str):
        return [
            {"name": "shots", "path": "shots", "is_dir": True},
            {"name": "logo.png", "path": "logo.png", "is_dir": False},
        ]

    with patch.object(SessionAPI, "complete_files", new=AsyncMock(side_effect=_fake)):
        yield target


def _labels(ci: ChatInput) -> list[str]:
    lv = ci.query_one("#autocomplete-list", ListView)
    return [str(item.children[0].render()) for item in lv.children]


async def test_bang_lists_files_with_bang_prefix(mock_complete_files):
    """输入 ``!`` 弹出文件列表，标签带 ``!`` 前缀（与 ``#`` 区分）。"""
    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        ci = app.chat_input
        ci.set_workspace(str(mock_complete_files.parent))
        text_area = ci.query_one("#chat-input-field", _ChatTextArea)

        await _type_and_wait(pilot, text_area, "!")
        lv = ci.query_one("#autocomplete-list", ListView)
        assert lv.display is True
        assert ci._autocomplete_type == "upload"
        assert _labels(ci) == ["!shots/", "!logo.png"]


async def test_bang_select_file_uploads_and_clears_token(mock_complete_files):
    """选中文件 → ``!`` token 从输入框消失、文件进上传（不插路径）。"""
    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        ci = app.chat_input
        ci.set_workspace(str(mock_complete_files.parent))
        text_area = ci.query_one("#chat-input-field", _ChatTextArea)

        await _type_and_wait(pilot, text_area, "看下这个 !")
        lv = ci.query_one("#autocomplete-list", ListView)
        assert lv.display is True

        lv.index = 1  # logo.png
        lv.focus()
        await pilot.pause()
        await pilot.press("enter")
        await _wait_until(pilot, lambda: "✓" in _bar_text(app))

        assert "!" not in text_area.text, "触发符必须从正文里清掉"
        assert _api().path_calls == [str(mock_complete_files)]


async def test_bang_select_dir_drills_down(mock_complete_files):
    """选中目录 → 继续钻取（``!shots/``），不触发上传。"""
    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        ci = app.chat_input
        ci.set_workspace(str(mock_complete_files.parent))
        text_area = ci.query_one("#chat-input-field", _ChatTextArea)

        await _type_and_wait(pilot, text_area, "!")
        lv = ci.query_one("#autocomplete-list", ListView)
        lv.index = 0  # shots/
        lv.focus()
        await pilot.pause()
        await pilot.press("enter")
        await asyncio.sleep(0.3)
        await pilot.pause()

        assert text_area.text == "!shots/"
        assert not FakeFilesAPI.instances


async def test_bang_in_middle_of_text_is_not_a_trigger():
    """正文里的半角感叹号（``hello!``）不弹补全。"""
    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        ci = app.chat_input
        text_area = ci.query_one("#chat-input-field", _ChatTextArea)

        await _type_and_wait(pilot, text_area, "hello!")
        assert ci._autocomplete_type is None


# ---------------------------------------------------------------------------
# 4. 发送门禁
# ---------------------------------------------------------------------------


async def _attach_and_wait(app: ChatInputApp, pilot, path: Path) -> None:
    text_area = app.chat_input.query_one("#chat-input-field", _ChatTextArea)
    await text_area._on_paste(events.Paste(str(path)))
    await _wait_until(pilot, lambda: "✓" in _bar_text(app))


async def test_send_passes_files_and_clears_input_and_bar(png_file: Path):
    """发送时把附件元数据交给回调，并清空输入框与附件栏。"""
    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        text_area = app.chat_input.query_one("#chat-input-field", _ChatTextArea)
        await _attach_and_wait(app, pilot, png_file)

        text_area.text = "看看这张图"
        await pilot.pause()
        await pilot.press("enter")
        await pilot.pause()

        assert len(app.sent) == 1
        text, target, files = app.sent[0]
        assert text == "看看这张图"
        assert target == "agent-main"
        assert files and files[0]["local_path"] == str(png_file)
        assert text_area.text == ""
        assert _bar_text(app) == ""


async def test_attachment_only_message_is_allowed(png_file: Path):
    """只有附件、没有文字也能发（对齐 Web ``sends attachment-only messages``）。"""
    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        await _attach_and_wait(app, pilot, png_file)
        await pilot.press("enter")
        await pilot.pause()

        assert len(app.sent) == 1
        text, _target, files = app.sent[0]
        assert text == ""
        assert len(files) == 1


async def test_send_is_blocked_while_uploading(png_file: Path):
    """上传中发送 → 拒发（否则消息里会少个附件）。"""
    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        text_area = app.chat_input.query_one("#chat-input-field", _ChatTextArea)
        FakeFilesAPI.gate = asyncio.Event()

        await text_area._on_paste(events.Paste(str(png_file)))
        await _wait_until(pilot, lambda: "上传中" in _bar_text(app))

        text_area.text = "现在就发"
        await pilot.pause()
        await pilot.press("enter")
        await pilot.pause()

        assert app.sent == [], "上传中不该发出消息"
        assert text_area.text == "现在就发", "被拒发时输入内容必须原样保留"

        FakeFilesAPI.gate.set()
        FakeFilesAPI.gate = None
        await _wait_until(pilot, lambda: "✓" in _bar_text(app))


async def test_failed_upload_blocks_send_until_cleared(png_file: Path):
    """上传失败 → 失败项可见且拦住发送；``ctrl+o`` 清空后可发。"""
    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        text_area = app.chat_input.query_one("#chat-input-field", _ChatTextArea)
        FakeFilesAPI.fail_with = RuntimeError("API error 400: File type not allowed: .png")

        await text_area._on_paste(events.Paste(str(png_file)))
        await _wait_until(pilot, lambda: "✗" in _bar_text(app))
        assert "File type not allowed" in _bar_text(app), "失败原因要能看见"

        text_area.text = "再试一次"
        await pilot.pause()
        await pilot.press("enter")
        await pilot.pause()
        assert app.sent == []

        text_area.focus()
        await pilot.press("ctrl+o")
        await pilot.pause()
        assert _bar_text(app) == ""

        await pilot.press("enter")
        await pilot.pause()
        assert len(app.sent) == 1 and app.sent[0][2] == []


async def test_oversize_file_becomes_error_without_upload(tmp_path: Path):
    """超过后端上限：本地直接落成失败项（不白跑上传，但要能看见原因）。"""
    big = tmp_path / "huge.png"
    big.write_bytes(b"x" * 10)

    app = ChatInputApp()
    async with app.run_test(size=(120, 40)) as pilot:
        ci = app.chat_input
        with patch(
            "broca_tui.widgets.input.input_attachments.MAX_UPLOAD_BYTES", 4
        ):
            ci.attach_paths([str(big)])
            await pilot.pause()

        assert "上限" in _bar_text(app), "超限原因必须可见"
        assert not FakeFilesAPI.instances, "超限文件不该发起上传"
        assert ci.attachment_block_reason() is not None, "失败项必须拦住发送"
