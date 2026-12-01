"""回归测试：文件 diff 计算不得等待 snapshot 文件锁。

Bug:
    ``GET /session/{id}/turns/{tid}/file-diff`` →
    ``TurnService.get_file_diff`` → ``PatchCalculator.calculate_diff`` →
    ``GitManager._run_git_command`` → ``FileLock.acquire(blocking=True)``。
    ``acquire`` 底层是无超时的阻塞 ``flock``，而它是在事件循环线程里**同步**调用的。

    于是同一 workspace 的 runner 子进程一旦在写快照（``track()`` 做
    ``git add`` + ``write-tree`` + ``commit-tree`` + ``reset --mixed``），
    用户每点开一个文件 diff 都会：① 一直排到写入结束；② 期间把整个 Web 后端
    的事件循环冻住（其它 REST 请求、Socket.IO 心跳全部停摆）。

    但 ``diff-tree`` 只从对象库读两个 tree，不碰 index、不移动 refs，
    根本不需要这把锁。修复方式：``calculate_diff`` 走
    ``GitManager.run_read_command``（不加锁），而改写共享 index 的
    ``_get_changed_files`` 继续持锁。

Tests:
    1. 另一个进程持锁时，``calculate_diff`` 仍立刻返回正确 diff
    2. ``calculate_diff`` 全程不调用 ``FileLock.acquire``
    3. 仍需锁的 ``calculate_patch``（read-tree / reset --mixed 改写共享 index）
       照旧获取锁——防止有人"顺手"把索引写入路径也改成无锁
"""

from __future__ import annotations

import asyncio
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import pytest

from broca.snapshot.git_manager import FileLock, GitManager
from broca.snapshot.patch import PatchCalculator
from broca.snapshot.track import SnapshotTracker


# 子进程：独占持有 .snapshot.lock，父进程期间任何阻塞式 acquire 都会卡住
_CHILD_LOCK_SCRIPT = """
import fcntl, os, sys, time

fd = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT)
fcntl.flock(fd, fcntl.LOCK_EX)
sys.stdout.write("locked\\n")
sys.stdout.flush()
time.sleep(float(sys.argv[2]))
"""


@pytest.fixture
def workspace():
    """隔离的临时 workspace（HOME 已由 conftest._isolate_home 重定向）。"""
    with tempfile.TemporaryDirectory() as tmpdir:
        yield tmpdir
        # GitManager 是按 workspace 缓存的单例，测试结束清掉避免残留
        GitManager.reset(tmpdir)


async def _make_two_snapshots(workspace: str) -> tuple[str, str]:
    """在 workspace 里造出前后两个快照（a.txt: one -> two）。"""
    tracker = SnapshotTracker(workspace)
    Path(workspace, "a.txt").write_text("one\n")
    first = await tracker.track()
    Path(workspace, "a.txt").write_text("two\n")
    second = await tracker.track()
    assert first and second and first != second
    return first, second


def test_diff_read_path_does_not_wait_for_held_lock(workspace):
    """另一个进程持锁时，diff 必须立即返回（不等锁）。

    同步测试函数 + 自建事件循环：保证断言失败时不会把 pytest 的 loop 卡住。
    """
    if sys.platform == "win32":
        pytest.skip("子进程持锁用 fcntl.flock 实现，仅覆盖 POSIX")

    first, second = _make_two_snapshots_sync(workspace)

    git_manager = GitManager(workspace)
    lock_path = git_manager.repo_path / ".snapshot.lock"
    assert lock_path.exists(), "快照仓库初始化后应存在锁文件"

    proc = subprocess.Popen(
        [sys.executable, "-c", _CHILD_LOCK_SCRIPT, str(lock_path), "30"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        assert proc.stdout is not None
        assert proc.stdout.readline().strip() == "locked", "子进程未能持锁"

        async def _scenario() -> float:
            # 先确认锁真的被另一个进程占住（非阻塞探测，不会卡事件循环）
            acquired = await asyncio.to_thread(git_manager.acquire_lock, False)
            assert acquired is False, "锁未被其它进程持有，本用例前提不成立"

            calculator = PatchCalculator(workspace)
            started = time.monotonic()
            diff = await asyncio.wait_for(
                calculator.calculate_diff(first, second, file_paths=["a.txt"]),
                timeout=5.0,
            )
            elapsed = time.monotonic() - started

            assert "-one" in diff and "+two" in diff, f"diff 内容异常: {diff!r}"
            # 读路径不应获取锁，因此也不该留下 "held" 状态
            assert git_manager._lock.is_held is False
            return elapsed

        elapsed = asyncio.run(_scenario())
        assert elapsed < 5.0, (
            f"diff 计算耗时 {elapsed:.2f}s，疑似仍在等待 snapshot 文件锁"
        )
    finally:
        proc.kill()
        proc.wait(timeout=10)


def test_diff_read_path_never_acquires_lock(workspace, monkeypatch):
    """``calculate_diff`` 全程不调用 ``FileLock.acquire``。"""
    first, second = _make_two_snapshots_sync(workspace)

    acquire_calls: list[bool] = []

    def _fake_acquire(self, blocking: bool = True) -> bool:
        acquire_calls.append(blocking)
        return True

    monkeypatch.setattr(FileLock, "acquire", _fake_acquire)

    diff = asyncio.run(
        PatchCalculator(workspace).calculate_diff(first, second, file_paths=["a.txt"])
    )

    assert "-one" in diff and "+two" in diff
    assert acquire_calls == [], f"diff 读路径不应加锁，实际调用: {acquire_calls}"


def test_index_mutating_patch_still_acquires_lock(workspace, monkeypatch):
    """``calculate_patch`` 会改写共享 index，必须照旧持锁。"""
    first, second = _make_two_snapshots_sync(workspace)

    acquire_calls: list[bool] = []
    release_calls: list[int] = []

    def _fake_acquire(self, blocking: bool = True) -> bool:
        acquire_calls.append(blocking)
        return True

    def _fake_release(self) -> None:
        release_calls.append(1)

    monkeypatch.setattr(FileLock, "acquire", _fake_acquire)
    monkeypatch.setattr(FileLock, "release", _fake_release)

    result = asyncio.run(PatchCalculator(workspace).calculate_patch(first, second))

    assert result["files"] == ["a.txt"]
    assert acquire_calls, "calculate_patch 必须持锁（它要 read-tree / reset --mixed）"
    assert len(release_calls) == len(acquire_calls), "加锁次数与释放次数必须配对"


def _make_two_snapshots_sync(workspace: str) -> tuple[str, str]:
    """``_make_two_snapshots`` 的同步包装（同步用例里用）。"""
    return asyncio.run(_make_two_snapshots(workspace))
