"""用户消息携带附件（``data.files``）的回归测试。

为什么要有这一条：多模态图片**只有一条**进门路径 —— 客户端把
``files`` 放进 ``Message.data["files"]``，服务端原样转发给 runner，引擎在
``LoopEngine._setup_turn`` 里取出 ``data.get("files")`` 交给 ``parse_message``，
再变成 ``image_url`` part（``broca/llm.py``）。历史上 Web / VS Code 各自传自己的
字段名，结果是「界面上有附件、模型完全看不到」。这里把公共客户端的契约钉死：
**有附件时进 ``data.files``，没附件时不留空键**。
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

import pytest

from broca.communication.socketio_client import SocketIOClient
from broca.session.models import MessageType

FILES: List[Dict[str, Any]] = [
    {
        "name": "shot.png",
        "url": "/api/files/raw?path=/uploads/shot.png",
        "path": "/uploads/shot.png",
        "size": 1234,
        "type": "image/png",
        "local_path": "/uploads/shot.png",
        "sha256": "deadbeef",
    }
]


@pytest.fixture
def client(monkeypatch):
    """不连网的 client：``send_message`` 换成只记录消息的替身。"""
    c = SocketIOClient(
        server_url="http://localhost:9999",
        client_type="tui",
        client_id="tui-1",
    )
    sent: List[Any] = []

    async def _fake_send_message(message, callback: Optional[Any] = None):
        sent.append(message)
        return getattr(message, "message_id", "mid")

    monkeypatch.setattr(c, "send_message", _fake_send_message)
    c.sent = sent  # type: ignore[attr-defined]
    return c


@pytest.mark.asyncio
async def test_files_land_in_message_data(client):
    await client.send_user_message(
        "看看这张图", subscription="sess-1", receiver_id="agent-1", files=FILES
    )

    message = client.sent[0]  # type: ignore[attr-defined]
    assert message.message_type == MessageType.USER_MESSAGE
    assert message.data["content"] == "看看这张图"
    assert message.data["files"] == FILES
    # 引擎只认 data.files，顶层不该再有一份
    assert "files" not in message.__dict__


@pytest.mark.asyncio
async def test_attachment_only_message_has_empty_content(client):
    """只有附件的消息：content 是空串，但 files 必须在（Web 允许这种消息）。"""
    await client.send_user_message(
        "", subscription="sess-1", receiver_id="agent-1", files=FILES
    )

    message = client.sent[0]  # type: ignore[attr-defined]
    assert message.data["content"] == ""
    assert message.data["files"] == FILES


@pytest.mark.asyncio
async def test_no_files_key_without_attachments(client):
    """无附件时不留 ``files`` 空列表 —— 引擎的 ``if files:`` 不受影响，但历史行会干净。"""
    await client.send_user_message("你好", subscription="sess-1", receiver_id="agent-1")

    message = client.sent[0]  # type: ignore[attr-defined]
    assert "files" not in message.data


@pytest.mark.asyncio
async def test_acked_variant_also_carries_files(client):
    """带 ACK 的发送通道同样要能带附件（VS Code / 需要确认路由的客户端用它）。"""

    async def _fake_acked(message):
        client.sent.append(message)  # type: ignore[attr-defined]
        return {"status": "routed"}

    client._send_message_with_ack = _fake_acked  # type: ignore[assignment]
    await client.send_user_message_acked(
        "看图", subscription="sess-1", receiver_id="agent-1", files=FILES
    )

    message = client.sent[0]  # type: ignore[attr-defined]
    assert message.data["files"] == FILES
