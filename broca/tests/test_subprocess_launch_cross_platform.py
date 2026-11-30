"""Regression tests: child-process launch must be cross-platform and thread-safe.

Background (bug): ``Bash._run_code_async`` and ``ProcessManager.start_process``
launched subprocesses with ``preexec_fn=os.setsid``.  ``preexec_fn`` runs Python
in the forked child *before* ``exec`` and is documented as unsafe in a
multi-threaded process (the runner has ``to_thread`` snapshot workers): the child
can deadlock before exec, which hangs the tool/step and keeps the snapshot lock
held forever.  The repo already mandates ``start_new_session=True`` for the
runner launcher (``session_runner/process/launcher.py``).

These tests pin the fix: both launch paths use ``start_new_session`` (POSIX) /
``CREATE_NEW_PROCESS_GROUP`` (Windows) and never ``preexec_fn``.
"""

from __future__ import annotations

import asyncio
import subprocess
import sys

import pytest
import pytest_asyncio


class FakeProc:
    def __init__(self, pid: int = 424242):
        self.pid = pid
        self.returncode = 0

    async def wait(self) -> int:
        return 0


@pytest.fixture
def capture_shell(monkeypatch):
    """Patch ``asyncio.create_subprocess_shell`` and capture its kwargs."""
    calls: dict = {}

    async def fake_shell(cmd, **kwargs):
        calls["cmd"] = cmd
        calls["kwargs"] = kwargs
        return FakeProc()

    monkeypatch.setattr(asyncio, "create_subprocess_shell", fake_shell)
    return calls


@pytest_asyncio.fixture
async def isolated_pm(tmp_path, monkeypatch):
    from broca.process_manager import ProcessManager

    pm = ProcessManager()
    await pm.cleanup()
    monkeypatch.setattr(type(pm), "OUTPUT_DIR", tmp_path / "process_outputs")
    yield pm
    await pm.cleanup()


def _assert_cross_platform_spawn(kwargs: dict) -> None:
    assert "preexec_fn" not in kwargs, "preexec_fn is unsafe in a multithreaded process"
    if sys.platform == "win32":
        assert kwargs.get("creationflags") == getattr(
            subprocess, "CREATE_NEW_PROCESS_GROUP", 0
        )
        assert "start_new_session" not in kwargs
    else:
        assert kwargs.get("start_new_session") is True


@pytest.mark.asyncio
async def test_bash_uses_start_new_session(capture_shell, tmp_path):
    from broca.tools.bash import Bash

    await Bash()._run_code_async("true", workspace=str(tmp_path))

    assert "kwargs" in capture_shell, "create_subprocess_shell was not called"
    _assert_cross_platform_spawn(capture_shell["kwargs"])


@pytest.mark.asyncio
async def test_process_manager_uses_start_new_session(isolated_pm, capture_shell):
    await isolated_pm.start_process("echo hi")

    assert "kwargs" in capture_shell, "create_subprocess_shell was not called"
    _assert_cross_platform_spawn(capture_shell["kwargs"])


def test_preexec_helper_removed():
    """The thread-unsafe ``_preexec`` helper must be gone, not just unused."""
    import broca.process_manager as pm

    assert not hasattr(pm, "_preexec")
