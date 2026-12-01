"""队列 → Socket.IO 带 ACK 投递。

「不静默丢失」是本模块的全部意义。``SocketIOClient.send_message()`` 是 fire-and-forget，
看不到服务端路由结果；而**最常见的真实失败**（``agent_id`` 写错 / agent 没启动）在服务端
表现为 ``{"status": "routing_failed", "reason": "unknown_receiver"}`` —— 用无 ACK 的路径
发出去，消息就消失了。所以这里：

- 用 ``send_user_message_acked()``，把 ACK 当投递结果；
- 失败了**不出队**：单条 ``_in_flight`` 暂存当前消息（``queue.Queue`` 没有队首写入 API，
  「get 再 put 回队」会让 ``pending`` 闪跳并破坏保序）；
- 连接/重连交给 ``SocketIOClient``（``enable_auto_reconnect(True)`` 在 ``connect()`` 之前
  就已经武装，所以首连失败也会退避重试）。
"""

from __future__ import annotations

import asyncio
import queue
from typing import Any

from loguru import logger

from broca.communication.socketio_client import SocketIOClient

#: 投递循环的基础间隔（秒）
BASE_DELAY = 0.2
#: 指数退避上限（秒）
MAX_DELAY = 10.0


class BrocaSocketBridge:
    """把队列里的飞书消息投递给 Broca agent。

    Args:
        cfg: 扩展配置（用 ``agent_id`` / ``client_id`` / Socket.IO 地址）。
        target_queue: 飞书侧写入的队列（与 :class:`FeishuWsWorker` 同一个对象）。
        state: 扩展的 ``_state``（上报 ``client``/``connected``/``in_flight``/``last_error``）。
        client: 可选，注入 ``SocketIOClient``（测试用）。
        resolve_url: 可选，注入地址解析函数（测试用；默认走 ``config.resolve_socketio_url``）。

    """

    def __init__(
        self,
        *,
        cfg: dict[str, Any],
        target_queue: queue.Queue,
        state: dict[str, Any],
        client: Any | None = None,
        resolve_url: Any | None = None,
        base_delay: float = BASE_DELAY,
        max_delay: float = MAX_DELAY,
    ) -> None:
        self.cfg = cfg
        self.queue = target_queue
        self.state = state
        self.agent_id = str(cfg.get("agent_id") or "")
        self.base_delay = base_delay
        self.max_delay = max_delay
        self._delay = base_delay

        if client is not None:
            self.client = client
        else:
            if resolve_url is None:
                raise ValueError("resolve_url 必须与 client 二选一提供")
            self.client = SocketIOClient(
                server_url=resolve_url(cfg),
                client_type="feishu_bridge",
                client_id=str(cfg.get("client_id") or "feishu_bridge"),
                auto_reconnect=True,
            )

        #: 正在投递的那一条（失败时保留 = 不出队 + 保序）
        self._in_flight: dict[str, Any] | None = None
        self._drain_task: asyncio.Task | None = None
        self._stopped = False

        # 让 status 的 pending 能算上"正在投递的那一条"
        state["queue"] = target_queue
        state["in_flight"] = False

    @property
    def socketio_url(self) -> str:
        return str(getattr(self.client, "server_url", "") or "")

    def drain_pending(self) -> list[dict[str, Any]]:
        """取出**尚未投递**的消息（在途那条排最前），供热重启接管。

        为什么需要：热重启（改凭据 / 改 agent_id）会换掉队列对象，直接丢弃就等于静默丢失
        —— 而「不静默丢失」正是本模块存在的理由。必须在 :meth:`stop` **之后**调用：
        那时 drain 任务已取消，``_in_flight`` 不会再变。
        """
        items: list[dict[str, Any]] = []
        if self._in_flight is not None:
            items.append(self._in_flight)
            self._in_flight = None

        while True:
            try:
                items.append(self.queue.get_nowait())
            except queue.Empty:
                break

        self.state["in_flight"] = False
        return items

    # --- 生命周期 --------------------------------------------------------

    async def start(self) -> bool:
        """武装重连 → 连接 → 注册重连回调 → 起 drain 循环。

        顺序是**语义要求**：``enable_auto_reconnect(True)`` 必须在 ``connect()`` 之前，
        否则首连失败（冷启动竞态 / 端口未 bind）之后永远不会重试。
        """
        self.client.enable_auto_reconnect(True)

        connected = False
        try:
            connected = bool(await self.client.connect())
        except Exception as exc:  # noqa: BLE001 - connect() 约定不抛，兜底而已
            logger.warning("Feishu bridge: Socket.IO connect 抛异常（{}）", exc)

        self.state["client"] = self.client
        self.state["connected"] = connected
        self._register_reconnect_handler()

        if not connected:
            logger.warning(
                "Feishu bridge: Socket.IO 尚未连上 {}，将在后台按退避重试",
                self.socketio_url,
            )

        self._drain_task = asyncio.create_task(self._drain_loop(), name="feishu-bridge-drain")
        return connected

    async def stop(self) -> None:
        """停止 drain 循环并断开 Socket.IO。"""
        self._stopped = True

        task = self._drain_task
        self._drain_task = None
        if task is not None:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            except Exception:  # noqa: BLE001 - 取消期间的异常同样忽略
                logger.exception("Feishu bridge: drain 循环退出异常")

        try:
            await self.client.disconnect()
        except Exception as exc:  # noqa: BLE001 - 关闭失败不能拖累宿主
            logger.warning("Feishu bridge: Socket.IO disconnect 失败（{}）", exc)

        self.state["connected"] = False

    def _register_reconnect_handler(self) -> None:
        """重连次数耗尽时重新武装（否则一次网络长时间不可用就永久关死了）。"""
        register = getattr(self.client, "register_event_handler", None)
        if not callable(register):
            return
        try:
            register("reconnect_exhausted", self._on_reconnect_exhausted)
        except Exception as exc:  # noqa: BLE001 - 纯增强，失败不影响主流程
            logger.debug("Feishu bridge: 注册 reconnect_exhausted 失败（{}）", exc)

    async def _on_reconnect_exhausted(self, attempts: Any = None) -> None:
        self.state["last_error"] = f"reconnect_exhausted({attempts})"
        logger.warning("Feishu bridge: 重连次数已耗尽（{}），重新武装自动重连", attempts)
        try:
            self.client.enable_auto_reconnect(True)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Feishu bridge: 重新武装重连失败（{}）", exc)

    # --- 投递 ------------------------------------------------------------

    async def _drain_loop(self) -> None:
        """按 ``self._delay`` 轮询队列；取空或失败时指数退避（0.2s → 10s）。"""
        while not self._stopped:
            try:
                await self._drain_once()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - 循环不能因单条异常死掉
                logger.exception("Feishu → Broca drain 循环异常")
            await asyncio.sleep(self._delay)

    async def _drain_once(self) -> bool:
        """尝试投递一条并据此调整下次间隔。

        Returns:
            True = 成功投递一条（间隔回到 ``base_delay``）；
            False = 队列空或投递失败（间隔指数增长，上限 ``max_delay``）。
        """
        delivered = await self._try_deliver()
        self._delay = (
            self.base_delay if delivered else min(self._delay * 2, self.max_delay)
        )
        return delivered

    async def _try_deliver(self) -> bool:
        """真正的一次投递尝试（不含退避计算）。"""
        if self._in_flight is None:
            try:
                self._in_flight = self.queue.get_nowait()
            except queue.Empty:
                self.state["in_flight"] = False
                return False
            self.state["in_flight"] = True

        item = self._in_flight
        try:
            ack = await self.client.send_user_message_acked(
                item["text"], receiver_id=self.agent_id
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - 发送异常同样要保留消息
            self.state["last_error"] = type(exc).__name__
            logger.warning("Feishu → Broca send failed ({}), kept in queue", exc)
            return False

        if isinstance(ack, dict) and ack.get("status") == "routing_failed":
            # 不出队：保留 _in_flight（天然保序、pending 不闪跳）
            self.state["last_error"] = ack.get("reason")
            logger.warning(
                "Feishu → Broca routing failed ({}), kept in queue", ack.get("reason")
            )
            return False

        # 只有成功才出队
        self._in_flight = None
        self.state["in_flight"] = False
        self.state["last_error"] = None
        logger.info("Feishu → Broca: {}", str(item.get("text", ""))[:100])
        return True
