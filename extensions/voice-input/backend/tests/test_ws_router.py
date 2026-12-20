"""``ws_router`` 的装配契约：``/api/asr/stream`` 保持原路径，扩展停用即消失。

三条主张：

1. 扩展参与装配时，WS 可握手、先收到 ``status: loading``、再 ``ready``，并能把
   ``partial`` 文本送回来（音视频链路没改）；
2. 不装配（扩展停用 / 未加载）时该路径不存在 —— 「关掉即消失」不是一句口号；
3. REST 的 ``backend.prefix`` 生效（``/api/voice-input/status``），但 WS **不带**任何前缀
   —— VS Code 硬编码 ``/api/asr/stream``，这两个路径必须能同时成立。

真实的 ``ASRService`` 会去加载 ONNX 模型，测试里整体替换成假实现。
"""

from __future__ import annotations

import asyncio

import pytest
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient
from loguru import logger
from starlette.websockets import WebSocketDisconnect

from conftest import ASR_WS_PATH, CONFIG_FILENAME, STATUS_PATH, load_voice_ext

LOOPBACK_HEADERS = {"x-real-ip": "127.0.0.1"}


class FakeASRService:
    """替身：记录被调用的次数，不碰模型文件。"""

    def __init__(self) -> None:
        self.loaded = False
        self.sessions = 0
        self.finished = 0
        self.received_frames = 0
        #: True 时 process_audio 返回一个已切断语音段（``final``），否则返回 partial。
        self.emit_final = False
        #: 最近一次 create_session 的返回值（用于断言 config 帧是否置上了 client_vad）。
        self.last_session: object | None = None

    async def ensure_loaded(self) -> None:
        self.loaded = True

    def is_loaded(self) -> bool:
        return self.loaded

    def create_session(self) -> object:
        self.sessions += 1
        # 用可写属性的对象（真实 ASRSession 有 __slots__ 含 client_vad；object() 不能设属性）
        from types import SimpleNamespace

        self.last_session = SimpleNamespace(client_vad=False)
        return self.last_session

    def process_audio(self, stream: object, samples: list[float]) -> tuple[str, bool]:
        self.received_frames += 1
        return ("你好", self.emit_final)

    def finish_session(self, stream: object) -> str:
        self.finished += 1
        return "尾句"


@pytest.fixture
def fake_service(voice_ext, monkeypatch) -> FakeASRService:
    fake = FakeASRService()
    monkeypatch.setattr(
        voice_ext.module.asr_service.ASRService, "get_instance", lambda: fake
    )
    return fake


def _ws_app(voice_ext) -> FastAPI:
    """按 ``mount_extension_ws_routers`` 的规则装配（固定 ``/api``）。"""
    app = FastAPI()
    app.include_router(voice_ext.ws_router, prefix="/api")
    return app


def test_ws_router_mounts_and_streams_status(voice_ext, fake_service):
    """可握手 → ``status: loading`` → ``status: ready`` → 音频帧回 ``partial``。"""
    client = TestClient(_ws_app(voice_ext))

    with client.websocket_connect(ASR_WS_PATH, headers=LOOPBACK_HEADERS) as ws:
        assert ws.receive_json() == {"type": "status", "state": "loading"}
        assert ws.receive_json() == {"type": "status", "state": "ready"}

        ws.send_bytes(b"\x00\x00" * 160)  # 10 ms 静音
        assert ws.receive_json() == {"type": "partial", "text": "你好"}

    assert fake_service.loaded is True
    assert fake_service.sessions == 1
    assert fake_service.finished == 1


def test_ws_router_sends_final_for_cut_segment(voice_ext, fake_service):
    """VAD 切出语音段时服务端回 ``final``（非流式 SenseVoice 的产出）。"""
    fake_service.emit_final = True
    client = TestClient(_ws_app(voice_ext))

    with client.websocket_connect(ASR_WS_PATH, headers=LOOPBACK_HEADERS) as ws:
        assert ws.receive_json() == {"type": "status", "state": "loading"}
        assert ws.receive_json() == {"type": "status", "state": "ready"}

        ws.send_bytes(b"\x00\x00" * 160)
        assert ws.receive_json() == {"type": "final", "text": "你好"}


def test_ws_router_stop_flushes_trailing_segment(voice_ext, fake_service):
    """上行 ``{"type":"stop"}`` → flush VAD，尾段作为 ``final`` 下发并回 ``status:done``。"""
    client = TestClient(_ws_app(voice_ext))

    with client.websocket_connect(ASR_WS_PATH, headers=LOOPBACK_HEADERS) as ws:
        assert ws.receive_json() == {"type": "status", "state": "loading"}
        assert ws.receive_json() == {"type": "status", "state": "ready"}

        ws.send_json({"type": "stop"})
        assert ws.receive_json() == {"type": "final", "text": "尾句"}
        assert ws.receive_json() == {"type": "status", "state": "done"}

    assert fake_service.finished >= 1


def test_ws_router_config_client_vad_marks_session(voice_ext, fake_service):
    """``{"type":"config","client_vad":true}`` 把会话标记为客户端已切段（跳过二次 VAD）。

    这是 desktop 修「前面少字」的开关：desktop 在 ready 后、发音频前发这个 config 帧。
    """
    client = TestClient(_ws_app(voice_ext))

    with client.websocket_connect(ASR_WS_PATH, headers=LOOPBACK_HEADERS) as ws:
        assert ws.receive_json() == {"type": "status", "state": "loading"}
        assert ws.receive_json() == {"type": "status", "state": "ready"}

        ws.send_json({"type": "config", "sample_rate": 16000, "client_vad": True})
        ws.send_bytes(b"\x00\x00" * 160)
        ws.send_json({"type": "stop"})
        # config 之后应有音频帧的 partial + stop 的 final + done
        assert ws.receive_json()["type"] == "partial"
        assert ws.receive_json() == {"type": "final", "text": "尾句"}
        assert ws.receive_json() == {"type": "status", "state": "done"}

    assert fake_service.last_session is not None
    assert getattr(fake_service.last_session, "client_vad", False) is True


def test_route_absent_without_extension():
    """扩展未装配时 ``/api/asr/stream`` 不存在（= 停用扩展即端点消失）。"""
    from app.extensions.host import mount_extension_ws_routers

    app = FastAPI()
    assert mount_extension_ws_routers(app, loaded=[]) == 0

    client = TestClient(app)
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(ASR_WS_PATH, headers=LOOPBACK_HEADERS):
            pass


def test_disabled_extension_has_no_ws_router():
    """停用的扩展在 ``load()`` 阶段就被跳过 —— 也就没有 ``ws_router`` 可装。"""
    from pathlib import Path

    from app.extensions.host import ExtensionHost

    extensions_root = Path(__file__).resolve().parents[3]
    host = ExtensionHost(
        root=extensions_root, enabled_resolver=lambda ext_id: ext_id != "voice-input"
    )

    loaded_ids = [entry.manifest.id for entry in host.load()]
    assert "voice-input" not in loaded_ids
    assert all(entry.ws_router is None for entry in host.load())


def test_status_route_uses_manifest_prefix(voice_ext, config_dir):
    """REST 走 ``backend.prefix``（``/api/voice-input/status``），WS 不带前缀。"""
    assert voice_ext.manifest.prefix == "/voice-input"
    assert [route.path for route in voice_ext.ws_router.routes] == ["/asr/stream"]

    app = FastAPI()
    api_router = APIRouter()
    api_router.include_router(voice_ext.router, prefix=voice_ext.manifest.prefix)
    app.include_router(api_router, prefix="/api")
    client = TestClient(app)

    response = client.get(STATUS_PATH)
    assert response.status_code == 200
    body = response.json()
    assert set(body) >= {
        "model_name",
        "language",
        "use_itn",
        "vad_min_silence_ms",
        "model_dir",
        "model_present",
        "vad_model",
        "vad_present",
        "loaded",
        "config_path",
    }
    assert body["vad_min_silence_ms"] == 350
    assert body["loaded"] is False
    assert body["config_path"].endswith(CONFIG_FILENAME)


def test_remote_client_without_token_is_rejected(voice_ext, fake_service):
    """远端连接必须带 ``?token=``；loopback 放行（与迁移前的鉴权语义一致）。"""
    client = TestClient(_ws_app(voice_ext))

    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(ASR_WS_PATH, headers={"x-real-ip": "8.8.8.8"}):
            pass

    assert fake_service.loaded is False  # 鉴权失败就不该开始加载模型


def test_startup_warns_when_deprecated_env_is_set(voice_ext, config_dir, monkeypatch):
    """残留 ``BROCA_ASR_*`` 会得到一条指路 warning，但启动照常完成。"""
    monkeypatch.setenv("BROCA_ASR_MODEL", "sherpa-onnx-something")
    messages: list[str] = []
    handler = logger.add(lambda m: messages.append(m.record["message"]), level="WARNING")
    try:
        asyncio.run(voice_ext.module.startup())
    finally:
        logger.remove(handler)

    assert any("env 通道已移除" in message for message in messages)


def test_startup_is_quiet_without_deprecated_env(voice_ext, config_dir, monkeypatch):
    """没有残留 env 时不打 warning（不要制造噪音）。"""
    for name in ("BROCA_ASR_MODEL", "BROCA_ASR_DECODING", "BROCA_ASR_NOISE_GATE"):
        monkeypatch.delenv(name, raising=False)
    messages: list[str] = []
    handler = logger.add(lambda m: messages.append(m.record["message"]), level="WARNING")
    try:
        asyncio.run(voice_ext.module.startup())
    finally:
        logger.remove(handler)

    assert not any("env 通道已移除" in message for message in messages)


def test_load_voice_ext_smoke():
    """``load_voice_ext()`` 本身即契约：真实 manifest + router + ws_router 都在。"""
    entry = load_voice_ext()

    assert entry.manifest.id == "voice-input"
    assert entry.manifest.hosts == ("web", "vscode", "tui")
    assert isinstance(entry.router, APIRouter)
    assert isinstance(entry.ws_router, APIRouter)
