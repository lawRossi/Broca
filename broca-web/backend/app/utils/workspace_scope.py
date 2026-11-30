"""会话列表的 workspace 范围过滤。

`GET /session/sessions` 的 `workspace` 参数语义：只返回 workspace **等于**该目录、
或**位于其下**的会话。

口径必须与前端一致：VS Code 扩展的落点规则
（`broca-vscode/src/extension/sessionLanding.ts` 的 `isSameOrInsideWorkspace`）用的是
「相等或以 `scope + '/'` 开头」，否则「默认进哪个会话」和「抽屉里能筛出哪些会话」
会互相打架。
"""

from __future__ import annotations


def normalize_path(value: str | None) -> str:
    r"""统一分隔符（`\` → `/`）并去掉尾部斜杠；空值返回空串。"""
    path = (value or "").strip().replace("\\", "/")
    if not path:
        return ""
    trimmed = path.rstrip("/")
    # 输入本身就是根路径（`/` 或 `\`）
    return trimmed or "/"


def in_workspace_scope(session_workspace: str | None, scope: str | None) -> bool:
    """会话 workspace 是否等于 `scope` 或位于其下。

    用「相等或以 `scope + '/'` 开头」判断，而不是裸 `startswith`：否则
    `/ws/project2` 会被 `/ws/project` 误判成同一个项目。
    """
    target = normalize_path(scope)
    current = normalize_path(session_workspace)
    if not target or not current:
        return False
    if current == target:
        return True
    return current.startswith(f"{target}/")
