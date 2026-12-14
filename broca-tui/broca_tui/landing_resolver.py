"""``BrocaTUIApp`` 的落地决策切片：取数 + 探测（从 ``app.py`` 拆出）。

为什么单独一层：默认落点要发 2~3 个请求（本项目会话列表、上次会话归属、``--session``
存在性），而 ``app.py`` 还要管主题 / 插件 / 生命周期 —— 混在一起既超过「每个源文件
≤500 行」的门禁（``tests/test_architecture.py``），也会让「落点规则到底在哪」变得难找。

三条边界（与 VS Code 宿主 ``activation.ts::openLandingChat`` 一一对应）：

1. **列表按当前项目收窄**（服务端 ``workspace`` 参数）：只取全库最新 N 条再本地过滤，
   会被别的项目的新会话挤掉分页 —— 于是「本项目有会话却找不到」，落点直接跳到别的项目；
2. **「上次会话」要验证归属**：记录可能指向已删除的会话，或属于别的项目（老版本单键记录），
   列表里找不到时再探测一次详情（``getSession``），与宿主同一条兜底路径；
3. **「不知道」≠「不存在」**：请求失败时一律返回 ``None``（未知），绝不据此清掉用户的记录
   或把 ``--session <id>`` 打成空态。

纯规则在 :mod:`broca_tui.core.landing`（零 I/O）；本模块只负责把请求结果喂给它。
"""

from __future__ import annotations

from typing import Optional

from broca_tui.api.session import SessionAPI
from broca_tui.config import current_workspace, get_last_session_id, remember_last_session
from broca_tui.core.errors import is_not_found_error
from broca_tui.core.landing import Landing, decide_landing, extract_sessions
from broca_tui.core.workspace import is_same_or_inside_workspace

__all__ = ["LANDING_SESSION_LIMIT", "LandingResolverMixin"]

#: 落地决策取多少条会话（对齐 VS Code 宿主的 ``LANDING_SESSION_LIMIT = 100``）：
#: 足够覆盖「上次会话在最老的一页」这种情形，又不至于每次启动拉全库。
LANDING_SESSION_LIMIT = 100


class LandingResolverMixin:
    """取数与探测（由 :class:`~broca_tui.app.BrocaTUIApp` 混入）。"""

    async def _load_landing_sessions(self) -> list[dict] | None:
        """取落地决策用的会话行；取不到时返回 ``None``（表示**未知**）。

        注意与「空列表」的区别：``[]`` 表示后端明确说没有会话，
        ``None`` 表示本次没查到（网络/服务异常），此时不应做二次猜测。
        """
        api = SessionAPI()
        try:
            payload = await api.list_sessions(
                skip=0,
                limit=LANDING_SESSION_LIMIT,
                workspace=current_workspace() or None,
            )
        except Exception:
            return None
        finally:
            try:
                await api.close()
            except Exception:
                pass
        return extract_sessions(payload)

    async def _probe_session(self, session_id: str) -> dict | None:
        """取会话详情：不存在返回 ``None``，**取不到答案时向上抛**（调用方按未知处理）。"""
        api = SessionAPI()
        try:
            info = await api.get_session(session_id)
        except Exception as exc:
            if is_not_found_error(exc):
                return None
            raise
        finally:
            try:
                await api.close()
            except Exception:
                pass
        return info if isinstance(info, dict) else {}

    async def _session_exists(
        self, session_id: str, rows: list[dict] | None
    ) -> bool | None:
        """``--session`` 指定的会话是否仍存在（``None`` = **不知道**，不做二次猜测）。"""
        for row in rows or []:
            if row.get("session_id") == session_id:
                return True
        try:
            return await self._probe_session(session_id) is not None
        except Exception:
            return None

    async def _session_valid_in_workspace(
        self, session_id: str, rows: list[dict] | None, workspace: str
    ) -> bool | None:
        """「上次会话」是否仍存在**且仍属于本项目**（``None`` = 不知道）。

        列表里没找到不等于不存在（分页之外、或属于别的项目），所以再探测一次详情。
        """
        for row in rows or []:
            if row.get("session_id") == session_id:
                return is_same_or_inside_workspace(row.get("workspace"), workspace)
        try:
            info = await self._probe_session(session_id)
        except Exception:
            return None
        if info is None:
            return False
        return is_same_or_inside_workspace(info.get("workspace"), workspace)

    async def _decide_landing(self, *, requested: Optional[str]) -> tuple[Landing, bool]:
        """跑一次落地决策（启动与「空态刷新」共用这一处）。

        语义对齐 VS Code 宿主 ``openLandingChat()``：**只在当前项目内落点**
        （上次会话 → 本项目第一个普通会话 → 空态），绝不跨项目兜底；
        ``--session`` 是用户显式指定，仍可打开任意项目的会话。

        Args:
            requested: ``--session`` 指定的 id；空态刷新时传 ``None``（不做二次猜测）。

        Returns:
            ``(landing, fetched)``。``fetched=False`` 表示这次**没拿到**会话列表
            （网络/服务异常），调用方不该把「查不到」当成「没有会话」提示用户。
        """
        workspace = current_workspace()
        rows = await self._load_landing_sessions()
        fetched = rows is not None

        last_session_id = get_last_session_id(workspace)
        last_session_valid: bool | None = None
        if last_session_id and fetched:
            if workspace:
                last_session_valid = await self._session_valid_in_workspace(
                    last_session_id, rows, workspace
                )
            else:
                last_session_valid = any(
                    row.get("session_id") == last_session_id for row in rows or []
                )

        requested_exists: bool | None = None
        if requested and fetched:
            requested_exists = await self._session_exists(requested, rows)

        landing = decide_landing(
            requested=requested,
            requested_exists=requested_exists,
            last_session_id=last_session_id,
            last_session_valid=last_session_valid,
            sessions=rows,
            workspace=workspace or None,
        )
        if landing.clear_last_session:
            # 记录指向的会话已被删除 / 已不属于本项目 → 清掉，避免下次再探测一遍
            try:
                remember_last_session(None, workspace)
            except Exception:
                # 偏好写盘失败不影响落点决策
                pass
        return landing, fetched
