"""Regression tests: the snapshot-lock wait must be abortable and leak-free.

Background (bug): ``SnapshotHook._acquire_lock`` waited for the cross-process
``.snapshot.lock`` inside a worker thread using a **blocking** ``flock`` and only
attached the "release a late acquire" callback on the ``TimeoutError`` path.

``agent.abort()`` cancels the turn task.  The resulting ``CancelledError`` is a
``BaseException`` — it bypasses ``except Exception`` — so when the worker thread
later acquired the lock, nobody released it: ``.snapshot.lock`` was leaked and
every other session/sub-agent snapshotting the same workspace deadlocked.

These tests pin the fix:

1. aborting the lock wait (task cancellation) leaves no leaked lock: a fresh
   ``FileLock`` can still acquire it after the previous holder releases;
2. flipping ``abort_event`` (without cancelling the task) ends the wait promptly;
3. the waiting is interruptible — it does not run to ``_lock_timeout``.
"""

from __future__ import annotations

import asyncio
import time

import pytest

from broca.components.loop_hook import StepContext
from broca.loop_engine.hooks.snapshot_hook import SnapshotHook
from broca.snapshot.git_manager import FileLock


class FakeConfig:
    def __init__(self, enable: bool = True, workspace: str = "/tmp/ws"):
        self.enable_snapshot_tracking = enable
        self.workspace = workspace


class FakeToolExecutor:
    def is_readonly_tool(self, tool_name: str) -> bool:  # everything is a writer
        return False


class FakeCall:
    def __init__(self, name: str, call_id: str = "call-1"):
        self.id = call_id
        self.function = type("Function", (), {"name": name, "arguments": "{}"})()


def _write_step_ctx() -> StepContext:
    return StepContext(
        step_id="step-1",
        turn_id="turn-1",
        agent_id="agent-1",
        session_id="sess-1",
        has_write_ops=True,
        tool_calls=[FakeCall("edit_file")],
    )


class FileLockBackedManager:
    """SnapshotManager stand-in backed by a *real* ``FileLock`` on ``path``.

    ``nonblocking_only`` controls whether ``acquire_lock`` supports the
    ``blocking`` kwarg (all real managers do; a legacy manager would not).
    """

    def __init__(self, path, nonblocking_only: bool = True):
        self._lock = FileLock(str(path))
        self._nonblocking_only = nonblocking_only
        self.acquire_calls: list[bool] = []
        self.release_calls = 0
        self.track_calls = 0

    def acquire_lock(self, blocking: bool = True) -> bool:
        self.acquire_calls.append(blocking)
        return bool(self._lock.acquire(blocking=blocking))

    def release_lock(self) -> None:
        self.release_calls += 1
        self._lock.release()

    @property
    def is_held(self) -> bool:
        return self._lock.is_held

    async def track(self, workspace: str) -> str:
        self.track_calls += 1
        return f"hash-{self.track_calls}"


@pytest.fixture
def lock_path(tmp_path):
    return tmp_path / ".snapshot.lock"


@pytest.mark.asyncio
async def test_cancel_during_lock_wait_does_not_leak(lock_path):
    """Abort (task.cancel) while waiting must NOT leak the cross-process lock.

    Models: another process holds ``.snapshot.lock``; our step waits; the user
    hits stop.  After that other process releases, a brand-new contender must
    be able to acquire the lock — proving we never grabbed-and-abandoned it.
    """
    holder = FileLock(str(lock_path))
    assert holder.acquire(True) is True  # "another process" holds it

    manager = FileLockBackedManager(lock_path)
    hook = SnapshotHook(
        manager, "/tmp/ws", FakeConfig(), tool_executor=FakeToolExecutor()
    )
    hook._lock_timeout = 5.0  # long: we cancel before it could time out

    task = asyncio.create_task(hook.on_step_start(_write_step_ctx()))
    await asyncio.sleep(0.2)  # let it enter the wait (worker polling, holds nothing)
    assert hook._lock_held is False

    task.cancel()  # user "stop" → agent.abort() → task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    # Let the worker thread observe the abandonment flag and exit.
    await asyncio.sleep(0.2)
    assert manager.release_calls == 0, "nothing should have been acquired, so no release"

    # Release the "other process" and confirm the lock is NOT leaked.
    holder.release()
    await asyncio.sleep(0.2)  # give a buggy impl time to (wrongly) acquire late
    contender = FileLock(str(lock_path))
    assert contender.acquire(False) is True, "snapshot lock was leaked by the aborted wait"
    contender.release()
    assert manager.release_calls == 0


@pytest.mark.asyncio
async def test_abort_event_interrupts_lock_wait(lock_path):
    """``abort_event`` alone (no task.cancel) must end the wait promptly."""
    holder = FileLock(str(lock_path))
    assert holder.acquire(True) is True

    manager = FileLockBackedManager(lock_path)
    hook = SnapshotHook(
        manager, "/tmp/ws", FakeConfig(), tool_executor=FakeToolExecutor()
    )
    hook._lock_timeout = 5.0
    abort_event = asyncio.Event()
    hook.bind_abort_event(abort_event)

    ctx = _write_step_ctx()
    task = asyncio.create_task(hook.on_step_start(ctx))
    await asyncio.sleep(0.2)
    assert hook._lock_held is False

    started = time.monotonic()
    abort_event.set()
    # Must finish quickly (a few poll intervals), not run to _lock_timeout.
    await asyncio.wait_for(task, timeout=1.0)
    elapsed = time.monotonic() - started

    assert elapsed < 1.0
    assert hook._lock_held is False
    assert ctx.step_start_snapshot == ""
    assert manager.release_calls == 0

    holder.release()


@pytest.mark.asyncio
async def test_lock_wait_does_not_run_to_timeout_when_abort_event_set(lock_path):
    """Sanity: a set abort_event short-circuits even before polling starts."""
    manager = FileLockBackedManager(lock_path)  # lock is free
    hook = SnapshotHook(
        manager, "/tmp/ws", FakeConfig(), tool_executor=FakeToolExecutor()
    )
    abort_event = asyncio.Event()
    abort_event.set()
    hook.bind_abort_event(abort_event)

    started = time.monotonic()
    acquired = await hook._acquire_lock()
    elapsed = time.monotonic() - started

    assert acquired is False
    assert elapsed < 0.5
