"""默认落点决策（纯函数，零 UI / 零 I/O）。

语义对齐 **VS Code 宿主** ``broca-vscode/src/extension/sessionLanding.ts``
（``decideSessionLanding``）——TUI 的「当前项目」= 启动目录，对应 VS Code 的「打开的文件夹」：

1. 本项目的「上次打开的会话」记录仍在**且仍属于本项目** → 进它；
2. 否则进本项目里第一个**普通会话**（列表按 ``created_at desc``，即最新；编排会话优先跳过 ——
   它进的是编排管理面板，不是 chat 页）；
3. 本项目一个会话都没有 → chat 页空态 +「新建会话」（**不跨项目兜底**，这正是
   「点一下图标打开了别的项目的会话」那条回归）；
4. 没有「当前项目」概念（``workspace`` 为空）时退回全库第一个会话，再退回空态。

外加 ``--session <id>`` 的直达语义：

* id 存在 → 直达（**显式指定优先于项目范围**，用户可以打开任意会话）；
* id 已被删除（**且我们确实知道它不存在**）→ 与「一个会话都没有」同处理：
  空态 +「新建会话」，而不是白屏的 chat 页（G1 / F7）。

**「不知道」与「不存在」必须区分**：后端不可达 / 请求失败时 ``sessions`` 传 ``None``、
``requested_exists`` / ``last_session_valid`` 也传 ``None``，此时不做二次猜测——请求里给的 id
按可用处理，``last_session_id`` 也不清空。否则一次网络抖动就会把用户的「上次会话」记录抹掉，
并且把 ``--session <id>`` 打成空态。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Iterable, Mapping, Sequence

from broca_tui.core.workspace import (
    is_same_or_inside_workspace,
    normalize_workspace_path,
)

__all__ = [
    "LANDING_CREATE",
    "LANDING_OPEN",
    "ORCHESTRATION_CATEGORY",
    "Landing",
    "decide_landing",
    "extract_session_ids",
    "extract_sessions",
    "pick_first_session_id",
    "pick_workspace_session_id",
]

#: 打开某个会话。
LANDING_OPEN = "open"
#: chat 页空态（本项目没有任何可用会话 / ``--session`` 指向已删除会话）。
LANDING_CREATE = "create"

#: Agent 编排会话：它们进的是「编排管理」面板，不是 chat 页。
ORCHESTRATION_CATEGORY = "agent-orchestration"

#: 决策来源，用于日志与测试断言（不参与行为）。
SOURCE_CLI = "cli"
SOURCE_CLI_MISSING = "cli-missing"
SOURCE_LAST = "last"
SOURCE_WORKSPACE_FIRST = "workspace-first"
SOURCE_WORKSPACE_EMPTY = "workspace-empty"
SOURCE_FIRST = "first"
SOURCE_EMPTY = "empty"


def _clean_id(value: Any) -> str:
    """把任意输入规范成「去空白的字符串」；非字符串返回空串。"""
    if isinstance(value, str):
        return value.strip()
    return ""


def extract_sessions(sessions: Any) -> list[dict[str, Any]] | None:
    """从会话列表载荷里取出**规范化后的会话行**。

    兼容三种形态：``{"sessions": [...]}`` 信封、字典列表、裸 id 列表。
    每行至少含 ``session_id``；``workspace`` / ``category`` 缺失时为空串
    （缺失 ≠ 空：调用方靠空串表达「不知道归属」，不要臆断成「属于本项目」）。

    Returns:
        会话行列表；载荷不是可识别的列表/信封时返回 ``None``（=「不知道」）。
    """
    if isinstance(sessions, Mapping):
        sessions = sessions.get("sessions")
        if sessions is None:
            return None
    if isinstance(sessions, (str, bytes)) or not isinstance(sessions, Iterable):
        return None
    rows: list[dict[str, Any]] = []
    for item in sessions:
        if isinstance(item, Mapping):
            candidate = item.get("session_id") or item.get("id")
            workspace = item.get("workspace")
            category = item.get("category")
        else:
            candidate, workspace, category = item, "", ""
        session_id = _clean_id(candidate)
        if not session_id:
            continue
        rows.append(
            {
                "session_id": session_id,
                "workspace": workspace if isinstance(workspace, str) else "",
                "category": category if isinstance(category, str) else "",
            }
        )
    return rows


def extract_session_ids(sessions: Any) -> list[str] | None:
    """从会话列表载荷里取出 id 序列（:func:`extract_sessions` 的薄封装）。

    Returns:
        id 列表；载荷不是可识别的列表/信封时返回 ``None``（=「不知道」）。
    """
    rows = extract_sessions(sessions)
    if rows is None:
        return None
    return [row["session_id"] for row in rows]


def _pick_chat_session(rows: Sequence[Mapping[str, Any]]) -> str:
    """优先第一个**非编排**会话；全是编排会话时退回第一个（避免「什么都不开」）。"""
    for row in rows:
        if row.get("category") != ORCHESTRATION_CATEGORY:
            return str(row.get("session_id") or "")
    if not rows:
        return ""
    return str(rows[0].get("session_id") or "")


def pick_first_session_id(rows: Sequence[Mapping[str, Any]] | None) -> str:
    """会话列表里第一个「适合进 chat 页」的会话 id（编排会话让位）。"""
    return _pick_chat_session(list(rows or []))


def pick_workspace_session_id(
    rows: Sequence[Mapping[str, Any]] | None, workspace: Any
) -> str:
    """当前项目下第一个「适合进 chat 页」的会话 id；没有则空串。"""
    scope = normalize_workspace_path(workspace)
    if not scope:
        return ""
    inside = [
        row
        for row in (rows or [])
        if is_same_or_inside_workspace(row.get("workspace"), scope)
    ]
    return _pick_chat_session(inside)


@dataclass(frozen=True)
class Landing:
    """落点决策结果。

    Attributes:
        kind: :data:`LANDING_OPEN` 或 :data:`LANDING_CREATE`。
        session_id: 要打开的会话 id（``kind == create`` 时为 ``None``）。
        source: 决策来源（``cli`` / ``cli-missing`` / ``last`` / ``workspace-first`` /
            ``workspace-empty`` / ``first`` / ``empty``），只用于日志与断言。
        clear_last_session: 是否应当清掉偏好里本项目对应的「上次会话」
            （探测到它已不存在 / 已不属于本项目）。
    """

    kind: str
    session_id: str | None = None
    source: str = SOURCE_EMPTY
    clear_last_session: bool = False

    @property
    def should_open(self) -> bool:
        return self.kind == LANDING_OPEN and bool(self.session_id)


def decide_landing(
    *,
    requested: str | None = None,
    requested_exists: bool | None = None,
    last_session_id: str | None = None,
    last_session_valid: bool | None = None,
    sessions: Sequence[Mapping[str, Any]] | Any = None,
    available_session_ids: Sequence[str] | None = None,
    workspace: str | None = None,
) -> Landing:
    """按「命令行指定 → 上次会话 → 本项目第一个 → 第一个 → 空态」决定默认落点。

    Args:
        requested: 命令行 ``--session`` 指定的 id（可空）。
        requested_exists: ``requested`` 是否真的存在（探测结果）；``None`` 表示没探测，
            此时按 ``sessions`` / ``available_session_ids`` 判断。
        last_session_id: 偏好文件里记录的「上次会话」（按项目分键，可空）。
        last_session_valid: 「上次会话」是否仍存在**且仍属于当前项目**（探测结果）；
            ``None`` 表示没探测，此时按列表判断。
        sessions: 会话列表载荷（``[{"session_id", "workspace", "category"}]`` 或后端信封）。
            ``None`` 表示**未取到**，此时不做项目内的二次筛选。
        available_session_ids: 只有 id、没有 workspace/category 时的兼容入参
            （与 ``sessions`` 同时给时以 ``sessions`` 为准）。
        workspace: 当前项目路径；为空表示「没有项目概念」→ 全库兜底。
    """
    rows = extract_sessions(sessions) if sessions is not None else None
    known_rows: list[dict[str, Any]] | None = rows

    known_ids: list[str] | None
    if rows is not None:
        known_ids = [row["session_id"] for row in rows]
    elif available_session_ids is None:
        known_ids = None
    else:
        known_ids = [i for i in (_clean_id(v) for v in available_session_ids) if i]

    def _known_to_exist(session_id: str, override: bool | None) -> bool:
        """存在性判定：探测结果优先；没探测时按列表判；连列表都没有 → 按存在处理。"""
        if override is not None:
            return bool(override)
        if known_ids is None:
            return True
        return session_id in known_ids

    wanted = _clean_id(requested)
    if wanted:
        if _known_to_exist(wanted, requested_exists):
            return Landing(kind=LANDING_OPEN, session_id=wanted, source=SOURCE_CLI)
        # 明确知道它不存在（已被删除 / 从未存在）→ 空态而不是白屏 chat
        return Landing(
            kind=LANDING_CREATE,
            session_id=None,
            source=SOURCE_CLI_MISSING,
            clear_last_session=_clean_id(last_session_id) == wanted,
        )

    last = _clean_id(last_session_id)
    last_ok = bool(last) and _known_to_exist(last, last_session_valid)
    if last_ok:
        return Landing(kind=LANDING_OPEN, session_id=last, source=SOURCE_LAST)

    clear_last = bool(last)  # 走到这里说明记录已失效（或列表为空）
    scope = normalize_workspace_path(workspace)
    if scope:
        # 有项目范围就**只在项目内**落点：本项目没有会话 → 空态，绝不跨项目兜底
        inside = (
            pick_workspace_session_id(known_rows, scope)
            if known_rows is not None
            else (known_ids[0] if known_ids else "")
        )
        if inside:
            return Landing(
                kind=LANDING_OPEN,
                session_id=inside,
                source=SOURCE_WORKSPACE_FIRST,
                clear_last_session=clear_last,
            )
        return Landing(
            kind=LANDING_CREATE,
            session_id=None,
            source=SOURCE_WORKSPACE_EMPTY,
            clear_last_session=clear_last,
        )

    first = (
        pick_first_session_id(known_rows)
        if known_rows is not None
        else (known_ids[0] if known_ids else "")
    )
    if first:
        return Landing(
            kind=LANDING_OPEN,
            session_id=first,
            source=SOURCE_FIRST,
            clear_last_session=clear_last,
        )

    return Landing(
        kind=LANDING_CREATE,
        session_id=None,
        source=SOURCE_EMPTY,
        clear_last_session=clear_last,
    )
