"""会话 workspace 的两件共用小事：范围过滤 + 目录边界。

1. `GET /session/sessions` 的 `workspace` 参数语义：只返回 workspace **等于**该目录、
   或**位于其下**的会话。口径必须与前端一致：VS Code 扩展的落点规则
   （`broca-vscode/src/extension/sessionLanding.ts` 的 `isSameOrInsideWorkspace`）用的是
   「相等或以 `scope + '/'` 开头」，否则「默认进哪个会话」和「抽屉里能筛出哪些会话」
   会互相打架。
2. `GET /files`（核心）与 `file-preview` 扩展的 `/files/{info,preview,edit}` 的**目录边界**：
   带上 `session_id` 时，目标路径必须落在该会话的 workspace 内。这是文件浏览页的收敛规则
   （不许爬出项目目录），**不是**这套 API 的鉴权 —— 不带 `session_id` 的调用（消息附件预览、
   VS Code 宿主侧）行为与改造前逐字一致。
"""

from __future__ import annotations

from pathlib import Path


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


async def session_workspace_dir(session_id: str | None) -> Path | None:
    """`session_id` 对应会话的 workspace 目录（已 resolve）；解析不出来返回 `None`。

    **`None` 有两种含义，调用方必须区分**：没给 `session_id`（不设边界）与
    「给了但查不到」。判断方式就是看调用方自己手里的 `session_id` 是否为空。

    惰性 import + best-effort 查询与 `app/api/files.py` 的 `/files/raw` 白名单同一套路：
    核心 `/files` 不该因为多一个可选参数就在模块导入期把整个 broca 运行时拖进来。
    """
    if not session_id:
        return None
    try:
        from broca.session.service import get_session_service

        session = await get_session_service().get(session_id)
        workspace = getattr(session, "workspace", None) if session else None
    except Exception as e:  # best-effort: 查不到就当不可用，绝不让请求 500
        from loguru import logger

        logger.warning(f"Could not resolve workspace for session {session_id}: {e}")
        return None
    if not workspace:
        return None
    try:
        candidate = Path(str(workspace)).expanduser().resolve()
    except (OSError, RuntimeError):
        return None
    # 目录已被删（临时 workspace 常见）→ 视为不可用：默认目录退回 cwd 会把用户带到
    # 服务器进程目录里，那正是这次要修的老 bug。
    if not candidate.is_dir():
        return None
    return candidate


def is_inside_workspace(path: Path, workspace: Path) -> bool:
    """`path` 是否就是 workspace 或位于其下。

    两侧都先 `resolve()` 再比较：`/ws/../etc/passwd` 与指向外面的软链接都要按**真实
    路径**判定，否则 `..` 绕一圈就出了边界。
    """
    try:
        target = path.expanduser().resolve()
        root = workspace.expanduser().resolve()
    except (OSError, RuntimeError):
        return False
    if target == root:
        return True
    try:
        return target.is_relative_to(root)
    except (ValueError, OSError):  # py3.12+ 的 is_relative_to 已不抛 ValueError，保底
        return False
