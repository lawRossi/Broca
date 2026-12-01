"""Regression tests for SocketIOClient automatic reconnection.

Behaviour under test (all mocked — no real port is ever bound):

1. ``auto_reconnect=True`` is armed **from construction**, so a first
   ``connect()`` failure against a not-yet-ready server is retried with
   backoff until the server comes up.  Both failure shapes are covered:
   ``asyncio.TimeoutError`` (server bound but never completed the handshake)
   and ``ConnectionRefusedError`` (server not bound yet).
2. Exactly one reconnect loop ever exists (``_reconnect_task`` reuse plus the
   ``_reconnecting`` re-entrancy guard).
3. Exhausting ``max_reconnect_attempts`` emits ``reconnect_exhausted`` once and
   stops spawning.
4. ``disconnect()`` never resurrects the loop; ``enable_auto_reconnect(False)``
   cancels an in-flight loop immediately.
5. ``auto_reconnect=False`` never reconnects.
6. ``send_user_message_acked()`` surfaces the server's routing ACK instead of
   silently dropping the message.
"""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock

import pytest

from broca.communication.socketio_client import SocketIOClient
from broca.session.models import MessageProtocol

SERVER = "http://localhost:9999"


def _make_client(**overrides) -> SocketIOClient:
    options = {
        "server_url": SERVER,
        "client_type": "test",
        "client_id": "test_client",
        "reconnect_delay": 0.01,
        "max_reconnect_attempts": 3,
    }
    options.update(overrides)
    client = SocketIOClient(**options)
    client.sio = AsyncMock()
    return client


def _successful_connect(client: SocketIOClient):
    """side_effect mimicking the sio 'connect' handler firing."""

    async def _side_effect(*args, **kwargs):
        client.connection_info.connected = True
        client._connect_event.set()

    return _side_effect


async def _disconnect_quietly(client: SocketIOClient) -> None:
    client.sio.disconnect = AsyncMock()
    await client.disconnect()


@pytest.mark.asyncio
class TestInitialConnectFailureRecovers:
    """The core cold-start race: server not ready at first connect."""

    async def test_initial_connect_failure_retries_until_server_up(self):
        """connection-refused on first attempt, then the server comes up."""
        client = _make_client(auto_reconnect=True)
        attempts = {"n": 0}
        reconnect_tasks_seen: list = []

        async def fake_connect(*args, **kwargs):
            attempts["n"] += 1
            reconnect_tasks_seen.append(client._reconnect_task)
            if attempts["n"] == 1:
                raise ConnectionRefusedError("connection refused")
            client.connection_info.connected = True
            client._connect_event.set()

        client.sio.connect = AsyncMock(side_effect=fake_connect)

        # First connect fails; reconnection must be armed *already*.
        assert await client.connect() is False
        assert client._reconnect_task is not None

        await _wait_until(lambda: client.connection_info.connected, timeout=2.0)

        assert attempts["n"] >= 2
        assert client.connection_info.connected is True
        # Never more than one loop: the reconnect task is created exactly once
        # (subsequent arming calls are refused while it is alive).
        assert len({id(t) for t in reconnect_tasks_seen if t is not None}) == 1

        await _disconnect_quietly(client)

    async def test_initial_timeout_retries_until_server_up(self):
        """``TimeoutError`` path must retry too (it used to return silently)."""
        client = _make_client(auto_reconnect=True)
        attempts = {"n": 0}

        async def fake_connect(*args, **kwargs):
            attempts["n"] += 1
            if attempts["n"] >= 2:
                client.connection_info.connected = True
                client._connect_event.set()

        client.sio.connect = AsyncMock(side_effect=fake_connect)

        # Never set the event ourselves → the first attempt times out.
        assert await client.connect(timeout=0.01) is False
        assert client._should_reconnect is True
        assert client._reconnect_task is not None

        await _wait_until(lambda: client.connection_info.connected, timeout=2.0)
        assert attempts["n"] >= 2

        await _disconnect_quietly(client)


@pytest.mark.asyncio
class TestReconnectAfterDisconnect:
    async def test_auto_reconnect_after_disconnect(self):
        """A dropped connection is restored without human intervention."""
        client = _make_client(auto_reconnect=True)
        client.sio.connect = AsyncMock(side_effect=_successful_connect(client))
        await client.connect()
        assert client.connection_info.connected is True

        # Simulate the sio 'disconnect' handler: reconnect gets armed.
        client.connection_info.connected = False
        client._connect_event.clear()
        client._arm_reconnect()

        await _wait_until(lambda: client.connection_info.connected, timeout=2.0)

        assert client.connection_info.connected is True
        await _disconnect_quietly(client)

    async def test_reconnect_is_not_reentrant(self):
        """A failure inside the loop must not spawn a second loop."""
        client = _make_client(auto_reconnect=True)
        client.sio.connect = AsyncMock(
            side_effect=ConnectionRefusedError("still down")
        )

        await client.connect()
        first_task = client._reconnect_task
        assert first_task is not None

        await asyncio.sleep(0.02)
        assert client._reconnecting is True
        # connect() keeps failing inside the loop → arming is refused.
        assert client._reconnect_task is first_task

        await _disconnect_quietly(client)

    async def test_reconnect_exhausted_event(self):
        """Exhausted retries emit ``reconnect_exhausted`` exactly once."""
        client = _make_client(auto_reconnect=True, max_reconnect_attempts=2)
        client.sio.connect = AsyncMock(
            side_effect=ConnectionRefusedError("never up")
        )
        events: list = []

        @client.on("reconnect_exhausted")
        async def _on_exhausted(attempts):
            events.append(attempts)

        await client.connect()
        await _wait_until(lambda: events, timeout=2.0)

        assert events == [2]
        assert client._reconnect_task is None
        assert client._reconnecting is False

        # No further spawns after exhaustion.
        await asyncio.sleep(0.05)
        assert client._reconnect_task is None

        await _disconnect_quietly(client)

    async def test_disconnect_does_not_resurrect_reconnect(self):
        """After ``disconnect()`` a failing ``connect()`` must not re-arm."""
        client = _make_client(auto_reconnect=True)
        client.sio.connect = AsyncMock(side_effect=_successful_connect(client))
        await client.connect()
        await _disconnect_quietly(client)
        client.connection_info.connected = False
        assert client._should_reconnect is False

        client.sio.connect = AsyncMock(
            side_effect=ConnectionRefusedError("refused after close")
        )
        assert await client.connect() is False
        assert client._reconnect_task is None

    async def test_enable_auto_reconnect_false_cancels_running_loop(self):
        """``enable_auto_reconnect(False)`` stops an in-flight loop at once."""
        client = _make_client(auto_reconnect=True, max_reconnect_attempts=100)
        client.sio.connect = AsyncMock(
            side_effect=ConnectionRefusedError("still down")
        )

        await client.connect()
        task = client._reconnect_task
        assert task is not None
        await asyncio.sleep(0.02)
        assert client._reconnecting is True

        client.enable_auto_reconnect(False)
        assert client._should_reconnect is False
        assert client._reconnect_task is None
        await asyncio.sleep(0.02)
        assert task.cancelled() or task.done()
        assert client._reconnecting is False

        await _disconnect_quietly(client)

    async def test_reconnect_restarts_after_second_disconnect(self):
        """Success does not permanently close the loop: a later drop retries."""
        client = _make_client(auto_reconnect=True)
        client.sio.connect = AsyncMock(side_effect=_successful_connect(client))
        await client.connect()

        for _ in range(2):
            client.connection_info.connected = False
            client._connect_event.clear()
            client._arm_reconnect()
            await _wait_until(
                lambda: client.connection_info.connected, timeout=2.0
            )
            assert client.connection_info.connected is True

        await _disconnect_quietly(client)


@pytest.mark.asyncio
class TestAutoReconnectDisabled:
    async def test_auto_reconnect_false_never_reconnects(self):
        """``scheduler.py`` usage: auto_reconnect=False must never re-arm."""
        client = _make_client(auto_reconnect=False)
        assert client._should_reconnect is False

        client.sio.connect = AsyncMock(
            side_effect=ConnectionRefusedError("refused")
        )
        assert await client.connect() is False
        assert client._reconnect_task is None

        # Timeout path as well.
        client._connect_event = asyncio.Event()
        client.sio.connect = AsyncMock()
        assert await client.connect(timeout=0.01) is False
        assert client._reconnect_task is None

        await _disconnect_quietly(client)


@pytest.mark.asyncio
class TestSendUserMessageAcked:
    async def test_send_user_message_acked_returns_routing_ack(self):
        """Routing failures come back as data, never as exceptions."""
        client = _make_client(auto_reconnect=True)
        emitted: list = []

        def fake_emit(event, payload, callback=None):
            emitted.append(payload)
            if callback is not None:
                callback({"status": "routing_failed", "reason": "unknown_receiver"})

            async def _noop():
                return None

            return _noop()

        client.connection_info.connected = True
        client.sio.emit = fake_emit

        ack = await client.send_user_message_acked(
            "hello", receiver_id="agent-123"
        )
        assert ack == {"status": "routing_failed", "reason": "unknown_receiver"}

        # Payload still carries the legacy user_message fields.
        legacy = MessageProtocol.to_dict(
            MessageProtocol.create_user_message(
                content="hello", sender_id="test_client", receiver_id="agent-123"
            )
        )
        assert emitted[0]["message_type"] == legacy["message_type"]
        assert emitted[0]["role"] == "user"
        assert emitted[0]["sender_id"] == "test_client"
        assert emitted[0]["receiver_id"] == "agent-123"
        assert emitted[0]["data"]["content"] == "hello"

        await _disconnect_quietly(client)

    async def test_send_user_message_acked_while_disconnected(self):
        """``not_connected`` is reported, not raised."""
        client = _make_client(auto_reconnect=True)
        client.connection_info.connected = False

        ack = await client.send_user_message_acked("hi", receiver_id="agent-123")
        assert ack == {"status": "routing_failed", "reason": "not_connected"}

        await _disconnect_quietly(client)


async def _wait_until(predicate, timeout: float = 2.0, interval: float = 0.01):
    """Poll ``predicate`` until true, or fail the test."""
    deadline = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < deadline:
        if predicate():
            return
        await asyncio.sleep(interval)
    pytest.fail(f"condition not met within {timeout}s")
