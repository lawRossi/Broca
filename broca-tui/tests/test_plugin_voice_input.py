"""voice-input 插件的验收用例（计划 Task 4.2 / Phase 4）。

五条判据（对应任务 AC1–AC5），全部在**没有麦克风**的机器上可跑：

1. 有录音能力 → 输入框出现麦克风；识别 ``final`` → 追加到草稿末尾且**原草稿保留**；
2. 录音期间发送/取消仍可响应；ASR 断开或未就绪 → 回到可发送态并给出提示；
3. 录音端口可换成 **PCM 文件源**，整条链路（取帧 → 16k s16le 上行 + config 消息 →
   partial 仅回显、final 追加）对着**真的本地 WS 服务端**跑通；远端带 token；
4. 无可用录音后端 → 不出现麦克风、不报错；权限被拒（帧全零）→ 降级并只提示一次；
5. 录音中离开页面 → 立即停止且释放设备；返回后可再次录音；连续两次识别得到两段文本。

第 3 条是这套用例里唯一的「真网络」——服务端绑 ``127.0.0.1:0``（临时端口），
不碰生产 9000/6868，也不碰真实 ``~/.broca/``。
"""

from __future__ import annotations

import pytest

from tests._voice_harness import (
    EXTENSIONS_ROOT,
    ChatInputApp,
    FakeAsrClient,
    FakeAsrServer,
    FakeSource,
    MicApp,
    MicButton,
    PcmFileSource,
    ProbeResult,
    RegistryHost,
    StubHost,
    extension,
    shared_recording,
    wait_until,
    write_pcm_sine,
)


def _make_mic(*, source: FakeSource, client: FakeAsrClient, probe_ok: bool = True, url: str = "") -> MicButton:
    """造一个用假源 + 假客户端的麦克风按钮。"""
    return MicButton(
        probe=lambda: ProbeResult(probe_ok, "sounddevice" if probe_ok else "", "" if probe_ok else "没有麦克风"),
        source_factory=lambda result: source,
        client_factory=lambda _url: client,
        asr_url=url,
    )


async def _open_mic(pilot, button: MicButton) -> None:
    await pilot.click("#voice-button")
    await pilot.pause(0.05)


# ---------------------------------------------------------------------------
# AC1：有麦克风 + final 追加、原草稿保留
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_mic_button_appears_when_recording_available(offline_backend, monkeypatch):
    """插件路径：探测可用 → `AudioInput` 被注册 → `ChatInput` 渲染出麦克风。"""
    monkeypatch.setattr(shared_recording, "probe_backend", lambda **_: ProbeResult(True, "sounddevice"))
    monkeypatch.setattr(shared_recording, "build_source", lambda _probe, **_kw: FakeSource())
    from broca_tui.api.client import APIClient
    from broca_tui.plugins import TuiExtensionHost

    for row in offline_backend.extensions:
        row["enabled"] = row["id"] == "voice-input"

    host = TuiExtensionHost(extensions_root=EXTENSIONS_ROOT, http_factory=APIClient)
    app = ChatInputApp(host=host)
    async with app.run_test(size=(80, 30)) as pilot:
        await host.sync()
        host.activate_enabled()
        await pilot.pause(0.1)
        assert app.query("#voice-button"), "探测可用时输入框没有出现麦克风"
        assert host.components.get("AudioInput") is not None


@pytest.mark.asyncio
async def test_final_text_appended_after_existing_draft(offline_backend):
    """草稿「帮我看看 README」+ final「帮我看一下」→ 两段都保留，final 在末尾。"""
    client = FakeAsrClient()
    app = ChatInputApp(host=StubHost({"AudioInput": lambda: _make_mic(source=FakeSource(), client=client)}))
    async with app.run_test(size=(80, 30)) as pilot:
        await pilot.pause(0.05)
        chat = app.chat_input
        assert chat.query("#voice-button"), "有实现时 ChatInput 应挂上麦克风"
        chat._set_input_value("帮我看看 README")

        await _open_mic(pilot, chat.query_one("#voice-button").parent)
        mic = chat.query_one("#audio-input")
        assert mic.is_recording
        client.emit("final", text="帮我看一下")
        await pilot.pause(0.1)

        assert chat._get_input_value() == "帮我看看 README帮我看一下", chat._get_input_value()


@pytest.mark.asyncio
async def test_partial_only_shows_in_status_not_in_draft(offline_backend):
    """``partial`` 只做状态条回显，绝不写进草稿（否则会看到「越打越乱」的实时串）。"""
    client = FakeAsrClient()
    button = _make_mic(source=FakeSource(), client=client)
    app = MicApp(button)
    async with app.run_test(size=(80, 20)) as pilot:
        await pilot.pause(0.05)
        await _open_mic(pilot, button)
        client.emit("partial", text="帮我")
        await pilot.pause(0.05)
        assert button.partial_text == "帮我"
        assert app.chunks == [], "partial 被追加进草稿了"
        client.emit("final", text="帮我看看")
        await pilot.pause(0.05)
        assert app.chunks == ["帮我看看"]


# ---------------------------------------------------------------------------
# AC2：录音期间仍可发送/取消；断线回可发送态
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_send_and_cancel_responsive_while_recording(offline_backend):
    """录音中按回车 → 先收尾（残句落草稿）再发送；按 Esc 不抛异常。"""
    client = FakeAsrClient()
    app = ChatInputApp(host=StubHost({"AudioInput": lambda: _make_mic(source=FakeSource(), client=client)}))
    async with app.run_test(size=(80, 30)) as pilot:
        await pilot.pause(0.05)
        chat = app.chat_input
        await _open_mic(pilot, chat.query_one("#voice-button").parent)
        mic = chat.query_one("#audio-input")
        assert mic.is_recording

        chat._set_input_value("收尾前")
        client.emit("partial", text="的残句")
        await pilot.pause(0.05)
        await pilot.press("escape")
        await pilot.pause(0.05)

        chat.query_one("#btn-send").press()
        assert await wait_until(lambda: bool(app.sent)), "录音期间发送按钮没有响应"
        assert app.sent[0][0] == "收尾前的残句", f"发送内容没带上残句：{app.sent}"
        assert not mic.is_recording, "发送后录音没有收尾"


@pytest.mark.asyncio
async def test_asr_disconnect_returns_to_idle_with_notice(offline_backend):
    """ASR 报错 → 停止录音、状态条写原因、发送按钮仍可点（不停在「录音中」）。"""
    client = FakeAsrClient()
    app = ChatInputApp(host=StubHost({"AudioInput": lambda: _make_mic(source=FakeSource(), client=client)}))
    async with app.run_test(size=(80, 30)) as pilot:
        await pilot.pause(0.05)
        chat = app.chat_input
        await _open_mic(pilot, chat.query_one("#voice-button").parent)
        mic = chat.query_one("#audio-input")
        assert mic.is_recording

        client.emit("error", message="ASR 连接已断开")
        assert await wait_until(lambda: not mic.is_recording), "ASR 出错后仍停在「录音中」"
        assert "ASR 连接已断开" in mic.error_text
        assert chat.query_one("#btn-send").disabled is False


@pytest.mark.asyncio
async def test_asr_error_before_ready_keeps_send_enabled(offline_backend):
    """服务端 ``loading`` 阶段就报错（模型加载失败）→ 同样回到可发送态。"""
    client = FakeAsrClient()
    app = MicApp(_make_mic(source=FakeSource(), client=client))
    async with app.run_test(size=(80, 20)) as pilot:
        await pilot.pause(0.05)
        await _open_mic(pilot, app.query_one("#voice-button").parent)
        client.emit("error", message="Failed to load ASR model")
        assert await wait_until(lambda: not app.query_one("#audio-input").is_recording)
        assert "load ASR model" in app.query_one("#audio-input").error_text


# ---------------------------------------------------------------------------
# AC3：PCM 文件源 + 真的本地 WS 服务端，整条链路
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_full_chain_with_pcm_source_against_local_ws_server(tmp_path):
    """取帧 → config 消息 → 16k s16le 3200 字节帧 → partial 回显 / final 落草稿。

    证据全部来自**服务端手里**：它收到的第一帧文本必须是 ``{"type":"config",...16000}``，
    其后的二进制帧长度必须是 3200 的整数倍；partial 不得进草稿，final 才进。
    """
    server = await FakeAsrServer().start()
    try:
        pcm = write_pcm_sine(tmp_path / "mic.pcm", seconds=2.0)
        button = MicButton(
            probe=lambda: ProbeResult(True, "sounddevice"),
            source_factory=lambda result: PcmFileSource(pcm, realtime=True),
            client_factory=lambda url: _RealClient(url),
            asr_url=server.asr_url,
        )
        app = MicApp(button)
        async with app.run_test(size=(80, 20)) as pilot:
            await pilot.pause(0.05)
            await _open_mic(pilot, button)

            assert await wait_until(lambda: len(server.frames) >= 2), (
                f"服务端只收到 {len(server.frames)} 个二进制帧"
            )
            assert server.texts, "服务端没有收到 config 控制帧"
            assert server.texts[0] == '{"type": "config", "sample_rate": 16000}', server.texts[0]
            for frame in server.frames:
                assert len(frame) % 3200 == 0 and len(frame) == 3200, (
                    f"上行帧长度不是 3200 字节：{len(frame)}"
                )

            assert await wait_until(lambda: bool(app.chunks)), (
                f"没有识别文本落到草稿：chunks={app.chunks} partial={button.partial_text}"
            )
            assert app.chunks == ["帮我看一下"], f"草稿应当只有 final：{app.chunks}"
            await button.commit_and_stop()
    finally:
        await server.stop()


class _RealClient:
    """把真 ``AsrClient`` 包一层，记录它收到的下行事件（测试断言用）。"""

    def __init__(self, url: str) -> None:
        from tests._voice_harness import AsrClient

        self.events: list[object] = []
        self._inner = AsrClient(url)

    async def connect(self, on_event) -> None:
        def _forward(event) -> None:
            self.events.append(event)
            on_event(event)

        await self._inner.connect(_forward)

    async def send_audio_frame(self, frame: bytes) -> bool:
        return await self._inner.send_audio_frame(frame)

    async def close(self) -> None:
        await self._inner.close()


@pytest.mark.asyncio
async def test_ws_url_carries_token_when_host_provides_one(offline_backend, monkeypatch):
    """宿主给了服务基址与令牌 → 扩展拼出的 WS 地址带 ``?token=``。"""
    monkeypatch.setattr(shared_recording, "probe_backend", lambda **_: ProbeResult(True, "sounddevice"))

    class _Context:
        api_base_url = "https://broca.example.com"
        auth_token = "jwt-abc"
        contributions = None

        def notify(self, message, severity="info"):
            pass

    class _Contributions:
        def __init__(self) -> None:
            self.registered: dict[str, object] = {}

        def component(self, token, implementation):
            self.registered[token] = implementation
            return None

    context = _Context()
    context.contributions = _Contributions()
    extension.activate(context)
    factory = context.contributions.registered["AudioInput"]
    widget = factory()
    assert "wss://broca.example.com/api/asr/stream?token=jwt-abc" == widget._asr_url


@pytest.mark.asyncio
async def test_build_asr_url_normalises_base():
    """基址带不带 ``/api``、http/https 都拼成同一个 WS 地址。"""
    from tests._voice_harness import build_asr_url

    assert build_asr_url("http://127.0.0.1:9001") == "ws://127.0.0.1:9001/api/asr/stream"
    assert build_asr_url("http://127.0.0.1:9001/api") == "ws://127.0.0.1:9001/api/asr/stream"
    assert build_asr_url("https://h") == "wss://h/api/asr/stream"
    assert build_asr_url("") == ""


# ---------------------------------------------------------------------------
# AC4：无后端 / 权限被拒 → 安静降级
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_no_backend_means_no_mic_and_no_error(offline_backend, monkeypatch):
    """没有可用后端：不注册贡献、输入框没有麦克风、不提示、聊天照常可用。"""
    notices: list[tuple[str, str]] = []
    monkeypatch.setattr(
        shared_recording, "probe_backend", lambda **_: ProbeResult(False, "", "没有可用的录音后端")
    )

    class _Context:
        api_base_url = "http://127.0.0.1:9001"
        auth_token = ""

        class contributions:
            @staticmethod
            def component(token, implementation):  # pragma: no cover - 不应被调用
                raise AssertionError("不可用时不应注册 AudioInput")

        @staticmethod
        def notify(message, severity="info"):
            notices.append((message, severity))

    extension.activate(_Context())
    assert len(notices) == 1 and notices[0][1] == "warning", (
        f"不可用时应恰好提示一次 warning（计划：错误只在设置屏/状态栏提示一次）：{notices}"
    )
    assert "没有可用的录音后端" in notices[0][0]

    app = ChatInputApp(host=StubHost({}))
    async with app.run_test(size=(80, 30)) as pilot:
        await pilot.pause(0.05)
        assert not app.query("#voice-button"), "没有实现时输入框不该有麦克风"
        assert app.chat_input.query_one("#chat-input-field") is not None


@pytest.mark.asyncio
async def test_zero_frame_permission_denied_notice_once(offline_backend, monkeypatch):
    """权限被拒（设备在但帧全零）→ 判不可用并**只提示一次**，文案带原因。"""
    notices: list[tuple[str, str]] = []
    monkeypatch.setattr(
        shared_recording,
        "probe_backend",
        lambda **_: ProbeResult(
            False, "", "抓到的音频全是静音（未获得麦克风授权或设备无输入）"
        ),
    )

    class _Context:
        api_base_url = ""
        auth_token = ""
        contributions = None

        @staticmethod
        def notify(message, severity="info"):
            notices.append((message, severity))

    extension.activate(_Context())
    assert len(notices) == 1, f"应当只提示一次，实际 {notices}"
    message, severity = notices[0]
    assert "语音输入不可用" in message and "未获得麦克风授权" in message
    assert severity == "warning"


# ---------------------------------------------------------------------------
# AC5：离开页面即停、返回可再录、两次识别两段文本
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_leaving_chat_stops_recording_and_releases_device(offline_backend):
    """录音中卸载输入框 → 采集立即停止且设备被释放。"""
    source = FakeSource()
    client = FakeAsrClient()
    app = ChatInputApp(host=StubHost({"AudioInput": lambda: _make_mic(source=source, client=client)}))
    async with app.run_test(size=(80, 30)) as pilot:
        await pilot.pause(0.05)
        chat = app.chat_input
        await _open_mic(pilot, chat.query_one("#voice-button").parent)
        assert source.active and client.connected

        chat.remove()
        assert await wait_until(lambda: not source.active), "离开页面后录音仍在继续"
        assert source.stop_count == 1
        assert await wait_until(lambda: client.closed), "离开页面后 ASR 连接没有关闭"


@pytest.mark.asyncio
async def test_returning_after_leave_allows_recording_again(offline_backend):
    """返回 chat → 麦克风重新出现且能再录（新 widget，不复用已卸载的实例）。"""
    from broca_tui.widgets.input.chat_input import ChatInput

    source = FakeSource()
    client = FakeAsrClient()
    app = ChatInputApp(host=StubHost({"AudioInput": lambda: _make_mic(source=source, client=client)}))
    async with app.run_test(size=(80, 30)) as pilot:
        await pilot.pause(0.05)
        old = app.chat_input
        await _open_mic(pilot, old.query_one("#voice-button").parent)
        old.remove()
        assert await wait_until(lambda: not source.active)

        fresh = ChatInput(id="chat-input-2")
        await app.mount(fresh)
        await pilot.pause(0.05)
        assert fresh.query("#voice-button"), "返回后没有重新挂上麦克风"
        await _open_mic(pilot, fresh.query_one("#voice-button").parent)
        mic = fresh.query_one("#audio-input")
        assert mic.is_recording
        assert source.start_count == 2


@pytest.mark.asyncio
async def test_two_consecutive_recognitions_append_two_distinct_chunks(offline_backend):
    """连续两次 final 得到两段文本，同一句不重复插入。"""
    client = FakeAsrClient()
    app = ChatInputApp(host=StubHost({"AudioInput": lambda: _make_mic(source=FakeSource(), client=client)}))
    async with app.run_test(size=(80, 30)) as pilot:
        await pilot.pause(0.05)
        chat = app.chat_input
        await _open_mic(pilot, chat.query_one("#voice-button").parent)

        client.emit("final", text="第一句")
        await pilot.pause(0.05)
        client.emit("final", text="第二句")
        await pilot.pause(0.05)

        assert chat._get_input_value() == "第一句第二句", chat._get_input_value()


@pytest.mark.asyncio
async def test_token_register_and_undo_adds_and_removes_mic(offline_backend):
    """运行期启停扩展：注册 → 麦克风出现；撤销 → 立刻消失；再注册 → 只有一份。"""
    from broca_tui.plugins.registry import ComponentRegistry

    registry = ComponentRegistry()
    source, client = FakeSource(), FakeAsrClient()
    factory = lambda: _make_mic(source=source, client=client)  # noqa: E731 - 测试内联工厂
    app = ChatInputApp(host=RegistryHost(registry))
    async with app.run_test(size=(80, 30)) as pilot:
        await pilot.pause(0.05)
        assert not app.query("#voice-button"), "扩展还没注册就不该有麦克风"

        handle = registry.register("AudioInput", factory, owner="voice-input")
        assert await wait_until(lambda: bool(app.query("#voice-button"))), (
            "扩展晚激活后麦克风没有出现（说明只读了一次实现，没有订阅）"
        )

        handle.dispose()
        assert await wait_until(lambda: not app.query("#voice-button")), (
            "扩展被停用后麦克风没有消失"
        )

        registry.register("AudioInput", factory, owner="voice-input")
        assert await wait_until(lambda: len(app.query("#voice-button")) == 1)
        assert len(app.query("#voice-button")) == 1, "再启用后出现了不止一份麦克风"

        # 卸载输入框 → 订阅撤销（不留幽灵回调）
        app.chat_input.remove()
        await pilot.pause(0.05)
        assert registry.subscriber_count("AudioInput") == 0


@pytest.mark.asyncio
async def test_mic_appears_when_extension_activated_before_input_mounts(offline_backend):
    """**生产时序**：扩展在 App 启动时先激活，输入框等用户进会话才挂载 → 麦克风必须在。

    回归的是 ``ComponentRegistry.subscribe()`` 不回放当前实现的老 bug：那时
    「先激活后挂载」订阅完就永远等不到通知，用户看到的是「申请了麦克风权限但没有麦克风
    图标」。测试里刻意**先** ``register``（模拟启动期 activate），**后**才 ``run_test``。
    """
    from broca_tui.plugins.registry import ComponentRegistry

    registry = ComponentRegistry()
    source, client = FakeSource(), FakeAsrClient()
    factory = lambda: _make_mic(source=source, client=client)  # noqa: E731 - 测试内联工厂
    registry.register("AudioInput", factory, owner="voice-input")

    app = ChatInputApp(host=RegistryHost(registry))
    async with app.run_test(size=(80, 30)) as pilot:
        await pilot.pause(0.05)
        assert app.query("#voice-button"), (
            "扩展先激活、输入框后挂载时麦克风没有出现（subscribe 没有回放当前实现）"
        )
        assert len(app.query("#voice-button")) == 1


def test_component_subscribe_replays_current_implementation():
    """``subscribe()`` 立即用当前实现回调一次（没有实现时回调 ``None``）。"""
    from broca_tui.plugins.registry import ComponentRegistry

    registry = ComponentRegistry()
    seen: list[object | None] = []
    registry.subscribe("AudioInput", seen.append)
    assert seen == [None], "没有实现时应当回放 None"

    factory = object()
    handle = registry.register("AudioInput", factory, owner="voice-input")
    assert seen == [None, factory], "注册后应当通知当前实现"

    late: list[object | None] = []
    registry.subscribe("AudioInput", late.append)
    assert late == [factory], "晚到的订阅者必须立刻拿到已就位的实现"

    handle.dispose()
    assert seen[-1] is None and late[-1] is None, "撤销后应当回放 None"
