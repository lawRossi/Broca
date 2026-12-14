"""把文本放进系统剪贴板（TUI 复制功能）。

Textual 自带的 :meth:`App.copy_to_clipboard` 只发 OSC 52 转义序列写入终端剪贴板。
这在多数现代终端（iTerm2 / WezTerm / kitty / Windows Terminal…）可用，但
**macOS Terminal.app 不支持**，而它恰恰是 macOS 默认终端——只靠 OSC 52 会出现
「界面提示已复制、粘出来却是旧内容」的假成功。

所以这里做两层：

1. 先试平台原生命令（macOS ``pbcopy`` / Windows ``clip`` / Linux ``wl-copy`` ·
   ``xclip`` · ``xsel``），有就直接走系统剪贴板；
2. 同时/兜底调用 ``app.copy_to_clipboard`` 发 OSC 52（远程 ssh 到无 X 的机器时，
   原生命令缺位，这也是唯一出路），并把文本记进 ``app.clipboard``。

返回值语义：文本非空且至少投递成功一次即 ``True``。调用方（右栏复制按钮）只需要
知道「要不要给用户 ✓ 反馈」。
"""

from __future__ import annotations

import shutil
import subprocess
import sys

__all__ = ["copy_text"]

#: 一次复制最多等多久（原生命令都是毫秒级，1s 只是防挂死）。
_COPY_TIMEOUT = 1.0


def _native_commands() -> list[list[str]]:
    """当前平台可用的剪贴板写入命令（按优先级）。"""
    if sys.platform == "darwin":
        return [["pbcopy"]]
    if sys.platform.startswith("win"):
        return [["clip"]]
    return [
        ["wl-copy"],
        ["xclip", "-selection", "clipboard"],
        ["xsel", "--clipboard", "--input"],
    ]


def _native_copy(text: str) -> bool:
    """用原生命令写系统剪贴板；命令不存在或失败返回 ``False``。

    测试里可以 monkeypatch 掉它，避免真的清空开发机的剪贴板。
    """
    data = text.encode("utf-8")
    for command in _native_commands():
        if shutil.which(command[0]) is None:
            continue
        try:
            subprocess.run(
                command,
                input=data,
                timeout=_COPY_TIMEOUT,
                check=False,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        except (OSError, subprocess.SubprocessError):
            continue
        return True
    return False


def copy_text(app, text: str) -> bool:
    """把 ``text`` 复制到系统剪贴板。

    Args:
        app: 当前 ``App``（用它发 OSC 52，并记录 ``app.clipboard``）。
        text: 要复制的文本；空串直接返回 ``False``（不打扰用户）。

    Returns:
        是否成功投递（空文本 → ``False``）。
    """
    if not text:
        return False

    # 原生命令与 OSC 52 都投递：前者覆盖 macOS Terminal.app 这类不支持 OSC 52 的
    # 终端，后者覆盖「ssh 到没装 wl-copy/xclip 的机器」。App.copy_to_clipboard
    # 同时把文本记进 ``app.clipboard``，headless 测试据此断言。
    native_ok = _native_copy(text)
    app.copy_to_clipboard(text)
    return native_ok or bool(app.clipboard)
