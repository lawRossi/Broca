"""会话卡的渲染与内联编辑（从 screens/session_list.py 抽出）。

卡片结构、id 反查、描述的内联编辑与保存，与列表状态管理分开。"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, cast

from textual.containers import Horizontal, Vertical
from textual.widget import Widget
from textual.widgets import Button, Input, Label, Static


class SessionListCardMixin:
    """会话卡的渲染与内联编辑（从 screens/session_list.py 抽出）。"""

    def _create_session_card(self, session: Dict[str, Any]) -> Vertical:
        """Create a session card with all child widgets.

        Uses widget constructor with positional children arguments instead of
        mount(), since mount() requires the parent to already be in the DOM.

        Args:
            session: Session dict

        Returns:
            Vertical container with card content
        """
        session_id = session.get("session_id", "")
        description = session.get("description") or session_id[:16]
        category = session.get("category", "normal")
        created_at_raw = session.get("created_at", "") or ""
        # 后端存储 UTC 时间，转为当地时间显示
        try:
            utc_dt = datetime.fromisoformat(created_at_raw.replace("Z", "+00:00"))
            if utc_dt.tzinfo is None:
                utc_dt = utc_dt.replace(tzinfo=timezone.utc)
            local_dt = utc_dt.astimezone()  # 使用系统当地时间
            created_at = local_dt.strftime("%Y-%m-%d %H:%M")
        except (ValueError, AttributeError):
            created_at = created_at_raw[:16]
        workspace = session.get("workspace", "")

        category_label = "" if category == "normal" else "📝 编排"
        category_class = "category-normal" if category == "normal" else "category-orch"

        # Runner status
        runner_status = session.get("runner_status", "none") or "none"
        # 需覆盖 RunnerStatus 枚举全部取值，否则未知状态会显示英文原值
        status_map = {
            "alive": "● 运行中",
            "starting": "◐ 启动中",
            "shutting_down": "◐ 停止中",
            "error": "⚠ 进程异常",
            "dead": "● 已停止",
            "unknown": "○ 状态未知",
            "none": "○ 未运行",
        }
        status_text = status_map.get(runner_status, "○ 状态未知")

        # Build meta labels list
        meta_labels = [
            Label(f"ID: {session_id[:12]}...", classes="session-meta"),
        ]
        if workspace:
            meta_labels.append(Label(f"📁 {workspace[:20]}...", classes="session-meta"))
        meta_labels.append(Label(f"🕐 {created_at}", classes="session-meta"))

        # Runner toggle button
        is_alive = runner_status == "alive"
        toggle_btn = Button(
            "停止" if is_alive else "启动",
            id=f"runner-{session_id}",
            classes=f"runner-toggle-btn {'stop' if is_alive else 'start'}",
        )

        # Build card using constructor positional args (avoids mount() before DOM)
        card = Vertical(
            Horizontal(
                Label(description[:40], classes="session-name"),
                Label("✏️", classes="edit-hint"),
                Static("", classes="header-spacer"),
                Label(category_label, classes=f"session-category {category_class}"),
                Label(status_text, classes=f"runner-status {runner_status}"),
                classes="session-card-header",
            ),
            Horizontal(
                *meta_labels,
                toggle_btn,
                Button(
                    "删除", id=f"delete-{session_id}", classes="action-btn del-session-btn"
                ),
                classes="session-card-actions",
            ),
            classes="session-card",
            id=f"session-{session_id}",
        )
        return card

    def _find_session_id(self, widget: Widget) -> str | None:
        """Walk up the widget tree to find the session card ID.

        Args:
            widget: The clicked widget

        Returns:
            Session ID or None
        """
        parent = widget.parent
        while parent is not None:
            if hasattr(parent, "id") and parent.id and parent.id.startswith("session-"):
                return parent.id.replace("session-", "")
            parent = parent.parent
        return None

    def _start_inline_edit(self, session_id: str) -> None:
        """Replace session name label with an Input for inline editing.

        Finds the session-name label in the session card automatically.

        Args:
            session_id: Session ID
        """
        session = self._store.get_session(session_id)
        current_text = session.get("description", "") or session_id[:16]

        # Find the session-name label in the card
        card = self.query_one(f"#session-{session_id}", Vertical)
        name_label = card.query_one(".session-name", Label)
        edit_input = Input(
            value=str(current_text),
            id=f"edit-name-{session_id}",
            classes="edit-name-input",
        )
        parent = name_label.parent
        if parent is not None:
            # 也移除编辑图标
            for child in list(parent.children):
                if child.has_class("edit-hint"):
                    child.remove()
            name_label.remove()
            cast(Widget, parent).mount(edit_input, before=0)
            self.set_timer(0.05, lambda: edit_input.focus())

    async def _save_description(self, session_id: str, description: str, edit_input: Input) -> None:
        """Save updated description via API and refresh the card.

        Args:
            session_id: Session ID
            description: New description text
            edit_input: The Input widget to replace back
        """
        session = self._store.get_session(session_id)
        old_desc = session.get("description", "") or session_id[:16]
        if description == old_desc:
            await self._render_sessions()
            return

        try:
            await self._api.update_session(session_id, description=description)
            await self._store.refresh()
            self.notify("描述已更新", severity="information", timeout=2)
        except Exception as e:
            self.notify(f"保存失败: {e}", severity="error", timeout=5, markup=False)
        finally:
            await self._render_sessions()
