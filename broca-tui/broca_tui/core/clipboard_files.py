"""从**系统剪贴板**取图片 / 文本（TUI 的「粘贴图片」入口）。

终端只会把文本交给应用（bracketed paste），截图和「在 Finder 里复制的图片」根本
不会经过终端 —— 用户在 TUI 里按 Cmd+V 粘贴一张截图，通常**什么都不会发生**。
所以图片必须自己去问操作系统。每个平台各有一组「先试哪个命令」的顺序，
**第一个成功的胜出**；全部失败返回 ``None``，调用方提示用户改用 ``!`` 选文件。

命令一览（都是系统自带，或用户几乎必然装过的）：

- macOS：``pngpaste -``（Homebrew 装，最省事）→ ``osascript`` 读 ``«class PNGf»``，
  再退到 ``«class TIFF»`` + ``sips`` 转 PNG（从预览/浏览器复制的图常是 TIFF）
- Linux：Wayland ``wl-paste``；X11 ``xclip``（先问 ``TARGETS`` 再取 ``image/png``）
- Windows：PowerShell ``System.Windows.Forms.Clipboard``

两条硬约束（与 ``docs/tui-coding-standards.md`` §4.1 同源）：

1. **绝不写 stderr** —— TUI 用 raw mode 独占终端，任何泄漏的字节都会糊在界面上，
   所以所有子进程一律 ``stderr=DEVNULL``；
2. **绝不无限等待** —— 剪贴板命令在 ssh / 无 X 的环境里会挂住，全部带超时。
"""

from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, List, Optional

__all__ = ["ClipboardImage", "grab_image", "grab_text"]

#: 单条命令的超时（秒）。系统剪贴板命令都是毫秒级，1.5s 只防挂死。
_TIMEOUT = 1.5


@dataclass(frozen=True)
class ClipboardImage:
    """剪贴板里取到的一张图。"""

    data: bytes
    mime: str = "image/png"
    suffix: str = ".png"
    #: 哪个命令取到的（日志/测试取证，不影响逻辑）
    tool: str = ""


def _run(command: List[str], timeout: float = _TIMEOUT) -> Optional[bytes]:
    """跑一条命令，返回 stdout 字节；命令缺失/失败/超时一律 ``None``。"""
    if shutil.which(command[0]) is None:
        return None
    try:
        # 注意：不能写 ``capture_output=True`` —— 它等价于 stdout=PIPE *且* stderr=PIPE，
        # 再显式传 stderr 会让 subprocess.run 直接抛 ValueError（"stdout and stderr
        # arguments may not be used with capture_output"），于是每次取剪贴板都失败。
        completed = subprocess.run(
            command,
            stdout=subprocess.PIPE,
            timeout=timeout,
            check=False,
            stdin=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if completed.returncode != 0:
        return None
    return completed.stdout or None


def _read_temp_image(
    write: Callable[[Path], Optional[List[str]]], suffix: str = ".png"
) -> Optional[bytes]:
    """让 ``write(tmp_path)`` 把图写进临时文件，再读回字节。

    ``osascript`` / PowerShell 都不擅长往 stdout 吐二进制，只能落盘再读。
    """
    tmp_path: Optional[Path] = None
    try:
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as handle:
            tmp_path = Path(handle.name)
        commands = write(tmp_path)
        if commands is None:
            return None
        for command in commands:
            _run(command)
            if tmp_path.exists() and tmp_path.stat().st_size > 0:
                return tmp_path.read_bytes()
        return None
    except OSError:
        return None
    finally:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass


# ---------------------------------------------------------------------------
# macOS
# ---------------------------------------------------------------------------


def _darwin_pngpaste() -> Optional[ClipboardImage]:
    data = _run(["pngpaste", "-"])
    if not data:
        return None
    return ClipboardImage(data=data, tool="pngpaste")


def _darwin_osascript_png() -> Optional[ClipboardImage]:
    def _write(target: Path) -> Optional[List[str]]:
        script = (
            f'set theFile to POSIX file "{target}"\n'
            "set fh to open for access theFile with write permission\n"
            "set eof fh to 0\n"
            'write (the clipboard as «class PNGf») to fh\n'
            "close access fh\n"
        )
        return [["osascript", "-e", script]]

    data = _read_temp_image(_write)
    if not data:
        return None
    return ClipboardImage(data=data, tool="osascript-png")


def _darwin_osascript_tiff() -> Optional[ClipboardImage]:
    """TIFF → PNG（``sips`` 是 macOS 自带，不用额外装东西）。"""

    def _write(target: Path) -> Optional[List[str]]:
        tiff = target.with_suffix(".tiff")
        script = (
            f'set theFile to POSIX file "{tiff}"\n'
            "set fh to open for access theFile with write permission\n"
            "set eof fh to 0\n"
            'write (the clipboard as «class TIFF») to fh\n'
            "close access fh\n"
        )
        return [
            ["osascript", "-e", script],
            ["sips", "-s", "format", "png", str(tiff), "--out", str(target)],
        ]

    data = _read_temp_image(_write)
    if not data:
        return None
    return ClipboardImage(data=data, mime="image/png", suffix=".png", tool="osascript-tiff")


# ---------------------------------------------------------------------------
# Linux
# ---------------------------------------------------------------------------


def _linux_wl_paste() -> Optional[ClipboardImage]:
    types = _run(["wl-paste", "--list-types"])
    if not types or b"image/png" not in types:
        return None
    data = _run(["wl-paste", "--type", "image/png", "--no-newline"])
    if not data:
        return None
    return ClipboardImage(data=data, tool="wl-paste")


def _linux_xclip() -> Optional[ClipboardImage]:
    types = _run(["xclip", "-selection", "clipboard", "-t", "TARGETS", "-o"])
    if not types or b"image/png" not in types:
        return None
    data = _run(["xclip", "-selection", "clipboard", "-t", "image/png", "-o"])
    if not data:
        return None
    return ClipboardImage(data=data, tool="xclip")


# ---------------------------------------------------------------------------
# Windows
# ---------------------------------------------------------------------------


def _windows_powershell() -> Optional[ClipboardImage]:
    def _write(target: Path) -> Optional[List[str]]:
        script = (
            "Add-Type -AssemblyName System.Windows.Forms;"
            "$img=[System.Windows.Forms.Clipboard]::GetImage();"
            f"if ($img -ne $null) {{ $img.Save('{target}', "
            "[System.Drawing.Imaging.ImageFormat]::Png) }"
        )
        return [["powershell", "-NoProfile", "-Command", script]]

    data = _read_temp_image(_write)
    if not data:
        return None
    return ClipboardImage(data=data, tool="powershell")


# ---------------------------------------------------------------------------
# 公共入口
# ---------------------------------------------------------------------------


def _image_readers() -> List[Callable[[], Optional[ClipboardImage]]]:
    """当前平台要依次尝试的取图命令（顺序 = 优先级）。"""
    if sys.platform == "darwin":
        return [_darwin_pngpaste, _darwin_osascript_png, _darwin_osascript_tiff]
    if sys.platform.startswith("win"):
        return [_windows_powershell]
    return [_linux_wl_paste, _linux_xclip]


def _text_readers() -> List[List[str]]:
    """当前平台要依次尝试的取文本命令。"""
    if sys.platform == "darwin":
        return [["pbpaste"]]
    if sys.platform.startswith("win"):
        return [["powershell", "-NoProfile", "-Command", "Get-Clipboard -Raw"]]
    return [
        ["wl-paste", "--no-newline"],
        ["xclip", "-selection", "clipboard", "-o"],
        ["xsel", "--clipboard", "--output"],
    ]


def grab_image() -> Optional[ClipboardImage]:
    """取剪贴板里的图片；没有图片 / 平台不支持 / 命令都不可用时返回 ``None``。"""
    for reader in _image_readers():
        try:
            image = reader()
        except Exception:  # 单个 reader 炸掉不影响后面的兜底
            continue
        if image is not None and image.data:
            return image
    return None


def grab_text() -> str:
    """取剪贴板里的文本；取不到返回空串。

    Textual 自己**没有**读系统剪贴板的能力（``app.clipboard`` 只会被
    ``copy_to_clipboard`` 写入，且靠 OSC 52 单向发送），所以 Ctrl+V 想真读剪贴板
    只能走系统命令。
    """
    for command in _text_readers():
        data = _run(command)
        if data:
            try:
                return data.decode("utf-8", errors="replace")
            except Exception:  # pragma: no cover - decode 已用 replace
                continue
    return ""
