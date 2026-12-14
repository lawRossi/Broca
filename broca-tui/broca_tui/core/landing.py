"""默认落点决策（纯函数，零 UI / 零 I/O）。

语义与 Web 的 ``packages/features/src/stores/sessionLanding.ts`` 等价：

1. 有「上次访问的会话」且该会话仍存在 → 进它；
2. 否则进会话列表里第一个（列表按 ``created_at desc``，即最新）；
3. 一个会话都没有 → 让 chat 页显示空态 +「新建会话」入口。

外加 ``--session <id>`` 的直达语义：

* id 存在 → 直达；
* id 已被删除（**且我们确实拿到了会话列表**）→ 与「一个会话都没有」同处理：
  空态 +「新建会话」，而不是白屏的 chat 页（G1 / F7）。

**「不知道」与「不存在」必须区分**：后端不可达 / 请求失败时 ``available_session_ids``
传 ``None``，此时不做二次猜测——请求里给的 id 按可用处理，``last_session_id`` 也不清空。
否则一次网络抖动就会把用户的「上次会话」记录抹掉，并且把 ``--session <id>`` 打成空态。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Iterable, Mapping, Sequence

__all__ = [
    "LANDING_CREATE",
    "LANDING_OPEN",
    "Landing",
    "decide_landing",
    "extract_session_ids",
]

#: 打开某个会话。
LANDING_OPEN = "open"
#: chat 页空态（没有任何可用会话 / ``--session`` 指向已删除会话）。
LANDING_CREATE = "create"

#: 决策来源，用于日志与测试断言（不参与行为）。
SOURCE_CLI = "cli"
SOURCE_CLI_MISSING = "cli-missing"
SOURCE_LAST = "last"
SOURCE_LAST_MISSING = "last-missing"
SOURCE_FIRST = "first"
SOURCE_EMPTY = "empty"


def _clean_id(value: Any) -> str:
    """把任意输入规范成「去空白的字符串」；非字符串返回空串。"""
    if isinstance(value, str):
        return value.strip()
    return ""


def extract_session_ids(sessions: Any) -> list[str] | None:
    """从会话列表载荷里取出 id 序列。

    兼容两种形态：``[{"session_id": "..."}]`` 与 ``["id1", "id2"]``；
    也兼容后端信封 ``{"sessions": [...], "total": N}``。

    Returns:
        id 列表；载荷不是可识别的列表/信封时返回 ``None``（=「不知道」）。
    """
    if isinstance(sessions, Mapping):
        # 后端 REST 返回 {"sessions": [...], "total": n}
        sessions = sessions.get("sessions")
    if isinstance(sessions, (str, bytes)) or not isinstance(sessions, Iterable):
        return None
    if sessions is None:
        return None
    ids: list[str] = []
    for item in sessions:
        if isinstance(item, Mapping):
            candidate = item.get("session_id") or item.get("id")
        else:
            candidate = item
        cleaned = _clean_id(candidate)
        if cleaned:
            ids.append(cleaned)
    return ids


@dataclass(frozen=True)
class Landing:
    """落点决策结果。

    Attributes:
        kind: :data:`LANDING_OPEN` 或 :data:`LANDING_CREATE`。
        session_id: 要打开的会话 id（``kind == create`` 时为 ``None``）。
        source: 决策来源（``cli`` / ``cli-missing`` / ``last`` / ``last-missing`` /
            ``first`` / ``empty``），只用于日志与断言。
        clear_last_session: 是否应当清掉偏好里的「上次会话」（探测到它已不存在）。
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
    last_session_id: str | None = None,
    available_session_ids: Sequence[str] | None = None,
) -> Landing:
    """按「命令行指定 → 上次会话 → 第一个会话 → 空态」决定默认落点。

    Args:
        requested: 命令行 ``--session`` 指定的 id（可空）。
        last_session_id: 偏好文件里记录的「上次会话」（可空）。
        available_session_ids: 当前可用会话 id（顺序即「谁是第一个」，
            调用方应按 ``created_at desc`` 排好）；``None`` 表示**未取到**，
            此时所有 id 都按「仍然存在」处理。
    """
    known = None if available_session_ids is None else list(available_session_ids)

    wanted = _clean_id(requested)
    if wanted:
        if known is None or wanted in known:
            return Landing(kind=LANDING_OPEN, session_id=wanted, source=SOURCE_CLI)
        # 明确知道它不存在（已被删除 / 从未存在）→ 空态而不是白屏 chat
        return Landing(
            kind=LANDING_CREATE,
            session_id=None,
            source=SOURCE_CLI_MISSING,
            clear_last_session=_clean_id(last_session_id) == wanted,
        )

    last = _clean_id(last_session_id)
    if last and (known is None or last in known):
        return Landing(kind=LANDING_OPEN, session_id=last, source=SOURCE_LAST)

    clear_last = bool(last)  # 走到这里说明记录已失效（或列表为空）
    if known:
        return Landing(
            kind=LANDING_OPEN,
            session_id=known[0],
            source=SOURCE_FIRST,
            clear_last_session=clear_last,
        )

    return Landing(
        kind=LANDING_CREATE,
        session_id=None,
        source=SOURCE_EMPTY,
        clear_last_session=clear_last,
    )
