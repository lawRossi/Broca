"""feishu-bridge 扩展入口：状态端点 + 生命周期装配。

职责划分：

- ``config.py``        —— 默认值 / 校验 / 掩码 / Socket.IO 地址解析
- ``feishu_ws.py``     —— 飞书 WebSocket 长连接（过滤 / 去重 / 入队）
- ``broca_socket.py``  —— 队列 → Socket.IO 带 ACK 投递
- ``extension.py``     —— 装配、单实例、生命周期、状态端点（本文件）

**单向**：只把飞书消息转发给 Broca，不订阅、不回写飞书。

两条硬约束：

1. 模块顶层**不得** import ``lark_oapi`` —— 它是可选依赖，缺失时本模块仍需 import 成功，
   否则 ``router`` 不装配、``/api/feishu-bridge/status`` 会变成 404（而它正是"报告缺依赖"
   的入口）。
2. ``startup()`` 永不阻塞、永不抛 —— 任何失败都只写 :data:`_state` 并记一条 warning，
   后端的其它接口不受影响。
"""

from __future__ import annotations

import asyncio
import os
import queue
import threading
import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Request
from loguru import logger

from app.extensions.host import load_sibling_module

# 兄弟模块（每进程执行一次；结果缓存成模块级变量，不进热路径）
config = load_sibling_module(__file__, "config")
feishu_ws = load_sibling_module(__file__, "feishu_ws")
broca_socket = load_sibling_module(__file__, "broca_socket")

router = APIRouter()

#: 锁文件名（放在用户配置目录下，不写 `/tmp`）
LOCK_FILENAME = "feishu-bridge.lock"

#: 配置文件变更的轮询间隔（秒）。只看 ``(mtime, size)``，不解析。
#: 5s 是「手工改配置的感知延迟」与「每轮 stat 开销」的折中；要立刻生效走 POST /reload
WATCH_INTERVAL = 5.0

#: 配置本身合法、但组件没起来（缺依赖 / 锁被占）时的重试间隔（秒）。
#: 让「装完 lark-oapi」「另一个后端退出」这类外部条件变化能自愈，无需重启后端
START_RETRY_INTERVAL = 30.0

#: 运行期状态。`running` / `connected` 刻意分开（见 status 端点注释）。
_state: dict[str, Any] = {
    "running": False,
    "reason": None,
    "connected": False,
    #: 文件级错误（JSON 损坏等）。与 running 无关：损坏时旧桥可能仍在旧配置上跑
    "config_error": None,
    #: 当前运行的组件对应的配置指纹（None = 没在跑）。用于判定「要不要热重启」
    "applied_fingerprint": None,
    #: `reason` 是基于哪份配置得出的 —— 配置改了以后旧 reason 不能再当结论（见 status）
    "reason_fp": None,
    #: 最近一次配置校验的问题列表（空 = 合法）。热加载重试用它判断"值不值得再试"
    "problems": [],
    # 以下由 startup 装配后填入 / 由 worker 与 bridge 维护
    "client": None,
    "queue": None,
    "in_flight": False,
    "dropped": 0,
    "last_error": None,
    "ws_worker": None,
    "bridge": None,
}

#: 进程内幂等（重复 startup 不新建组件、不重复武装重连）
_startup_lock = threading.Lock()
_started = False

#: 跨进程 flock 的文件句柄（必须活到进程结束，否则锁会被提前释放）
_lock_file: Any | None = None

#: 热加载用的 asyncio 互斥锁 —— 延迟到事件循环里创建（跨 loop 复用一个 Lock 会炸）
_apply_lock: asyncio.Lock | None = None
_apply_lock_loop: asyncio.AbstractEventLoop | None = None

#: 配置热加载的轮询任务
_watch_task: asyncio.Task | None = None

#: 最近一次真正尝试装配的时刻（monotonic），用于给失败重试退避
_last_start_attempt = 0.0


def _apply_guard() -> asyncio.Lock:
    """当前事件循环上的互斥锁（热加载与 startup / reload 不能交叉执行）。"""
    global _apply_lock, _apply_lock_loop
    loop = asyncio.get_running_loop()
    if _apply_lock is None or _apply_lock_loop is not loop:
        _apply_lock = asyncio.Lock()
        _apply_lock_loop = loop
    return _apply_lock


# --- 状态端点 -------------------------------------------------------------


def _connected() -> bool:
    """Socket.IO 客户端**当前是否真的连着**。

    优先取 ``client.connection_info.connected``（唯一真相）；客户端还没装配时退回
    ``_state["connected"]``（``startup()`` 起步置 False，connect/disconnect 事件里更新）。
    """
    client = _state.get("client")
    info = getattr(client, "connection_info", None)
    if info is not None:
        return bool(getattr(info, "connected", False))
    return bool(_state.get("connected"))


def _pending() -> int:
    """未投递条数 = 队列里排队的 + 正在投递的那一条。"""
    pending = 0
    pending_queue = _state.get("queue")
    if isinstance(pending_queue, queue.Queue):
        pending += pending_queue.qsize()
    if _state.get("in_flight"):
        pending += 1
    return pending


def _agent_online(request: Request, agent_id: str) -> bool | None:
    """``agent_id`` 对应的 Socket.IO 客户端是否在线（纯诊断，缺席返回 ``None``）。"""
    runtime = getattr(request.app.state, "socketio_runtime", None)
    server = getattr(runtime, "_server", None)
    if server is None:
        return None
    try:
        clients = server.get_clients()
    except Exception:  # noqa: BLE001 - 诊断失败不影响端点
        return None
    if not agent_id:
        return False
    return any(client.get("client_id") == agent_id for client in clients)


@router.get("/status")
async def status(request: Request) -> dict[str, Any]:
    """回报桥接的实际状态（每次请求都重读配置文件，改凭据无需重启后端）。

    ``running`` 与 ``connected`` 是两件事：

    - ``running``：配置合法且组件已启动（进程活着）
    - ``connected``：Socket.IO 客户端**此刻真的连着**

    冷启动竞态下 ``running:true, connected:false`` 是正常形态 —— 只有 ``connected``
    能证明「消息真的送得到」。

    三个字段专治「配好了却没跑」的误判：

    - ``config_error``：文件级错误（JSON 损坏 / 读不出来）。**它才是根因**，缺字段只是它的
      后果 —— 文件坏了以后一切都会退回默认值。
    - ``config_stale``：正在跑的还是**旧**配置（热加载会在 ≤5s 内自己重启，或 POST /reload）
    - ``hot_reload``：热加载守护是否活着（false 说明只有重启后端才能生效）
    """
    cfg, error = config.load_config_detailed()
    problems = config.validate(cfg) if error is None else []
    configured = error is None and not config.missing_fields(cfg)
    running = bool(_state.get("running"))
    current_fingerprint = config.fingerprint(cfg) if error is None else None

    # 「跑的还是旧配置」——只在真在跑、且磁盘配置可用时才谈得上"旧"
    config_stale = bool(
        running
        and error is None
        and _state.get("applied_fingerprint") not in (None, current_fingerprint)
    )

    if error is not None:
        reason: str | None = f"配置文件损坏：{error}"
    elif problems:
        reason = "；".join(problems)
    elif running:
        reason = None
    else:
        reason = _state.get("reason")
        # 旧 reason 是**旧配置**的结论，不能当成当前诊断（典型场景：改好配置后还没热加载）
        if reason and _state.get("reason_fp") not in (None, current_fingerprint):
            reason = (
                "配置已更新，尚未应用"
                f"（热加载 ≤{WATCH_INTERVAL:g}s 自动生效，或 POST /reload 立即生效）"
            )

    return {
        "configured": configured,
        "running": running,
        "connected": _connected(),
        "reason": reason,
        "config_error": error,
        "config_stale": config_stale,
        "hot_reload": _watch_task is not None and not _watch_task.done(),
        "app_id": config.mask(cfg.get("app_id")),
        "socketio_url": config.resolve_socketio_url(cfg),
        "agent_id": cfg.get("agent_id") or "",
        "agent_online": _agent_online(request, str(cfg.get("agent_id") or "")),
        "pending": _pending(),
        "dropped": int(_state.get("dropped") or 0),
        "last_error": _state.get("last_error"),
        "config_path": config.config_path(),
    }


@router.post("/reload")
async def reload_config(request: Request) -> dict[str, Any]:
    """**立即**应用磁盘上的配置（热启动 / 热重启 / 按不合法配置停机）。

    热加载守护本来就会在 ≤5s 内做同样的事；这个入口是给「我要马上确认结果」用的
    （验收、排障、脚本化改配置）。返回体就是 status 加上 ``action``：

    ``started`` / ``restarted`` / ``stopped`` / ``unchanged`` / ``config_error`` /
    ``invalid`` / ``start_failed``。
    """
    action = await apply_config("api")
    data = await status(request)
    data["action"] = action
    return data


# --- 单实例保护 -----------------------------------------------------------


def lock_path() -> Path:
    """锁文件路径（``~/.broca/feishu-bridge.lock``；测试可 monkeypatch 本函数）。"""
    return Path.home() / ".broca" / LOCK_FILENAME


def acquire_instance_lock() -> bool:
    """取跨进程单实例锁；已持有则立即返回 True。

    为什么需要：扩展的去重集合是**进程内** set，dev ``--reload`` / 多 worker 部署会各起
    一条飞书 WS → 同一条飞书消息被投递多次。没有 flock 就是双投递。

    不支持 ``fcntl`` 的平台（Windows）退化为「仅进程内幂等」并记一条 warning，不抛。
    """
    global _lock_file
    if _lock_file is not None:
        return True

    try:
        import fcntl
    except ImportError:
        logger.warning(
            "feishu-bridge: 当前平台不支持 fcntl.flock，仅做进程内单实例保护"
            "（dev --reload / 多进程部署下可能重复投递）"
        )
        return True

    path = lock_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        handle = open(path, "w", encoding="utf-8")  # noqa: SIM115 - 句柄必须活到进程结束
    except OSError as exc:
        logger.warning("feishu-bridge: 无法创建锁文件 {}（{}），跳过跨进程保护", path, exc)
        return True

    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        handle.close()
        return False

    try:
        handle.write(str(os.getpid()))
        handle.flush()
    except OSError:  # pragma: no cover - 写 PID 只是方便排查
        pass
    _lock_file = handle
    return True


def release_instance_lock() -> None:
    """释放跨进程单实例锁（幂等）。"""
    global _lock_file
    handle, _lock_file = _lock_file, None
    if handle is None:
        return
    try:
        import fcntl

        fcntl.flock(handle, fcntl.LOCK_UN)
    except Exception:  # noqa: BLE001 - 释放失败无补救手段
        logger.debug("feishu-bridge: 释放锁失败")
    try:
        handle.close()
    except OSError:  # pragma: no cover
        pass


# --- 生命周期 -------------------------------------------------------------
#
# 热加载是本文件后半段的主题：改配置**不需要重启后端**。
# 三条判定（`apply_config`）：
#
#   1. 文件解析不了（`config_error`）→ **不拿半成品重启**，保住在跑的旧桥。
#      一次手误（多一个引号）不该把正在用的服务停掉 —— 这正是现场踩过的坑。
#   2. 配置合法但组件没跑 → 启动（这就是"改好配置文件就自动跑起来"）。
#   3. 配置变了且正在跑 → 热重启（在途/排队消息带到新队列，不静默丢）。


def _log_task_failure(task: asyncio.Task) -> None:
    """``create_task`` 的结果没人 await —— 至少要看见它的异常。"""
    if task.cancelled():
        return
    exc = task.exception()
    if exc is not None:
        logger.error("feishu-bridge: Socket.IO 桥接任务异常退出: {}", exc)


def _requeue(target_queue: queue.Queue, items: list[dict[str, Any]]) -> int:
    """把热重启接管来的消息放回新队列，返回成功放回的条数（满则计入 dropped）。"""
    kept = 0
    for item in items:
        try:
            target_queue.put_nowait(item)
            kept += 1
        except queue.Full:
            _state["dropped"] = int(_state.get("dropped") or 0) + 1
    return kept


async def _stop_all() -> list[dict[str, Any]]:
    """停掉组件、释放单实例锁，返回**尚未投递**的消息（热重启要接着投）。"""
    global _started

    bridge = _state.get("bridge")
    worker = _state.get("ws_worker")
    _state["bridge"] = None
    _state["ws_worker"] = None

    if bridge is not None:
        try:
            await bridge.stop()
        except Exception:  # noqa: BLE001
            logger.warning("feishu-bridge: 停止 Socket.IO 桥接失败", exc_info=True)

    pending_items: list[dict[str, Any]] = []
    if bridge is not None:
        drain = getattr(bridge, "drain_pending", None)
        if callable(drain):
            try:
                # stop() 之后调用：drain 任务已取消，_in_flight 不会再变
                pending_items = list(drain() or [])
            except Exception:  # noqa: BLE001
                logger.warning("feishu-bridge: 取出未投递消息失败", exc_info=True)

    if worker is not None:
        try:
            # 会 join 飞书 WS 线程（最长 timeout 秒），不能直接卡在事件循环里
            await asyncio.to_thread(worker.stop)
        except Exception:  # noqa: BLE001
            logger.warning("feishu-bridge: 停止飞书 WS 失败", exc_info=True)

    release_instance_lock()

    with _startup_lock:
        _started = False

    _state["running"] = False
    _state["connected"] = False
    _state["client"] = None
    _state["in_flight"] = False
    _state["applied_fingerprint"] = None
    return pending_items


async def _start_all(cfg: dict[str, Any], *, carry: list[dict[str, Any]] | None = None) -> bool:
    """按 ``cfg`` 装配组件；失败只写 ``reason`` 并返回 False（永不抛）。"""
    global _started, _last_start_attempt

    _last_start_attempt = time.monotonic()
    fingerprint = config.fingerprint(cfg)

    problems = config.validate(cfg)
    _state["problems"] = problems
    if problems:
        _state["reason"] = "；".join(problems)
        _state["reason_fp"] = fingerprint
        logger.warning(
            "feishu-bridge 未启动：{}（配置文件 {}）",
            _state["reason"],
            config.config_path(),
        )
        return False

    try:
        import lark_oapi  # noqa: F401, PLC0415 - 可选依赖，只在运行时检查
    except ImportError as exc:
        _state["reason"] = f"缺少可选依赖 lark-oapi（{exc}）"
        _state["reason_fp"] = fingerprint
        logger.warning(
            "feishu-bridge 未启动：缺少可选依赖 lark-oapi，"
            "请执行 `poetry install --extras feishu`（或 pip install lark-oapi）"
        )
        return False

    if not acquire_instance_lock():
        _state["reason"] = "another instance holds the lock"
        _state["reason_fp"] = fingerprint
        logger.warning(
            "feishu-bridge 未启动：another instance holds the lock（{}）",
            lock_path(),
        )
        return False

    target_queue: queue.Queue = queue.Queue(maxsize=config.resolve_queue_maxsize(cfg))
    worker = feishu_ws.FeishuWsWorker(
        app_id=str(cfg.get("app_id") or ""),
        app_secret=str(cfg.get("app_secret") or ""),
        target_queue=target_queue,
        text_prefix=str(cfg.get("text_prefix") or ""),
        dedup_max=int(cfg.get("dedup_max") or 512),
        state=_state,
    )
    bridge = broca_socket.BrocaSocketBridge(
        cfg=cfg,
        target_queue=target_queue,
        state=_state,
        resolve_url=config.resolve_socketio_url,
    )

    worker.start()
    task = asyncio.create_task(bridge.start(), name="feishu-bridge-socket")
    task.add_done_callback(_log_task_failure)

    # 热重启：把上一轮没投递完的消息接到新队列（顺序保持）
    carried = _requeue(target_queue, list(carry or []))

    with _startup_lock:
        _started = True

    _state["queue"] = target_queue  # status 的 pending 需要它（bridge 也会写一次）
    _state["ws_worker"] = worker
    _state["bridge"] = bridge
    _state["running"] = True
    _state["connected"] = False
    _state["reason"] = None
    _state["reason_fp"] = None
    _state["applied_fingerprint"] = fingerprint

    # 这条日志**只能出现一次**（端到端验收依赖它）
    logger.info(
        "Feishu bridge started: app_id={}, socketio={}, agent={}",
        config.mask(cfg.get("app_id")),
        config.resolve_socketio_url(cfg),
        cfg.get("agent_id"),
    )
    if carried:
        logger.info("feishu-bridge 热重启保留 {} 条未投递消息", carried)
    return True


async def apply_config(source: str = "manual") -> str:
    """把磁盘上的配置**立即**应用（热启动 / 热重启 / 按不合法配置停机）。

    Args:
        source: 触发来源，只用于日志（``startup`` / ``watch`` / ``retry`` / ``api``）。

    Returns:
        动作名：``started`` / ``restarted`` / ``stopped`` / ``unchanged`` /
        ``config_error`` / ``invalid`` / ``start_failed``。
    """
    async with _apply_guard():
        cfg, error = config.load_config_detailed()
        _state["config_error"] = error
        running = bool(_state.get("running"))

        if error is not None:
            # 解析不了 → 不拿半成品去重启：保住在跑的旧桥（一次手误不该停服务）
            if not running:
                _state["reason"] = f"配置文件损坏：{error}"
                _state["reason_fp"] = None
                logger.warning(
                    "feishu-bridge 未启动：配置文件损坏（{}）：{}"
                    " —— 修好文件后会自动热启动，无需重启后端",
                    config.config_path(),
                    error,
                )
            elif source != "watch":
                logger.warning("feishu-bridge 配置文件暂时解析不了（{}），继续按旧配置运行", error)
            return "config_error"

        problems = config.validate(cfg)
        _state["problems"] = problems
        fingerprint = config.fingerprint(cfg)

        if problems:
            was_running = running
            if running:
                await _stop_all()
            _state["reason"] = "；".join(problems)
            _state["reason_fp"] = fingerprint
            if not was_running:
                logger.warning(
                    "feishu-bridge 未启动：{}（配置文件 {}）",
                    _state["reason"],
                    config.config_path(),
                )
            else:
                logger.warning("feishu-bridge 配置不再合法，已停止：{}", _state["reason"])
                return "stopped"
            return "invalid"

        if running and _state.get("applied_fingerprint") == fingerprint:
            return "unchanged"

        restarting = running
        carry = await _stop_all() if restarting else []
        started = await _start_all(cfg, carry=carry)
        if not started:
            return "start_failed"
        if restarting:
            logger.info("feishu-bridge 配置已变更（{}），已按新配置热重启", source)
            return "restarted"
        logger.info("feishu-bridge 已按当前配置启动（{}）", source)
        return "started"


# --- 配置热加载守护 -------------------------------------------------------


def _should_retry() -> bool:
    """配置本身没问题、但组件没起来 → 低频重试（装完依赖 / 锁释放后自愈）。"""
    if _state.get("running") or _state.get("config_error") or _state.get("problems"):
        return False
    return (time.monotonic() - _last_start_attempt) >= START_RETRY_INTERVAL


def _ensure_watcher() -> None:
    """起配置热加载守护（幂等；没有事件循环时静默跳过，退化为只能靠 /reload）。"""
    global _watch_task
    if _watch_task is not None and not _watch_task.done():
        return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:  # pragma: no cover - 只有同步调用才会走到
        logger.debug("feishu-bridge: 没有运行中的事件循环，跳过配置热加载守护")
        return
    # 基线在**这里**取：如果等协程自己醒来再取，启动到首次 tick 之间落盘的改动会被漏掉
    _watch_task = loop.create_task(
        _watch_loop(config.file_signature()), name="feishu-bridge-watch"
    )


def _cancel_watcher() -> None:
    global _watch_task
    task, _watch_task = _watch_task, None
    if task is not None and not task.done():
        task.cancel()


async def _watch_loop(last_signature: Any = None) -> None:
    """每 ``WATCH_INTERVAL`` 检查一次配置文件签名，变了就热加载。

    Args:
        last_signature: 基线签名（由 :func:`_ensure_watcher` 在起任务前取）。
    """
    while True:
        await asyncio.sleep(WATCH_INTERVAL)
        try:
            signature = config.file_signature()
            if signature != last_signature:
                last_signature = signature
                action = await apply_config("watch")
                logger.info("feishu-bridge 检测到配置变更 → {}", action)
                continue
            if _should_retry():
                await apply_config("retry")
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - 守护线程不能因单轮异常死掉
            logger.exception("feishu-bridge: 配置热加载失败（已隔离）")


# --- 宿主生命周期 ---------------------------------------------------------


async def startup() -> None:
    """装配桥接 + 开启配置热加载。永不阻塞、永不抛。

    顺序：先按当前配置装配一次（可能生成本地默认配置文件），再起守护 ——
    这样守护的基线签名是"启动后"的文件状态，不会把首次落盘误判成一次用户改动。
    """
    try:
        await apply_config("startup")
    except Exception:  # noqa: BLE001 - 装配失败不影响宿主
        logger.exception("feishu-bridge: startup() 应用配置失败（已隔离）")
    _ensure_watcher()


async def shutdown() -> None:
    """停掉热加载守护与桥接（幂等；异常全部隔离，不影响宿主退出）。"""
    _cancel_watcher()

    pending_items = await _stop_all()
    if pending_items:
        logger.warning(
            "feishu-bridge 正在退出，{} 条未投递消息随队列丢弃（重启后不补投）",
            len(pending_items),
        )
    logger.info("Feishu bridge stopped")
