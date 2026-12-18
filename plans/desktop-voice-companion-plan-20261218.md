# 桌面语音交互悬浮球应用 计划

## 概述
- **目标**：实现一个独立的桌面语音交互应用，启动后在桌面以半透明浮动球形式呈现。可选择 session 和 agent（默认 main-agent）。agent 未连接时呈现红色，没有语音时绿色，正在说话时蓝色并展示波形。集成 VAD 实时录音，默认 400ms 切断，默认自动发送，可配置成按 Enter 后再发送；非自动发送时识别文本拼接累加，可一键清除。接收到 agent 实时消息后进行简略展示（工具调用、思考、回复），可配置成不展示。最后一个回复可配置要不要 TTS 播放。agent 的运行状态（未连接 / 运行中 / 暂停 / 空闲）需单独呈现，并与前面说的球色状态（红/绿/蓝）区分开。另外也要能向选中 agent 发送打断（abort）。并可通过一个**配置弹窗**统一管理上述各项配置（后端地址、VAD 阈值、发送模式、消息展示开关、TTS 开关、窗口位置等）。
- **背景**：仓库已有 Broca 后端（REST + Socket.IO + ASR WebSocket）与 Web / TUI / VS Code 客户端，但都是"页面/终端里操作"。用户希望有一个脱离浏览器、常驻桌面的轻量语音入口。
- **约束条件**：
  - 跨平台（macOS / Windows / Linux），先以 macOS 验证。
  - 不要求改动后端：复用现有 `GET /api/session/sessions`（默认分页 `skip=0, limit=20`）、`GET /api/session/{session_id}/agents`、Socket.IO（默认 `localhost:6666`）、`WS /api/asr/stream`（要求 `voice-input` 扩展已启用并加载，否则端点不存在）。
  - 技术栈定为 **Electron + Vite + TypeScript**（用户已确认"考虑跨平台"，见下方决策说明）。
  - 本期只支持本机 loopback（REST / ASR WS 均有 loopback 免鉴权；Socket.IO 层无鉴权实现）。远端连接与 token 不在本期（见非目标）。
- **非目标**：
  - 不修改 / 不重启任何后端组件与 `voice-input` 扩展（只作为 `/api/asr/stream` 的消费方）。→ 回归由既有后端测试继承。
  - 不做多个 session 同时监听、不做编排/crew 视图、不做历史消息浏览/撤销/重做/文件上传。
  - 不做登录 UI；本期仅本机 loopback，远端连接与 token 不在本期（Socket.IO 层无鉴权实现，ASR WS 远端需 `?token=`）。
  - 本期只保证 `pnpm` 安装后 dev/本地启动可运行，不做安装包打包、代码签名与自动更新。
  - 本期不承诺 Windows / Linux 实机验收（结构保证可用，实机验证后续继承）。
  - 不实现本地 ASR 模型；识别统一走后端 `/api/asr/stream`。

## 目标契约（Goal Contract）

| # | 触发条件 | 可观测结果 | 判定口（谁做哪个操作、看到什么） | 可达性（靠什么实现 / 最大未知） |
|:-:|---|---|---|---|
| G1 | 应用启动、连接状态变化、麦克风有/无语音 | 桌面出现半透明悬浮球；按状态显示 红（agent 未连接）/ 绿（已连接且无语音）/ 蓝+波形（正在说话） | 验收人：启动应用看到半透明球；对着麦克风说话看到蓝色与波形；断开 agent（或后端不可达）看到红色 | Task 1.1 / 1.2 / 2.1；最大未知：透明无边框窗口在各平台的呈现与 VAD 说话态驱动 |
| G2 | 应用启动后选择会话与 agent，及 agent 状态变化 | 能列出并选择 session 与 agent（默认选中 role=main-agent）；并**以独立于球色的视觉通道呈现 agent 运行状态四态（未连接 / 运行中 / 暂停 / 空闲）** | 验收人：打开选择面板选会话→看到其 agent 列表且 main-agent 默认高亮；同一 agent 分别处于 未连接/运行中/暂停/空闲 时徽标逐一正确显示，且不借用球色表达 | Task 1.2 / 1.3；最大未知：默认 agent 判定口径（role 而非名称）、切换退订、`paused`/`disconnected` 无专用实时事件只能靠轮询（有延迟） |
| G3 | 对麦克风说话 / 需要打断运行中的 agent | VAD 在静音 400ms（可配）判定说完；识别文本按发送模式自动发送或累加待 Enter 发送；可一键清除；并**可向选中 agent 发送打断（abort）** | 验收人：说一句话→自动模式下后端会话出现该用户消息；改为手动模式后说两段→文本区累加→按 Enter 才发送→点清除清空；agent 运行中触发打断→其当前执行被中止 | Task 2.1 / 2.2 / 2.3 / 2.4；最大未知：本地 VAD 与后端 `/api/asr/stream` 内置 VAD 的衔接、abort 指令的路由契约 |
| G4 | 选中 agent 产生实时消息 | 简略展示工具调用 / 思考 / 回复；可配置不展示；不串入其它会话/agent 消息 | 验收人：让 agent 调工具/思考/回复→面板分别简略出现；关闭展示开关→不再出现 | Task 3.1；最大未知：`agent_response` 分片按 `index` 拼装成完整消息的时序、与 `tool_call` 消息的交织顺序 |
| G5 | agent 给出回复（最后一条）/ 朗读进行中用户真实开口 | 配置开启时用系统语音朗读最后回复，关闭时不朗读；**朗读中用户开口即被打断（播报可打断 / barge-in）**；**朗读声不被麦克风回采致自问自答（回音消除）** | 验收人：开 TTS→让 agent 回复→听到朗读→朗读中途开口说话→朗读立即停止且这次开口仍被识别/发送；关 TTS→不再朗读；朗读时对着麦克风**不出声**（只有 TTS 声）→球不闪蓝、不产生待发送文本 | Task 3.2（+Task 2.1 的 AEC 采集约束）；最大未知：跨平台系统 TTS 可用性、各平台/设备 AEC 的回声抑制效果 |
| G6 | 打开配置弹窗修改任一配置项 | 弹窗列出并可修改全部可配置项（后端地址、VAD 阈值、发送模式、消息展示开关、TTS 开关与音色、窗口位置等）；保存后写入 `~/.broca/desktop-voice/config.json` 并即时生效，重启后保留 | 验收人：打开配置弹窗→改 VAD 阈值 800ms 保存→下次说话按约 800ms 切段；关 TTS 开关保存→不再朗读；重启应用后弹窗仍显示改后的值 | Task 1.4（弹窗）/ 2.1、2.3、3.1、3.2（各配置消费者）；最大未知：渲染/主进程配置同步与即时生效 |

> 目标数 6 超出默认的 ≤5：本应用含「呈现 / 选择与状态 / 语音输入与发送 / 消息展示 / 播报 / 配置管理」6 个相互独立、无法合并的可观测行为——配置管理横跨全链路（不属于任何单一语音流程），其余每条也各有一处用户可见的独立判定口，合并会导致一个 AC 同时服务两个 `G#`。已把球色不再在 G2 重复、整段归 G1。

**端到端验收脚本**（操作序列，不写命令）：启动应用 → 看到半透明悬浮球（未连接=红）→ 打开选择面板选会话，main-agent 默认选中 → 状态徽标显示 agent 当前运行状态（如「空闲」）→ 连上球变绿 → 开启自动发送 → 对麦克风说「你好」并在 400ms 内不说话 → 球变蓝+波形，静音达 400ms 后球回绿，识别文本自动发给 main-agent → 后端会话出现该用户消息且 agent 徽标短暂显示「运行中」（处理完回「空闲」）→ agent 调工具/思考/回复时面板依次简略出现 → 开启 TTS 时听到最后回复被朗读 → 切换到「按 Enter 发送」→ 说两段话 → 文本区累加 → 按 Enter 才发送 → 点清除按钮文本清空 → 关掉消息展示开关后再触发 agent 消息 → 面板不再出现 → 在 agent 运行中触发打断 → agent 当前执行被中止、徽标回「空闲」→ 打开配置弹窗，把 VAD 阈值改成 800ms 并保存 → 再次说话要到约 800ms 静音才切段；关 TTS 开关保存后再让 agent 回复 → 不再朗读；重启应用后配置弹窗仍显示改后的值。

## 风险与失效模式

| `G#` / `F#` | 破法（谁、在哪个操作下、看到什么错） | 拦截点 | 去向 |
|:-:|---|---|---|
| G1 / F1 | 透明窗口在某平台不透明 / 有黑边 / 无法拖动 | Task 1.1 | AC |
| G1 / F2 | 状态优先级错：说话时 agent 断开仍蓝；未连接时显示绿 | Task 1.2、Task 2.1 | AC |
| G1 / F3 | 常驻置顶抢焦点，挡住正常操作 | Task 1.1 | AC（不抢焦点）+ 非目标（不做全局热键） |
| G1 / F4 | 窗口位置越界：上次位置在外接屏/分辨率变小后落在可见区之外，球看不到也拖不回来（只能手改 config） | Task 1.1 | AC（启动时夹回可见区并可拖动） |
| G2 / F1 | 默认 agent 按名称匹配导致选错（真实口径是 `role=main-agent`） | Task 1.2 | AC |
| G2 / F2 | 切换会话后旧会话订阅未退订，仍收到旧会话消息 | Task 1.2 | AC |
| G2 / F3 | 只看 socket 连接判定"已连接"，agent 本身 `disconnected` 仍显示绿 | Task 1.2 | AC |
| G2 / F4 | 后端未启动（服务不可达）时应用白屏/崩溃 | Task 1.2 | AC（降级为红+提示，恢复自动重连） |
| G2 / F5 | agent 四态显示不全（如只显示连接与否、把 `paused` 显示成 `idle`） | Task 1.3 | AC（四态齐全，逐一可辨） |
| G2 / F6 | agent 状态与球色混用（用球色去表达 running/paused，和红/绿/蓝冲突） | Task 1.3 | AC（状态走独立视觉通道，不借用球色） |
| G2 / F7 | turn 结束后徽标仍停在「运行中」（DB 心跳滞后把 running 覆盖回来 / 未随事件复位） | Task 1.3 | AC（turn_start→运行中、turn_end→空闲；运行中不因心跳滞后误显空闲） |
| G2 / F8 | `paused`/`disconnected` 无专用事件，切换后长期不刷新 | Task 1.3 | AC（周期刷新能反映这两种状态） |
| G2 / F9 | 会话列表默认分页 20 条，超过 20 个会话时目标会话在该页之外选不到 | Task 1.2 | AC（翻页/关键词搜索可触达任意会话） |
| G2 / F10 | 会话里没有 role=main-agent 的 agent，默认选中无定义 | Task 1.2 | AC（明确退化到可用 agent 并提示） |
| G2 / F11 | 会话里一个 agent 都没有（或全被过滤）：默认选中/球色/发送/打断目标全无定义 | Task 1.2 | AC（未连接态 + 提示 + 入口禁用，不崩溃） |
| G3 / F1 | VAD 静音阈值不是 400ms，或不可配置 | Task 2.1 | AC |
| G3 / F2 | 识别文本只保留单段、未累加，或手动模式文本丢失 | Task 2.2 | AC |
| G3 / F3 | 一键清除后仍有残留，或清除后新文本仍拼在旧文本后 | Task 2.2 | AC |
| G3 / F4 | 自动模式下重复发送同一段，或根本没发出 | Task 2.3 | AC |
| G3 / F5 | 本地 VAD 切段后再送后端 ASR，后端 VAD 二次切段导致丢尾句/乱序 | Task 2.2 | AC（集成缝隙专项） |
| G3 / F6 | 极短噪声（低于最短语音时长）误触发蓝色/发送空文本 | Task 2.1、Task 2.3 | AC |
| G3 / F7 | 未授予麦克风权限时崩溃或静默无反应 | Task 2.1 | AC（降级提示） |
| G3 / F8 | 后端 ASR 模型未加载（首次 1~3s）或报错时无反馈 | Task 2.2 | AC（可见错误提示，不崩溃） |
| G3 / F9 | 打断指令未被后端接收/未中止执行（`command`/`receiver_id` 字段或路由不对） | Task 2.4 | AC（运行中打断后执行被中止、徽标回空闲） |
| G3 / F10 | agent 非运行状态误发 abort，或打断串到别的会话/agent | Task 2.4 | AC（仅运行中可触发、只影响当前选中会话） |
| G3 / F11 | 打断后后端返回错误时无反馈或崩溃 | Task 2.4 | AC（可见提示，不崩溃） |
| G3 / F12 | 远端配置下 ASR 连接被服务端以 1008 关闭（`/api/asr/stream` 只认 `?token=` query） | — | 非目标（本期仅 loopback，不做远端） |
| G3 / F13 | 首次安装跑不起来：新目录不在 pnpm workspace、electron 不在 allowBuilds 白名单、二进制未下载 | Task 1.1 | AC + 前置 spike |
| G3 / F14 | 无可用麦克风设备（非权限问题）只报权限错、无区分文案 | Task 2.1 | AC |
| G3 / F15 | 发送通道不可用（socket 未连/后端重启中）时，auto 模式识别文本静默丢失、无提示 | Task 2.3 | AC（文本不丢弃 + 提示 + 恢复后补发） |
| G3 / F16 | 录音中麦克风设备被拔掉/系统切换默认输入设备，采集流中断无反馈 | Task 2.1 | AC（球回非蓝 + 提示 + 不崩溃 + 可恢复） |
| G4 / F1 | 只展示回复，漏掉工具调用或思考（集合不完整） | Task 3.1 | AC（三类都要出现） |
| G4 / F2 | 关掉展示开关后仍弹出面板 | Task 3.1 | AC |
| G4 / F3 | 其它会话/其它 agent 的消息串进当前面板 | Task 3.1 | AC（按会话+选中 agent 过滤） |
| G4 / F4 | 同一条 agent 消息经两条投递路径（订阅通道 + 常驻 message 通道）到达，面板同一条出现两次 | Task 3.1 | AC（只挂一条投递路径，一条消息只出现一次） |
| G4·G5 / F4 | 同一条 agent 消息双投递 → TTS 同一段朗读两遍 | Task 3.1、Task 3.2 | AC（单条投递路径 + 去重） |
| G5 / F1 | TTS 开关关了仍朗读 / 开了不朗读 | Task 3.2 | AC |
| G5 / F2 | 朗读了工具调用/思考，或重复朗读 | Task 3.2 | AC（只读最后一条回复） |
| G5 / F3 | 运行环境无系统 TTS 语音时静默失败或崩溃 | Task 3.2 | AC（不崩溃 + 可见提示） |
| G5 / F4 | 朗读进行中又来了新回复 → 两段语音叠着念，听不清最后一条 | Task 3.2 | AC（新回复到达时中止上一段朗读） |
| G5 / F5 | 朗读声被麦克风回采 → 本地 VAD 把 TTS 当用户语音 → 球乱闪蓝 + 把 agent 自己的回复当用户消息发回去（自问自答反馈环） | Task 2.1、Task 3.2 | AC（`getUserMedia` 开 `echoCancellation`/`noiseSuppression`；朗读期间回采不触发 VAD/不发送） |
| G5 / F6 | 朗读中用户开口无法打断（半双工被锁死）；或打断逻辑被回采误触发致"自己的朗读把自己打断"自循环 | Task 3.2 | AC（用户真实开口立即中止朗读；AEC 生效时不因回声自打断；AEC 不可用时退化半双工并提示） |
| G6 / F1 | 弹窗里改了并保存后不生效（消费者仍读旧内存值，需重启） | Task 1.4 | AC（保存即广播，无需重启生效） |
| G6 / F2 | 弹窗改了但没写盘 / 重启后丢失 | Task 1.4 | AC（写入 config.json，重启保留） |
| G6 / F3 | 弹窗输入非法值（如 minSilenceMs 负数/非数字）导致崩溃或写入坏配置 | Task 1.4 | AC（拒绝或回落默认 + 可见提示） |
| G6 / F4 | 有的模块绕过唯一配置源自己另存一份，导致弹窗改的值不生效 | Task 1.4 | AC（全部配置读写都走 config.json + 统一广播） |
| G6 / F5 | 改了后端地址后已建立的连接（Socket.IO / 会话订阅 / ASR WS）仍指向旧地址，不重启不生效 | Task 1.4 | AC（改可用地址即时连新后端；不可达有提示并自动重连） |
| G6 / F6 | `config.json` 被手改损坏/缺键（或写盘半截）导致启动崩溃/白屏 | Task 1.1 | AC（回落默认值 + 提示 + 不覆盖用户文件） |
| — / F4 | 应用常驻后台时悬浮球重复点击导致多次采集/多连接 | Task 1.1、Task 2.1 | AC（单实例/幂等） |

## 相关材料
- 需求原文：用户本次提问（见"概述 · 目标"）。
- 实时协议与发送字段：`broca-web/frontend/src/platform/realtime.ts`（`sendUserMessage` 构造 `message_type=user_message`、`subscribe` 事件，`receiver_id` 为 agent_id）、`broca-web/frontend/src/platform/realtimeAdapter.ts`（`abort` → `sendCommand({command:'abort', receiverId})`；**注意其 `subscribe` 注释：会话映射到通用 `message` 频道处已有常驻投递路径，再挂一个会让每条消息处理两遍** → 本应用只挂一条投递路径）。
- 打断（abort）契约：`broca-tui/broca_tui/stores/chat/runner.py:57-66`（`command="abort", arguments={}, receiver_id=agent_id`）；`broca/agent.py:1170+`（`_on_command` 经 `command_manager` 分发 abort）；`broca/session_runner/runner.py:534`（`_handle_cmd_abort` 中止本会话内 agent）。已核对：Web/TUI 均以 `receiver_id=<agent_id>` 路由。
- 会话/agent 查询：`broca-web/backend/app/api/session.py`（router 前缀 `/session`，挂载 `/api` → 实际为 `GET /api/session/sessions`、`GET /api/session/{session_id}/agents`）；`get_sessions(skip=0, limit=20, keyword=...)` 默认分页 20 条，返回 `{sessions, total, skip, limit}`（可按 `keyword` 搜索）；`get_session_agents` 返回 `agent_id`/`role`/`agent_status`，`status` 为其别名（值 `idle/running/disconnected/paused`）。
- 默认 agent 判定：`broca-tui/broca_tui/stores/agent_store.py:138-141`（取 `role == "main-agent"`；无 main-agent 时退化为首个 agent）。
- Agent 状态语义：`packages/protocol/src/logic/agentStatus.ts`（`AgentStatus = 'idle' | 'running' | 'connecting' | 'disconnected'`；`mergeAgentStatuses` 把非 `running` 一律归一成 `idle`，**表达不了 `paused`/`disconnected`**，仅 `running→idle` 只由 `turn_end` 降级、子 Agent 豁免这条规则可借用 → **四态合并须新写，`paused`/`disconnected` 原样保留**）；`broca/session/models.py:443`（`agent_status` 字段）、`broca/agent.py:44`（`STATUS_PAUSED="paused"`）。已核对：协议层**没有**专门的 `paused` 实时事件，`paused`/`disconnected` 只能靠周期刷新 `GET /api/session/{session_id}/agents` 获取。
- ASR 协议与 VAD：`extensions/voice-input/backend/extension.py`（`WS /api/asr/stream`，上行 16k s16le PCM，`config`/`stop` 控制帧，下行 `status/partial/final/error`；远端鉴权只认 `?token=` query，loopback 免鉴权；端点随扩展启停，扩展停用即端点消失）、`asr_service.py`（`create_session` 每连接独立 VAD、`finish_session` flush 尾段）、`asr_config.py`（DEFAULTS：`vad_min_silence_ms=350`、`vad_min_speech_ms=250`、`sample_rate=16000`）。端点存在前提：`app/main.py:281-282`（`/api/asr/stream` 不再由核心装配，随扩展挂载）。
- 端口与配置：`configs/configs.json`（`socket_server_url=http://localhost:6666`、`api_server_url=http://localhost:9001`；开发态 7001/6666）。
- loopback 免鉴权：`broca-web/backend/app/main.py:62-66`（`verify_token` 依赖下 loopback 放行）、`app/api/auth.py:44-56`、`extensions/voice-input/backend/extension.py::_is_loopback`。
- 前端安装前置：`pnpm-workspace.yaml`（当前 `packages:` 只含 `packages/*`、`extensions/*`、`broca-web/frontend`、`broca-vscode`；`allowBuilds` 只含 `esbuild/msw/vue-demi` → 新增目录与 electron 安装二进制需一并纳入）。
- 扩展前端音频采集/ASR 参考实现：`extensions/voice-input/src/frontend/audioRecorder.ts`、`asrClient.ts`、`adapter.ts`（Electron 渲染层可直接借鉴其 PCM 转换与 WS 收尾逻辑；`adapter.ts:47-52` 把 `NotAllowedError→权限被拒`、`NotFoundError→未找到设备` 分成两套文案）。

> 定量声明出处：`vad_min_silence_ms=350`、`vad_min_speech_ms=250`、`sample_rate=16000` 来自 `asr_config.py` 的 `DEFAULTS`（本次核读）；端口 6666/9001 来自 `configs/configs.json`（本次核读）；会话默认分页 `skip=0, limit=20` 来自 `session.py::get_sessions` 签名（本次核读）；`vad-web` 默认静音阈值需在实现时确定为 400ms（用户需求）。均为读取核对所得，非记忆值。

## 总体方案

**技术选型（跨平台）**：Electron（自渲染 Chromium，三端音频采集 / wasm / 透明窗口行为一致）+ Vite + TypeScript，新增独立目录 `broca-desktop-voice/`。对比 Tauri（受各系统 webview 质量掣肘、Linux 音频不稳）与 Python/Qt（透明窗+实时音频最繁琐），Electron 在跨平台一致性上最稳，仅牺牲安装包体积。新目录需纳入 `pnpm-workspace.yaml` 并把 electron 加入 `allowBuilds` 白名单。

**进程与窗口结构**：
- 主进程：创建透明、无边框、`alwaysOnTop`、`setIgnoreMouseEvents` 按需穿透的悬浮球窗口（记住位置/尺寸），承载配置读写（`~/.broca/desktop-voice/config.json`）与 IPC 桥、窗口管理；单实例锁（TTS 仅在渲染进程 Web Speech 不可用时的 macOS 兜底，见下）。
- 渲染进程：悬浮球 UI（三态 + 波形 + 可展开的消息面板 + 选择面板 + **配置弹窗**）。麦克风采集、VAD、ASR 客户端、Socket.IO 客户端都在渲染进程（复用 `@broca/protocol` 类型与 `socket.io-client`）。配置变更经主进程广播到渲染进程各消费者，即时生效。

**状态机（球的颜色，唯一来源）**：
1. 若与后端未连通或选中 agent 状态为 `disconnected` → **红**（优先级最高）。
2. 否则若本地 VAD 处于"正在说话" → **蓝 + 波形**。
3. 否则 → **绿**。

> 球色只表达这三态（红/绿/蓝），**不携带** running/paused/idle 等 agent 运行状态。

**Agent 运行状态显示（独立于球色）**：在悬浮球旁/展开面板以**独立视觉通道**（状态徽标 + 文字）呈现选中 agent 的四态，与球色互不混用：
- 四态映射（唯一来源：后端 `agent_status` 字段，`broca/session/models.py:443`）：`disconnected` → 未连接，`running` → 运行中，`paused` → 暂停，`idle` → 空闲。
- 数据来源：初值与周期刷新取 REST `GET /api/session/{session_id}/agents` 的 `agent_status`；实时覆盖用会话事件 `turn_start` → 运行中、`turn_end` → 空闲。`paused` / `disconnected` **没有专用实时事件**，靠周期刷新获取（所以切换后可能存在一个刷新间隔的延迟）。
- 防滞后（实现约束）：**四态合并须新写**——不得直接套用 `mergeAgentStatuses`（它把非 `running` 归一成 `idle`，表达不了 `paused`/`disconnected`）；只借用其一条规则：`running → idle` 的降级只认 `turn_end`，不被 DB 心跳滞后的 `idle` 提前覆盖；`paused`/`disconnected` 必须原样保留；子 Agent 不受此保护。
- 与 G1 的关系：`disconnected` 同时体现在球色（红）与徽标（未连接）；`running`/`paused`/`idle` 只由徽标表达，球色仍只随语音在绿/蓝间切换。

**VAD / 录音链路**：渲染进程用 `getUserMedia` 采集 16k 单声道，采集约束**开启 `echoCancellation: true` + `noiseSuppression: true`**（回音消除——TTS 朗读声经扬声器回采进麦克风时被抑制，避免本地 VAD 把 agent 自己的话当用户语音触发蓝/发送回环，G5/F5）；本地 VAD（Silero-VAD wasm，优先 `@ricky0123/vad-web`）实时判定语音起止，`minSilenceDurationMs` 默认 **400ms、可配**（读 `vad.minSilenceMs`），阈值/最短语音读 `vad.threshold`/`vad.minSpeechMs`；`onSpeechStart` 驱动蓝+波形，`onSpeechEnd` 产出一段语音 PCM。本地 VAD 是"400ms 切断"与"说话态"的唯一来源，避免依赖后端全局配置。

**ASR 链路**：每段语音（本地已切好）单独建立一次 `WS /api/asr/stream`：连上收到 `ready` → 分帧发送该段 PCM（16k s16le）→ 发送 `{"type":"stop"}` 触发服务端 `finish_session` flush → 累积收到的 `final` 文本 → 收到 `done` 关闭。这样"一句话何时结束"完全由本地 VAD 的 400ms 决定，后端 `vad_min_silence_ms` 不再影响切句时机（消解 G3/F5）。

**发送与文本缓冲**：`sendMode = "auto" | "enter"`（默认 `auto`）。
- auto：每段识别文本直接经 Socket.IO 发 `user_message`（`receiver_id` = 选中 agent_id，附带会话 `subscribe`），发后不保留缓冲。
- enter：每段文本拼接累加进待发送缓冲并在面板显示；按 Enter 才把整段发送并清空；提供一键清除按钮。

**打断（abort）**：向选中 agent 发送打断指令以中止其正在执行的 turn。契约与既有客户端一致：Socket.IO 发 `message_type='command'`、`data.command='abort'`、`receiver_id`=选中 agent_id（参考 `broca-tui/.../chat/runner.py` 的 abort 与 Web `realtimeAdapter`）。打断控件仅在选中 agent 处于「运行中」时可用（消费 Task 1.3 的运行状态），只作用于选中会话/agent；后端错误要有可见提示。

**实时消息展示**：连上后 `subscribe(session_id)`；订阅选中的 agent（+会话）过滤后的消息，简略展示：`tool_call`（工具名，取 `data.tool_name`）与 `agent_response`（其 `data.content` 是一个 JSON 字符串 `{content, reasoning_content, index}`——`reasoning_content` 非空即思考、`content` 非空即回复；**后端从不发独立 `message_type='reasoning_content'`**，思考与回复同属 `agent_response`）。**只挂一条投递路径**（`realtimeAdapter` 注释已警示：通用 `message` 频道有常驻投递，再挂一条会让每条消息处理两遍 → 面板重复 + TTS 重复朗读）。`showMessages` 开关默认开，可关。面板无新消息一段时间后自动淡出。

**TTS**：`tts.enabled` 开关（默认开、可关）。触发信号 = 选中 agent 的 `turn_end`（`agent_response` 是分片下发、带 `index`；须等该 turn 的分片全部收齐/在 `turn_end` 后 flush 再按 `index` 拼成完整回复，避免念到不完整文本）；取该 turn 的最后一条回复文本朗读。**执行位置唯一归属渲染进程**：以 Web Speech API（跨平台系统语音，`tts.voice` 可指定音色）为主；仅当探测到 Web Speech 不可用且为 macOS 时，经 IPC 由主进程调用 `say` 兜底。新回复到达时中止上一段朗读，只念最新一条；无可用语音时降级且不崩溃。**播报可打断（barge-in，与"发送打断 abort"是两回事）**：朗读进行中一旦本地 VAD 判定用户**真实开口**（`onSpeechRealStart`，已达 `minSpeechMs`），立即中止当前朗读并转入正常的录音→识别→发送流程；与「新回复中止上一段朗读」共用同一套中止动作（两个触发源：新回复到达 / 用户开口）。**回音消除**：barge-in 依赖 AEC——`getUserMedia` 的 `echoCancellation: true` 抑制朗读回采，使朗读期间不会因自己的声音误判为用户开口（否则会"朗读把自己打断"自循环，G5/F6）；若某平台/设备 AEC 不生效（探测到朗读期间 VAD 被回采触发），退化为**半双工**——朗读期间静默 VAD（此时不可打断）并给出可见提示，朗读结束后恢复聆听；对着麦克风不出声（只有 TTS 声）时球不闪蓝、不产生待发送文本（G5/F5）。

**配置唯一来源**：`~/.broca/desktop-voice/config.json`（首次启动按默认值生成），字段：`backend.restUrl`、`backend.socketUrl`、`selection.sessionId?`、`selection.agentId?`（缺省按 role=main-agent，重启恢复上次选择）、`vad.minSilenceMs=400`、`vad.threshold`、`vad.minSpeechMs`、`sendMode="auto"`、`showMessages=true`、`tts.enabled=true`、`tts.voice?`、`window.x/y`。所有模块只读写这一份配置。

**配置弹窗（配置管理 UI）**：应用内提供配置弹窗，列出并可修改上述全部字段；经主进程 IPC 读写 `config.json`，保存后向渲染进程各消费者广播，无需重启即时生效（消费者订阅变更而非缓存快照）；字段做校验（如 `vad.minSilenceMs` 为正整数），非法值拒绝/回落默认并提示；取消不写盘。

**为什么这个方案能让 G1..G6 成立**：三态完全由"连接状态机 + 本地 VAD"两路信号驱动，可独立观测；400ms 由应用本地 VAD 掌控，与后端解耦；识别走既有 ASR 端点保证真实文本；发送复用既有 Socket.IO 协议保证后端真的收到；消息展示按类型集合过滤保证三类齐全且不串台；TTS 只读最后一条回复并受开关约束；配置弹窗把全部可配项落到唯一来源并即时广播，使每个开关的改动都能被观测到生效。

## 执行计划

### Phase 1: 外壳与连接（可演示：球出现、能选会话/agent、连上变绿未连变红、agent 四态徽标、配置弹窗可改）
**目标**：Electron 悬浮球外壳 + 配置持久化与配置弹窗 + 后端连接与 session/agent 选择，驱动红/绿两态；以独立徽标呈现 agent 四态运行状态。

**阶段验收标准（阶段结束时可演示的状态）**：
- [ ] 启动后桌面出现半透明悬浮球，能打开选择面板选会话/agent（默认 main-agent）— → G2
- [ ] 连上后端后球变绿，未连/agent disconnected 时球变红 — → G1
- [ ] 悬浮球旁/面板上的状态徽标能显示 未连接 / 运行中 / 暂停 / 空闲 四态，且与球色区分开 — → G2
- [ ] 能打开配置弹窗查看并修改全部配置项，保存后写入配置并即时生效、重启保留 — → G6
- [ ] （跨任务）从冷启动到选完 agent、改完一项配置，一次走通不出现空白/无响应 — → G1 / G2 / G6

#### Task 1.1: Electron 悬浮球外壳与配置
- **目标**：启动后桌面出现一个半透明、无边框、置顶且可拖动的悬浮球，记住位置与配置。
- **关键决策**：窗口参数（`transparent`、`frame:false`、`alwaysOnTop`、不抢焦点、按 `setIgnoreMouseEvents` 按需鼠标穿透）；配置唯一来源 `~/.broca/desktop-voice/config.json` 的字段集与默认值；单实例锁；拖动与位置持久化（启动时若记住的位置落在当前任一屏幕可视区域之外，则夹回可见区）；**新包 `broca-desktop-voice/` 是否纳入既有 lint/typecheck/test 门禁及其方式**（`lint:all` 只扫 `packages extensions`、`typecheck:all` 走 `pnpm -r`、`test:all` 走 vitest 项目表）须明确并落地。**前置 spike**：确认 (a) 透明无边框窗口在 macOS 的呈现与鼠标穿透参数，且 dev 态首次说话能弹出系统麦克风授权框（macOS `NSMicrophoneUsageDescription`）/ 被拒后能复现提示，(b) Silero VAD wasm 能在 Electron 渲染进程对真实麦克风 <400ms 静音吐段，且 VAD wasm + 模型资产来源确定、能被 Vite 构建产出或由本地路径加载，(c) 新目录纳入 `pnpm-workspace.yaml` 且 electron 加入 `allowBuilds` 后全新环境能安装启动（决定是否需换 VAD 方案 / 资产来源）。
- **产出物**：`broca-desktop-voice/` 应用脚手架（主进程 + 渲染进程 + Vite）+ 配置模块 + 依赖安装配置（workspace / allowBuilds）。
- **依赖**：无
- **验收标准**：
  - [ ] 启动应用后桌面立即出现半透明悬浮球（可透出桌面背景），无系统标题栏/边框 — → G1
  - [ ] 拖动悬浮球到屏幕另一处，退出并重启后出现在上次位置；若 config 里的位置落在当前任一屏幕可视区域之外（如外接屏已断开/分辨率变小），启动后球被夹回可见区域、仍可拖动 — → G1 / F4
  - [ ] 其它应用窗口获得焦点时悬浮球仍保持置顶可见、不抢占键盘焦点；透明区域鼠标事件可穿透到下层窗口 — → G1
  - [ ] 重复启动应用不会出现第二个悬浮球（单实例）— → F4
  - [ ] 全新环境按计划步骤安装后应用能启动；首次启动无配置文件时用默认值（含 `vad.minSilenceMs=400`、`sendMode=auto`、`showMessages=true`、`tts.enabled=true`）并生成配置文件 — `[enabling]` — → G3/G4/G6
  - [ ] `config.json` 被手改损坏/缺键（或写盘半截）时应用仍能启动，回落到默认值并给出可见提示，且不覆盖用户文件 — → G6 / F6

#### Task 1.2: 后端连接、会话/agent 选择与连接状态
- **目标**：选择 session 和 agent（默认 main-agent），建立实时连接与订阅，连接状态驱动球的红/绿。
- **关键决策**：默认 agent 判定用 `role === "main-agent"` 而非名称，无 main-agent 时退化到可用 agent 并可见提示；会话列表需能触达全部分页（`limit=20`，用翻页/`keyword` 搜索）；切换会话时先退订旧会话再订阅新会话；"已连接"= socket 连通且选中 agent 状态非 `disconnected`；后端不可达时降级为红并可自动重连；选择持久化到 config 的 `selection.*`。
- **产出物**：连接管理模块（REST 拉 sessions/agents + Socket.IO 连接/订阅）+ 选择面板 UI + 红/绿状态机。
- **依赖**：Task 1.1
- **验收标准**：
  - [ ] 打开选择面板能看到后端现有会话列表（超过 20 个会话时可通过翻页或关键词搜索触达任意会话）；选中会话后列出其 agent 并默认高亮 `role=main-agent` 的 agent（无 main-agent 时明确退化到可用 agent 并提示）— → G2 / F9 / F10
  - [ ] 重新启动应用后恢复上次选择的 session/agent（`selection.sessionId`/`agentId` 持久化）— → G2
  - [ ] socket 已连接且选中 agent 状态为 `running`/`idle` 时球为绿色；选中 agent 为 `disconnected` 或后端未启动时球为红色且不崩溃，后端恢复后自动重连并变绿 — → G1 / G2 F4
  - [ ] 从会话 A 切到会话 B 后，不再收到会话 A 的实时消息 — → G2 / F2
  - [ ] 后端不可达时应用不白屏，有可见的"未连接"提示 — → G2 / F4
  - [ ] 选中会话里一个 agent 都没有（或全被过滤）时：球显示未连接态、面板有可见提示、发送/打断入口不可用、不崩溃 — → G2 / F11

#### Task 1.3: agent 运行状态显示（四态，独立于球色）
- **目标**：以**独立于球色**的视觉通道呈现选中 agent 的运行状态：未连接 / 运行中 / 暂停 / 空闲。
- **关键决策**：四态映射以 `agent_status` 字段为唯一来源（`disconnected`/`running`/`paused`/`idle`）；初值与 `paused`/`disconnected` 走 REST 周期刷新，`running`/`idle` 由 `turn_start`/`turn_end` 实时覆盖；**四态合并须新写**（不套用 `mergeAgentStatuses` 的"非 running 归一成 idle"逻辑），`paused`/`disconnected` 原样保留，只有 `running → idle` 只认 `turn_end`（防心跳滞后）；状态徽标与球色是两套互不混用的通道。
- **产出物**：agent 状态徽标组件 + 状态合并逻辑（轮询 + 实时事件的合并）。
- **依赖**：Task 1.2
- **验收标准**：
  - [ ] 对选中 agent 分别造出 `disconnected`/`running`/`paused`/`idle` 四种情形，徽标逐一正确显示「未连接」「运行中」「暂停」「空闲」，四态互不混淆 — → G2 / F5
  - [ ] agent 开始处理（`turn_start`）徽标显示「运行中」，处理结束（`turn_end`）后显示「空闲」；运行中不会因 DB 心跳滞后被误显示回「空闲」— → G2 / F7
  - [ ] `paused` / `disconnected` 在周期刷新后能被徽标反映出来 — → G2 / F8
  - [ ] 徽标与球色互不混用：运行中/暂停/空闲时球色仍只随语音在绿/蓝间切换，未连接时球为红 — → G2 / F6

#### Task 1.4: 配置弹窗（配置管理 UI）
- **目标**：应用内一个配置弹窗集中查看/修改全部可配置项，保存后写入 `config.json` 并即时生效、重启保留。
- **关键决策**：弹窗由渲染进程渲染，经主进程 IPC 读写 `config.json`；字段覆盖 `backend.*`、`vad.*`、`sendMode`、`showMessages`、`tts.*`、`selection.*`、`window.*`；保存后向各消费者广播，消费者订阅变更而非缓存快照（无需重启生效）；字段校验（如 `vad.minSilenceMs` 为正整数）非法值拒绝/回落默认并提示；取消不写盘。所有模块只读写这一份配置，不另存副本。
- **产出物**：配置弹窗组件 + 悬浮球/面板上的配置入口（一次操作即可打开弹窗）+ 主进程配置读写 IPC + 配置广播机制。
- **依赖**：Task 1.1
- **验收标准**：
  - [ ] 悬浮球（或面板）上有可见入口，一次操作即可打开配置弹窗 — → G6
  - [ ] 打开配置弹窗能看到并可编辑全部可配置项（后端地址、VAD 阈值/最短语音、发送模式、消息展示开关、TTS 开关与音色、窗口位置等）— → G6
  - [ ] 在弹窗中修改某项（如 `vad.minSilenceMs` 改 800）并保存后，`~/.broca/desktop-voice/config.json` 对应值改变，重新打开弹窗/重启应用后仍显示新值 — → G6
  - [ ] 在弹窗中修改 `window.x/y` 并保存后，悬浮球立即移动到新坐标（无需重启）— → G6
  - [ ] 保存后无需重启，运行时配置值同步更新；把后端地址改到另一个可用地址并保存后不重启也连上新后端（会话列表来自新后端）；改到不可达地址时有可见"未连接"提示并自动重连 — → G6 / F5
  - [ ] 输入非法值（如 `vad.minSilenceMs` 负数/非数字）时被拒绝或回落默认，有可见提示、不崩溃、不写入坏值 — → G6
  - [ ] 取消/关闭弹窗不写入配置（保留原值）— → G6

### Phase 2: VAD 录音与发送（可演示：说话变蓝+波形、识别成文、按模式发送）
**目标**：本地 VAD 实时聆听（默认 400ms 切断）、识别文本流、自动/Enter 两种发送与一键清除。

**阶段验收标准**：
- [ ] 连接正常（绿）时说话变蓝+波形，静音达 400ms 判定说完并回绿 — → G1 / G3
- [ ] 识别文本按发送模式发出（自动）或累加待 Enter 发送并可一键清除 — → G3
- [ ] agent 运行中可发送打断使其当前执行中止 — → G3
- [ ] （跨任务）从说话到后端出现用户消息一次走通（VAD→ASR→发送），无重复/无丢失 — → G3

#### Task 2.1: 本地 VAD 与波形/蓝色说话态
- **目标**：集成 VAD 实时聆听麦克风，说话进入蓝色+波形，静音达阈值（默认 400ms、可配）判定一段说完。
- **关键决策**：VAD 静音阈值默认 400ms 且从配置 `vad.minSilenceMs` 读取；`vad.threshold`/`vad.minSpeechMs` 同样从配置读取；说话态由 VAD 语音起止驱动、波形由实时音频能量驱动；状态优先级为 红 > 蓝 > 绿；最短语音时长过滤噪声；麦克风错误区分权限被拒与未找到设备；**`getUserMedia` 采集约束开启 `echoCancellation: true` + `noiseSuppression: true`**（回音消除，为 Phase 3 TTS 播报可打断打底——防止朗读回采触发 VAD，见 G5/F5-F6）。
- **产出物**：麦克风采集 + VAD 模块 + 蓝色说话态与波形渲染，扩展 Task 1.2 的状态机。
- **依赖**：Task 1.2
- **验收标准**：
  - [ ] 已连接（绿）时对麦克风说话，球变蓝并显示随音量起伏的波形；停止说话后回绿 — → G1 / G3
  - [ ] 说话后静音达 400ms 判定该段结束；把配置改成 800ms 后，同样语音要到约 800ms 静音才判定结束 — → G3 / F1
  - [ ] 说话过程中若 agent 断开，球显示红色（红优先于蓝），重连后回到对应状态 — → G1 / F2
  - [ ] 低于最短语音时长的短促噪声不触发蓝色、不产生待发送文本 — → G3 / F6
  - [ ] 未授予麦克风权限时应用不崩溃，球保持非蓝并有可见"麦克风权限被拒绝"提示；无可用麦克风设备时同样不崩溃，且提示文案与权限被拒不同（"未找到麦克风设备"）— → G3 / F7 / F14
  - [ ] 把 `vad.threshold` 调到更高后，同样的低声语音不再触发蓝色态（阈值被消费生效）— → G3 / F1
  - [ ] 录音过程中麦克风设备被拔掉 / 系统切换默认输入设备时，采集流中断不崩溃，球回到非蓝并有可见提示，重新接入后可再次说话 — → G3 / F16

#### Task 2.2: 语音识别、文本累加与一键清除
- **目标**：每段语音经后端 ASR 得到文本；手动模式下文本拼接累加、可一键清除。
- **关键决策**：每段语音单独建一次 `/api/asr/stream` 连接并 `stop` flush（切句时机由本地 VAD 决定，后端 VAD 不参与切句）；累加语义为追加；清除语义为清空后重新从空累加；ASR 失败降级；端点存在前提是 `voice-input` 扩展已启用加载。
- **产出物**：ASR 客户端 + 文本缓冲区 + 清除按钮 + 错误提示 + 端点可用性前置检查。
- **依赖**：Task 2.1
- **验收标准**：
  - [ ] 对麦克风说一个词/一句话后，界面文本区出现该段经后端识别所得文本（非空）— → G3 / F5
  - [ ] 手动发送模式下连续说两段，文本区累积显示两段内容（第二段追加在第一段之后，不覆盖）— → G3 / F2
  - [ ] 点击一键清除后文本区立即清空，随后新识别文本从空开始重新累加 — → G3 / F3
  - [ ] 后端 ASR 报错、服务不可用，或 `/api/asr/stream` 端点不存在（`voice-input` 扩展未启用/未加载）时，界面出现可见错误提示且不崩溃 — → G3 / F8
  - [ ] 本地已切好的整段语音被完整识别（尾句不丢），长句即使中途停顿也不丢最后部分 — → G3 / F5

#### Task 2.3: 发送模式（自动 / 按 Enter）
- **目标**：默认识别出文本即自动发送给选中 agent，可配置为手动按 Enter 发送。
- **关键决策**：`sendMode` 默认 `auto`；手动模式仅 Enter 触发发送并清空缓冲；发送经 Socket.IO `user_message`（`receiver_id`=选中 agent，带会话订阅）；空文本不发送；发送通道不可用时不丢弃该段文本（留在缓冲区并提示），恢复后可手动或自动补发。
- **产出物**：发送逻辑 + Enter 处理 + 发送模式配置项。
- **依赖**：Task 2.2
- **验收标准**：
  - [ ] 默认（自动）模式下说完一段后，后端会话中出现对应的用户消息（发给选中 agent）— → G3
  - [ ] 改为"按 Enter 发送"后，说完不自动发送；按 Enter 才把当前累加文本发出并在界面清空待发送文本 — → G3
  - [ ] 手动模式下无待发送文本时按 Enter 不发送空消息 — → G3 / F6
  - [ ] 自动模式下同一段语音只发送一次，不重复发送 — → G3 / F4
  - [ ] 发送通道不可用（socket 未连/后端重启中）时，该段识别文本不被丢弃（留在文本区/缓冲区）并有可见提示；通道恢复后可手动或自动补发 — → G3 / F15

#### Task 2.4: 发送打断（abort）
- **目标**：向选中 agent 发送打断（abort）指令，中止其正在执行的 turn。
- **关键决策**：发送 `message_type='command'`、`data.command='abort'`、`receiver_id`=选中 agent_id（与既有 Web/TUI 客户端同契约，见"相关材料"）；打断控件仅在选中 agent 为「运行中」时可用（消费 Task 1.3 状态）；只作用于选中会话/agent；后端返回错误要有可见提示。
- **产出物**：打断控件 + abort 发送逻辑。
- **依赖**：Task 1.2（发送通道）、Task 1.3（运行状态用于启用判断）
- **验收标准**：
  - [ ] 选中 agent 处于「运行中」时触发打断，该 agent 当前执行被中止，随后徽标回到「空闲」— → G3 / F9
  - [ ] 选中 agent 非运行状态时打断控件不可用/不会误发 abort — → G3 / F10
  - [ ] 打断只影响当前选中的会话/agent，不影响其它会话 — → G3 / F10
  - [ ] 后端对打断返回错误时应用不崩溃并有可见提示 — → G3 / F11

### Phase 3: 消息展示与播报（可演示：简略展示工具/思考/回复、可关；TTS 可开关）
**目标**：接收选中 agent 实时消息并简略展示（可隐藏），最后回复按配置 TTS 播报。

**阶段验收标准**：
- [ ] 选中 agent 的工具调用/思考/回复依次简略出现，关闭展示开关后不再出现 — → G4
- [ ] 开启 TTS 时最后回复被朗读，关闭时不朗读 — → G5
- [ ] 朗读中用户开口立即被打断（barge-in），且朗读声不被麦克风回采触发 VAD/自问自答（回音消除）— → G5
- [ ] （跨任务）一次完整 turn（思考→工具→回复）在面板只出现一次且最后回复只朗读一遍 — → G4 / G5

#### Task 3.1: agent 实时消息简略展示（可隐藏）
- **目标**：接收已订阅会话中选中 agent 的实时消息，简略展示工具调用、思考、回复，可配置隐藏。
- **关键决策**：思考与回复同属 `message_type='agent_response'`，其 `data.content` 是 JSON 字符串 `{content, reasoning_content, index}`——`reasoning_content` 非空即思考、`content` 非空即回复；工具调用走 `message_type='tool_call'` + 数据里的 `tool_name`（**后端从不发独立 `message_type='reasoning_content'`**，勿按消息类型枚举分派思考）；按选中 agent + 会话过滤；`showMessages` 开关默认开；**只挂一条投递路径**（避免与通用 `message` 频道常驻投递叠加导致每条消息两份）；面板自动淡出。
- **产出物**：实时消息订阅处理 + 紧凑消息面板 + 隐藏开关。
- **依赖**：Task 1.2
- **验收标准**：
  - [ ] 选中 agent 调用工具时，面板显示该工具名（同一次工具调用的多条增量合并为一条、单条文本超过约 60 字截断、面板最多同时保留约 5 条）— → G4 / F1
  - [ ] 选中 agent 产生思考内容时面板简略展示思考；产生回复时展示回复文本 — → G4 / F1
  - [ ] 关闭"展示消息"开关后，再收到上述消息不再弹出/显示任何面板；面板在无新消息一段时间后自动淡出，有新消息再浮现 — → G4 / F2
  - [ ] 其它会话或其它 agent 的实时消息不会出现在当前面板 — → G4 / F3
  - [ ] 同一条 agent 消息在面板中只出现一条（不因双投递路径重复）— → G4 / F4

#### Task 3.2: 最后回复 TTS 播报（可配）
- **目标**：最后一条回复按配置用系统 TTS 朗读，可关闭。
- **关键决策**：触发信号为选中 agent 的 `turn_end`，但须等该 turn 的 `agent_response` 分片全部收齐（或 `turn_end` 后 flush）再按 `index` 拼成完整回复，避免念到不完整文本；播报内容 = 该 turn 最后一条回复文本；`tts.enabled` 默认开、可关；`tts.voice` 可指定音色（渲染进程 Web Speech 为主，仅探测到不可用且 macOS 时经 IPC 由主进程 `say` 兜底）；新回复到达时中止上一段朗读；无可用语音时降级不崩溃；**播报可打断（barge-in）**：朗读中用户真实开口（本地 VAD `onSpeechRealStart`）立即中止朗读并进入正常录音→识别→发送（与新回复中止朗读共用中止动作）；**回音消除**：依赖 Task 2.1 的 `getUserMedia echoCancellation:true`，朗读期间不被自己的声音误触发 VAD/自打断；AEC 不生效时退化半双工（朗读期静默 VAD + 可见提示），朗读结束恢复聆听。
- **产出物**：TTS 模块（渲染进程 Web Speech API 为主，macOS 仅在不可用时经 IPC 由主进程 `say` 兜底）+ TTS 开关配置。
- **依赖**：Task 3.1
- **验收标准**：
  - [ ] 开启 TTS 时，选中 agent 给出回复后能听到用系统语音朗读该回复文本 — → G5
  - [ ] 关闭 TTS 后，agent 回复不再朗读 — → G5 / F1
  - [ ] 一次回复只朗读最后一条回复文本，不朗读工具调用或思考内容，且不重复朗读；朗读进行中来了新回复时中止上一段朗读、只念最新一条 — → G5 / F2 / F4
  - [ ] 朗读进行中用户开口说话，朗读立即中止，且这次开口仍被正常识别/发送（播报可打断 / barge-in）— → G5 / F6
  - [ ] 朗读期间对着麦克风不出声（只有 TTS 声回采）时，球不闪蓝、不产生待发送文本、不误发用户消息（回音消除，不自问自答）— → G5 / F5
  - [ ] 运行环境无可用 TTS 语音时不朗读但不崩溃，并有可见提示 — → G5 / F3
  - [ ] 把 `tts.voice` 指定为不同系统音色后，朗读使用该音色（音色可辨不同）— → G5

### Task 4.1: 端到端目标验收
> 收尾任务，依赖全部实现任务。AC 即目标契约的 `G#`，不改写成任务清单复述。

- **目标**：证明用户最初的目标整体达成，而不只是任务都做完。
- **关键决策**：按"端到端验收脚本"逐步操作，记录每条 `G#` 的实际观测结果与证据（含录屏/截图或后端会话记录）。
- **产出物**：验收记录（每条 `G#` 实际结果 + 证据）。
- **依赖**：Task 1.1、1.2、1.3、1.4、2.1、2.2、2.3、2.4、3.1、3.2
- **验收标准**：
  - [ ] G1 启动后见半透明球，说话蓝+波形、无语音绿、agent 断开红 — → G1
  - [ ] G2 可选择 session/agent（默认 main-agent），agent 运行状态四态（未连接/运行中/暂停/空闲）以独立通道正确呈现且不与球色混用 — → G2
  - [ ] G3 VAD 默认 400ms 切断可配；默认自动发送、可改 Enter 发送；手动模式累加且可一键清除；运行中可发送打断 — → G3
  - [ ] G4 工具调用/思考/回复简略展示，可关闭 — → G4
  - [ ] G5 最后回复按配置 TTS 播放；朗读中用户开口可打断、朗读声不被回采 — → G5
  - [ ] G6 配置弹窗可修改全部配置并即时生效、重启保留 — → G6

## 执行记录
> 执行期按 Task 追加。

- `### Phase 4 · 人工走查中新增：`broca voice` CLI 子命令（一键启动桌面语音悬浮球）（2026-12-18）`：用户问「退出后要怎么启动程序」，选择「加 `broca voice` CLI 子命令」。**实现**（`broca/cli/main.py`）：新增 `voice` 子解析器（`--dev` 开发模式 / `--no-build` 跳过构建）与 `cmd_voice(args)`——找 `broca-desktop-voice/` 目录、检查 pnpm 与 `node_modules`（缺失给出 `pnpm install` 提示），默认 `pnpm start`（electron-vite preview = 构建+启动）、`--dev` → `pnpm dev`、`--no-build` → `pnpm exec electron .`，继承标准输入输出前台运行；`main()` 分发 `elif command == "voice"`；帮助文本（模块 docstring + parser epilog）加 `Broca voice`。`get_desktop_voice_path()` 做**路径双解析**：优先生源码树相对位置（`__file__` 上三级），否则回退读 `~/.broca/install.json` 的 `project_root`（因为 `broca` 是 `pip install` 拷贝进 site-packages 的，`__file__` 相对路径在安装副本里指不到仓库根）。**注意**：两个 venv（`/Users/luoweiang/code/Broca/venv`、`~/.broca/venv`）里都是**拷贝安装**，改完 CLI 需把 `broca/cli/main.py` 同步到各自 site-packages（本次已 `cp`）。
  **验证**：新增 `broca/tests/test_cli_voice_command.py` 8 例（parser 识别 voice / `--dev` / `--no-build`、三种模式的 pnpm 命令、缺目录/缺 node_modules 退出码 1、install.json 回退解析）**全绿**；实机 `broca voice`（从 /tmp 运行）→ 构建成功 + `[broca-voice] tray ready` + `renderer loaded`，Electron 进程在跑。

- `### Phase 4 · 人工走查中新增：顶栏图标（菜单栏/系统托盘）显示·隐藏悬浮球 + 退出应用（2026-12-18）`：用户要求「应用启动后要在屏幕顶栏出现一个图标，可进行悬浮球隐藏/显示，退出应用操作」。**实现**：新增 `src/main/tray.ts`（Electron `Tray`）——图标内嵌为 base64（16@1x + 32@2x 单色黑+alpha 的**模板图**，`setTemplateImage(true)` 后 macOS 按菜单栏深浅色自动反色；内嵌避免打包后资源路径依赖，仓库无 `resources/` 也无资源拷贝步骤）；`createAppTray(opts)` 建 `new Tray(icon)`、设 tooltip「Broca 桌面语音助手」，用 `Menu.buildFromTemplate` 生成动态菜单：`隐藏悬浮球/显示悬浮球`（按 `win.isVisible()` 切文案；点击→`hideWindow`/`showWindow` 后 `refresh()`）、分隔线、`退出应用`（→`app.quit()`）；返回 `{tray, refresh, destroy}`。`src/main/index.ts`：`appTray` 变量（防 GC）+ 在 `whenReady` 里 `createWindow()` 之后创建 tray（`showWindow`: `showInactive()` + `applyAlwaysOnTop(win)` 重申置顶；`hideWindow`: `win.hide()`；`quit`: `app.quit()`）；`mainWindow.on('show'/'hide')` → `appTray?.refresh()` 保持文案同步；`second-instance` 显示时补 `applyAlwaysOnTop`；`window-all-closed` 里 `appTray?.destroy()`。另加启动/操作日志（`tray ready` / `tray: ball hidden|shown|quit`）。
  **验证**：vitest **23 文件 145 例全绿**（新增 `src/main/tray.test.ts` 6 例：模板图标 1x/2x representation + template 标记、隐藏时首项「显示悬浮球」菜单结构、点 toggle→showWindow 且文案翻成「隐藏悬浮球」再点→hideWindow、可见时首项「隐藏悬浮球」、退出项→quit、destroy）；tsc/eslint/build 通过（renderer 包未变），重启 CDP 9333。**真实端到端验证（System Events 读真实 NSStatusItem）**：`menu bar 2`（状态菜单）出现 `状态菜单` 项 → 读其菜单=`隐藏悬浮球, separator, 退出应用`；点击「隐藏悬浮球」→ 日志 `tray: ball hidden`、菜单变 `显示悬浮球` → 点击「显示悬浮球」→ 日志 `tray: ball shown`、CDP 确认 renderer 仍活（ball green/空闲）、`CGWindowListCopyWindowInfo` 确认窗口回到 **layer 1001 / 580×640**；点击「退出应用」→ 日志 `tray: quit`、Electron 进程退出（后已重新启动应用）。注：当时屏幕被全屏浏览器盖住看不到菜单栏，故用 System Events 读/点真实状态项验证（`osascript ... process "Electron" ... menu bar 2`）。

- `### Phase 4 · 人工走查中修复：非选中 agent 的交互弹窗 receiver_id 与 turn_end 误清（2026-12-18）`：用户提示「非选中 agent 消息弹窗 receiver_id 要处理对」。**核查**：① 回执 `receiver_id` 已正确——`parseAgentQuery`/`parsePermissionRequest` 取 `sender_id` 作 `agentId`，`answerAsk`/`respondPermission` 用 `active.agentId`（发起请求的 agent，非 `selectedAgentId`）作 `receiver_id`，对齐后端 `_send_to_client(client_id=agent_id)`；用**真实非选中 agent explorer**（`045b5ae0…`）伪造 `agent_query` 实测：弹窗出现 → 点选项 → 无 `ROUTING_FAILED` banner、服务端 `request_resolved`（路由成功）。② 发现一个**真实回归**：`onTurnEnd(agentId)` 原先只在 `agentId===selectedAgentId` 时 `clearAllRequests()` —— 放开「任意 agent 的 ask/permission 都弹窗」后，**选中 agent 的 turn_end 会把非选中 agent 仍在等待的弹窗一起清掉**（对方会阻塞到超时）。**修复**：`shared/interaction.ts` 新增纯函数 `removeRequestsByAgent(queue, agentId)`（+单测）；`main.ts` 新增 `dropRequestsForAgent(agentId)`（清该 agent 的请求 + 取消其定时器 + 队首变更时播报新队首），`onTurnEnd` 改为**无论是否选中都 `dropRequestsForAgent(agentId)`**（只清该 agent 自己的，TTS/latestFeedItem 仍只在选中时处理）。
  **验证**：vitest **139 例全绿**；tsc/eslint/build 通过 → 新包 `index-D0VN4ff6.js`。CDP 实测（真实 explorer agent）：explorer 的 `agent_query` 弹窗 → 选中 agent(Broca) 的 `turn_end` 后**弹窗仍在**（修复生效）→ explorer 自己的 `turn_end` 后弹窗关闭；清理用 `user_answer` 路由成功（`status routed`）并广播 `request_resolved`。

- `### Phase 4 · 人工走查中修正：订阅整 session；ask_user/权限全 agent 响应；错误消息横幅可关闭（2026-12-18）`：用户指出「socket 订阅的是整个 session 的消息，ask_user 和权限相关信息都要响应，其他消息只响应目标 agent；错误消息要横幅展示并要能关掉」。
  **① 交互请求不再按 agent 过滤**：`isInteractionForSelection(raw, agentId)`（要求 `agentId === selectedAgentId`）→ 改为 `isInteractionForSession(raw)`（仅校验 `subscription/room === selectedSessionId`）。`onAgentQuery`/`onPermissionRequest`/`onRequestResolved` 改用 session 级过滤：**该会话任意 agent 的 ask_user/权限请求都弹窗响应**（回执仍按请求自己的 `req.agentId` 作 `receiver_id` 发给发起方，`answerAsk`/`respondPermission` 已用 `active.agentId`，无需改）。
  **② 其他消息仍只响应选中 agent**：`pushFeedMessage`/`collectTtsFragment`（feed 徽标 + TTS）沿用 `belongsToSelection`（agent+session 双过滤）；`onTurnStart/onTurnEnd` 仅对选中 agent 触发 TTS/清空（其它 agent 仅更新 `agentStates` 供切换时用）。
  **③ 错误消息 → 横幅（可关闭）**：`socket.ts` `RealtimeCallbacks` 增 `onError`，`handleMessage` 路由 `message_type==='error' || 'agent_error'`；`main.ts` 增 `handleErrorMessage`：带会话字段须匹配当前会话（server 直发无会话字段放行）；`sender_id` 为 `'server'`/空 → 总是展示，agent 错误仅展示选中 agent 的；取 `data.content|data.message` + `data.error_code|data.code`，`showBanner('错误：<content>（<code>）','error')`。横幅本就带 `×` 关闭按钮（`.banner-close[data-hit]`，`hideBanner()` 清空并隐藏，走指针穿透交互）。
  **验证**：vitest 138 例全绿；tsc/eslint/build 通过 → 新包 `index-CoRPU637.js`。CDP 探针（socket.io-client 向 `session_8bfd…` 订阅频道）：① 用**非选中 agent** `other-agent-999` 投 `agent_query` → `#ask-dialog` 正常弹出（问题+是/否）→ 点「是」→ 弹窗隐藏、服务端广播 `request_resolved{agent_query}`（证明跨 agent 已响应）；② 错误消息（真实服务端因未知 receiver 回的 `error`，`content` + `error_code`）→ `#banner` class=`banner error`、文本「错误：…（ROUTING_FAILED）」→ 点 `.banner-close` → `class=banner hidden` 且文本清空。**仍待人工**：真实多 agent 会话里非选中 agent 的 ask_user/权限弹窗体验；不同来源错误横幅的观感。

- `### Phase 4 · 人工走查中微调：悬浮球底色黑→灰（2026-12-18）`：用户「悬浮球黑底改成灰底」。`styles.css` `#ball` 的 `background` 径向渐变底色由 `rgba(6, 8, 14, 0.92)`（近黑）改为 `rgba(118, 122, 130, 0.92)`（中灰），高光起点 `0.1→0.14`；`--c1/c2/c3` 调色板与状态色/发光不变。build 通过（`index-Dkex_knH.css`），截图确认球缘由黑边变为灰边。

- `### Phase 4 · 人工走查中增强：会话列表加状态徽标 + 启停按钮 + 删除按钮；session_id 前面折叠、描述不截断（2026-12-18）`：用户要求「session 列表要加上状态，启停按钮和删除按钮」，随后追加「不要折叠 session 描述，折叠 session ID，前面折叠」。
  **① 状态**：`GET /api/session/sessions` 每条会话已带 `runner_status`（RunnerStatus：alive/starting/shutting_down/dead/error/unknown，无进程为 none）。新增 `shared/sessionStatus.ts`（+`sessionStatus.test.ts` 8 例）：`normalizeRunnerStatus`（→ running/starting/stopping/stopped/error/unknown，none/空→stopped）、`sessionStatusLabel`（运行中/启动中/停止中/已停止/异常/未知）、`sessionStatusClass`、`canStopRunner`（running|starting）、`canStartRunner`（stopped|error|unknown）。
  **② 主进程 REST 非 GET 支持**：原 `rest:get` 只支持 GET。`main/index.ts` 新增通用 `rest:request`（method/url/body，net.fetch，POST 带 `content-type: application/json`）；`shared/ipcTypes.ts` `VoiceApi` 增 `restRequest`；`preload/index.ts` 暴露；`renderer/rest.ts` 抽出 `rawRequest(method,url,body?)`+`parseEnvelope`（保留 `restGet` 快路径与 fetch 回退），新增 `restartRunner`（POST `/api/session/{id}/runner/restart`）/`stopRunner`（POST `.../runner/stop`）/`deleteSession`（DELETE `/api/session/{id}`）；`rest.test.ts` +3 例。
  **③ 列表 UI（`main.ts renderSessions`）**：每行 flex = `.session-id`（折叠，见④）+ `.session-desc`（完整）+ `.session-status`（状态徽标，按状态着色）+ `启动/停止`（`handleToggleRunner`：按 `canStop/canStart` 调 stop/restart，成功后 `loadSessions()` 并延迟 1.5s 再拉一次拿异步稳态）+ `删除`（`handleDeleteClick`：**两段式确认**——首次点变「确认删除?」`.confirming`，4s 超时自动复位 `setPendingDelete`，再点才 `deleteSession`；删的是当前选中会话则清空 selectedSessionId/agents/未决交互并 `realtime.subscribe('')`）。按钮均 `stopPropagation` 不触发选中行。`styles.css` 追加 `.session-row/.session-main/.session-id/.session-desc/.session-status(--running/starting/stopping/stopped/error/unknown)/.session-act/.session-del(.confirming)`。
  **④ session_id 折叠（前面折叠）**：`shared/selection.ts` 新增 `abbreviateSessionId(id, keepTail=6)`——长 id 返回 `…`+尾部 6 位（如 `…2f484d`，`title` 保留完整 id），短 id（≤keepTail+1）原样；`selection.test.ts` +2 例。description 改为 `white-space:normal; word-break:break-word` 完整换行不截断；`.session-main` 改 `display:flex; flex-wrap:wrap`（id 与描述同行、描述可换行）。同步修正 CDP 调试查询从 `textContent` 改为 `.session-id/.session-desc` 子元素。
  **验证**：desktop-voice vitest **22 文件 138 例全绿**；tsc/eslint/build 通过 → 新包 `index-D7fnSzB2.js`/`index-D2iW8zTc.css`；重启 CDP 9333。**CDP 自验**（对现网只读+可逆操作）：列表 DOM 正确渲染 `…2f484d 功能优化 / 已停止 / 启动 / 删除`、`…754d2a 语音输入 / 运行中 / 停止 / 删除` 等；删除按钮点一次→「确认删除?」`.confirming`、4s 后自动回「删除」（未真删）；对已停止会话 `session_e69aa…` 点「启动」→ 状态「启动中」、按钮变「停止」→ 点「停止」→ 回到「已停止」/「启动」（启停闭环且已复原）。整窗截图确认布局：id 前折叠 + 描述完整 + 状态徽标 + 启/停/删按钮，选中行高亮；CDP 另确认已完成的旧打包 `index-qF106kzi.js` 行为不受影响。

- `### Phase 4 · 人工走查中加固：悬浮球「浮在所有应用之上」（2026-12-18）`：用户反馈「悬浮球会被其他应用界面挡住，能做成悬浮在其他应用上面吗」。**现状核查**：`createBallWindow` 已 `alwaysOnTop: true` + `setAlwaysOnTop(true, 'screen-saver')`；用 Swift `CGWindowListCopyWindowInfo` 看该窗口 `kCGWindowLayer = 1000`（screen-saver 层，普通应用窗口为 0）→ **同一 Space 内重叠的普通窗口理论上挡不住**。真正会「看不见」的两个 macOS 坑：① 窗口没设 `canJoinAllSpaces` + `fullScreenAuxiliary` → **切到别的桌面 Space / 别的应用全屏时球不在当前 Space**；② 同层（同为 screen-saver=1000）的置顶窗口之间没有相对优先级。**修复（`main/window.ts`）**：新增 `applyAlwaysOnTop(win)`——`setAlwaysOnTop(true, 'screen-saver', 1)`（相对层级 1，Apple 允许的 screen-saver 上限，压过同层置顶窗）+ macOS 上 `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })`（= canJoinAllSpaces + fullScreenAuxiliary，全 Space/全屏可见）+ `setFullScreenable(false)`；创建时调用，并在 `win.on('blur')` / `win.on('show')` / `ready-to-show`（`showInactive()` 之后再断言一次）时重新调用，防止层级被系统/其他应用重置。**验证**：tsc/eslint/build 通过（renderer bundle 未变 `index-qF106kzi.js`，仅主进程 `out/main/index.js` 改动）；重启后 CDP 确认渲染正常（ball=green、mic 在录、`outerWidth×outerHeight=580×640` @ (805,185)）；Swift 复查窗口 **layer 1000 → 1001**、窗口仍在屏。**仍待人工**：真人在**别的应用全屏 / 切 Space / 其他置顶应用**下目视确认球浮在最上面（当前屏幕处于锁屏 `Display 1 Shield`，无法目视）。

- `### Phase 4 · 人工走查中补齐：ask_user + 工具权限 交互闭环（2026-12-18）`：用户指出「ask_user 和权限弹窗要实现才能交互闭环」。**现状**：后端协议已就绪（`socketio_server` 向 subscription 广播 `agent_query`（ask_user）/ `permission_request`（工具或通用权限）/ `request_resolved`（应答后广播），并由 `agent.py` 把 `user_answer`（→ `AskUserToolManager.handle_user_answer`）/`permission_response`（→ `PermissionProvider.handle_permission_response`）路由到发起 agent），但桌面端 `socket.ts` 的 `handleMessage` 把这三类入站消息**直接滤掉**、也没有弹窗 UI，导致 ask_user/权限请求在桌面端无法作答（agent 会卡到超时）。**实现（不改后端）**：
  **① 纯逻辑 `shared/interaction.ts`**（+`interaction.test.ts` 21 例）：`parseAgentQuery`/`parsePermissionRequest`/`parseRequestResolved`（入站解析，缺 request_id/sender_id → null；`request_type` 归一 tool|general）；`buildUserAnswerMessage`/`buildPermissionResponseMessage`（回执，字段与 role 对齐 Web `platform/realtime.ts`：`role:'system'`、`receiver_id`=请求发起 agent、`subscription`=会话、`data.{answer,request_id}` / `data.{granted,request_id,session_action?}`）；队列 `enqueueRequest`（按 request_id 幂等）/`removeRequest`/`activeRequest`（FIFO）/`dialogExpiryMs`（服务端 timeout+5s 兜底）；`permissionChoices`（tool 2×2 四选一：会话拒绝/单次拒绝/单次允许/会话允许，对齐 `PermissionDialog.vue`；general 二选一）；`classifyPermissionSpeech`（语音回答归一：先判拒绝避免「不允许」命中「允许」）；`requestAnnouncement`（TTS 朗读文案）。
  **② `renderer/socket.ts`**：`RealtimeCallbacks` 增 `onAgentQuery/onPermissionRequest/onRequestResolved`，`handleMessage` 路由三类入站；新增 `sendUserAnswer`/`sendPermissionResponse`（emit `message` + ack.error 回调）。
  **③ `renderer/index.html` + `styles.css`**：`#ask-dialog`（问题 + 选项按钮[名称+描述] + 文本框 + 回答按钮 + 队列计数「还有 N 个待处理」）、`#perm-dialog`（消息 + 2×2 选项按钮，grant 绿框/deny 红框）；`.interaction-dialog` 复用 `.panel` 并 z-index 22。
  **④ `renderer/main.ts`**：状态 `pendingRequests` FIFO + `requestTimers`；`isInteractionForSelection`（仅当前 session+选中 agent，不串台）；`enqueueInteraction`（入队 + 挂本地兜底定时器 + 成为队首时 `announceRequest` TTS 朗读）；`dropRequest`（移除，若为队首则播报下一个）/`clearAllRequests`（切会话/切 agent/`turn_end` 兜底清空）；`answerAsk`/`respondPermission`（发回执→关窗，通道未连则保留弹窗+提示）；`renderInteraction`/`renderAskDialog`/`renderPermissionDialog`（按 requestId 缓存不重建选项，避免打断输入）；**语音回答路由** `routeVoiceToInteraction` 插入 `recognizeSegment`：有未决请求时 ASR 文本当应答（ask 直接作答 / 权限按 `classifyPermissionSpeech` 归一到允许·拒绝，没听清提示重答），不再当普通用户消息自动发送。`wireEvents` 增 `#ask-send` 与 `#ask-input` Enter。
  **验证**：desktop-voice vitest **21 文件 125 例全绿**；typecheck / eslint / build 通过 → 新包 **`index-qF106kzi.js`**（css `index-BiPy6GRa.css`）；重启加载新包（CDP 9333）。**CDP 自验**（用 Node socket.io-client 探针向 `session_8bfd…` 订阅频道投伪造的 `agent_query`/`permission_request`，观察桌面弹窗+回执+服务端广播）：① **ask_user**：`agent_query{question:'CDP 测试：请选择方案？',options:[方案A,方案B]}` → `#ask-dialog` 显示、2 个选项 → 点「方案 A」→ 弹窗隐藏、服务端广播 `request_resolved{resolved_type:'agent_query'}`（证明 Desktop 的 `user_answer` 被服务端接受并清 pending）；② **权限**：`permission_request{tool}` → `#perm-dialog` 显示、4 个选项（类 deny/deny/grant/grant）→ 点「单次允许」→ 弹窗隐藏、广播 `request_resolved{resolved_type:'permission'}`；③ **队列**：连投 2 个 agent_query → 队首显示「队列问题1」+「还有 1 个待处理」→ 答后自动切「队列问题2」且计数隐藏 → 答后清空；④ **外部关闭**：显示弹窗后投 `request_resolved` → 弹窗按 request_id 关闭；⑤ **无残留**：清理后新订阅端不再收到缓存的 pending。整窗截图确认 ask（选项/输入/回答按钮）与 perm（2×2）布局正常。**仍待人工（真麦克风）**：语音回答 ask_user、语音说「允许/拒绝」应答权限；TTS 朗读问题/权限请求的听感；请求来自真实 agent 工具调用（非探针伪造）。

- `### Phase 4 · 人工走查中修复：Chrome-wide AEC 可用 → 恢复语音打断（echoCancelable=true）（2026-12-18）`：用户问「为什么现在播报还是做不了回音消除？」→ 先做**可行性验证**（CDP 在运行中的 Electron 里，`<audio>` 播 440Hz 音 / 真实 Edge TTS 中文句，`getUserMedia` 的 `echoCancellation` 开 vs 关比 mic RMS）：AEC 开 avg 0.0010~0.0026 / AEC 关 avg 0.0090~0.0101（静默 base ~0.007）→ **回采被压 ~10–20dB，AEC 实际在生效**。原因：Electron 45（Chromium 156）的 build 编译并默认启用了 Chromium 的 **Chrome-wide AEC**（`ChromeWideEchoCancellation`，二进制里 grep 到 `kChromeWideEchoCancellation`/`ChromeWideAEC`）——它把「整个输出设备上的所有播放」混进 AEC 远端参考，不再只限 WebRTC 远端流；`<audio>` 经 Chromium 音频服务混音 → 在参考路径内。故**不需要 WebRTC loopback**，之前 `echoCancelable=false` 的假设源自「系统原生 TTS（macOS `say`/Web Speech）由别的进程发声」时代，换成 Edge TTS + `<audio>` 后前提已变。**改动**：`TtsController.echoCancelable` false→**true**（`renderer/tts.ts`，同步改头注释）；`shared/echoGuard.ts` 文档同步（AEC 参考 = WebRTC 远端流 ∪ Chrome-wide AEC 混音）；`tts.test.ts` 该用例改断言 true。**验证**：desktop-voice vitest **20 文件 108 例全绿**；typecheck / eslint / build 通过；新包 `index-Dd0VAEH2.js`。**CDP 自验**（9333 真麦克风）重新加载后播 12.8s TTS（`<audio>`，VAD 活跃、未静默）：`#ball` 全程 `green`（`blueFrames=0`，Silero VAD **未误触发**）、`#voice-text` 仍空（无识别文本）、无 banner；`--energy` 峰值 0.364（残余回声仍可见但不足以触发 VAD）。**仍待人工**：播报中**插话**能否打断（double-talk，需真人口说）。

- `### Phase 4 · 人工走查中优化：TTS 音色配置改为下拉菜单（2026-12-18）`：用户要求「音色配置改成下拉菜单选择」。新增 `shared/ttsVoices.ts`（纯数据+纯函数）：`EDGE_VOICES`（15 个常用 Edge 神经音色：普通话/方言/粤语/台湾/英语，value=音色名、label=中文友好名）+ `DEFAULT_VOICE_OPTION{value:'',label:'默认（晓晓…）'}` + `voiceSelectOptions(current)`（首项默认 + 常用 + 若配置里自定义值不在列表则追加「<值>（当前）」以保留）+ `normalizeVoiceOptions`（兼容 string[]/对象数组）。`main.ts`：`CFG_FIELDS` 的 `tts.voice` 由 `type:'text'` 改 `type:'select'`（label「TTS 音色（Edge）」）；`buildConfigForm` 的 select 分支对 `tts.voice` 调 `voiceSelectOptions(当前值)` 渲染 `<option value=音色名>`，其它 select 用 `normalizeVoiceOptions(f.options)`；`readConfigForm` 的 select 分支对 `tts.voice===''` 删除 `tts.voice`（选默认=不指定）。**验证**：desktop-voice vitest **20 文件 108 例全绿**（+`ttsVoices.test.ts` 4 例）；typecheck/eslint/build 通过；新包 `index-UIMSDcJS.js`。**CDP 自验**：开配置弹窗 → `select[data-path="tts.voice"]` 16 项、默认选中「默认（晓晓…）」；选 `zh-CN-YunxiNeural` → 保存 → `readConfig().tts.voice==='zh-CN-YunxiNeural'`（已落盘）；选回「默认」→ 保存 → `tts.voice` 删除（`undefined`）。验证后已把配置恢复为默认。

- `### Phase 4 · 人工走查中修正：TTS 只播报最终回复（非中间流式）+ 报错横幅可关闭 + 过滤不可朗读文本（2026-12-18）`：用户澄清「**预期是最终回复才播报**」（上一版把回复正文增量逐片朗读中间内容，理解错了；「流式播报」应只针对最终回复本身）。① **只播报最终回复**：`main.ts` 回退为 `collectTtsFragment`（收集选中 agent 的 `agent_response` 分片）+ `triggerTts`（`turn_end` 时 `pickLastReplyText` 取最后一条回复 → `toSpeakable` 清洗 → `tts.speak(text)`）；`onTurnStart` 清 `turnFragments` 并 `tts.stop()`；`handleAgentMessage` 不再逐片 `enqueue`。**保留句子级流水线**：`tts.speak` 仍 `enqueue+flush`→`splitSentences` 切句→逐句合成/播放流水线（最终回复第一个句子很快出声，非整段一次性合成）。② **报错横幅可关闭**：`showBanner` 改为构建 `span.banner-text + button.banner-close(×, data-hit)`，点 × 调 `hideBanner()`（清 `textContent` + 加 `hidden`）；`styles.css` `.banner` 改 flex 布局 + `.banner-text`（`flex:1;min-width:0`）+ `.banner-close`（可点、`data-hit` 走指针穿透交互）。③ **过滤不可朗读文本，消除 NO_AUDIO 报错**：`ttsReply.ts` 新增 `toSpeakable`（去围栏代码块/图片/裸 URL，链接与行内代码保留文本，去 markdown 标记）与 `hasSpeakable`（含 `\p{L}\p{N}` 才可朗读）；`TtsController.dispatch` 用 `hasSpeakable` 守卫跳过纯符号句；主进程 `tts:synthesize` 结果新增 `code`（`ipcTypes.TtsSynthesizeResult.code`）；`synthesize` 对 `code==='NO_AUDIO'` 与 `aborted` 静默跳过（不弹降级横幅），仅真实错误（如 `REFUSED`）才提示。**验证**：desktop-voice vitest **19 文件 104 例全绿**（+`toSpeakable/hasSpeakable` 4 例 + `NO_AUDIO 静默`/`纯符号跳过` 2 例）；typecheck/eslint/build 通过；新包 `index-CgTbXkB0.js`/`index-C0xBTw4j.css`。**CDP 自验**：主进程 `ttsSynthesize('。。。！！')→{ok:false,code:'NO_AUDIO'}`、坏音色 `→{ok:false,code:'REFUSED'}`；注入同结构 banner → `display:flex`、关闭按钮位于右侧（rect 385,158）、点击后 `class=banner hidden`。

- `### Phase 4 · 人工走查中改造：TTS 改用 Edge TTS + 流式播报 + 支持打断（2026-12-18）`：用户要求「TTS 改成用 Edge TTS，播报仍要支持打断，且要流式播报」。**背景坑**：2026-10 起 Microsoft Edge Read Aloud 换成 obfuscated 的 **Sec-MS-GEC v2** DRM，官方 `edge-tts` 7.2.8 与旧算法都返回 `403 Invalid Request`（本机时钟正确，纯 DRM 变更）；`@andresaya/edge-tts` 1.9.2（12-17 更新）已切到新端点 `wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1` 并适配 v2，实测可合成 MP3。
  **方案**：合成放**主进程**（渲染进程 `app://bundle` 的 WebSocket 无法设 `Origin`/`Cookie`/`User-Agent` 等必需请求头），渲染进程只负责「按句切分 + 顺序播放 + 打断」。
  **主进程**（`main/index.ts`）：新增依赖 `@andresaya/edge-tts@1.9.2`（`package.json`），`electron.vite.config.ts` 给 main 加 `externalizeDepsPlugin()`（edge-tts 保持外部 `require`）；`app.commandLine.appendSwitch('autoplay-policy','no-user-gesture-required')`（轮次结束触发的朗读非手势，需放开 `<audio>` 自动播放）；IPC `tts:synthesize`（每次 `new EdgeTTS().generate(text, voice||'zh-CN-XiaoxiaoNeural', {signal})` → base64 MP3，按 reqId 存 AbortController）+ `tts:abort`/`tts:abort-all`；移除旧 Web Speech / macOS `say`（`tts:say`/`tts:stop`、`sayProc`）。`ipcTypes`/`preload` 换 `ttsSynthesize/ttsAbort/ttsAbortAll` 与 `TtsSynthesizeResult`。
  **渲染进程**（`renderer/tts.ts` 重写）：`enqueue(chunk)` 累积文本、命中句末标点即派发合成，`flush()` 派发残留半句，`speak()` = enqueue+flush；每句异步合成 MP3→`<audio>` 播放，**合成/播放流水线**（播当前句时下一句已在合成）→ 边生成边朗读；`stop()` 立即 `pause+清 src`、清空待播队列、`epoch++` 作废在途合成、通知主进程 `ttsAbortAll`；`isSpeaking` 驱动停止播报按钮、`echoCancelable` 恒 false（`<audio>` 不在 AEC 参考路径 → 半双工，回音保护沿用）。切分纯函数 `splitSentences(input,maxLen=80)` 加进 `ttsReply.ts`（句末标点+收尾引号成句，残留留待后续增量，超长无标点按逗号/定长硬切）。
  **接线**（`main.ts`）：`streamTts` 把选中 agent 的 `agent_response` **正文 content 增量逐片** `enqueue`（跳过 `reasoning_content`；`shouldSpeak` 门控）；`turn_end` → `flush`；`turn_start`/切换会话/切换 agent → `tts.stop()`；移除 `turnFragments`/`triggerTts`/`isMac`。
  **验证**：desktop-voice vitest **19 文件 98 例全绿**（`tts.test.ts` 重写 8 例 + `ttsReply.test.ts` 加 `splitSentences` 5 例）；typecheck/eslint/build 通过；新包 `index-PEbu9_9o.js`，`out/main/index.js` 确认 `require("@andresaya/edge-tts")`。**CDP 自验**（真实 Electron 9333）：`voiceApi.ttsSynthesize('你好，这是一段测试语音。','zh-CN-XiaoxiaoNeural')` → `ok:true, audioLen=22464`；base64→Blob→`new Audio().play()` 无手势成功（currentTime→0.72s/duration 1.9s），`pause()+src=''` 即时打断；`ttsSynthesize` 后立即 `ttsAbortAll()` → `{ok:false,aborted:true}`；走查中真实 agent 内容曾触发一次 speaking 并干净回到 idle（无降级 banner）。**注**：`echoCancelable` 仍为 false，朗读期间半双工静默麦克风（语音 barge-in 依赖 AEC 有效；打断主要走停止按钮/新回复抢占），与改造前一致。

- `### Phase 4 · 人工走查中修复：ASR 识别文本显示不全 → 自动换行 + 文本框自动增高（2026-12-18）`：用户反馈「ASR 文本显示不全，要自动换行」。**根因**：`#voice-text` 改为 `<textarea rows=1>` 后高度被固定为 1 行（`rows=1`，`max-height:64` + `overflow-y:auto`），换行后的多行被裁到滚动区外只显示一行；且作为 flex 子项缺 `min-width:0` 可能不收缩换行。**修复**：① `styles.css` `.voice-text` 加 `min-width:0`（允许在 `flex:1` 内收缩换行）。② `main.ts` 新增 `autoGrowVoiceText(el)`（`height='auto'` 后取 `scrollHeight`，封顶 `VOICE_TEXT_MAX_HEIGHT=64`）+ `renderVoiceBar` 改为**先切显示再量高**（隐藏态 `scrollHeight` 为 0，避免高度算成 0）、`#voice-text` 的 `input` 监听里也调用（编辑时实时增高）。**CDP 自验**（新包 `index-D792ZiGk.js`）：长文本经「input→render→renderVoiceBar」后 `clientW=scrollW=193`（已换行无横向溢出）、`clientH=scrollH=53`（3 行完整显示，`style.height=53px`）；超长文本封顶 `clientH=64`、`scrollH=158>64` 内部滚动、`overflow-y:auto`。desktop-voice vitest 91 例全绿；typecheck/eslint/build 通过。

- `### Phase 4 · 人工走查中优化：消除悬浮球光晕被窗口边缘裁出的「矩形边框」（2026-12-18）`：用户反馈「矩形边框还是有点明显」。**根因**：悬浮球位于透明窗口的**左上角 (0,0)**（`#ball-row top/left:0`），而光球有 ~20px 外发光（`box-shadow 0 0 20px var(--glow)`）+ `0 6px 22px` 投影，向**左/上**超出窗口边界的部分被窗口裁掉 → 光晕在窗口左上形成两条**笔直裁切边**，看起来像矩形边框。**修复**：给球在窗口内留透明边距（24px）——`#ball-row top/left:0→24`；与球锚定的浮层同步 +24 保持相对位置不变（`.voice-bar top/left 92/108→116/132`、`.banner 128/4→152/28`、`.panel 132/4→156/28`）；`#app` 高 620→640、`WINDOW_HEIGHT 620→640`（容纳下移后的面板，panel bottom 584<640）。agent-flyout 为动态定位（取自 li rect）无需改。**CDP 自验**（新包 `index-ZViGTmba.js`）：整窗截图（200×200 clip×2）光晕为完整圆形、四边不再被裁；`#ball` rect (24,24)-(124,124)、窗口 580×640、`#badge` (132,56)、`#selection-panel` (28,156)-(408,584) 均在窗口内。desktop-voice vitest 91 例全绿；typecheck/eslint/build 通过。

- `### Phase 4 · 人工走查中优化：悬浮球改为 Siri 风格流动光球（2026-12-18）`：用户反馈悬浮球「有点丑」，希望做成 Siri 那种效果。**做法**：把原「灰球 + canvas 竖条波形（RMS 能量）」换成**纯 CSS 流动光球**。① `index.html` `#ball` 内移除 `.ball-dot` 与 `#waveform` canvas，改为 `.orb` 内 3 层 `.blob` 光团 + `.orb-gloss` 球面高光。② `styles.css`：`#ball` 圆形 `overflow:hidden` + 外发光 box-shadow + `--c1/--c2/--c3/--glow/--energy` 调色板变量；`.blob` 为 `radial-gradient` + `filter:blur(9px)` + `mix-blend-mode:screen`（叠加出霓虹光），3 层各用不同 keyframes（`orbFloat1/2/3`，7/9/11s）在球内缓慢游走；`.orb` 加 `saturate(1.5) brightness(1.08)` 提鲜 + `transform:scale(1+var(--energy)*0.06)` 随音量脉动；`.orb-gloss` 左上高光营造玻璃质感。状态配色仍走原球色状态机（`computeBallColor` 红>蓝>绿不变）：`.red`(红/橙) `.green`(翠绿/青) `.blue`(蓝/紫/青，最像 Siri)。③ `main.ts`：删掉 `rmsHistory/waveformCanvas/drawWaveform` 与 init 里的 `#waveform` 取用；`pushRms` 改为 `setEnergy(rms*6)`（写 `#ball` 的 `--energy` 自定义属性）；`render()` 中 `!isSpeaking` 时 `setEnergy(0)` 复位。状态色契约未改，单测无改动。desktop-voice vitest **19 文件 91 例全绿**；typecheck/eslint/build 通过。**CDP 自验**（新包 `index-DkZDHTEl.js`/`index-DxhFBAuw.css`）：`#ball` 有 `.orb`+3 个 `.blob`、无 `#waveform`/`.ball-dot`；`.blob` `filter:blur(9px)`、`mix-blend-mode:screen`、`animation:orbFloat1 9s`；球 100×100、`border-radius:50%`；`blob1` transform 两次采样在变化（动画在跑）；截取球区域（`Page.captureScreenshot` clip×3）目视：绿色态=翠绿流光球、强制 `.blue`（播报态）=蓝紫青流光球，均带外发光与高光，达到 Siri 观感。

- `### Phase 4 · 人工走查中修复：非自动发送模式下 SR 识别文本可编辑（2026-12-18）`：用户反馈「非自动发送模式（`sendMode='enter'`）下，SR 识别文本要支持编辑」——原 `#voice-text` 是只读 `<div>`（`textContent=pendingText`），无法在发送前修改 ASR 结果。修复：① **`index.html`** `#voice-text` 由 `<div>` 改为 `<textarea rows=1 placeholder="识别文本（可编辑，Enter 发送）">`。② **`main.ts`** `renderVoiceBar` 改用 `textEl.value` 且**仅当 `value !== pendingText` 才写入**（避免编辑时重置光标）；可见性判定改为 `!pendingText && !focused`（输入框聚焦时暂时清空也保持可见，避免打字中弹隐藏）；`wireEvents` 新增 `#voice-text` 的 `input` 监听（`pendingText = textarea.value`，编辑即时回写缓冲区）+ `keydown` 监听（Enter 发送、Shift+Enter 换行，`preventDefault` 后 `handleManualSend()`）；`handleManualSend` 发送成功后 `#voice-text.blur()`（配合可见性判定让文本发完后收起）。③ **`styles.css`** `.voice-text` 增 textarea 复位（`resize:none`/透明底/无边框/`font-family:inherit`/`outline:none`/`padding/margin:0`）保留 `flex:1/max-height:64/overflow-y:auto`。desktop-voice vitest **19 文件 91 例全绿**；typecheck/eslint/build 通过。**CDP 自验**（新包 `index-BDqsPUTz.js`，真麦克风场景未发送）：`#voice-text` 现为 `TEXTAREA`、`readOnly=false`、`resize:none`、透明底；**CASE_B**（只塞 `value` 不派发 input）→ 触发 `render()` 后被回写为 `pendingText`（`""`）且 bar 隐藏（证明渲染以缓冲区为准）；**CASE_A**（塞 `value` + 派发 `input`）→ `render()` 后 `value` 保持 `"EDITED_TEXT"`、bar 可见（证明 input 监听已把编辑回写 `pendingText`）；随后 `#voice-clear` 复位缓冲区、面板收合。

- `### Phase 4 · 人工走查中修复：配置框布尔项勾选框与标签换行 → 同一行（2026-12-18）`：用户截图反馈配置弹窗里「展示消息 / TTS 播报」的勾选框被挤到标签下方居中（`.field` 为 `flex-direction:column`，checkbox 当普通 input 被拉宽居中）。修复：`buildConfigForm` 给 `type==='bool'` 的字段加 `field-bool` 类；CSS `#config-form .field.field-bool{flex-direction:row;align-items:center;gap:8px}` + 其 `input{padding:0}`，勾选框不再被拉伸、与标签同行。desktop-voice vitest 91 例全绿；typecheck/eslint/build 通过。**CDP 自验**：新包 `index-C5rkhwX1.js`；「展示消息」labelMid 500 / cbMid 500、「TTS 播报」527/527，`sameRow:true`，checkbox 在标签右侧（labelRight 64→cbLeft 76）。

- `### Phase 4 · 人工走查中修复：agent 菜单改为右侧联动菜单 + 显示名字（非 id）（2026-12-18）`：上一版 agent 二级菜单放在会话面板**下方**、显示 `agent_id`，用户纠正为「**右侧联动菜单** + 显示 `Broca` 这种**名字**」。① **名字**：后端 `/api/session/{id}/agents` 返回含 `name` 字段（`explorer`/`Broca`/`assistant`/`session-memory-agent`）；`AgentSummary` 加 `name?: string`；`renderAgents` 显示 `a.name || a.agent_id`（缺 name 回落 id）。② **右侧联动菜单**：`#agent-menu` 从 `#selection-panel`（`overflow-y:auto` 会裁剪）里**移到面板外**、改 `position:fixed`（`.agent-flyout` 样式，z-index 20，自带 `data-hit`）；点 session 行时用该行 `getBoundingClientRect` 记 `agentMenuTop=rect.top`、`agentMenuLeft=rect.right+8`，`renderAgents` 据此 `style.top/left` 把菜单浮在**所点会话行右侧**并与之顶对齐。为容纳右侧菜单，`WINDOW_WIDTH` 400→**580**、`#app` width 400→**580**（面板仍在 left:4/宽380，右侧留出 ~180 菜单空间；透明区不挡鼠标穿透）。新增 `resetAgentMenu()`（`agentMenuOpen=false` + 隐藏 flyout），在 `toggleSelectionPanel`、`#sel-close`、`openConfigPopup` 调用；`renderAgents` 亦判断 `panelOpen` 作双保险。desktop-voice vitest **19 文件 91 例全绿**，typecheck/eslint/build 通过。**CDP 自验**：新包 `index-BPgzU2d4.js`；开面板→菜单隐藏；点 `session_8bfd`→菜单展开于 `left 380 / top 239 / right 555`（在会话行右侧、580 窗口内）、条目为 `["explorer","Broca","assistant","session-memory-agent"]`（名字非 id）；`#sel-close` 后菜单与面板均隐藏。**补充（排序）**：`renderAgents` 对 `[...agents]` 稳定排序，`role==='main-agent'` 排最前（其余保持后端原顺序）；CDP 复验 → `["Broca","explorer","assistant","session-memory-agent"]`（`Broca` 置顶）。

- `### Phase 4 · 人工走查中修复：agent 选择改为「点 session 后展开二级菜单 + 只显示名字」（2026-12-18）`：把选择面板里的 agent 列表改成**二级菜单**：新增外层 `#agent-menu`（包裹「选择 agent」header + `#agent-list`，默认 `hidden`）+ 状态位 `agentMenuOpen`。`renderAgents()`：`agentMenuOpen=false` 时隐藏二级菜单直接返回，否则展开并渲染；agent 条目**只显示名字（`agent_id`）**（去掉原 `main-agent` 角色标签与运行态文字 `STATE_TEXT`）。打开面板（`toggleSelectionPanel`）时重置 `agentMenuOpen=false` 并 `render()`（先收起，等点击）；`renderSessions` 的 session 条目 `click` 时 `agentMenuOpen=true` 再 `selectSession`（拉 agents→展开二级菜单）。desktop-voice vitest **19 文件 91 例全绿**，typecheck/eslint/build 通过。**CDP 自验**：新包 `index-vZ4nThrK.js`；开面板 → `#agent-menu` 隐藏、10 个 session；点 `session_c822…` → `#agent-menu` 展开、agent 条目为纯 `agent_id`（无 `.role`/`.st` 子元素）；测后恢复选择到 `session_8bfd` 并关面板。

- `### Phase 4 · 人工走查中修复：悬浮球改小 + 支持拖动改位置 + 配置框去掉坐标项（2026-12-18）`：① **悬浮球改小一点点**：`BALL_SIZE` 120→**100**（`main/window.ts`，含夹回可见区与 init 的 ballSize）；`styles.css` `#ball`/`#waveform` 120→**100px**、`font-size` 40→34；`index.html` canvas `width/height` 120→100；`.voice-bar` `left` 128→**108**（球缩小 20px，紧贴球右侧的徽标/按钮/识别条整体左移对齐）。② **支持拖动改位置**：原来靠 `-webkit-app-region: drag`（与指针穿透/点击互斥、走查中拖不动）**改为手动拖动**——`#ball` 改 `-webkit-app-region: no-drag`；新增 IPC `window:move-by {dx,dy}`（preload `moveWindowBy`、主进程 `getPosition()+setPosition(x+dx,y+dy)`，位置仍由既有 `moved` 事件持久化到 config）；`main.ts` 新增 `setupBallDrag()`：`pointerdown`（左键）置 `ballDragging`、`setPointerCapture`、`setIgnoreMouse(false)` 保持可交互；`pointermove` 按 `screenX/Y` 增量发 `moveWindowBy` 并累计 `ballDragMoved`；`pointerup/cancel` 结束。`setupPointerPassthrough` 的 `mousemove/mouseleave` 在 `ballDragging` 时直接 return（不抖动/不切穿透打断拖动）；球 `click` 在 `ballDragMoved>4` 时抑制（拖动不误触打开选择面板）。③ **配置框去掉坐标配置**：`CFG_FIELDS` 删除 `window.x`/`window.y` 两项（`readConfigForm` 以 `structuredClone(config)` 为底，坐标仍随拖动持久化、只是不在弹窗里编辑）。desktop-voice vitest **19 文件 91 例全绿**，typecheck/eslint/build 通过。**CDP 自验**：新包 `index-mlIpoYEJ.js`；球 `100×100`、`cursor:grab`、`app-region:no-drag`；配置弹窗字段 9 项（无窗口 X/Y）；模拟拖动 `pointerdown+pointermove(+40/+20)+pointerup` → 窗口 `(200,200)→(240,220)` 且落盘 config；`pointerup` 后 cursor 恢复 grab；无位移 `click` 仍正常打开选择面板。

- `### Phase 4 · 人工走查中修复：状态区+按钮行整体下移、按钮行改为 hover 才展示（2026-12-18）`：① `#side` 的 `padding-top` 4px→**32px**，让徽标 + 按钮行整体下移（垂直居中于 120px 悬浮球：徽标 32–53、按钮行 59–89）；`.voice-bar` 的 `top` 64px→**92px**（跟随下移，恒在按钮行下方 3px、不重叠）。② 按钮行改为**悬停才展示**：`.btn-row` 默认 `display:none`，`#side.hover .btn-row{display:flex}`；`setupPointerPassthrough` 的 `mousemove` 里用 `#ball-row` 的 `getBoundingClientRect` 判定指针是否在悬浮球/状态区（含徽标）矩形内 → 切换 `#side.hover`（`mouseleave` 亦清除）。这样不 hover 时按钮不占位、也自然继承指针穿透（隐藏时非 `data-hit`）。desktop-voice vitest **19 文件 91 例全绿**，typecheck/eslint/build 通过。**CDP 自验**：新包 `index-CUZaWTMh.js` 加载；默认 `#side` 无 hover、`.btn-row display:none`、徽标 `top=32`、voice-bar `top=92px`；`mousemove(60,60)`（球/状态区）→ `#side class=hover`、`.btn-row display:flex`（59–89）；移出 `(390,600)` → 恢复隐藏、按钮行与 voice-bar 不重叠。

- `### Phase 4 · 人工走查中修复：停止播报点一次停不掉（兜底重播）+ 停止播报按钮仅播报时展示（2026-12-18）`：用户反馈两点：① 点「停止播报」后先停又**重新播报**、需再点一次才停；② 停止播报按钮应**仅在正在播报时展示**（不播报时隐藏）。**根因①**：`tts.ts` 里 Web Speech `u.onerror` 处理器**无条件**调 `fallbackOrDegrade`——点停止 → `stop()` → `speechSynthesis.cancel()` 让平台异步派发被取消 utterance 的 `onerror`（`canceled`/`interrupted`）→ 虽 `current===u` 守卫拦住了状态更新，但守卫外的兜底**照跑** → macOS 经 IPC `tts:say`（`say`）把刚停掉的文本**重念一遍**（`setSpeaking(true)`），于是必须再点一次（此时无 utterance，`cancel` 无 onerror，`ttsStop` 才真正杀掉 `say`）。**修复①**：`stop()` 改为**先置空 `current` 再 `cancel`**（被取消 utterance 的 `wasCurrent` 恒为 false）；`onerror` 加 `wasCurrent` 判定 + 忽略 `canceled`/`interrupted`（真错误才走 `fallbackOrDegrade`/降级）。**修复②**：`renderControls()` 按 `tts.isSpeaking` 对 `#btn-tts-stop` 切换 `.hidden`（并保留 disabled）；`index.html` 给该按钮初始加 `class="hidden"` 防闪烁。回归测试 `tts.test.ts` +2（cancel 后 onerror 不重播；当前 utterance 真错误仍兜底），tts **6 例**；desktop-voice vitest **19 文件 91 例全绿**，typecheck/eslint/build 通过。**CDP 自验**：新包 `index-Cy1Svfbl.js` 加载；空闲时 `#btn-tts-stop` `class="hidden"`/`display:none`/disabled 被隐藏；`#btn-abort`（running）仍可见可用；badge `running` 文案正常。

- `### Phase 4 · 人工走查中修复：不自动发送 + 回音消除根因 + 手动停录音/播报（2026-12-18）`：真麦克风走查中用户反馈三点，逐一处理：① **改为不自动发送**：`sendMode` 从 `auto` 改为 `enter`（走 `saveConfig` IPC 实时广播并落盘），识别文本累积在输入框、按 Enter 才发。② **回音消除是「启动了但无效」**：实测渲染进程 `getUserMedia` settings 回报 `echoCancellation:true`，但本应用 TTS 走**系统原生合成**（`speechSynthesis`/`say`），音频不经过 Chromium WebRTC 管线，AEC 拿不到远端参考信号 → 消不掉回采；旧代码却因信任 `getSettings().echoCancellation!==false` 判定 `aecEffective=true` → `shouldSuppressVad` 返回 false → 朗读期间不静默 → 播报回采被当用户语音（甚至当场触发 barge-in 把播报打断）。**修复**：`echoGuard.ts` 增 `ttsEchoCancelable`（原生 TTS 恒 false），仅「AEC 生效 **且** TTS 在 AEC 参考路径内」才保留 VAD，否则朗读期间静默（半双工，代价=朗读时不支持语音打断）；`TtsController.echoCancelable=false`；`main.ts echoSuppress` 传入。echoGuard 单测重写为 4 例。③ **手动停录音 / 停播报**：新增 `#btn-mic`（🎤↔🔇 切换 `localVad.stop()/startVad()`，`vadBusy` 防并发启停）+ `#btn-tts-stop`（⏹ 调 `tts.stop()`，disabled 随 `tts.isSpeaking`）；`TtsController` 新增 `onSpeakingChange` 钩子（`setSpeaking` 时通知 → `render()` 刷新按钮）；`#side` 改为 `btn-row` 横排（5 按钮）；styles 加 muted/tts-stop 高亮。新增 `renderer/tts.test.ts`（4 例，node 假 `speechSynthesis` 验 `onSpeakingChange`/isSpeaking/echoCancelable）。**验证**：CDP 实测新包（`index-BV64mCGX.js`）加载、`#btn-mic` 点一下 🔇 再点回 🎤、`#btn-tts-stop` 未播报时 disabled；desktop-voice vitest **19 文件 88 例全绿**，typecheck/eslint/build 通过。**补充（ASR 文本位置）**：`#voice-bar` 由窗口底部（`bottom:6,left:4,width:380`）移到按钮行正下方（`top:64,left:128,width:268`，左对齐按钮行、紧挨 3px；`.panel` 加 `z-index:18` 盖住 voice-bar）。CDP 实测 voice-bar rect `{left128,top64,bottom107}` 紧贴按钮行（bottom61）下方、不压球（球 right120）。**再调整（实时消息复用状态区 + 只显示最新一条 + 展示策略）**：把原独立 `#feed` 列表面板（top:128、最多5条、8s 淡出）**移除**，实时消息改到状态展示区 `#voice-bar` 内新增的 `#feed-latest` 单行（覆盖式：新消息直接替换，不再累积成列表）；`#voice-bar` 改为纵向布局（`#feed-latest` + `.voice-row`[ASR 文本+清除]），可见性=「有待发送文本 或 有可展示消息」。展示策略抽成纯函数 `messageFeed.feedDisplayText`：**思考→固定「思考中」**、**工具调用→具体工具名**（`🔧 <tool_name>`）、**回复→不展示（null）**（TTS 仍照常朗读回复，不受影响）。单测 +1（feedDisplayText）；desktop-voice vitest **19 文件 89 例全绿**，typecheck/eslint/build 通过；CDP 验证 `#feed` 已无、`#feed-latest` 在状态区内、布局不压球。**更正（状态展示区 = `#badge`）**：上一句「复用 `#voice-bar`」理解错了——用户明确「状态展示区」指显示「运行中/暂停/空闲/未连接」的 **`#badge` 徽标**。改为：实时消息（最新一条、覆盖式）覆盖显示在 `#badge` 文案（`#badge-text` span）里，`data-feed` 标注类型；`turn_start/turn_end` 清空 `latestFeedItem` 使徽标回显状态文案；`#voice-bar` 还原为仅 ASR 待发送文本+清除。**abort 挪到徽标区**：`#btn-abort` 从按钮行移入 `#badge` 最前（左端）；仅「运行中 / 暂停」展示且可用（`canAbort` 放宽为 `running||paused`，对齐后端 `agent.abort()` 会先 resume 再取消——`abort.test.ts` 同步更新）；左端定位固定（`flex`+`#badge-text{flex:1;min-width:0;ellipsis}`，abort 恒在 `l=136` 不随文案跳动）+ `#badge{max-width:264;box-sizing:border-box}` 防超长溢出。CDP 实测：运行中/暂停徽标均显示 abort 且可用；短/长文案 abort 均 `l=136`；徽标长文案封顶 264（右缘 392）。desktop-voice vitest **19 文件 89 例全绿**，typecheck/eslint/build 通过。
- `### Phase 4 · 自验发现并修复 REST CORS 阻断（2026-12-18）`：用 CDP 远程调试（`--remote-debugging-port` 从外部读渲染进程 DOM/驱动点击）对 Task 4.1 做自验时发现：应用渲染进程 origin 为 `app://bundle`，向 **prod 后端**（`ENV=production`，`CORS_ALLOW_ORIGINS` 为显式白名单，含 `http://localhost:5166` 等，**不含 `app://bundle`**）发 REST（`GET /api/session/sessions`、`/agents`）被浏览器 CORS 拦成 `Failed to fetch`（选择面板 0 条会话）。Socket.IO（prod `broca_socketio_cors` 默认 `*`）与 ASR WS（loopback 不校验 Origin）正常，**仅 REST 被拦**。dev 后端（9001/6666，CORS=`*`）虽放行但数据目录隔离（`./.local-data`，`configs.dev.json`）无真实 session/agent/voice-input，走不通 G2–G5。**修复（应用侧，不改/不重启后端）**：新增 `rest:get` IPC，主进程 `net.fetch`（无浏览器 CORS 限制）代取原始响应；`preload` 暴露 `restGet`；`rest.ts` 的 `getJson` 优先走 `window.voiceApi.restGet`，缺失时回退 global `fetch`（浏览器/vitest）。回归测试 `src/renderer/rest.test.ts`（5 例）。注：未选「改 prod CORS + 重启后端」——启动时 `session_runner/manager.py::_retire_orphan` 会把存活 runner 判为孤儿杀掉，重启后端会中断当前会话的 runner。**修复后自验（CDP）**：选择面板加载 10 会话；选 `session_c822`（runner none）→ main-agent 自动选中、badge=未连接、ball=red；选 `session_8bfd`（active）→ badge=运行中、ball=green（兼验证 socket 已连、徽标独立于球色）；切回 c822 → 未连接/red。全量 desktop-voice vitest **18 文件 82 例全绿**（+rest.test.ts 5）；typecheck/eslint/build 通过。**仍待人工（真麦克风）**：蓝+波形/VAD 400·800ms 时序、ASR、TTS 听感/音色、barge-in、回音消除、paused/idle 实时徽标、feed 实时、abort、配置弹窗保存→重启保留。
- `### Phase 3 Go/No-Go`：**Go（有条件）** —— 消息展示 + TTS（含回音消除/播报可打断）已实现并通过自动化验证：desktop-voice vitest **17 文件 77 例全绿**（Phase 3 新增 messageFeed 10 + ttsReply 7 + bargein 1 + echoGuard 2，其余沿用）；typecheck / electron-vite build / eslint 通过；Electron 冒烟 `renderer loaded` + `[vadselftest] FRAME_OK`。**待人工（真麦克风 + 后端在跑 + voice-input 扩展启用）**：工具/思考/回复面板简略展示（合并/截断/上限）、showMessages 开关与自动淡出、串台过滤、单投递不重复；TTS 朗读最后回复/开关/音色/新回复打断/无语音降级；朗读中用户开口立即打断（barge-in）、朗读期间沉默不回采（回音消除）。
- `### Task 3.2.2（完成）`：`bargein.ts`（shouldBargeIn=speaking&&ttsPlaying）+ `echoGuard.ts`（shouldSuppressVad=ttsPlaying&&!aecEffective）；vad.ts 暴露 `aecEffective`（getSettings().echoCancellation!==false）；tts.ts 暴露 `isSpeaking`；main.ts onSpeechRealStart → shouldBargeIn 时 tts.stop()（随后仍正常识别/发送），VAD 回调加 echoSuppress 守卫（AEC 不生效时朗读期静默 = 半双工）+ 退化可见提示。单测 3 例（bargein 1 + echoGuard 2）。
- `### Task 3.2.1（完成）`：`ttsReply.ts`（assembleReplyByIndex 按 index 拼 content 忽略 reasoning / pickLastReplyText 按 message_id 分组取最后回复 / shouldSpeak / pickVoice）+ `renderer/tts.ts`（Web Speech API 为主，macOS 不可用时经 IPC `tts:say` 调 `say` 兜底，无语音降级）。IPC：ipcTypes ttsSay/ttsStop + WindowInit.platform；preload + main（spawn/kil `say`、window:init 带 platform）。main.ts：收集选中 agent 的 agent_response 分片，turn_start 清空、turn_end 触发 triggerTts → pickLastReplyText → shouldSpeak → tts.speak（新回复先 tts.stop 中止上一段）；关 tts.enabled 立即停读。单测 7 例。
- `### Task 3.1（完成）`：`messageFeed.ts`（classifyAgentMessage 区分 thinking/reply、tool_call 取 tool_name+mergeKey=tool_call_id；belongsToSelection 按 agent+session 过滤；appendItem 去重+合并+截断60字+上限5条；dedupeByMessageId；shouldShowFeed）+ `socket.ts` onAgentMessage 回调（单条 message 投递路径）+ main.ts 面板渲染/8s 自动淡出/有消息浮现/弹窗时隐藏/选中变更清空 + index.html #feed + styles.css。单测 10 例。
- `### 计划补充（回音消除 + 播报可打断）`：按用户反馈，原计划漏了两项，已补进 G5（+风险 G5/F5、G5/F6）、总体方案（VAD/录音链路、TTS）、Phase 3 阶段验收、Task 2.1 与 Task 3.2：① **回音消除**——`getUserMedia` 开 `echoCancellation:true`+`noiseSuppression`（Task 2.1，代码 `vad.ts` 已内置，Phase 2 已完成），防止 TTS 朗读声被麦克风回采触发 VAD/自问自答；② **播报可打断（barge-in）**——朗读中用户 `onSpeechRealStart` 真实开口立即中止朗读并正常识别/发送（Task 3.2，待 Phase 3 实现）；AEC 不生效时退化半双工并提示。二者互为前提（barge-in 靠 AEC 才不会被自己的朗读自打断）。

- `### Task 2.2（完成）`：ASR 客户端每段建一次 `/api/asr/stream`（ready→分帧发 16k s16le PCM→发 stop→累加 final→done 收尾），ws 地址从 `backend.restUrl` 推导；文本缓冲 `appendText/clearText` 纯逻辑；voice-bar（文本区 + 清除按钮）；ASR 错误/端点缺失可见提示不崩溃。单测 12 例（asr 5 + asrText 4 + textBuffer 3）。
- `### Task 2.3（完成）`：`sendMode`=auto/enter；auto 发 `user_message`（emit 'message'，receiver_id=agent_id、subscription=session_id、data.content）后清缓冲（单段单发）；enter 累加、按 Enter 才发并清空；空文本不发；通道不可用保留文本+提示、恢复后 auto 补发。单测 6 例（sendMode）。
- `### Task 2.4（完成）`：abort 契约 `message_type='command' + data.command='abort' + receiver_id=agent_id`；控件仅选中 agent「运行中」时可用；仅作用于选中会话/agent；后端错误可见提示不崩溃。单测 3 例（abort）。
- `### Phase 2 Go/No-Go`：**Go（有条件）** —— VAD→ASR→发送→打断全链路已实现并通过自动化验证：desktop-voice vitest **13 文件 57 例全绿**；typecheck / build / eslint 通过；Electron 冒烟（app:// + 合成麦克风）`[vadselftest] FRAME_OK` + `renderer loaded`。**待人工（真麦克风 + 后端在跑 + voice-input 扩展启用）**：说话蓝+波形/停说回绿与 400ms↔800ms 切段、识别文本出现与累加/清除、auto 发送后端出现用户消息、enter 按 Enter 发送、运行中打断中止执行、权限被拒/无设备/设备拔掉提示。
- `### Task 2.1 spike (b)（已确认）`：**@ricky0123/vad-web 0.0.31 + Silero v5** 在 Electron 渲染进程跑通。资产（vad.worklet.bundle.min.js、silero_vad_v5.onnx、onnxruntime 1.31.1 的 ort-wasm-simd-threaded.wasm/.mjs）放 `src/renderer/public/vad/`；主进程新增特权 **`app://` 协议**（打包后 file:// 不能 fetch wasm/onnx/worklet），资产基用基於 `window.location` 的**绝对 URL**（否则 ORT wasm 相对打包 JS 模块 `assets/` 解析会 404）。`BROCA_VAD_SELFTEST=1` + 合成麦克风冒烟：`[vadselftest] FRAME_OK`（模型加载 / ORT wasm / worklet / MicVAD / 首帧推理全链路）。**真实麦克风 <400ms 吐段时长**仍需人工说话确认（agent 无麦克风）。选 v5（512 采样/帧=32ms）而非默认 legacy（96ms/帧），使 vad.minSilenceMs=400→~416ms、800→800ms 更贴合配置语义。
- `### Task 1.1 spike`：**(c) 已确认** —— 新目录 `broca-desktop-voice/` 入 `pnpm-workspace.yaml`、`electron` 入 `allowBuilds` 后 `pnpm install` 成功；electron 45.8.1 二进制经 npmmirror 镜像下载到位（GitHub release 直连中途 TLS 断流，改镜像后成功）；`electron-vite build` + `electron .` 冒烟启动成功、单实例生效、首启生成含默认值的 `config.json`。**(a) 已启动但需人工目视确认** —— 透明无边框置顶窗口能创建并运行（`showInactive` 不抢焦点、默认 `setIgnoreMouseEvents(true,{forward:true})`），但"能透出壁纸/鼠标穿透/首次 getUserMedia 弹麦克风授权框"需你在屏幕上确认。**(b) 未做** —— Silero VAD wasm（`@ricky0123/vad-web`）在渲染进程对真实麦克风 <400ms 静音吐段的时长确认需真实麦克风 + 人工说话，留待 Phase 2 Task 2.1 落地时一并确认（不影响 Phase 1 交付）。
- `### Phase 1 Go/No-Go`：**Go（有条件）** —— Phase 1 可演示状态已实现并通过自动化验证：安装/启动/单实例、配置默认值与损坏回落、配置读写与广播即时生效、四态合并逻辑、默认 main-agent 选择、球色状态机、位置夹回可见区（node 单元测试 6 文件 29 例全绿）；typecheck / eslint / build 均通过。**待你人工确认的目视/联调项**：透明球外观、拖动持久化、鼠标穿透、四态徽标、选择面板、配置弹窗、以及需后端在跑的红/绿连接态与重连。**已知缺口**：spike (b) VAD wasm 时长确认未做（延后到 Phase 2 开头）。

## 未解决的问题
- （暂无。技术栈（Electron）、后端复用、VAD 默认 400ms、agent 四态独立呈现、abort 与配置弹窗（G6）已与用户确认；其余按需求默认值设计。远端 token 已按 loopback-only 转非目标。）
