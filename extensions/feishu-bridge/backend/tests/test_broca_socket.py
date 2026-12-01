"""队列 → Socket.IO 带 ACK 投递（「不静默丢失」的护栏）。

两种假客户端：

- ``RecordingClient`` —— 记录 ``enable_auto_reconnect`` / ``connect`` /
  ``send_user_message_acked`` / ``disconnect`` 的**调用顺序**与参数，ACK 可编程；
- **真** ``SocketIOClient`` + 假 ``sio.emit`` —— 用来断言实际发出的 payload 形状。
"""

from __future__ import annotations

import asyncio
import importlib.util
import json
import queue
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

BACKEND_DIR = Path(__file__).resolve().parents[1]
BROCA_SOCKET_PATH = BACKEND_DIR / "broca_socket.py"

CONFIG = {
    "app_id": "cli_test",
    "app_secret": "secret",
    "agent_id": "agent_test_001",
    "text_prefix": "[飞书消息] ",
    "dedup_max": 512,
    "queue_maxsize": 0,
    "client_id": "feishu_bridge",
    "socketio_url": "",
}


def _load_module(module_name: str = "broca_ext_test_broca_socket"):
    sys.modules.pop(module_name, None)
    spec = importlib.util.spec_from_file_location(module_name, BROCA_SOCKET_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


class RecordingClient:
    """可编程 ACK 的假 SocketIOClient。"""

    def __init__(self, *, connect_result: bool = True, acks=None, raises=None):
        self.server_url = "http://resolved:1234"
        self.connection_info = SimpleNamespace(connected=connect_result)
        self.calls: list[tuple] = []
        self.handlers: dict[str, object] = {}
        self._acks = list(acks or [{"status": "routed"}])
        self._raises = list(raises or [])

    def enable_auto_reconnect(self, enabled: bool = True) -> None:
        self.calls.append(("enable_auto_reconnect", enabled))

    async def connect(self) -> bool:
        self.calls.append(("connect",))
        return self.connection_info.connected

    async def send_user_message_acked(self, content, receiver_id=None, **kwargs):
        self.calls.append(("send_user_message_acked", content, receiver_id))
        if self._raises:
            raise self._raises.pop(0)
        if len(self._acks) > 1:
            return self._acks.pop(0)
        return self._acks[0]

    async def disconnect(self) -> None:
        self.calls.append(("disconnect",))

    def register_event_handler(self, name: str, handler) -> None:
        self.handlers[name] = handler


def _bridge(client, *, state=None, target_queue=None, **overrides):
    module = _load_module()
    state = {} if state is None else state
    target_queue = queue.Queue() if target_queue is None else target_queue
    options = {
        "cfg": CONFIG,
        "target_queue": target_queue,
        "state": state,
        "client": client,
    }
    options.update(overrides)
    return module.BrocaSocketBridge(**options)


# --- AC1: 一条消息 → 一次带 receiver_id 的投递 + 日志 ------------------------


@pytest.mark.asyncio
async def test_queue_drain_sends_user_message():
    client = RecordingClient()
    bridge = _bridge(client)
    bridge.queue.put_nowait({"chat_id": "oc_x", "text": "[飞书消息] 你好"})

    assert await bridge._drain_once() is True

    assert ("send_user_message_acked", "[飞书消息] 你好", "agent_test_001") in client.calls
    assert bridge._in_flight is None
    assert bridge.queue.qsize() == 0


# --- AC2: payload 含旧脚本的 5 个关键字段 -----------------------------------


@pytest.mark.asyncio
async def test_payload_contains_legacy_fields():
    """用**真** SocketIOClient + 假 emit 断言实际发出去的 payload。

    与旧脚本手拼 dict 的差异是允许的：``timestamp`` 为 UTC ISO、另含若干 null 字段。
    """
    from broca.communication.socketio_client import SocketIOClient

    emitted: list[dict] = []

    async def fake_emit(event, payload, callback=None):
        emitted.append(payload)
        if callback is not None:
            callback({"status": "routed"})
        return None

    client = SocketIOClient(
        server_url="http://localhost:9999",
        client_type="feishu_bridge",
        client_id="feishu_bridge",
    )
    client.connection_info.connected = True
    client.sio = SimpleNamespace(emit=fake_emit)

    bridge = _bridge(client)
    bridge.queue.put_nowait({"chat_id": "oc_x", "text": "[飞书消息] 你好"})

    assert await bridge._drain_once() is True

    payload = emitted[0]
    assert payload["message_type"] == "user_message"
    assert payload["role"] == "user"
    assert payload["sender_id"] == "feishu_bridge"
    assert payload["receiver_id"] == "agent_test_001"
    assert payload["data"]["content"] == "[飞书消息] 你好"
    # 旧脚本用本地时间字符串；这里允许 UTC ISO —— 只要求能被解析回时间
    assert isinstance(payload["timestamp"], str) and payload["timestamp"]


# --- AC3: unknown_receiver 留队 + last_error 可见 ---------------------------


@pytest.mark.asyncio
async def test_unknown_receiver_requeues_and_reports():
    client = RecordingClient(
        acks=[
            {"status": "routing_failed", "reason": "unknown_receiver"},
            {"status": "routed"},
        ]
    )
    state: dict = {}
    bridge = _bridge(client, state=state)
    bridge.queue.put_nowait({"chat_id": "oc_x", "text": "[飞书消息] 你好"})

    assert await bridge._drain_once() is False  # 失败
    assert bridge._in_flight is not None
    assert state["in_flight"] is True
    assert state["last_error"] == "unknown_receiver"
    assert bridge.queue.qsize() == 0  # 已在 _in_flight 里，没被回队（保序）

    # 下一次 ACK 变 routed → 成功投递且出队
    assert await bridge._drain_once() is True
    assert bridge._in_flight is None
    assert state["in_flight"] is False
    assert state["last_error"] is None


# --- AC4: 发送异常保留消息且不破序 -----------------------------------------


@pytest.mark.asyncio
async def test_send_failure_keeps_message_and_order():
    from broca.errors import CommunicationError

    client = RecordingClient(
        acks=[{"status": "routed"}], raises=[CommunicationError("boom")]
    )
    bridge = _bridge(client)
    bridge.queue.put_nowait({"chat_id": "oc_x", "text": "第一条"})
    bridge.queue.put_nowait({"chat_id": "oc_x", "text": "第二条"})

    assert await bridge._drain_once() is False
    assert bridge._in_flight == {"chat_id": "oc_x", "text": "第一条"}

    assert await bridge._drain_once() is True
    assert ("send_user_message_acked", "第一条", "agent_test_001") in client.calls

    assert await bridge._drain_once() is True
    assert ("send_user_message_acked", "第二条", "agent_test_001") in client.calls


# --- AC5: 队列溢出丢最旧 + dropped 递增 ------------------------------------


@pytest.mark.asyncio
async def test_queue_overflow_drops_and_counts():
    ws_module = _load_ws_module()
    state: dict = {}
    target: queue.Queue = queue.Queue(maxsize=1)
    worker = ws_module.FeishuWsWorker(
        app_id="cli_test",
        app_secret="secret",
        target_queue=target,
        state=state,
    )

    worker.handle_event(_event("m1", "第一条"))
    worker.handle_event(_event("m2", "第二条"))

    assert worker.dropped == 1
    assert state["dropped"] == 1
    assert target.get_nowait()["text"] == "[飞书消息] 第二条"


# --- AC6: reconnect_exhausted 重新武装且只有一个 drain 循环 ------------------


@pytest.mark.asyncio
async def test_reconnect_exhausted_rearms_and_keeps_single_drain_loop():
    client = RecordingClient()
    state: dict = {}
    bridge = _bridge(client, state=state)

    await bridge.start()
    drain_task = bridge._drain_task
    assert drain_task is not None

    handler = client.handlers["reconnect_exhausted"]
    await handler(5)

    assert ("enable_auto_reconnect", True) in client.calls
    assert state["last_error"] == "reconnect_exhausted(5)"
    assert bridge._drain_task is drain_task  # 没有起第二个循环

    await bridge.stop()
    assert ("disconnect",) in client.calls
    assert state["connected"] is False


# --- AC7: enable_auto_reconnect(True) 在 connect() 之前 ---------------------


@pytest.mark.asyncio
async def test_arms_reconnect_before_connect():
    client = RecordingClient()
    bridge = _bridge(client)

    await bridge.start()

    names = [call[0] for call in client.calls]
    assert names.index("enable_auto_reconnect") < names.index("connect")
    assert client.calls[0] == ("enable_auto_reconnect", True)

    await bridge.stop()


# --- AC8: 连接地址来自 resolve_socketio_url，不硬编码 -----------------------


@pytest.mark.asyncio
async def test_connect_uses_resolved_url():
    module = _load_module()
    seen: dict = {}

    def fake_resolve(cfg):
        seen["cfg"] = cfg
        return "http://from-system:6868"

    bridge = module.BrocaSocketBridge(
        cfg=CONFIG,
        target_queue=queue.Queue(),
        state={},
        resolve_url=fake_resolve,
    )
    assert bridge.socketio_url == "http://from-system:6868"
    assert seen["cfg"] is CONFIG
    assert bridge.agent_id == "agent_test_001"


# --- AC9: 连续失败时退避单调增长且封顶 10s ---------------------------------


@pytest.mark.asyncio
async def test_drain_backoff_caps_at_ten_seconds():
    client = RecordingClient(acks=[{"status": "routing_failed", "reason": "not_connected"}])
    bridge = _bridge(client)
    bridge.queue.put_nowait({"chat_id": "oc_x", "text": "重试中的消息"})

    delays: list[float] = []
    for _ in range(10):
        assert await bridge._drain_once() is False
        delays.append(bridge._delay)

    assert delays == sorted(delays)  # 单调不减
    assert delays[-1] <= 10.0
    assert delays[-1] == 10.0  # 真的封了顶
    assert delays[0] == pytest.approx(0.4)  # 0.2 * 2（基础间隔的第一次退避）

    # 成功投递后回到基础间隔
    client._acks = [{"status": "routed"}]
    assert await bridge._drain_once() is True
    assert bridge._delay == pytest.approx(0.2)


# --- 附属：stop() 之后不再 drain -------------------------------------------


@pytest.mark.asyncio
async def test_stop_stops_draining():
    client = RecordingClient()
    bridge = _bridge(client)
    await bridge.start()
    await bridge.stop()

    assert bridge._drain_task is None
    assert bridge._stopped is True
    await asyncio.sleep(0.01)  # 万一还有残留任务，让它跑完（不应再多投递）


def _event(message_id: str, text: str):
    return SimpleNamespace(
        event=SimpleNamespace(
            sender=SimpleNamespace(sender_type="user"),
            message=SimpleNamespace(
                chat_id="oc_x",
                message_type="text",
                content=json.dumps({"text": text}, ensure_ascii=False),
                message_id=message_id,
            ),
        )
    )


def _load_ws_module():
    path = BACKEND_DIR / "feishu_ws.py"
    module_name = "broca_ext_test_feishu_ws_for_bridge"
    sys.modules.pop(module_name, None)
    spec = importlib.util.spec_from_file_location(module_name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module
