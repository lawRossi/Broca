# TUI 语音输入（voice-input 扩展）

> 对应计划 `plans/tui-modular-plugin-refactor-plan-20261212.md` 的 **Task 4.2**（G4 / F2·F3·F4·F5·F6·F7·F10·F11）。
> Web / VS Code 的实现见 `extensions/voice-input/src/frontend/`，本文件只写 **TUI 侧**独有的三件事：
> ①终端里怎么录音（能力探测与降级）、②ASR 协议在终端侧怎么落地、③麦克风按钮与输入框的时序契约。

## 1. 分层

| 文件 | 职责 | 是否依赖 Textual |
|---|---|---|
| `extensions/voice-input/tui/recording.py` | 录音端口的契约（`RecordingPort`）、一次性能力探测（`probe_backend`）、按探测结果装配（`build_source`） | 否 |
| `extensions/voice-input/tui/recording_sources.py` | 三个实现：`SoundDeviceSource`（PortAudio 回调）、`CommandSource`（`ffmpeg`/`arecord`/`sox` 子进程）、`PcmFileSource`（PCM 文件当麦克风） | 否 |
| `extensions/voice-input/tui/asr_client.py` | ASR WebSocket 客户端 + `build_asr_url`（基址→ws/wss、带 token） | 否 |
| `extensions/voice-input/tui/audio_input.py` | `MicButton` 麦克风按钮 + 状态条；把采集线程的帧桥到事件循环；`partial`/`final` 语义 | 是 |
| `extensions/voice-input/tui/extension.py` | `activate(context)`：探测 → 可用才注册 `AudioInput` 贡献 | 否 |

**为什么录音层完全不碰 Textual**：它要能在「没有事件循环的机器上」单独被测（`broca-tui/tests/test_voice_recording.py`），
也让「无麦克风跑通整条链路」成为可能 —— 把 `source_factory` 换成 `PcmFileSource` 就行。

## 2. 能力探测（为什么必须抓帧，而不只是枚举设备）

优先级：`sounddevice`（Python 录音库）→ `ffmpeg` → `arecord` → `sox`（`shutil.which` 找第一个可用者）。

**两条判据**（缺一条就会出「录完什么都没发生」）：

1. **能抓到帧**，且
2. **帧不全是零** —— macOS 上「麦克风权限被拒」的典型形态是：设备照旧枚举成功、`open` 也成功，
   但每一帧都是静音。只看「库能导入 / 设备能打开」会给出假绿，用户看到的是「录音中…然后什么都没有」。

其它细节：

- 探测**总预算 1.5s**（硬超时），单后端 0.2s 抓帧 + 0.5s 冷启动余量；超时即判不可用，启动不会卡死；
- 结果**缓存在模块级**（`reset_probe_cache()` 是唯一的重置入口）；
- 探测**永不抛异常**：库导入失败、PATH 异常、平台差异（Windows 无 `arecord`/`sox`）一律降级成
  `ProbeResult(available=False, reason="...")`。

## 3. 降级行为（安静，且只说一次）

| 情形 | 表现 |
|---|---|
| 没有任何可用后端 | `activate()` **不注册** `AudioInput` 贡献 → 输入框**没有麦克风**；只在状态栏/设置屏提示**一次** warning（不弹窗） |
| 有设备但权限被拒（帧全零） | 同上，`reason` 写明「未获得麦克风授权或设备无输入」 |
| 探测期间 TUI 启动 | 探测在 `activate()` 里同步跑（最长 1.5s），只在启动那一次付出这个代价（结果被缓存） |
| **首次运行**（系统授权弹窗） | 弹窗期间帧全是零 → 判「不可用」+ 提示一次，并且**结果缓存在本进程**；授权后**重启一次 TUI** 才会出现 🎤（提示文案写明了「授权后需重启 TUI」） |
| 录音中途 ASR 断开 / 未就绪 / 上行失败 | 立刻停采集、清 `partial`、状态条给出原因，界面回到**可发送态**（不停在「录音中」） |

「停用扩展 = 麦克风消失」由**贡献点本身**承担：`ChatInput` 订阅 `AudioInput` token，
扩展被停用 → 实现被撤销 → 麦克风 widget 被拆掉；核心没有任何 `if extension_id ==
"voice-input"` 的分支（见 `broca-tui/tests/test_plugin_discovery.py::test_core_has_no_per_extension_branch`）。

## 4. ASR 协议（逐字照后端，不要「优化」）

- **地址**：`<基址>/api/asr/stream`。`ws_router` **不吃** `extension.json` 的 `backend.prefix`，
  它固定挂 `/api`；这条路径被 Web、VS Code 扩展宿主与本端三处硬编码。
  `http://` → `ws://`、`https://` → `wss://`；基址已带 `/api` 不会重复拼。
- **鉴权**：loopback 免 token；远端必须 `?token=<jwt>`（后端自己校验，因为 WebSocket 握手
  与 `HTTPBearer` 不兼容）。TUI 的令牌来自宿主注入的 `context.auth_token`（本机默认为空）。
- **上行**：先发文本帧 `{"type": "config", "sample_rate": 16000}`，随后是
  **16 kHz / 单声道 / s16le** 的二进制帧；终端侧按 100ms 一帧（3200 字节）切。
  `ready` 之前送出的帧会被本端**静默丢弃**（与 Web 的 `if (open && ready)` 一致），
  服务端在 `ready` 前也不处理音频。
- **下行**：`{"type":"status","state":"loading"|"ready"}`、`partial`、`final`、`error`。
  **`partial` 只做状态条回显，`final` 才追加进草稿**；`final` 之后清空 `partial`，
  避免同一句被重复插入。
- **连接策略**：连接超时 10s；断线最多重连 3 次、间隔 3s；只有连接**稳定存续 5s**
  才把重试预算清零（否则「连上就断」的抖动链路永远不封顶）。

## 5. 与输入框的时序契约

| 时机 | 行为 |
|---|---|
| 点麦克风 | `probe → connect(ASR) → source.start()`；采集在独立线程/子进程，帧只经 `loop.call_soon_threadsafe` 进有界队列（满了丢帧，实时音频宁可丢也不积压） |
| 收到 `final` | 追加到草稿**末尾**，原有草稿保留，光标移到末尾 |
| 点发送 / 回车 | **先收尾当前识别**（残句落进草稿）再发送 —— 与 Web `commitAndStop()` 同义 |
| 再点一次麦克风 | 收尾（残句落地）后释放采集 |
| 离开页面 / 切会话 | `MicButton.on_unmount` **同步**停采集（不排任务，避免「卸载后 worker 被拒 → 麦克风常亮」），再异步关连接 |
| 返回页面 | 新的 `MicButton` 实例（Textual widget 不能复用），可再次录音 |

## 6. 怎么在没有麦克风的机器上验证

```bash
cd <repo> && source venv/bin/activate
PYTHONPATH=broca-tui python -m pytest broca-tui/tests/test_voice_recording.py -q      # 录音能力层（17 条）
PYTHONPATH=broca-tui python -m pytest broca-tui/tests/test_plugin_voice_input.py -q   # 插件/整链（15 条）
```

整链用例的做法（`test_full_chain_with_pcm_source_against_local_ws_server`）：

1. 写一段 2s 的 16k 单声道 s16le 正弦波 PCM 当「麦克风」；
2. 把 `source_factory` 换成 `PcmFileSource(pcm, realtime=True)`；
3. 测试内起**真的** aiohttp WebSocket 服务端（绑 `127.0.0.1:0`，临时端口，不碰生产 9000/6868），
   实现 `/api/asr/stream` 的同一协议；
4. 断言**服务端手里**的证据：第一帧文本必须是 `{"type": "config", "sample_rate": 16000}`，
   其后每个二进制帧都是 3200 字节；服务端回 `partial` + `final` 后，草稿里只有 `final`。

## 7. 已知限制

- 真实麦克风与真实系统授权**不在自动化范围**（agent shell 无 TTY、无设备授权）；
  「权限被拒 → 全零帧 → 降级」用假后端覆盖了判据逻辑，但真机形态仍需人工过一遍
  （验收清单在 `reports/tui-refactor-acceptance-*.md` 的人工项里）。
- `sounddevice` 是**可选**依赖（`pip install broca-tui[voice]`）；没装时自动走外部命令，
  外部命令也没有就安静降级 —— 不会因为「少装一个包」把 TUI 启动搞崩。
