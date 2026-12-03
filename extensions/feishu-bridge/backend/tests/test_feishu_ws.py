"""飞书 WS 接入：过滤 / 去重 / 文本化 / 入队。

不依赖 ``lark_oapi``：``FeishuWsWorker`` 的客户端工厂可注入，于是「可选依赖没装」的
环境也能跑全这些用例（真正的 ``import lark_oapi`` 只出现在 ``_build_lark_client`` 里，
由最后一条用例单独覆盖）。
"""

from __future__ import annotations

import asyncio
import importlib.util
import json
import queue
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

BACKEND_DIR = Path(__file__).resolve().parents[1]
MODULE_PATH = BACKEND_DIR / "feishu_ws.py"

#: 等 worker 线程推进的上限（秒）。
#:
#: 别收紧到 1s：worker 在**自己的线程里**才 import ``lark_oapi``（顶层不许 import，见
#: 模块 docstring），冷启动实测 0.9~1.5s，这段时间全计在等待里。旧值 1s 与本机耗时
#: （约 0.95s）贴边，机器一忙就偶发 ``assert started.wait(1)`` 失败。这里只作兜底：
#: 真正要断言的事件一旦发生，wait() 立刻返回。
THREAD_WAIT = 10.0


def _load_feishu_ws(module_name: str = "broca_ext_test_feishu_ws"):
    """按文件路径加载被测模块（扩展目录名含连字符，不能当包名 import）。"""
    sys.modules.pop(module_name, None)
    spec = importlib.util.spec_from_file_location(module_name, MODULE_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


# --------------------------------------------------------------------------
# 假飞书事件对象（形状对齐 P2ImMessageReceiveV1）
# --------------------------------------------------------------------------


def _event(
    *,
    sender_type: str = "user",
    chat_id: str = "oc_x",
    message_type: str = "text",
    content: dict | str | None = None,
    message_id: str = "om_x",
):
    if content is None:
        content = {"text": "你好"}
    raw = content if isinstance(content, str) else json.dumps(content, ensure_ascii=False)
    return SimpleNamespace(
        event=SimpleNamespace(
            sender=SimpleNamespace(sender_type=sender_type),
            message=SimpleNamespace(
                chat_id=chat_id,
                message_type=message_type,
                content=raw,
                message_id=message_id,
            ),
        )
    )


def _worker(**overrides):
    worker_cls = _load_feishu_ws().FeishuWsWorker
    options = {
        "app_id": "cli_test",
        "app_secret": "secret",
        "target_queue": queue.Queue(),
        "text_prefix": "[飞书消息] ",
        "dedup_max": 512,
    }
    options.update(overrides)
    return worker_cls(**options)


# --- AC1: 重复 message_id 只入队一次 ----------------------------------------


def test_duplicate_message_skipped():
    worker = _worker()
    worker.handle_event(_event(message_id="om_dup"))
    worker.handle_event(_event(message_id="om_dup"))

    assert worker.queue.qsize() == 1


# --- AC2: 机器人自发消息被丢弃 ---------------------------------------------


def test_bot_sender_ignored():
    worker = _worker()
    worker.handle_event(_event(sender_type="app", message_id="om_bot"))

    assert worker.queue.qsize() == 0


# --- AC3: 文本消息结构 ------------------------------------------------------


def test_text_message_payload():
    worker = _worker(text_prefix="[飞书消息] ")
    worker.handle_event(_event(message_id="om_text", content={"text": "你好"}))

    assert worker.queue.get_nowait() == {"chat_id": "oc_x", "text": "[飞书消息] 你好"}


def test_text_prefix_comes_from_configuration():
    worker = _worker(text_prefix="")
    worker.handle_event(_event(message_id="om_noprefix"))

    assert worker.queue.get_nowait()["text"] == "你好"


# --- AC4: 图片与其他类型降级 ------------------------------------------------


def test_image_message_payload():
    worker = _worker()
    worker.handle_event(
        _event(message_type="image", message_id="om_x", content={"image_key": "img_x"})
    )

    text = worker.queue.get_nowait()["text"]
    # 前缀恒在（与文本消息同一条规则），降级形态本身要可读、可追溯
    assert text == "[飞书消息] [image] (image_key: img_x, message_id: om_x)"
    assert "[image] (image_key: img_x, message_id: om_x)" in text


def test_other_message_payload():
    worker = _worker()
    worker.handle_event(
        _event(message_type="file", message_id="om_file", content={"file_key": "k"})
    )

    text = worker.queue.get_nowait()["text"]
    assert text == "[飞书消息] [file message] (message_id: om_file)"
    assert "[file message] (message_id: om_file)" in text


def test_malformed_content_does_not_raise():
    """``content`` 不是合法 JSON 时按空内容处理，不能把线程搞死。"""
    worker = _worker()
    worker.handle_event(_event(content="not-json", message_id="om_bad"))

    assert worker.queue.get_nowait()["text"] == "[飞书消息] "


# --- 去重上限 ---------------------------------------------------------------


def test_dedup_resets_when_limit_reached():
    worker = _worker(dedup_max=2)

    worker.handle_event(_event(message_id="a"))
    worker.handle_event(_event(message_id="b"))
    assert worker.queue.qsize() == 2

    # 达到上限 → 清空后保留当前（c 进入空集合）
    worker.handle_event(_event(message_id="c"))
    assert worker.queue.qsize() == 3

    # 旧的 id 已不在集合里 → 会被再次接受（旧脚本同款语义，非"永久去重"）
    worker.handle_event(_event(message_id="a"))
    assert worker.queue.qsize() == 4


# --- 队列溢出：丢最旧 + 计数 ------------------------------------------------


def test_queue_overflow_drops_oldest_and_counts():
    target: queue.Queue = queue.Queue(maxsize=1)
    state: dict = {}
    worker = _worker(target_queue=target, state=state)

    worker.handle_event(_event(message_id="m1", content={"text": "第一条"}))
    worker.handle_event(_event(message_id="m2", content={"text": "第二条"}))

    assert worker.dropped == 1
    assert state["dropped"] == 1
    # 丢的是最旧的一条
    assert worker.queue.get_nowait()["text"] == "[飞书消息] 第二条"


# --- AC5: start()/stop() 幂等 ----------------------------------------------


def test_start_and_stop_are_idempotent(monkeypatch: pytest.MonkeyPatch):
    """start()/stop() 各自幂等，且始终只有一个 ``feishu-ws`` 线程。

    这里把 ``_install_dedicated_loop()`` 换成不做 import 的桩：该步只是为 lark 建线程
    专属 loop（由 ``test_worker_never_borrows_host_loop`` 单独覆盖），但冷启动要 import
    ``lark_oapi`` 约 1s，会给本用例引入**与断言无关的机器速度依赖**。
    """
    module = _load_feishu_ws()
    started = threading.Event()
    release = threading.Event()
    loops: list[asyncio.AbstractEventLoop] = []

    def _fake_install():
        loop = asyncio.new_event_loop()
        loops.append(loop)
        return loop

    class _BlockingClient:
        def start(self) -> None:  # 模拟 lark 的阻塞 start()
            started.set()
            release.wait(THREAD_WAIT)

    monkeypatch.setattr(module, "_install_dedicated_loop", _fake_install)
    worker = module.FeishuWsWorker(
        app_id="cli_test", app_secret="secret", target_queue=queue.Queue(), client_factory=_BlockingClient
    )

    try:
        worker.start()
        assert started.wait(THREAD_WAIT), "worker 线程没有进入 client.start()"
        first_thread = worker._thread
        assert first_thread is not None

        worker.start()  # 二次调用直接返回
        assert worker._thread is first_thread
        assert len([t for t in threading.enumerate() if t.name == "feishu-ws"]) == 1
    finally:
        # 断言失败也必须放行线程，否则会把一个卡住的 feishu-ws 线程漏给后面的用例
        release.set()
        worker.stop()

    worker.stop()  # 连调两次不抛
    assert not first_thread.is_alive()
    assert loops and loops[0].is_closed(), "worker 线程没关掉自己的 loop"


def test_stop_before_worker_gets_its_loop_never_connects(monkeypatch: pytest.MonkeyPatch):
    """start() 后立刻 stop()：worker 还在 import 依赖时，绝不能再把长连接建起来。

    竞态复现：``_install_dedicated_loop()`` 里 import ``lark_oapi`` 要 ~1s，此间宿主调
    ``stop()`` —— 该窗口只靠 ``_stop_requested`` 兜住。漏了它，热重启（改凭据不重启
    后端）会留下一条用**旧凭据**的长连接，飞书侧看到两条同名连接。
    """
    module = _load_feishu_ws()
    in_install = threading.Event()
    release_install = threading.Event()
    built: list[str] = []

    def _slow_install():
        in_install.set()
        release_install.wait(THREAD_WAIT)
        return None

    def _factory() -> object:
        built.append("client")
        return SimpleNamespace(start=lambda: None)

    monkeypatch.setattr(module, "_install_dedicated_loop", _slow_install)
    worker = module.FeishuWsWorker(
        app_id="cli_test", app_secret="secret", target_queue=queue.Queue(), client_factory=_factory
    )
    stopper = threading.Thread(target=worker.stop, name="stopper", daemon=True)

    try:
        worker.start()
        assert in_install.wait(THREAD_WAIT), "worker 线程没有进入 _install_dedicated_loop()"

        # stop() 会 join 这个卡住的线程，所以放到旁路线程里调
        stopper.start()
        deadline = time.monotonic() + THREAD_WAIT
        while not worker._stop_requested and time.monotonic() < deadline:
            time.sleep(0.005)
        assert worker._stop_requested, "stop() 没能在 worker 拿到 loop 之前置位"

        release_install.set()
        stopper.join(THREAD_WAIT)
        assert not stopper.is_alive(), "stop() 被卡住的 worker 线程拖住了"
        assert built == [], "stop() 之后仍然去建了飞书连接（热重启会留旧凭据的长连接）"
        assert worker._thread is None
    finally:
        release_install.set()
        worker.stop()


# --- AC6: 顶层不依赖 lark_oapi ---------------------------------------------


def test_module_imports_without_lark(monkeypatch: pytest.MonkeyPatch):
    """把 ``lark_oapi`` 置为不可导入后，模块仍必须可 import（顶层不得依赖它）。"""
    monkeypatch.setitem(sys.modules, "lark_oapi", None)
    monkeypatch.setitem(sys.modules, "lark_oapi.ws", None)
    monkeypatch.setitem(sys.modules, "lark_oapi.ws.client", None)

    spec = importlib.util.spec_from_file_location("feishu_ws_no_lark", MODULE_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)  # 不在顶层 import lark_oapi → 不报错

    assert hasattr(module, "FeishuWsWorker")


def test_build_lark_client_imports_dependency_lazily(monkeypatch: pytest.MonkeyPatch):
    """真正建客户端时才 import（此处断言缺失时是干净的错误，不是 import 期崩溃）。"""
    pytest.importorskip("lark_oapi")

    worker = _worker()
    lark = __import__("lark_oapi")
    monkeypatch.setattr(lark.ws, "Client", lambda *a, **k: SimpleNamespace(kind="client"))

    client = worker._build_lark_client()
    assert client.kind == "client"


# --- AC7: 绝不借用宿主事件循环（否则长连接起不来 / stop 会停掉后端） ---------


@pytest.mark.asyncio
async def test_worker_never_borrows_host_loop(monkeypatch: pytest.MonkeyPatch):
    """事故复现：后端在事件循环里 ``import lark_oapi`` → lark 的模块级 loop 就是 uvicorn 的。

    此时若沿用 lark 的全局 loop，WS 线程会 ``this event loop is already running``
    （长连接根本起不来）；``stop()`` 更会把**宿主**循环停掉。worker 必须换自己的 loop。
    """
    lark_ws_client = pytest.importorskip("lark_oapi.ws.client")
    host_loop = asyncio.get_running_loop()
    monkeypatch.setattr(lark_ws_client, "loop", host_loop)

    module = _load_feishu_ws()
    seen: dict[str, object] = {}
    reached = threading.Event()

    class _Client:
        def start(self) -> None:
            seen["loop"] = lark_ws_client.loop
            seen["running"] = lark_ws_client.loop.is_running()
            reached.set()

    worker = module.FeishuWsWorker(
        app_id="cli_test", app_secret="secret", target_queue=queue.Queue(), client_factory=_Client
    )
    try:
        worker.start()
        assert reached.wait(THREAD_WAIT), "worker 线程没跑起来"

        assert seen["loop"] is not host_loop, "worker 借用了宿主的事件循环"
        assert seen["running"] is False, "worker 的 loop 不应该已经在跑"
    finally:
        worker.stop()

    # 关键：宿主循环必须活着（旧实现会 loop.stop() 掉它）
    assert host_loop.is_running() is True


def test_dedicated_loop_is_skipped_without_lark(monkeypatch: pytest.MonkeyPatch):
    """没装可选依赖时返回 ``None``，不能让 worker 线程直接崩。"""
    monkeypatch.setitem(sys.modules, "lark_oapi", None)
    monkeypatch.setitem(sys.modules, "lark_oapi.ws", None)
    monkeypatch.setitem(sys.modules, "lark_oapi.ws.client", None)

    module = _load_feishu_ws()
    assert module._install_dedicated_loop() is None
