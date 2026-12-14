"""workspace 路径归一化与「会话是否属于当前项目」判定（纯函数，零 I/O）。

TUI 的「当前项目」= 启动目录（``broca`` 在哪敲的），对应 VS Code 的「打开的文件夹」。
需要与后端 ``app/utils/workspace_scope.py``、VS Code 宿主
``broca-vscode/src/extension/sessionLanding.ts`` **同一口径**，否则三处会互相打架：

* 「默认进哪个会话」（落地）认为某个会话属于本项目；
* 会话管理页「只看当前项目」（服务端 ``GET /session/sessions`` 的 ``workspace`` 参数）
  却把它筛掉 —— 用户看到「点图标进了 A 会话，列表里却找不到它」。

判定用「相等或以 ``scope + '/'`` 开头」，而不是裸 ``startswith``：否则
``/ws/project2`` 会被 ``/ws/project`` 误判成同一个项目。
"""

from __future__ import annotations

from typing import Any

__all__ = ["is_same_or_inside_workspace", "normalize_workspace_path"]


def normalize_workspace_path(path: Any) -> str:
    r"""统一分隔符（``\`` → ``/``）并去掉尾部斜杠；空值返回空串。

    返回空串表示「没有可用路径」（不是 ``/``）。输入本身就是根路径时返回 ``"/"``。
    """
    value = path.strip() if isinstance(path, str) else ""
    if not value:
        return ""
    unified = value.replace("\\", "/").rstrip("/")
    return unified or "/"


def is_same_or_inside_workspace(
    session_workspace: Any, workspace: Any
) -> bool:
    """会话的 workspace 是否**就是**或**位于**当前项目之下。

    Args:
        session_workspace: 会话记录的 ``workspace`` 字段（可能为空/缺失）。
        workspace: 当前项目路径（TUI 里是启动目录）。

    Returns:
        任一为空时返回 ``False``（「不知道」不当作「属于」）。
    """
    current = normalize_workspace_path(session_workspace)
    scope = normalize_workspace_path(workspace)
    if not current or not scope:
        return False
    if current == scope:
        return True
    prefix = scope if scope.endswith("/") else f"{scope}/"
    return current.startswith(prefix)
