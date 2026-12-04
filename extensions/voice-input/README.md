# 语音输入扩展（`voice-input`）

麦克风录音 → 流式 ASR 识别。**Web 与 VS Code webview 共用同一份组件**：宿主有原生 ASR
就用宿主的（VS Code），否则用本扩展自带的 Web 实现（`AsrClient` + `AudioRecorder`）。

本扩展负责的功能整体（Phase 3 迁移完成后的边界）：

| 部分 | 位置 |
|---|---|
| 麦克风按钮 / 转写状态条 / 错误提示 | `src/frontend/AudioInput.vue`（注册为 `@broca/ui` 的 `AudioInput` 组件 token） |
| 适配器选择（宿主 ASR 优先） | `src/frontend/adapter.ts` |
| ASR WebSocket 客户端 | `src/frontend/asrClient.ts` |
| 浏览器音频采集（16k / Int16 / 单声道） | `src/frontend/audioRecorder.ts`（AudioWorklet 源码内联成 Blob URL） |
| 流式识别 | `backend/asr_service.py`（Sherpa-ONNX 懒加载单例） |
| ASR 参数配置 | `backend/asr_config.py` → `~/.broca/configs/extensions/voice-input/configs.json` |
| REST + WS 路由 | `backend/extension.py` |

## 组件契约（`AudioInput`）

- props：`disabled`（输入框禁用 / busy）、`runnerAlive`（进程是否在运行）
- emits：`text`（final 或已提交的残句，父组件追加到输入框）、`recording`（录音状态）
- expose：`commitAndStop()`（先把残句 emit 出去，再释放采集）、`stop()`（**只**释放采集）

三条不可回退的 UX：

1. **按钮始终渲染**。`disabled` 时 `title` 说明原因：`进程未运行` /
   `当前环境不支持语音输入（未检测到可用音频采集）` / `当前环境不支持语音输入` /
   `点击开始语音输入` / `点击停止录音`。
2. 识别出错 → 状态条出现 `role="alert"` 文案 + ✕ 关闭。
3. 卸载或被撤销 token → `stop()` 恰好调用一次，之后不再 emit（否则浏览器麦克风常亮）。

两条踩过的坑（回归用例已锁定）：

- **`stop()` 只释放采集，不注销订阅。** `adapter.onEvent()` 的 detach 是「永久退订」，写进 `stop()`
  会让第二次录音收不到任何服务端事件（表现为「能进录音态，但一直只显示正在聆听…」）。订阅只在
  `onUnmounted` 退订一次；识别出错（WS 掉线）时则要连采集一起释放，否则麦克风常亮且下次
  `start()` 会被适配器的 `started` 判据挡住。
- **Web 采集的 `stop()` 真的停掉 `MediaStream` tracks。** 以前为了「下次复用」故意留着 live track，
  结果关掉录音后浏览器 tab 一直显示录音中。既然权限是按 origin 记住的，重新 `getUserMedia`
  并不会重复弹窗，所以释放麦克风更划算。

## 配置（唯一来源）

`~/.broca/configs/extensions/voice-input/configs.json`（与 `configs.json` 同目录的 `extensions/<id>/`）：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `model_dir` | `~/.broca/models/asr` | 模型根目录 |
| `model_name` | `sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30` | 模型子目录名 |
| `num_threads` | `0` | `0` = 按 CPU 核心数推导 |
| `provider` | `cpu` | ONNX Runtime execution provider |
| `sample_rate` | `16000` | 流式模型固定 16 kHz |
| `decoding_method` | `modified_beam_search` | 或 `greedy_search`（写错会退回默认值并 warning） |
| `noise_gate_rms` | `0.005` | 低于该 RMS 的帧当静音；`0` 关闭 |

改完**重启后端**生效（配置在模型首次加载时读取一次；`GET /api/voice-input/status` 回报的是当前文件值）。

### 迁移说明：`BROCA_ASR_*` 环境变量已移除

旧实现头注释声称 `BROCA_ASR_MODEL` / `BROCA_ASR_DECODING` / `BROCA_ASR_NOISE_GATE`
优先于配置。**这些环境变量现在完全不生效** —— 扩展配置文件是唯一来源。
若你的部署仍设置它们，后端启动时会打印一条 warning 指路 `voice-input/configs.json`，其余行为不变。
核心 `configs.json` 的 `asr` 分组与设置页的「语音识别」面板也一并移除。

## 端点

| 端点 | 说明 |
|---|---|
| `GET /api/voice-input/status` | `{model_name, decoding_method, noise_gate_rms, model_dir, model_present, loaded, config_path}` |
| `WS /api/asr/stream` | 上行 16-bit LE PCM 帧；下行 `status` / `partial` / `final` / `error` |

`/api/asr/stream` **不带** `backend.prefix`：`ws_router` 固定挂 `/api`（客户端硬编码了这条路径，
见 `broca-vscode/src/extension/asrClient.ts` 与 `@broca/protocol` 的 `ASR_STREAM_PATH`）。

鉴权：loopback 放行；远端必须带 `?token=<jwt>`（`ws_router` 不带 `verify_token`，
HTTPBearer 与 WebSocket 握手不兼容）。

## 依赖

- `sherpa-onnx` / `onnxruntime`：后端主依赖（`broca-web/backend/pyproject.toml`），未装时本扩展
  的 WS 端点会在加载模型时报错并回 `{"type":"error"}`。
- 模型文件不在仓库里，需要放到 `model_dir`（`encoder*.onnx` / `decoder*.onnx` /
  `joiner*.onnx` / `tokens.txt`）。

## 停用即消失

扩展被停用（`extensions.json` → `{"voice-input": {"enabled": false}}`）后：

- 前端：`AudioInput` token 不会被注册 → `ChatInput` 渲染 `data-testid="voice-hidden"` 占位，
  页面上没有麦克风。**不需要刷新页面**：`ComponentRegistry` 的 token 订阅是响应式的
  （`useComponentToken` + register/unregister 的 revision bump）；录音中被停用会先 `stop()`
  再卸载，麦克风指示灯立刻熄灭、`WS /api/asr/stream` 关闭。
- 后端：`ws_router` / `router` 在停用的瞬间被摘掉 → `/api/asr/stream` 与 `/api/voice-input/status`
  立即 404。**无需重启后端**：`PUT /api/extensions/voice-input` 在运行期装卸，响应恒带
  `restartRequired: false`（装载失败时 `applied: false` + `error`；前提是单进程后端）。

## 排障

| 症状 | 原因 / 处理 |
|---|---|
| 页面上没有麦克风 | 扩展被停用了（设置 → 扩展）→ `PUT /api/extensions/voice-input {enabled:true}` 后刷新；或宿主没把 `extensions`/`registry` 传给 `createBrocaPlugin`（见 `docs/frontend-extension-development.md` §6.5 的三条推论） |
| 麦克风在但 `disabled`，`title` 说「进程未运行」 | 目标会话的 runner 没起来（`runnerAlive=false`）；先发一条消息让 runner 起来 |
| `title` 说「当前环境不支持语音输入」 | 宿主没有 `nativeAudio` 能力且浏览器拿不到 `getUserMedia`（非 HTTPS/非 localhost、或无音频设备） |
| 点了没反应 / 一直「正在聆听…」 | `WS /api/asr/stream` 没连上：远端访问必须带 `?token=<jwt>`（loopback 免 token）；后端日志看 `broca.asr.ws` |
| 第一次能识别，停止后再点只显示「正在聆听…」 | 已修：`stop()` 曾顺手注销了适配器订阅（`AudioInput.vue`），第二次录音的服务端事件全被丢弃；现在订阅只在卸载时退订 |
| 关掉录音后浏览器 tab 还显示录音中 | 已修：`AudioRecorder.stop()` 现在会 stop 掉 `MediaStream` tracks（以前为了复用故意留着 live track） |
| `GET /api/voice-input/status` → `model_present:false` | 模型没放对位置：`model_dir`/`model_name` 拼出的目录里必须有 `encoder*.onnx`/`decoder*.onnx`/`joiner*.onnx`/`tokens.txt` |
| 说一句话要等 1~3 秒才出字 | `status.loaded:false` = 本进程首次加载模型，属正常冷启动 |
| 识别结果多字 / 把环境噪音转出来 | 调大 `noise_gate_rms`（例如 `0.01`）；`0` 关闭噪声门 |
| 设了 `BROCA_ASR_*` 但没生效 | **已定案移除**：只认 `voice-input/configs.json`；后端启动日志会打一条 warning 指路 |
| 设置页找不到「语音识别」分组 | 已随扩展迁出核心（`configs.json` 没有 `asr` 键），调参改 `voice-input/configs.json` 后重启后端 |

## 验收命令

```bash
# 前端单测（包级 vitest.config.ts；51 用例）
pnpm --filter @broca/ext-voice-input test
# 同一批用例走根配置（CI 用的那份，project 名 ext-voice-input）
npx vitest run --config vitest.config.ts --project ext-voice-input
# 后端单测（含 ws_router 挂载、鉴权、env 失效、配置落盘）
poetry run pytest extensions/voice-input/backend/tests -q
# 运行中的后端（dev 端口 9001）
curl -s localhost:9001/api/voice-input/status | jq
```

真实麦克风演示（需要人工）：打开聊天页 → 点麦克风 → 说「你好」→ 输入框出现文字 →
再点一次停止 → 说「测试」→ 等待片刻，残句应落到输入框。
