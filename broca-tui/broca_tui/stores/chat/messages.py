"""明细模式的消息切片（**message 列表数据源**）。

简洁模式用 turn 摘要接口（``/turns``），明细模式用 message 列表接口（``/messages``）——
两套数据源不能共用一个：只加载 turns 时明细模式会是空的（计划 G2 / F2）。

加载与合并语义**逐条对齐 Web** ``packages/features/src/stores/messagesSlice.ts``：

* 一页 :data:`MESSAGE_PAGE_SIZE` 条；一次加载最多连翻 :data:`MAX_PAGING_PAGES` 页，
  判据是**可见行**（服务端会落库 step / 权限请求 / 被取消勾选的 agent 的行）；
* 游标 ``skip + limit`` 单调前进，并用「分页代号」作废迟到的响应；
* ``preserveLive``（G2 / F5）：切到明细时**合并**历史与实时，而不是用历史整体替换 ——
  已经在屏幕上流出来的字，切换之后一个都不能丢、也不能因为合并出现两份；
* 撤销 / 重做 / 清空历史的重载以**服务端为唯一权威**（被撤销的行不会复活）。

实时归并同时对齐 Web ``processMessage`` / ``addMessageToList``：注入类与连接提示
不进列表、同一 ``tool_call_id`` 的 preview→actual→result 合成一行、同一
``message_id`` 的流式分片按 ``index`` 合并（重放不重复拼正文）。
"""

from __future__ import annotations

import datetime as _dt
import json
from typing import Any

from broca_tui.core.message_filter import visibility_filter
from broca_tui.core.message_process import process_message

__all__ = [
    "MAX_PAGING_PAGES",
    "MESSAGE_PAGE_SIZE",
    "ChatMessagesMixin",
    "extract_message_text",
]

#: 明细模式一页消息数（与 Web ``messagesSlice.PAGE_SIZE`` 一致）。
MESSAGE_PAGE_SIZE = 50

#: 单次加载最多连翻几页（与 Web ``MAX_PAGING_PAGES`` 一致）。
MAX_PAGING_PAGES = 20


def extract_message_text(data: dict[str, Any] | None) -> str:
    """从消息 ``data`` 里取正文。

    ``data.content`` 常常是 ``json.dumps({"content": ..., "reasoning_content": ...})``
    的形状；``raw_input`` 则用于 user_message 的原始输入（对齐 Web 明细模式）。
    """
    if not isinstance(data, dict):
        return ""
    raw_input = data.get("raw_input")
    if isinstance(raw_input, str) and raw_input.strip():
        return raw_input
    content = data.get("content", "")
    if isinstance(content, str):
        stripped = content.strip()
        if stripped.startswith("{"):
            try:
                parsed = json.loads(stripped)
            except (json.JSONDecodeError, TypeError):
                return content
            if isinstance(parsed, dict):
                return str(parsed.get("content") or "")
            return str(parsed)
        return content
    if content is None:
        return ""
    return str(content)


def _chunk_index(data: dict[str, Any] | None) -> int | None:
    """流式分片的 ``index``（非 JSON / 无 index 时返回 ``None``）。"""
    raw = (data or {}).get("content")
    if not isinstance(raw, str) or not raw.strip().startswith("{"):
        return None
    try:
        parsed = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return None
    if isinstance(parsed, dict) and isinstance(parsed.get("index"), int):
        return parsed["index"]
    return None


class ChatMessagesMixin:
    """明细模式的消息切片。"""

    # -- 状态（在 ChatStoreBase.__init__ 里也有默认值，这里给出契约说明） -------
    messages: list[dict[str, Any]]
    messages_loaded: bool
    messages_skip: int
    has_more_messages: bool
    loading_messages: bool
    _live_message_counter: int

    # -- 实时累积 ---------------------------------------------------------

    def _accumulate_live_message(self, msg_dict: dict[str, Any]) -> None:
        """把一条 socket 消息累积进明细列表（语义见模块 docstring）。

        ``preserveLive`` 的落点：切换显示模式不清空这里，重载历史时也是合并而非替换。
        """
        msg_type = str(msg_dict.get("message_type", ""))
        data = dict(msg_dict.get("data") or {})
        # 「进不进列表」与历史行共用一份判据（``Web processMessage``），否则两条路径
        # 会分叉：实时过滤掉的空响应 / step 标记，在历史里全变成空卡片。
        if process_message({**msg_dict, "data": data}) is None:
            return

        message_id = str(msg_dict.get("message_id") or "")
        if not message_id:
            self._live_message_counter += 1
            message_id = f"live:{msg_type}:{self._live_message_counter}"

        entry = {
            "message_id": message_id,
            "message_type": msg_type,
            "role": msg_dict.get("role") or "",
            "sender_id": msg_dict.get("sender_id") or "",
            "receiver_id": msg_dict.get("receiver_id") or "",
            "turn_id": msg_dict.get("turn_id") or data.get("turn_id") or "",
            "agent_id": msg_dict.get("sender_id") or data.get("agent_id") or "",
            "sequence_number": msg_dict.get("sequence_number"),
            "timestamp": msg_dict.get("timestamp") or _now_iso(),
            "data": data,
            "live": True,
        }

        # `tool_call`：同一 tool_call_id 的 preview→actual→result 合成一行（对齐 Web）
        tool_call_id = data.get("tool_call_id")
        if msg_type == "tool_call" and tool_call_id:
            for index, existing in enumerate(self.messages):
                if (
                    existing.get("message_type") == "tool_call"
                    and (existing.get("data") or {}).get("tool_call_id") == tool_call_id
                ):
                    merged = {**existing, **entry}
                    merged["data"] = {**(existing.get("data") or {}), **data}
                    self.messages[index] = merged
                    self._notify_change()
                    return

        for index, existing in enumerate(self.messages):
            if existing.get("message_id") != message_id:
                continue
            if msg_type == "agent_response":
                # 同一 message_id 的流式分片：按 index 合并（重放不重复拼正文）
                entry["data"] = self._merge_response_chunk(
                    existing, message_id, data
                )
            updated = {**existing, **entry, "data": entry["data"]}
            self.messages[index] = updated
            self._notify_change()
            return

        if msg_type == "agent_response":
            entry["data"] = self._merge_response_chunk(None, message_id, data)
        self.messages.append(entry)
        self._notify_change()

    def _merge_response_chunk(
        self,
        existing: dict[str, Any] | None,
        message_id: str,
        delta: dict[str, Any],
    ) -> dict[str, Any]:
        """把流式分片折进已累积的正文。

        带 ``index`` 的分片按 index **覆盖**（同一片重放不会重复拼），没有 ``index``
        的旧式 payload（纯文本增量）按到达顺序追加。两组合并顺序都是「先 index 升序，
        后无 index 的按到达顺序」。
        """
        store = self._pending_chunks.setdefault(message_id, {})
        incoming_index = _chunk_index(delta)
        value = (extract_message_text(delta), _reasoning_text(delta))
        if incoming_index is None:
            self._chunk_seq += 1
            store[("plain", self._chunk_seq)] = value
        else:
            store[("index", incoming_index)] = value
        ordered = sorted(
            store.items(), key=lambda item: (item[0][0] == "plain", item[0][1])
        )
        content = "".join(entry[0] for _, entry in ordered)
        reasoning = "".join(entry[1] for _, entry in ordered)
        return {
            **dict((existing or {}).get("data") or {}),
            "content": json.dumps(
                {"content": content, "reasoning_content": reasoning},
                ensure_ascii=False,
            ),
        }

    # -- 历史加载（合并而非替换） -----------------------------------------

    def _message_visible(self, message: dict[str, Any]) -> bool:
        """该消息在当前 agent 勾选下是否可见（``visible_agent_ids`` 为空 = 不过滤）。"""
        keep = visibility_filter(self.visible_agent_ids, len(self.all_agent_ids))
        return bool(keep(message))

    async def load_messages(
        self, is_load_more: bool = False, preserve_live: bool = True
    ) -> None:
        """加载明细模式的消息历史，并与已收到的实时消息合并。

        Args:
            is_load_more: 是否向上翻页（更早的一页）
            preserve_live: 整页重载时是否保留「还没落库」的实时消息。模式切换 / 刷新
                为 True；撤销 / 重做 / 清空历史为 False（服务端是唯一权威）。
        """
        if not self.session_id:
            return

        if is_load_more:
            if self.loading_messages or not self.has_more_messages or self.messages_loading_first_page:
                return
            self.loading_messages = True
        else:
            self.messages_loading_first_page = True
            self._messages_load_generation += 1
            self.messages_skip = 0
            self.messages_loaded = False
            self.has_more_messages = True
            if not preserve_live:
                # 撤销后重载：旧列表里的行全部作废，让被撤销的行真正消失
                self.messages = []

        self._notify_change()
        generation = self._messages_load_generation

        try:
            for page in range(MAX_PAGING_PAGES):
                # 第一页之后一律按「向上翻页」处理：整页都被过滤掉时也要继续往更早的页走。
                prepending = is_load_more or page > 0
                result = await self._fetch_message_page(prepending, generation)
                if result is None:
                    break
                visible_added, visible_rows = result
                if visible_added > 0:
                    break
                if not prepending and visible_rows > 0:
                    break
                if not self.has_more_messages:
                    break
        except Exception as exc:  # 明细加载失败不能拖垮整个会话
            if generation == self._messages_load_generation:
                self._notify_error(f"加载消息列表失败: {exc}")
        finally:
            if generation == self._messages_load_generation:
                self.loading_messages = False
            if not is_load_more:
                self.messages_loading_first_page = False
            # 一次性完成事件（不是流式高频更新）：强制立即通知。
            self._notify_change(force=True)

    async def _fetch_message_page(
        self, more: bool, generation: int
    ) -> tuple[int, int] | None:
        """取一页消息（升序）并合并进列表；返回 ``(visible_added, visible_rows)``。"""
        session_id = self.session_id
        limit = MESSAGE_PAGE_SIZE
        skip = self.messages_skip if more else 0
        result = await self._api.get_session_messages(
            session_id,
            skip=skip,
            limit=limit,
            execution_id=self.execution_id,
        )
        if generation != self._messages_load_generation or self.session_id != session_id:
            return None
        result = result or {}
        rows = _history_rows(result.get("messages"))
        known = {message.get("message_id") for message in self.messages}
        if more:
            merged = _prepend_page(rows, self.messages)
        else:
            # 整页重载：服务端第一页是权威 base，只保留「还没落库」的实时消息
            merged = _reload_with_live(rows, self.messages)
        self.messages = merged
        self.messages_skip = skip + limit
        self.messages_loaded = True
        total = int(result.get("total") or 0)
        self.has_more_messages = self.messages_skip < total

        visible_added = sum(
            1
            for message in merged
            if self._message_visible(message)
            and message.get("message_id") not in known
        )
        visible_rows = sum(1 for message in merged if self._message_visible(message))
        return visible_added, visible_rows

    def reset_messages(self) -> None:
        """切会话：让在飞的响应过期，翻页游标归零。"""
        self._messages_load_generation += 1
        self.messages = []
        self.messages_skip = 0
        self.messages_loaded = False
        self.has_more_messages = False
        self.loading_messages = False
        self.messages_loading_first_page = False
        self._pending_chunks.clear()


# ---------------------------------------------------------------------------
# 纯函数（可脱离 store 单测）
# ---------------------------------------------------------------------------


def _now_iso() -> str:
    return _dt.datetime.now(_dt.UTC).isoformat()


def _reasoning_text(data: dict[str, Any] | None) -> str:
    """分片里的 ``reasoning_content``（非 JSON payload 返回空串）。"""
    raw = (data or {}).get("content")
    if not isinstance(raw, str) or not raw.strip().startswith("{"):
        return ""
    try:
        parsed = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return ""
    if not isinstance(parsed, dict):
        return ""
    return str(parsed.get("reasoning_content") or "")


def _normalize_history_row(row: dict[str, Any]) -> dict[str, Any]:
    """把接口返回的一行 message 规范成渲染层用的扁平结构。"""
    data = dict(row.get("data") or {})
    return {
        "message_id": str(row.get("message_id") or ""),
        "message_type": str(row.get("message_type") or ""),
        "role": row.get("role") or "",
        "sender_id": row.get("sender_id") or "",
        "receiver_id": row.get("receiver_id") or "",
        "turn_id": row.get("turn_id") or "",
        "agent_id": row.get("agent_id") or row.get("sender_id") or "",
        "sequence_number": row.get("sequence_number"),
        "timestamp": row.get("timestamp") or "",
        "data": data,
        "reverted": bool(row.get("reverted")),
        "live": False,
    }


def _history_rows(payload: Any) -> list[dict[str, Any]]:
    """把 ``/messages`` 的一页转成**可渲染行**（历史与实时共用一套 ``process_message``）。

    服务端会把 step / turn 标记、空正文的 ``agent_response``、被撤销的行一并返回
    （``total`` 只统计未撤销行，但列表不是），客户端必须按同一判据过滤后再合并，
    否则明细模式里每步都会多出两三张只有头部的空卡片。
    """
    rows: list[dict[str, Any]] = []
    for raw in payload or []:
        if not isinstance(raw, dict):
            continue
        message = process_message(_normalize_history_row(raw))
        if message is not None:
            rows.append(message)
    return rows


def _prepend_page(
    history: list[dict[str, Any]], existing: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """翻页（Load more）：更早的一页插到前面，去掉已存在的 id（offset 会漂移）。"""
    if not existing:
        return history
    seen = {message.get("message_id") for message in existing}
    older = [row for row in history if row.get("message_id") not in seen]
    return older + existing if older else existing


def _reload_with_live(
    history: list[dict[str, Any]], live: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """整页重载：服务端数据在前，只保留还没落库的实时消息（按 id 去重）。

    已经落库的本地副本必须让位 —— 否则撤销/清空后被删掉的消息会被本地残留「复活」。
    """
    if not live:
        return history
    history_ids = {message.get("message_id") for message in history}
    extras = [
        message
        for message in live
        if message.get("live") and message.get("message_id") not in history_ids
    ]
    return history + extras if extras else history
