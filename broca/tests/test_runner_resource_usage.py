"""Runner 资源采集的回归：CPU 不能恒为 0%。

用户反馈「TUI 里 CPU 占用一直显示 0%」，根因在采集侧而不是显示侧：

``psutil.Process.cpu_percent(interval=None)`` 是**非阻塞**的「自上回调用以来的
平均占用」，基线（``_last_proc_cpu_times`` / ``_last_sys_cpu_times``）保存在
**Process 实例**上，而它在实例生命周期内第一次被调用时必然返回 ``0.0``。
原实现每次都 ``psutil.Process()`` 现造一个实例再采样 —— 于是**每次都命中首次
调用分支**，CPU 永远 0%，内存却正常（``memory_info`` 没有基线问题）。
这不是「采样太粗」，是采集逻辑的 bug，所以必须由回归用例钉住：

* AC1 多次采集复用同一个 ``psutil.Process`` 实例（不再每次现造）；
* AC2 第二次采集拿得到真实值（非 0）；
* AC3 两次采集间隔过短时复用上次结果（心跳与状态查询会把区间切碎，
  此时 psutil 的 delta≈0 同样会返回 0）；
* AC4 采样必须保持非阻塞（``interval=None``）—— 见 ``test_runner_no_blocking.py``
  的静态守卫，这里从行为上再确认一次：采集耗时不随「等一个采样周期」增长。
"""

from __future__ import annotations

import time
from typing import Any, List

import pytest

from broca.session_runner import runner as runner_mod


class _FakeMemInfo:
    rss = 64 * 1024 * 1024


class _FakeProc:
    """``psutil.Process`` 的最小替身，行为对齐真实 psutil。

    关键点：``cpu_percent(interval=None)`` 对**同一个实例**的第一次调用返回 0.0，
    之后的调用返回「本次读数」。
    """

    def __init__(self, pid: int, *, readings: List[float] | None = None) -> None:
        self.pid = pid
        self._readings = list(readings or [37.5, 12.5])
        self._first_call = True
        self.cpu_calls = 0

    # ---- psutil.Process 接口 ----
    def cpu_percent(self, interval: Any = None) -> float:
        assert interval is None, "runner 采集必须非阻塞（interval=None）"
        self.cpu_calls += 1
        if self._first_call:
            self._first_call = False
            return 0.0
        return self._readings[min(self.cpu_calls - 2, len(self._readings) - 1)]

    def memory_info(self) -> _FakeMemInfo:
        return _FakeMemInfo()

    def memory_percent(self) -> float:
        return 1.5

    def num_threads(self) -> int:
        return 4

    def create_time(self) -> float:
        return time.time() - 42.0


class _FakePsutil:
    """记录被创建过多少个 ``Process`` 实例的 psutil 替身。"""

    def __init__(self, readings: List[float] | None = None) -> None:
        self.created: List[_FakeProc] = []
        self._readings = readings

    def Process(self, pid: int | None = None) -> _FakeProc:  # noqa: N802 - 对齐 psutil API
        proc = _FakeProc(pid or 0, readings=self._readings)
        self.created.append(proc)
        return proc


@pytest.fixture()
def fake_psutil(monkeypatch: pytest.MonkeyPatch) -> _FakePsutil:
    """替换 ``psutil`` 模块并按 pid 重建采集器（清掉上一个用例留下的状态）。"""
    import psutil

    fake = _FakePsutil()
    monkeypatch.setattr(psutil, "Process", fake.Process)
    # 采集器按 pid 缓存，用例之间必须复位，否则会继续用上一个替身
    monkeypatch.setattr(runner_mod, "_cpu_probe", None, raising=False)
    monkeypatch.setattr(runner_mod, "_cpu_probe_pid", None, raising=False)
    monkeypatch.setattr(runner_mod, "_cpu_last_sample_ts", 0.0, raising=False)
    monkeypatch.setattr(runner_mod, "_cpu_last_value", 0.0, raising=False)
    return fake


def test_process_instance_is_reused_between_samples(fake_psutil: _FakePsutil) -> None:
    """AC1：多次采集只应创建一个 ``psutil.Process``。"""
    runner_mod.collect_resource_usage()
    runner_mod.collect_resource_usage()
    runner_mod.collect_resource_usage()

    assert len(fake_psutil.created) == 1, (
        "每次采集都新建 psutil.Process —— cpu_percent 会永远返回首次调用的 0.0"
    )


def test_cpu_is_reported_after_first_sample(
    fake_psutil: _FakePsutil, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC2：第一次采集没有基线（诚实报 0），第二次起必须是真实值。"""
    first = runner_mod.collect_resource_usage()
    assert first["cpu_percent"] == 0.0, "首个读数没有基线，应为 0 而不是假尖峰"

    # 让「最小采样间隔」失效（真实场景里两次心跳间隔 ≥ 5s）
    monkeypatch.setattr(runner_mod, "_cpu_last_sample_ts", 0.0)
    second = runner_mod.collect_resource_usage()
    assert second["cpu_percent"] == 37.5, "第二次采集仍然读不到 CPU —— 又变回恒 0%"
    assert second["memory_rss_mb"] == pytest.approx(64.0)


def test_too_frequent_sampling_reuses_last_value(
    fake_psutil: _FakePsutil, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC3：间隔过短时复用上次读数，不把区间切碎成 0。"""
    runner_mod.collect_resource_usage()
    monkeypatch.setattr(runner_mod, "_cpu_last_sample_ts", 0.0)
    value = runner_mod.collect_resource_usage()["cpu_percent"]
    assert value == 37.5

    # 立刻再采一次（模拟 CMD_STATUS 紧跟在心跳之后）
    again = runner_mod.collect_resource_usage()["cpu_percent"]
    assert again == value, "间隔过短时采样被切碎，读数掉回 0"

    probe = fake_psutil.created[0]
    calls_before = probe.cpu_calls
    runner_mod.collect_resource_usage()
    assert probe.cpu_calls == calls_before, "最小间隔内的采集不应再次调用 psutil"


def test_sampling_stays_non_blocking(fake_psutil: _FakePsutil) -> None:
    """AC4：采集不能阻塞事件循环（interval 必须是 None）。"""
    start = time.perf_counter()
    runner_mod.collect_resource_usage()
    elapsed = time.perf_counter() - start
    assert elapsed < 0.1, f"collect_resource_usage 阻塞了 {elapsed:.3f}s"
    # 替身内部对 interval 做了断言，这里再确认相确实被调用过
    assert fake_psutil.created[0].cpu_calls >= 1


def test_no_such_process_is_tolerated(monkeypatch: pytest.MonkeyPatch) -> None:
    """采集失败只返回 error，不能把心跳循环带崩。"""
    import psutil

    class _BoomPsutil:
        def Process(self, pid=None):  # noqa: N802 - 对齐 psutil API
            raise RuntimeError("boom")

    fake = _BoomPsutil()
    monkeypatch.setattr(psutil, "Process", fake.Process)
    monkeypatch.setattr(runner_mod, "_cpu_probe", None, raising=False)
    monkeypatch.setattr(runner_mod, "_cpu_probe_pid", None, raising=False)

    usage = runner_mod.collect_resource_usage()
    assert usage == {"error": "boom"}
