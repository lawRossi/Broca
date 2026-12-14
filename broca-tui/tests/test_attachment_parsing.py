"""附件识别与剪贴板抓取的纯函数测试（不挂 widget）。

覆盖：

- ``parse_pasted_paths``：什么文本算「粘贴的是文件」（含 Finder/终端的 shell 转义、
  ``file://`` URI、引号包裹、多行、以及**必须不认**的种种正文）；
- ``is_supported_attachment`` / ``pasted_image_name`` / ``describe_attachment``：
  白名单与文案；
- ``clipboard_files``：按平台选命令、命令缺失/失败/超时一律安静返回 ``None``
  （TUI 独占终端，任何异常都不能冒到界面）。

这些用例守的是「误判」和「静默崩溃」两个方向的历史风险：
误把正文当附件 → 用户贴进来的文字消失；命令行工具缺失时抛异常 → 按 Ctrl+V 就崩。
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

from broca_tui.core import clipboard_files
from broca_tui.core.attachments import (
    Attachment,
    describe_attachment,
    files_chips_text,
    is_supported_attachment,
    parse_pasted_paths,
    pasted_image_name,
)


@pytest.fixture
def png_file(tmp_path: Path) -> Path:
    path = tmp_path / "shot.png"
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 32)
    return path


# ---------------------------------------------------------------------------
# parse_pasted_paths
# ---------------------------------------------------------------------------


def test_single_absolute_path(png_file: Path):
    assert parse_pasted_paths(str(png_file)) == [str(png_file)]


def test_multiple_paths_one_per_line(png_file: Path, tmp_path: Path):
    pdf = tmp_path / "report.pdf"
    pdf.write_bytes(b"%PDF-1.4")
    text = f"{png_file}\n{pdf}\n"
    assert parse_pasted_paths(text) == [str(png_file), str(pdf)]


def test_file_uri_is_decoded(tmp_path: Path):
    target = tmp_path / "a b.png"
    target.write_bytes(b"x")
    from urllib.parse import quote

    uri = f"file://{quote(str(target))}"
    assert parse_pasted_paths(uri) == [str(target)]


def test_shell_escaped_path_is_unescaped(tmp_path: Path):
    """Finder/终端拖拽会把空格写成 ``\\ ``：``/a\\ b/c.png``。"""
    target = tmp_path / "with space.png"
    target.write_bytes(b"x")
    escaped = str(target).replace(" ", "\\ ")
    assert parse_pasted_paths(escaped) == [str(target)]


def test_quoted_path_is_unwrapped(png_file: Path):
    assert parse_pasted_paths(f'"{png_file}"') == [str(png_file)]
    assert parse_pasted_paths(f"'{png_file}'") == [str(png_file)]


def test_plain_text_is_not_a_path():
    assert parse_pasted_paths("你好，帮我看看这段代码") == []
    assert parse_pasted_paths("") == []
    assert parse_pasted_paths("   \n  ") == []


def test_mixed_text_and_path_is_not_a_path(png_file: Path):
    """**只要有一行不是真实文件就整体不认** —— 避免吞掉用户贴进来的正文。"""
    text = f"看看这张图\n{png_file}"
    assert parse_pasted_paths(text) == []


def test_directory_is_not_a_path(tmp_path: Path):
    """目录没有可上传的东西 → 不算附件（按普通文本处理）。"""
    assert parse_pasted_paths(str(tmp_path)) == []


def test_nonexistent_path_is_not_a_path(tmp_path: Path):
    assert parse_pasted_paths(str(tmp_path / "nope.png")) == []


def test_home_expansion(tmp_path: Path, monkeypatch):
    fake_home = tmp_path / "home"
    fake_home.mkdir()
    target = fake_home / "shot.png"
    target.write_bytes(b"x")
    monkeypatch.setenv("HOME", str(fake_home))
    # expanduser 在 POSIX 上读 HOME，Windows 上读 USERPROFILE；这里只跑 POSIX 断言。
    if sys.platform.startswith("win"):
        pytest.skip("HOME 展开在 Windows 走 USERPROFILE")
    assert parse_pasted_paths("~/shot.png") == [str(target)]


# ---------------------------------------------------------------------------
# 白名单 / 文案
# ---------------------------------------------------------------------------


def test_supported_extensions():
    assert is_supported_attachment("a.png")
    assert is_supported_attachment("A.PNG")  # 大小写无关
    assert is_supported_attachment("report.pdf")
    # 源码不在后端白名单：走「插路径」而不是上传
    assert not is_supported_attachment("main.py")
    assert not is_supported_attachment("noext")


def test_pasted_image_name_is_unique_and_png():
    first = pasted_image_name(now=1700000000.123)
    second = pasted_image_name(now=1700000000.456)
    assert first.endswith(".png") and first.startswith("pasted-")
    assert first != second, "不同毫秒必须不同名，否则多次粘贴互相覆盖"


def test_describe_attachment_states(tmp_path: Path):
    pending = Attachment.from_path(1, tmp_path / "a.png")
    assert "上传中" in describe_attachment(pending)

    pending.status = "success"
    pending.uploaded = {"path": "/x/a.png"}
    assert describe_attachment(pending).endswith("✓")

    pending.status = "error"
    pending.error = "文件类型不允许"
    text = describe_attachment(pending)
    assert text.startswith("✗") and "文件类型不允许" in text


def test_files_chips_text_matches_web_shape():
    text = files_chips_text(
        [{"name": "mock.png", "size": 1229, "type": "image/png"}]
    )
    assert text == "🖼️ mock.png  1.2 KB · image/png"


# ---------------------------------------------------------------------------
# clipboard_files：命令探测一律不能抛
# ---------------------------------------------------------------------------


def test_grab_image_returns_none_when_no_tool(monkeypatch):
    monkeypatch.setattr(clipboard_files.shutil, "which", lambda name: None)
    assert clipboard_files.grab_image() is None


def test_grab_image_prefers_first_working_reader(monkeypatch):
    """第一个 reader 成功就返回，不再试后面的（顺序=优先级）。"""
    calls: list[str] = []

    def _first():
        calls.append("first")
        return clipboard_files.ClipboardImage(data=b"png", tool="first")

    def _second():  # pragma: no cover - 不应被调用
        calls.append("second")
        return clipboard_files.ClipboardImage(data=b"png", tool="second")

    monkeypatch.setattr(clipboard_files, "_image_readers", lambda: [_first, _second])
    image = clipboard_files.grab_image()
    assert image is not None and image.tool == "first"
    assert calls == ["first"]


def test_grab_image_skips_failing_reader(monkeypatch):
    """某个 reader 抛异常（例如命令不存在）不能中断后面的兜底。"""

    def _boom():
        raise OSError("no such tool")

    def _ok():
        return clipboard_files.ClipboardImage(data=b"png", tool="ok")

    monkeypatch.setattr(clipboard_files, "_image_readers", lambda: [_boom, _ok])
    image = clipboard_files.grab_image()
    assert image is not None and image.data == b"png"


def test_grab_text_returns_empty_when_all_fail(monkeypatch):
    monkeypatch.setattr(clipboard_files, "_run", lambda *a, **k: None)
    assert clipboard_files.grab_text() == ""


def test_grab_text_decodes_stdout(monkeypatch):
    monkeypatch.setattr(clipboard_files, "_run", lambda *a, **k: "文件".encode())
    assert clipboard_files.grab_text() == "文件"


def test_image_readers_are_platform_specific():
    """每个平台至少要有 1 个取图命令（否则 Ctrl+V 永远无效且无从提示）。"""
    assert clipboard_files._image_readers()
    assert clipboard_files._text_readers()


def test_run_executes_a_real_command():
    """回归：``_run`` 必须真的跑得起来一条子进程命令。

    曾经的实现把 ``capture_output=True`` 和 ``stderr=subprocess.DEVNULL`` 一起传给
    ``subprocess.run``，而前者等价于 ``stdout=PIPE *且* stderr=PIPE``，于是**每一次**
    调用都抛 ``ValueError``（被 ``grab_image`` 的兜底 except 吞掉）→ 剪贴板永远取不到
    图，用户看到的现象是「按 Ctrl+V 粘贴截图没反应 / 总说剪贴板里没有图片」。
    上面那些用例都把 ``_run`` mock 掉了，所以这条要用真命令走一遍 subprocess。
    """
    assert clipboard_files._run(["/bin/echo", "hi"]) == b"hi\n"


def test_run_returns_none_for_failing_or_missing_command():
    assert clipboard_files._run(["/bin/sh", "-c", "exit 3"]) is None
    assert clipboard_files._run(["/definitely/not/a/binary"]) is None
