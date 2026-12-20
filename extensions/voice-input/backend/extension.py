"""voice-input 扩展入口：ASR 状态端点 + 识别 WebSocket + 生命周期。

识别引擎固定为 **SenseVoiceSmall（非流式）** + **Silero VAD**：WS 仍按帧上行 16k s16le
PCM，服务端用 VAD 做端点检测，静音 350ms 就切断当前语音段送 ASR，识别文本逐段 ``final``
下发（前端拼接进输入框）。下行协议（``status`` / ``partial`` / ``final`` / ``error``）与旧
流式实现**完全一致**，三端客户端无需改动。

职责划分：

- ``asr_config.py``   —— 唯一配置来源（``voice-input/configs.json``）
- ``asr_service.py``  —— SenseVoice + VAD 识别（懒加载单例）
- ``extension.py``    —— 路由、鉴权、生命周期（本文件）

两条「路径不能改」的硬约束（``docs/extensions-development.md`` §6）：

1. ``router``（REST）由 manifest 的 ``backend.prefix="/voice-input"`` 装配成
   ``GET /api/voice-input/status``。
2. ``ws_router`` **固定挂 ``/api``、不吃 manifest.prefix** → 端点声明为
   ``/asr/stream``，实际路径 ``/api/asr/stream``。这条路径被 VS Code 扩展宿主
   （``broca-vscode/src/extension/asrClient.ts``）与 ``@broca/protocol`` 的
   ``ASR_STREAM_PATH`` **硬编码**，所以它必须保持不变。
3. ``ws_router`` 不带 ``verify_token``（HTTPBearer 与 WS 握手不兼容），因此本文件自己
   鉴权：loopback 放行 + 远端要求 ``?token=<jwt>``。
"""

from __future__ import annotations

import ipaddress
import json
import logging
import os
import struct
from typing import Any, Dict, List

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from loguru import logger

from app.extensions.host import load_sibling_module

# 兄弟模块（每进程执行一次；结果缓存成模块级变量，不进热路径）
asr_config = load_sibling_module(__file__, "asr_config")
asr_service = load_sibling_module(__file__, "asr_service")

#: REST 路由（装配时由 host 加 ``manifest.prefix``，再由 ``api_router`` 挂到 ``/api``）
router = APIRouter()

#: WebSocket 路由（**固定挂 /api**，见模块头注释第 2 条）
ws_router = APIRouter()

#: 已废弃的 ASR 环境变量通道（Phase 3 定案删除，见 ``asr_config.py`` 头注释）
DEPRECATED_ENV_VARS: tuple[str, ...] = (
    "BROCA_ASR_MODEL",
    "BROCA_ASR_DECODING",
    "BROCA_ASR_NOISE_GATE",
)

#: 与迁移前一致的 logger 名（后端日志配置按名字挂 handler）
ws_logger = logging.getLogger("broca.asr.ws")


# --- 状态端点 -------------------------------------------------------------


@router.get("/status")
async def status() -> dict[str, Any]:
    """回报 ASR 的**实际生效**参数与加载状态（每次请求都重读配置文件）。

    ``loaded`` 只表示模型是否已在**本进程**加载成功 —— 它是「第一次说句话会慢 1~3 秒」
    的唯一判据；参数则用来确认「改的是 ``voice-input/configs.json``、不是别的地方」。
    """
    cfg = asr_config.get_asr_config()
    service = asr_service.ASRService.get_instance()
    return {
        "model_name": cfg.model_name,
        "language": cfg.language,
        "use_itn": cfg.use_itn,
        "vad_min_silence_ms": cfg.vad_min_silence_ms,
        "model_dir": str(cfg.model_dir),
        "model_present": bool(cfg.model_path.is_dir()),
        "vad_model": str(cfg.vad_model_path),
        "vad_present": cfg.vad_model_path.is_file(),
        "loaded": service.is_loaded(),
        "config_path": asr_config.config_path(),
    }


# --- 生命周期 -------------------------------------------------------------


def deprecated_env_vars() -> list[str]:
    """仍被设置的废弃环境变量名（空列表 = 用户没踩坑）。"""
    return [name for name in DEPRECATED_ENV_VARS if os.environ.get(name)]


async def startup() -> None:
    """启动钩子：只做迁移提示与一次性日志，**永不抛异常**。

    为什么只提示不覆盖：``voice-input/configs.json`` 是唯一来源（G4）。若真按 env 覆盖，
    「改文件不生效」的旧坑会以另一种形式回来，而且 ``test_env_channel_removed``
    在有 env 的机器上会假红。
    """
    try:
        leftovers = deprecated_env_vars()
        if leftovers:
            logger.warning(
                "voice-input: ASR env 通道已移除（{} 仍被设置），请改用 {}；"
                "当前仍以配置文件为准",
                ", ".join(leftovers),
                asr_config.config_path(),
            )
        cfg = asr_config.get_asr_config()
        logger.info(
            "voice-input: model={} language={} use_itn={} vad_min_silence_ms={} model_dir={} config={}",
            cfg.model_name,
            cfg.language,
            cfg.use_itn,
            cfg.vad_min_silence_ms,
            cfg.model_dir,
            asr_config.config_path(),
        )
    except Exception as exc:  # noqa: BLE001 - 生命周期钩子不得影响宿主启动
        logger.warning("voice-input: startup 检查失败（已忽略）: {}", exc)


# ---------------------------------------------------------------------------
# WebSocket 鉴权（自实现：ws_router 不带 verify_token）
# ---------------------------------------------------------------------------


def _is_loopback(host: str | None) -> bool:
    """Return True if *host* is a loopback address (IPv4 or IPv6)."""
    if not host:
        return False
    if host in ("127.0.0.1", "::1", "localhost"):
        return True
    try:
        addr = ipaddress.ip_address(host)
        if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped:
            return addr.ipv4_mapped.is_loopback
        return addr.is_loopback
    except ValueError:
        return False


async def _authenticate_websocket(ws: WebSocket) -> None:
    """Authenticate a WebSocket connection.

    * Loopback connections are allowed without a token (same as REST API).
    * Remote connections must supply a valid ``?token=<jwt>`` query param.
    """
    from app.services.auth_service import AuthService

    client_host = ws.headers.get("x-real-ip") or (ws.client.host if ws.client else None)

    if _is_loopback(client_host):
        return

    token = ws.query_params.get("token")
    if not token:
        await ws.close(code=1008, reason="Missing token")
        raise WebSocketDisconnect(code=1008)

    try:
        AuthService.decode_access_token(token)
    except Exception:
        await ws.close(code=1008, reason="Invalid token")
        raise WebSocketDisconnect(code=1008)


def _pcm_to_float32(data: bytes) -> List[float]:
    """Convert 16-bit signed PCM bytes to a list of float32 in [-1.0, 1.0]."""
    # Handle possible trailing odd byte
    n = len(data) // 2
    if n == 0:
        return []
    samples = struct.unpack(f"<{n}h", data[: n * 2])
    return [s / 32768.0 for s in samples]


# ---------------------------------------------------------------------------
# WebSocket endpoint
# ---------------------------------------------------------------------------


@ws_router.websocket("/asr/stream")
async def asr_stream_endpoint(ws: WebSocket) -> None:
    """WebSocket endpoint for SenseVoice (non-streaming) + VAD ASR.

    Path: ``/api/asr/stream``（迁移前后完全一致；路径名保留 ``stream`` 是为了兼容三端硬编码）
    """
    # --- Auth -----------------------------------------------------------
    try:
        await _authenticate_websocket(ws)
    except WebSocketDisconnect:
        return

    await ws.accept()
    asr = asr_service.ASRService.get_instance()
    stream = None

    try:
        # --- Lazy-load the model ----------------------------------------
        await ws.send_json({"type": "status", "state": "loading"})
        try:
            await asr.ensure_loaded()
        except Exception as exc:
            ws_logger.error("ASR model load failed: %s", exc)
            await ws.send_json({"type": "error", "message": f"Failed to load ASR model: {exc}"})
            await ws.close(code=1011)
            return

        await ws.send_json({"type": "status", "state": "ready"})

        # --- Create per-connection session (independent VAD) -------------
        stream = asr.create_session()

        # --- Main receive loop -------------------------------------------
        last_sent_text: str = ""
        while True:
            message = await ws.receive()

            if message.get("type") == "websocket.disconnect":
                break

            # Binary frame → audio data
            if "bytes" in message and message["bytes"] is not None:
                data: bytes = message["bytes"]
                samples = _pcm_to_float32(data)
                if not samples:
                    continue

                text, is_final = asr.process_audio(stream, samples)
                if ws_logger.isEnabledFor(logging.DEBUG):
                    rms = (sum(s * s for s in samples) / len(samples)) ** 0.5 if samples else 0
                    ws_logger.debug(
                        "ASR WS: frame=%d bytes(%.0fms) rms=%.4f → %s=%r",
                        len(data),
                        len(data) / 2 / 16000 * 1000,
                        rms,
                        "final" if is_final else "partial",
                        text,
                    )
                if text:
                    # 跳过与上次相同的 partial，减少 WebSocket 消息量；
                    # final 始终发送（endpoint 是语义边界）
                    if is_final or text != last_sent_text:
                        await ws.send_json(
                            {"type": "final" if is_final else "partial", "text": text}
                        )
                        last_sent_text = text
                    if is_final:
                        last_sent_text = ""  # 重置，下一句从空开始

            # Text frame → JSON control message
            elif "text" in message and message["text"]:
                try:
                    payload: Dict[str, Any] = json.loads(message["text"])
                except Exception:
                    ws_logger.warning(
                        "ASR WS: invalid JSON frame ignored: %s", message["text"][:100]
                    )
                    continue

                msg_type = payload.get("type")
                if msg_type == "config":
                    # Acknowledge config; we currently only support 16 kHz
                    sr = payload.get("sample_rate", 16000)
                    if sr != 16000:
                        await ws.send_json(
                            {
                                "type": "error",
                                "message": f"Unsupported sample_rate {sr}. Only 16000 is supported.",
                            }
                        )
                    elif payload.get("client_vad"):
                        # 客户端声明已在本地做好 VAD 切段（desktop）：整段透传，不再二次 VAD，
                        # 保留本地的前导静音、避免首字被截（见 asr_service.ASRSession.client_vad）。
                        stream.client_vad = True
                elif msg_type == "stop":
                    # 用户点停止：先 flush VAD 里残余的语音段（否则「还没静音 350ms 就停止」
                    # 的最后一句会丢），把尾段作为 final 下发，再回 done 让客户端收尾断开。
                    final_text = asr.finish_session(stream)
                    if final_text:
                        await ws.send_json({"type": "final", "text": final_text})
                    last_sent_text = ""
                    await ws.send_json({"type": "status", "state": "done"})
                # Other control types are silently ignored

    except WebSocketDisconnect:
        ws_logger.info("ASR WS: client disconnected")
    except Exception:
        ws_logger.exception("ASR WS: unexpected error")
    finally:
        # --- Cleanup ------------------------------------------------------
        if stream is not None and asr.is_loaded():
            try:
                final_text = asr.finish_session(stream)
                if final_text:
                    ws_logger.debug("ASR WS: final text on disconnect: %r", final_text)
            except Exception:
                ws_logger.exception("ASR WS: error during session cleanup")
        ws_logger.info("ASR WS: session cleaned up")
