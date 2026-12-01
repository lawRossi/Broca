"""飞书 WebSocket 长连接：收消息 → 过滤 → 去重 → 线程安全队列。

**单向**：只把飞书消息投进队列（由 ``broca_socket.py`` 转发给 Broca agent），不订阅、
不回写飞书。

⚠️ 模块顶层**不得** ``import lark_oapi``：它是可选依赖，缺失时本模块必须仍可 import，
否则 ``extension.py`` 的 ``router`` 不会装配、``/api/feishu-bridge/status`` 变 404 ——
而它本该是"报告缺依赖"的入口。:meth:`FeishuWsWorker.start` 内部才 import。

``lark_oapi.ws.Client`` 是**阻塞**的 ``start()``，且没有公开的 ``stop()``：它的
event loop 是模块级单例，所以

- 只能有一个 worker 真的 ``start()``（``start()`` 幂等：二次调用直接返回）；
- ``stop()`` 只能通过 ``lark_oapi.ws.client.loop.call_soon_threadsafe(loop.stop)`` 收尾。
"""

from __future__ import annotations

import asyncio
import json
import queue
import threading
from typing import Any, Callable

from loguru import logger

#: ``_shutdown_lark_loop`` 里"取消残留任务"的最长等待（秒）——超时就直接停 loop，
#: 不能让一个赖着不退的任务把 ``stop()`` 拖死
_SHUTDOWN_GRACE = 2.0


def _shutdown_lark_loop(loop: Any) -> None:
    """在 lark 的 loop 线程里：取消残留任务 → 停 loop。

    为什么不能只 ``loop.stop()``：``lark_oapi.ws.client`` 用的是**模块级单例 loop**，
    上一轮的 ``_ping_loop`` / ``_receive_message_loop`` 会留在待跑队列里。热重启
    （改凭据 / 改 agent_id 不重启后端）让同一个 loop 再跑一遍时，这些僵尸任务会醒过来
    继续用**旧凭据**握手 —— 表现就是飞书侧看到两条同名长连接。
    """
    try:
        current = asyncio.current_task()
        stale = [task for task in asyncio.all_tasks(loop) if task is not current]
    except RuntimeError:  # pragma: no cover - loop 已不在运行时无法枚举
        stale = []

    for task in stale:
        task.cancel()

    # 兜底：万一某个任务吞掉 CancelledError，也不能让 loop 永远转下去
    loop.call_later(_SHUTDOWN_GRACE, loop.stop)

    async def _drain_and_stop() -> None:
        if stale:
            await asyncio.gather(*stale, return_exceptions=True)
        loop.stop()

    loop.create_task(_drain_and_stop())


def _install_dedicated_loop() -> Any | None:
    """把 lark 的**模块级** loop 换成当前线程专属的新 loop，并返回它。

    为什么非换不可：``lark_oapi.ws.client`` 在 import 时执行
    ``loop = asyncio.get_event_loop()``，而 ``Client.start()`` 拿这个全局 loop 调
    ``run_until_complete``。如果 lark 是在**事件循环正在跑**的时候被 import 的
    （后端 ``startup()`` 恰好就在 uvicorn 的循环里 ``import lark_oapi``），拿到的是
    **宿主的事件循环**：

    - WS 线程的 ``run_until_complete`` 立刻抛 ``this event loop is already running``
      → 长连接根本起不来；
    - 更危险的是 ``stop()`` 会去 ``loop.stop()`` **宿主的**循环。

    所以每个 worker 在自己的线程里建一个只管飞书长连接的 loop。热重启因此也是干净的：
    旧 worker 的 loop 随线程关闭，新 worker 拿到全新的 loop。

    Returns:
        新 loop；``lark_oapi`` 不可用时返回 ``None``（注入的 ``client_factory`` 不需要它）。
    """
    try:  # 可选依赖：没装时不能让 worker 线程直接崩
        from lark_oapi.ws import client as lark_ws_client
    except Exception:  # noqa: BLE001
        return None

    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)  # 同线程里 lark 内部的 get_event_loop() 也拿到它
    lark_ws_client.loop = loop  # type: ignore[attr-defined] - 覆盖模块级单例
    return loop


class FeishuWsWorker:
    """飞书长连接 worker（daemon 线程 + 模块级单例 loop）。

    Args:
        app_id: 飞书 App ID。
        app_secret: 飞书 App Secret。
        target_queue: 线程安全队列（飞书线程 → asyncio 主循环）。
        text_prefix: 入队文本前缀。
        dedup_max: 去重集合上限（超限清空后保留当前 message_id）。
        state: 可选的状态字典（扩展的 ``_state``），用于上报 ``dropped``。
        client_factory: 可选，注入"造 lark 客户端"的函数（测试用来避开可选依赖）。

    """

    def __init__(
        self,
        *,
        app_id: str,
        app_secret: str,
        target_queue: queue.Queue,
        text_prefix: str = "[飞书消息] ",
        dedup_max: int = 512,
        state: dict[str, Any] | None = None,
        client_factory: Callable[[], Any] | None = None,
    ) -> None:
        self.app_id = app_id
        self.app_secret = app_secret
        self.queue = target_queue
        self.text_prefix = text_prefix
        self.dedup_max = max(1, int(dedup_max))
        self.state = state
        self._client_factory = client_factory

        #: 因队列溢出被丢弃的累计条数（"不静默丢失"的护栏）
        self.dropped = 0
        #: 已见过的 message_id（进程内 —— 跨进程去重靠 startup() 的 flock）
        self._seen: set[str] = set()
        self._seen_lock = threading.Lock()
        self._start_lock = threading.Lock()
        self._thread: threading.Thread | None = None
        #: 本 worker 专属的 lark loop（由工作线程创建；None = 还没拿到 / 没装依赖）
        self._loop: Any | None = None
        #: 线程还没拿到 loop 就被要求停止（start/stop 挨得太近的竞态）
        self._stop_requested = False

    # --- 生命周期 --------------------------------------------------------

    def start(self) -> None:
        """启动 daemon 线程跑飞书长连接。

        幂等：线程已在跑时直接返回（``lark_oapi`` 的 loop 是模块级单例，起两次会互相踩）。
        """
        with self._start_lock:
            thread = self._thread
            if thread is not None and thread.is_alive():
                logger.debug("Feishu WS 已在运行，忽略重复 start()")
                return
            self._stop_requested = False
            thread = threading.Thread(target=self._run, name="feishu-ws", daemon=True)
            self._thread = thread
        thread.start()

    def stop(self, timeout: float = 5.0) -> None:
        """停止长连接（幂等；未启动时安全返回）。"""
        thread = self._thread
        if thread is None:
            return

        self._stop_requested = True
        self._stop_lark_loop()

        if thread.is_alive():
            thread.join(timeout)
            if thread.is_alive():  # pragma: no cover - 依赖 lark 内部行为
                logger.warning("Feishu WS 线程未在 {}s 内退出（daemon 线程，不阻塞退出）", timeout)
        self._thread = None

    def _stop_lark_loop(self) -> None:
        """停掉**本 worker 自己的** loop（该 Client 没有公开 stop）。

        只认 ``self._loop``：绝不碰 ``lark_oapi.ws.client.loop`` 这个模块级单例 ——
        它可能就是宿主（uvicorn）的事件循环，停它等于把整个后端停掉。
        """
        loop = self._loop
        if loop is None or not getattr(loop, "is_running", lambda: False)():
            return
        try:
            loop.call_soon_threadsafe(_shutdown_lark_loop, loop)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Feishu WS stop(): 停止飞书长连接 loop 失败（{}）", exc)

    def _run(self) -> None:
        """线程入口：装专属 loop → 造客户端 → 阻塞在 ``client.start()``。"""
        try:
            self._loop = _install_dedicated_loop()
            if self._stop_requested:  # start/stop 挨得太近：别再把连接建起来
                return
            factory = self._client_factory or self._build_lark_client
            client = factory()
            client.start()
        except Exception as exc:  # noqa: BLE001 - 线程异常不能外溢到宿主
            logger.error("Feishu WS 线程退出: {}", exc)
        finally:
            self._close_loop()

    def _close_loop(self) -> None:
        """取消本 loop 上的残留任务并关闭它（热重启不留僵尸连接）。"""
        loop, self._loop = self._loop, None
        if loop is None:
            return
        try:
            pending = [task for task in asyncio.all_tasks(loop) if not task.done()]
            for task in pending:
                task.cancel()
            if pending:
                loop.run_until_complete(asyncio.gather(*pending, return_exceptions=True))
        except Exception:  # noqa: BLE001 - 收尾失败不影响宿主
            logger.debug("Feishu WS: 清理残留任务失败", exc_info=True)
        try:
            if not loop.is_running():
                loop.close()
        except Exception:  # noqa: BLE001
            pass
        try:
            asyncio.set_event_loop(None)
        except Exception:  # noqa: BLE001
            pass

    def _build_lark_client(self) -> Any:
        """真正构造 ``lark.ws.Client``（**唯一**允许 import lark_oapi 的地方）。"""
        import lark_oapi as lark  # noqa: PLC0415 - 可选依赖，必须延迟到运行时

        handler = (
            lark.EventDispatcherHandler.builder("", "")
            .register_p2_im_message_receive_v1(self.handle_event)
            .build()
        )
        return lark.ws.Client(
            self.app_id,
            self.app_secret,
            log_level=lark.LogLevel.INFO,
            event_handler=handler,
        )

    # --- 事件处理 --------------------------------------------------------

    def handle_event(self, data: Any) -> None:
        """飞书 ``im.message.receive_v1`` 回调（在 lark 的 WS 线程里执行）。

        过滤 → 去重 → 文本化 → 入队。任何异常都吞掉并记 error：飞书回调里抛异常没有任何
        好处，只会让这条线程静默失活。
        """
        try:
            event = getattr(data, "event", None)
            sender = getattr(event, "sender", None)
            message = getattr(event, "message", None)
            if sender is None or message is None:
                logger.warning("Feishu 事件缺少 sender/message，忽略")
                return

            # 机器人自己发的消息（含本应用回写）必须丢弃，否则会形成回环
            if getattr(sender, "sender_type", None) != "user":
                logger.debug("Feishu 非用户消息（{}）已忽略", getattr(sender, "sender_type", "?"))
                return

            chat_id = getattr(message, "chat_id", "") or ""
            msg_type = getattr(message, "message_type", "") or ""
            message_id = getattr(message, "message_id", "") or ""
            content = _parse_content(getattr(message, "content", "") or "")

            if not self._mark_seen(message_id):
                logger.info("Duplicate message skipped: msg_id={}", message_id)
                return

            text = _render_text(msg_type, content, message_id)
            logger.info(
                "Feishu message [{}] msg_id={} chat={}: {}",
                msg_type,
                message_id,
                chat_id[:15],
                text[:100],
            )
            self._enqueue({"chat_id": chat_id, "text": f"{self.text_prefix}{text}"})
        except Exception:  # noqa: BLE001
            logger.exception("Error handling Feishu message")

    def _mark_seen(self, message_id: str) -> bool:
        """登记 message_id；首次见到返回 True，重复返回 False。"""
        with self._seen_lock:
            if message_id in self._seen:
                return False
            if len(self._seen) >= self.dedup_max:
                # set 没有顺序，无法真正淘汰最旧 → 整体清空后保留当前
                self._seen.clear()
            self._seen.add(message_id)
            return True

    def _enqueue(self, item: dict[str, Any]) -> None:
        """入队；满时丢最旧一条并计数（不静默丢失）。"""
        try:
            self.queue.put_nowait(item)
            return
        except queue.Full:
            pass

        try:
            self.queue.get_nowait()
        except queue.Empty:  # pragma: no cover - 竞态兜底
            pass
        self.dropped += 1
        if self.state is not None:
            self.state["dropped"] = self.dropped
        logger.warning(
            "Feishu → Broca 队列已满，丢弃最旧一条（累计 {}）",
            self.dropped,
        )
        try:
            self.queue.put_nowait(item)
        except queue.Full:  # pragma: no cover - 竞态兜底
            logger.warning("Feishu → Broca 队列仍满，本条丢弃: msg={}", item.get("text", "")[:50])


def _parse_content(raw: Any) -> dict[str, Any]:
    """飞书 ``message.content`` 是 JSON 字符串；解析失败当作空对象。"""
    if isinstance(raw, dict):
        return raw
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _render_text(msg_type: str, content: dict[str, Any], message_id: str) -> str:
    """把飞书消息降级成一行文本（非文本类型不丢信息，保留可追溯的 key/id）。"""
    if msg_type == "text":
        return str(content.get("text", ""))
    if msg_type == "image":
        return f"[image] (image_key: {content.get('image_key', '')}, message_id: {message_id})"
    return f"[{msg_type} message] (message_id: {message_id})"
