# 前端与客户端

> [← 返回 README](../README.md)

Broca 提供四种客户端：Web 前端、TUI 终端界面、VS Code 扩展、桌面语音悬浮球，均通过 Socket.IO 与后端实时交互。安装方式见 [快速开始](getting-started.md)。

## TUI 终端界面

`broca-tui/` — 基于 [Textual](https://textual.textualize.io/) 的终端用户界面

- **特性**：轻量级，无需浏览器或图形界面，直接在终端运行
- **启动方式**：直接运行 `broca`（落在最近一次会话的 chat 页）、`broca tui --session <id>` 直达某个会话
- **「当前项目」= 启动目录**（对齐 VS Code 的「打开的文件夹」，`core/workspace.py` 与后端
  `app/utils/workspace_scope.py`、`sessionLanding.ts` 三处同一口径：相等或位于其下）：
  - **默认落点只在本项目内**——「上次打开的会话」（`tui.json` 的 `last_session_ids`，**按项目
    分键**，与 VS Code 的 `globalState` 分键同因）→ 本项目第一个**普通**会话（编排会话进的是
    编排面板，让位）→ chat 页空态；本项目没有会话时**绝不跨项目兜底**，空态文案会写明
    「当前项目下没有会话」以及怎么查看全部。`--session <id>` 是显式指定，不受项目范围限制。
    会话列表请求带 `workspace` 参数（服务端收窄），而不是取全库最新 N 条再本地过滤
  - **会话管理页默认「只看当前项目」**（`#filter-workspace` 开关，可关掉看全库；筛选开着
    且列表为空时空态提示「关闭开关可查看全部」）。过滤在**服务端**做，与 VS Code 抽屉一致
- **LLM 下拉**：Agent 配置弹窗与新建会话弹窗里，provider 只有**一个**模型时会自动选上
  （与 Web/VS Code 的 `loadModels()` 同一条规则，实现在 `core/llm_selection.py`）
- **布局**：三栏（左：会话/Agent，中：消息流，右：Agent 信息 + 插件槽位）。左右两栏宽 = 终端列数的
  20%（`$broca-sidebar-width`），并以 22 列（`$broca-sidebar-min-width`）为下限，中栏吃剩余空间；
  断点自动重排（宽屏三栏 → 中屏隐右栏 → 窄屏单栏），运行中拉宽/收窄即时重排并**停在新消息处**；
  `Ctrl+L` / `Ctrl+R` 随时召唤两侧栏
- **两种显示模式**：简洁（一轮一张 turn 卡片）/ 明细（逐条消息），header 按钮切换并**记住**选择；
  撤销支持「撤销到轮次边界」与「撤销单条消息」两级；流式输出中来回切换不丢字、不重复
- **Agent 可见性过滤**：左栏标题右侧 🎛️ 下拉勾选（与 Web 同一个交互：首行「全部」+ 每个 Agent
  一行，勾选**即时生效**、无「确定/取消」，点菜单外或 `Esc` 收起），取消勾选后消息区只留其余
  Agent 的轮次；空勾选等价于「不过滤 = 全部可见」，与 Web 的 `isVisible` 语义一致。
  首次打开会话时默认勾选所有**用户可见** Agent，框架内部 Agent（会话/持久记忆提取、技能进化，
  见 `broca_tui/core/agent_roles.py`）默认不勾选 —— 与 Web 的 `INTERNAL_ROLES` 和后端
  `SUBAGENT_ROLES` 是同一份角色集合；用户手动勾上后该会话的勾选会被记住（再次刷新不还原）
- **主题**：三态（跟随终端 / 亮 / 暗）。跟随模式解析终端报告（OSC 11 / mode 2031），
  运行中改终端外观会自动跟随；所有颜色来自 `broca_tui/theme/tokens.py` 单一来源
- **设置屏**（`Ctrl+,`）：6 个分区与 Web 一一对应（基础 / LLM / 工具权限 / MCP / 客户端 / 扩展），
  4 个服务端分区支持「看到当前值 → 改一项 → 保存 → 重开仍是新值」，保存以服务端最新值为基底合并
  （Web 里新增、TUI 未展示的字段不会被抹掉）；后端不可达时逐分区显示「无法加载<分区>」，不渲染伪默认值；
  LLM 分区的提供商卡片默认**全部收起**（点「展开」编辑，与 Web 一致），模型卡片带「复制」按钮（副本别名顺延 `-copy`、`-copy2`…）
- **扩展插件**（与 Web 共用同一份启停状态 `configs/extensions.json`）：
  - **消息统计**：右侧栏「Message Stats」卡片（用户/助手/工具调用/工具错误四个数字，错误数 >0 用危险色），
    切会话立即重拉、runner 存活时轮询、点右栏刷新按钮触发重拉；插件自己取数
    （`GET /api/session/{id}/stats`），核心不认识这个端点
  - **语音输入**：能力探测（`sounddevice` → `ffmpeg`/`arecord`/`sox`，且帧不能全零——避免「权限被拒」被判可用）
    通过才在输入框出现 🎤；识别结果**只把 final 追加到草稿末尾**，partial 仅在状态条回显；发送前先收尾识别；
    离开页面同步释放设备。无能力时安静降级（无按钮 + 仅一次提示），细节见 [tui-voice-input.md](tui-voice-input.md)。
    **首次运行**会弹系统麦克风授权框，弹窗期间抓到的帧全是静音 → 探测判「不可用」并缓存在本进程，
    所以**授权后需要重启一次 TUI** 才会出现 🎤（提示文案里也写了这句）
- **输入框附件（粘贴 / `!` 选择上传）**：与 Web 的 📎 走**同一条**链路
  （`POST /api/files/upload` → 消息 `data.files` → 后端编 `ref://` → 多模态图片真正进模型上下文），
  区别只在"怎么拿到文件"。终端只会把**文本**交给应用，所以三个入口各自成立：
  - **拖拽/复制文件后粘贴**：Terminal / iTerm2 在拖文件进窗口时粘出的是**路径文本**，因此
    「整段粘贴都是磁盘上真实存在的文件」时直接转成附件（认 Finder 的 `\ ` 转义、引号包裹、
    `file://` URI 与多行一次多个文件）；**不是**路径就照原样插入正文，绝不吞掉用户贴进来的文字
  - **`Ctrl+V`**：主动问系统剪贴板要图片（macOS `pngpaste` → `osascript «class PNGf»` →
    `«class TIFF»` + `sips`；Linux `wl-paste` / `xclip`；Windows PowerShell），截图按
    `pasted-<毫秒>.png` 命名后上传 —— 终端里「粘贴截图」本来是不可能事件，只能单独给一个键；
    没有图片时退回文本粘贴（Textual 自带的 Ctrl+V 只读本应用写入的 `app.clipboard`，读不到系统剪贴板）。
    **macOS 上必须按 `Ctrl+V`，`⌘V` 无效**：Terminal / iTerm2 会把 `⌘V` 当成自己的「粘贴为文本」，
    剪贴板里只有图片时终端没有文本可贴 → 应用收不到任何事件（`super+v` 只在终端透传该键时才被识别）。
    注意 `clipboard_files._run` 里**不能**同时用 `capture_output=True` 和 `stderr=DEVNULL`
    （前者已含 `stderr=PIPE`，subprocess 会抛 `ValueError` → 剪贴板永远取空）
  - **`!` 文件补全**：与 `#` 同一个补全源（`GET /files/complete`，目录仍可逐级钻取），选中即上传；
    `#` 依然是「把路径插进正文、让 Agent 用 read_file 读」，两者语义不同不要混用。
    后端白名单外的类型（如 `.py`）**不会**白跑一次必然 400 的上传，而是自动退回「插路径」
  上传中 / 失败的附件显示在输入框上方的附件栏里并**拦住发送**（与 Web 一致：失败项要先清掉），
  `Ctrl+O` 清空该栏；已发送的附件在简洁/明细两种卡片上都以 chips 显示
- **仓库开发要装成可编辑**：`pip install -e broca-tui`。`scripts/install.sh` 装的是**快照副本**
  （`site-packages/broca_tui/`），而 `broca` 控制台脚本的 `sys.path[0]` 是 `venv/bin`，不含仓库根 ——
  于是「在仓库里改完 TUI 代码直接跑 `broca`」会加载旧副本，症状是**新功能/新插件静默不出现**而不是报错。
  生产安装不需要 `-e`（装完就不再改代码），开发时必须 `-e`
- **实时通信**：Socket.IO 客户端订阅 Agent 消息流
- **键盘快捷键**：`Ctrl+P` 切换会话、`Ctrl+N` 新建会话、`Ctrl+D` 删除会话、`Ctrl+,` 设置
- **验收**：`python scripts/tui-acceptance-check.py`（隔离 HOME 起真实后端，逐条核 `G1..G8`），
  报告见 `reports/tui-refactor-acceptance-20261212.md`；编码规范见 [tui-coding-standards.md](tui-coding-standards.md)

## Web 前端

`broca-web/frontend/` — Vue 3 + TypeScript 单页应用

- **页面**：Auth（登录）、Chat（对话，会话以抽屉呈现）、Crews（编排）、Files（文件浏览）、Jobs、Tasks、Settings（含 LLM / 运行参数配置）
- **组件**：Web 与 VS Code 共用一套协议表（`@broca/protocol`）+ 共享 UI（`@broca/ui`）+ 共享业务组件与屏幕（`@broca/features`）；app 只保留平台适配层与薄 view
- **状态管理**：Pinia stores（由 `@broca/features` 统一导出，app 通过 re-export 使用）
- **实时通信**：Socket.IO 客户端订阅 Agent 消息流
- **特性**：Markdown 渲染、LaTeX 公式、代码高亮、文件拖拽上传、主题切换、非阻塞追加消息提示、简洁模式过滤 `tool_injected` 消息、回到页面软刷新保留未发送草稿
- **Markdown 与公式**：单一渲染器 `@broca/protocol` 的 `renderMarkdown()`（marked + GFM + 自研
  sanitizer）。LaTeX（`$…$` / `$$…$$` / `\(…\)` / `\[…\]`）**分两层**：渲染器只输出
  `<broca-math data-tex>` 占位元素，真正排版由 `@broca/features` 的 `v-math` 指令在 DOM 挂载后
  按需 `import('katex')` 水合 —— KaTeX 压缩后约 260 kB，静态引入会撑爆首屏预算
  （`scripts/frontend/__tests__/bundle-budget.test.mjs`），水合完成前占位元素里显示 TeX 源码。
  两个宿主都要引入 `katex/dist/katex.min.css`；VS Code webview 的 CSP 为此外开了 `font-src`。

### 对话页的两种显示模式（Web / VS Code 共用）

- **简洁模式（默认）**：一轮对话一张 turn 卡片。排序规则是「**进行中的卡片永远在最后**
  （用户的当前工作锚点）+ **终态卡片按结束时间升序**」，结束时间相同时用轮次号兜底 ——
  序号只代表创建顺序，多 Agent 并发 / 非阻塞注入时并不可靠。排序基准由 `turnsSlice` 的
  `compareTurnOrder` / `turnEndTime` 统一提供，视图层（`MessageList`）复用同一函数。
  独立的错误 / 系统消息（`error` / `agent_error` / `agent_system_message`）**永远排在自己
  那张卡片的下方**：它们由 Agent 级事件产生、不带 `turn_id`，归属按「消息产生时正在跑的
  那一轮」推断（区间覆盖优先，其次刚结束的那一轮），因此不会出现「错误显示在本轮卡片上方」
  的错觉；归属不到任何卡片（早于所有轮次）才排到时间线最前面。
  卡片内的**长文本一律折叠**：最终回复超 25 行、用户消息超 300 字符各自折到固定行数；
  用户消息按作者分两个 pane（人类 / `from_agent` 的 agent·系统来源），**两个 pane 都要能
  折** —— agent 发起的轮次（communicate / delegate / notify、编排提示、定时任务）正文常是
  几千字，只折人类那一侧等于把整屏让给它（TUI 侧守卫 `tests/test_turn_card_agent_fold.py`）。
- **明细模式**：逐条消息平铺（含工具调用与结果），turn 卡片不再重复渲染。逐条卡片的
  渲染口径由 `messageModel.ts` 统一定义，**TUI 逐条对齐**（`broca_tui/core/message_view.py`
  + `widgets/message/message_card.py`）：五类视觉家族（user / agent / tool / system / error）、
  发送者标签（`You` / `You → @agent` / `Agent · 来源` / `@name - Tool` / `Error` / `System`）、
  工具图标带调用状态、思考默认收起、工具「参数 / 结果 / diff」三段按 `DEFAULT_TOOL_DISPLAY`
  决定显隐与默认展开（`read_file` 无参数段、结果折叠，与 Web 一致）；`edit_file` /
  `write_file` / `todo_management` / `ask_user` 则走 Web 那四个 `tool-*` 专用槽的等价渲染 ——
  行级 diff 直接铺开、写入的文件正文、✅/⏳/⬜️ 待办清单、问题 + 选项 + `用户回答：`，
  **顶掉**通用的三段（`broca_tui/core/tool_payload.py`，没有专用内容时回落通用三段）；
  diff / 文件正文超过 15 行**折叠**成前 15 行 + 「显示全部 N 行 / 收起」按钮
  （Web 侧对应的是 `max-height: 24rem` 滚动框，TUI 卡片里没有嵌套滚动，用折叠等价）、
  用户消息超 300 字符折叠 + 附件 chips、错误带严重度与 `💡` 恢复建议、
  `system` 家族不显示头部。两端唯一的差异是 TUI 在注入消息（`data.tool_injected`）的发送者
  标签上加了 `· 工具注入` 后缀，避免被误当成用户手输。
  **哪些消息进列表**同样沿用 Web 的 `messagesSlice.processMessage` 判据（TUI 落点
  `broca_tui/core/message_process.py`，实时与历史两条路径共用）：`step_start` / `step_end` /
  `turn_start` / `turn_end` 骨架、`command` / `permission_*` / `task_*` 等协议消息、被撤销的行、
  `from_agent` 且无 `task_id` 的 user_message，以及**正文与思考都空的 `agent_response`**
  （模型决定调工具的那次回答）都不渲染 —— 服务端会把这些行一并返回，不过滤就会每步多出
  两三张只有头部的空卡片。只带 `reasoning_content` 的回答保留（渲染思考折叠）。
- **模式偏好的持久化（两端不同）**：都写 `broca_display_mode` + per-session 旧键
  `broca_display_mode_<sid>`（C14 双写）。Web 落在 `localStorage`，刷新/重开浏览器都还在；
  VS Code 落在 webview 的 `getState()` 快照，而**快照是 per-panel 的**（随面板销毁）。
  因此「顶栏 🔄 刷新页面」（宿主销毁旧面板 + 同一列新开一个）会把当前模式随 `refreshChat`
  一起上行、由宿主注入新面板的 `init-data.displayMode`，webview 侧
  （`broca-vscode/src/webview/src/platform/storage.ts::displayModeSeed`）拿它给 per-session
  键做读取兜底 —— 否则详细模式点一下 🔄 就掉回默认的「简洁」。
  仍**未覆盖**：抽屉里切到另一个会话（新面板，回到默认）、Reload Window。要覆盖这两条得把
  模式落到宿主 `globalState`，当前刻意没做（见 `broca-vscode/src/extension/config.ts:17`
  记录的主题方案可作参考）。

### 对话页截图（快捷键）

Web 与 VS Code 的截图能力由**内置扩展 `extensions/screenshot` 提供，默认启用**：
**`Ctrl + Shift + X`**（macOS 为 **`Cmd + Shift + X`**）。不想要这个热键时，到
**设置 → 扩展** 里把「截图」关掉即可 —— 宿主不再内置任何截图代码，关掉之后热键与遮罩一起消失
（重新打开需要刷新页面）。

1. 快捷键唤起浏览器的屏幕/窗口/标签页选择器（Chromium 默认预选「当前标签页」）；
2. 抓取一帧后全屏冻结画面，拖拽框选区域（不拖拽直接点击 = 整帧；`Enter` 复制、`Esc` 取消；画面上角实时显示裁剪后的源像素尺寸）；
3. 确认后裁剪为 PNG **写入系统剪贴板**并 toast 提示，**不会自动插入输入框**；若运行环境禁止写图片剪贴板，则自动降级为下载 `broca-screenshot.png`。

实现：`extensions/screenshot/`（契约见 [扩展开发指南](extensions-development.md)）
| 文件 | 职责 |
|------|------|
| `useScreenshot.ts` | 状态机（`idle → preparing → selecting → copying`）、全局快捷键绑定、剪贴板/下载降级、toast |
| `ScreenshotOverlay.vue` | 纯视图：冻结帧 letterbox 展示、拖拽选区、`Enter`/`Esc`、确认/取消按钮 |
| `capture.ts` | `getDisplayMedia` 抓帧（用完即 `track.stop()`）、裁剪、`ClipboardItem` 写入、下载降级 |
| `geometry.ts` | 无 DOM 的纯几何：选区归一化/裁剪、`contain` 适配、CSS px → 源像素映射 |

约束：`getDisplayMedia` 需要安全上下文（HTTPS 或 `localhost`）。该能力由宿主声明为 `capabilities.screenCapture`（Web：探测 `getDisplayMedia` 是否存在；VS Code webview：`false`），截图扩展在 `extension.json` 里以 `requires: ["clipboard", "screenCapture"]` 声明依赖：**能力缺失时宿主不会激活它**，因此组件既不渲染也不劫持 `Ctrl+Shift+X`（该组合在 VS Code 中是扩展视图），并且**不会**在每次刷新时弹「当前环境不支持截图」——设置 → 扩展里会显示该扩展「不适用」及缺失的能力名。宿主也可复用 `useScreenshot()` 自行挂触发按钮（那条路径在无法捕获时会提示原因），产出物始终是剪贴板图片。

### 语音输入（内置扩展 `voice-input`）

Web 与 VS Code 的语音输入由**内置扩展 `extensions/voice-input` 提供，默认启用**。聊天输入框右侧的麦克风按钮
就是该扩展注册的 `AudioInput` 组件：核心 `ChatInput` 只留一个挂载点，**扩展不在 = 按钮不在**（渲染
`data-testid="voice-hidden"`）。

| 项 | 内容 |
|---|---|
| 配置 | `~/.broca/configs/extensions/voice-input/configs.json`（与 `configs.json` 同目录的 `extensions/<id>/`；键集合见 `extensions/voice-input/README.md`，文件缺失时首次读取会自动落盘一份模板） |
| 环境变量 | **ASR 的 `BROCA_ASR_*` 通道已移除**，也没有 `configs.json` 的 `asr` 分组 —— 调参只认上面那份 JSON |
| REST 状态 | `GET /api/voice-input/status` |
| 音频通道 | `WS /api/asr/stream`（上行 16-bit LE PCM，下行 `status`/`partial`/`final`/`error`） |
| 停用 | 设置 → 扩展关掉「语音输入」：**前端立刻生效，无需刷新页面**（撤销组件 token）；`WS /api/asr/stream` 与 `/api/voice-input/status` **同时立刻 404**（后端运行期摘除路由，无需重启） |
| 依赖 | 识别引擎 `sherpa-onnx` 是后端**主依赖**（随 `broca-web/backend` 一起装）；模型文件路径由配置的 `model_dir` 决定 |

排障与验收命令（含真实麦克风演示步骤）见 `extensions/voice-input/README.md`。

## Web 后端

`broca-web/backend/` — FastAPI REST API 服务

- **API 路由**：sessions、session_runner、files（上传/raw 读取）、tasks、jobs、crews、commands、config、skills、tools、user
- **扩展自带路由**（`/api` + `backend.prefix` + 扩展自己的路径，扩展停用即消失）：
  `/api/feishu-bridge/status`、`/api/voice-input/status`、`/api/session/{id}/messages/search`、
  `/api/files/info|preview|edit`，以及语音的 WebSocket `/api/asr/stream`。**语音识别不是核心路由**
- **SocketIO Runtime**：集成 Broca SocketIO Server 运行时
- **认证**：Supabase JWT token 验证
- **Runner 集成**：管理 Session Runner 子进程
- **会话删除**：调用 `SessionCleanupService` 清理媒体缓存、runner 日志、定时任务与快照仓库

环境变量与端口配置见 [配置参考](configuration.md)。

## 前端统一构建与回滚（Phase 4）

Web 前端与 VS Code webview 共用三层包：`@broca/protocol` → `@broca/ui` → `@broca/features`，两端 app 只保留平台适配层（`platform/**`）与薄 view/shell。Element Plus 已完全移除；编译与架构守卫默认严格（`pnpm verify:all` 含全仓 error 门禁，`BROCA_STRICT_LINT=0` 仅作显式逃生舱）。

### 三层架构图（Task 5.3）

```text
Web app: broca-web/frontend/src/{platform/**, views/**}        VS Code webview: broca-vscode/src/webview/src/{platform/**, *main.ts}
        │  createBrocaPlugin({ platform, navigation })                    │  createWebviewApp() / bootstrap()
        └──────────────────────┬───────────────────────────────────────────┘
                               ▼
                   @broca/features  stores/slices · screens · components · plugin · themes/useTheme
                               ▼
                   @broca/ui       Ui* primitives · tokens.css · registry(6 tokens) · slots · CapabilityGate
                               ▼
                   @broca/protocol types · operations(REST/events/signals) · ports · testing(generator)

VS Code Extension Host: broca-vscode/src/extension/**  → 只依赖 @broca/protocol 的 bridge/envelope（不进 UI 层）
```

不变量：依赖只能向下；协议表是 REST/socket/channel 唯一事实源；app 不复制屏幕/store；扩展点选择规则见 [前端扩展开发指南](frontend-extension-development.md) §1（布局→slot、平台原生能力→注册表 token、能力有无→`CapabilityGate`、通用 UI→`Ui*`）。旧文件逐条去向见 [迁移对照表](frontend-migration-map.md)。

### workspace / CI 命令（仓库根执行）

| 目的 | 命令 |
|---|---|
| 安装后全量门禁（CI workflow 的 `verify:all`） | `pnpm verify:all` |
| 静态门禁：typecheck + lint + 架构扫描 + 清单一致性 + 格式检查 | `pnpm verify:static` |
| 一次运行两端全部 vitest（原生 `node:test` 已迁移） | `pnpm verify:test` |
| 覆盖率阈值显式门禁 | `pnpm test:coverage` |
| 仅架构守卫 / 仅协议清单一致性 | `pnpm verify:arch` / `pnpm verify:inventory` |
| Web 视觉 + axe + console + 计算样式 | `pnpm verify:visual:web` |
| 构建两端 / 打包 `.vsix`（打包本身会先构建，见下） | `pnpm build:all` / `pnpm package:vsix` |
| 开发启动 | `pnpm dev:web` / `pnpm dev:vscode` |

`pnpm package:vsix` 之前**必须先构建**——这一约束由 `broca-vscode/package.json` 的
`vscode:prepublish`（`npm run build` = `tsc --noEmit` + esbuild 打包 extension host + vite 打包
webview）保证：`vsce package` 会在打包前自动执行它，因此任何入口（`pnpm package:vsix`、
`pnpm --filter broca-chat exec vsce package`、`scripts/install.sh` Step 5）拿到的都是当前源码的产物。
回归背景：没有这个钩子时 `package:vsix` 只是把 `dist/` 里**已有**的文件塞进 `.vsix`，源码改了没重建
就会装出一个行为是旧版本、但版本号相同的扩展（`ViewColumn.Beside` 分屏这类改动因此"看起来没生效"）。

CI（`.github/workflows/frontend-unification.yml`）先在 base ref 用同一 Chromium/字体生成 Linux 视觉基线 artifact，再在被验证 ref 执行 `pnpm verify:all`；本机 darwin 快照不与 CI 混用。环境变量与回滚步骤由 Task 4.4 独占维护，见下面两节；本文只保留交叉引用。

### 扩展指南（指针）

新增 op/channel、组件与 token、主题、平台适配的逐步操作见 [前端扩展开发指南](frontend-extension-development.md)；被删组件/store/channel 与 C01–C14、I01–I16 的完整索引见 [迁移对照表](frontend-migration-map.md)。

### 环境变量

| 变量 | 用途 | 备注 |
|---|---|---|
| `VITE_API_BASE_URL` | Web app 的 REST 基址 | 默认 `/api`，见 `broca-web/frontend/src/platform/http.ts` |
| `BROCA_WEB_DIST` | `scripts/install.sh` 使用的预构建 Web 产物目录 | 设置后安装脚本不再触发 Web 构建，产物复制到原 nginx 目录 |
| `BROCA_VSIX` | 预构建的 `.vsix` 路径 | 设置后安装脚本不再触发 VS Code 打包 |
| `BROCA_STRICT_LINT` | 架构守卫严格开关 | 默认严格；`0` 关闭严格计数（仅调试用，不用于提交） |

### 回滚步骤（无 git tag 的 dry-run 口径）

仓库工作树全程无 commit/tag，无法执行 `git checkout <tag>` 真回滚。回滚可行性通过临时目录可重建演练验证：

```bash
git tag pre-shared-ui-<date>                    # 切换前打 tag
git checkout pre-shared-ui-<date>
pnpm install --frozen-lockfile && pnpm build:all # 重建被回滚的那一版
```

> Phase 4.4 用过的临时目录演练脚本（`drill-rollback.mjs` / `drill-install.mjs`）已在收尾清理中退役；
> 它们验证的结论（单一 lockfile、产物落位、偏好双写）现由 `pnpm verify:build` 与 C14 用例长期守住。

偏好兼容由 `packages/features/src/stores/preferences.ts` 的**双写 + 旧键不删**保证：`broca_display_mode` / `broca_theme` 等新键与 `broca_display_mode_<sid>` / `theme` 等旧键同时写入，升级后新入口读新键优先、回滚后旧入口仍可读到原值。对应测试 `packages/features/src/stores/c14-preferences.test.ts`。差异登记见 [验收矩阵](visual-baseline/acceptance-matrix.md)。

## VS Code 扩展

`broca-vscode/` — TypeScript 扩展

- 自定义 Chat Webview
- VS Code API 集成
- Socket.IO 实时通信

### 内置扩展的启停（启动门控）

webview 静态装配 5 个内置扩展（截图 / 消息搜索 / 文件预览 / 语音输入 / 消息统计），
**在 `mount()` 之前**先取一次 `GET /api/extensions`（`resolveBootEnablement()`，
`packages/features/src/extensions/enablement.ts`），把结果作为 `createExtensionHost({ enabled })`
的策略 —— 用户停用的扩展从一开始就不激活。

**回归背景**：这里曾经完全不问后端（唯一的对账入口是「切进设置屏」的 `watch(screen)`），
于是「停用消息统计」在 chat 里毫无效果，右侧栏的统计卡片一直在；面板是「一会话一 webview +
`retainContextWhenHidden: true`」，每次切会话重跑激活，看起来就像禁用永久失效。

失败方向是 fail-open：请求失败 / 响应畸形 / 超过 1200 ms → 没有策略 → 全部照常激活
（宁可多显示，也不给用户一个空页面）；后端没列出的 id 也按启用处理。代价是首屏多等一次
本地往返（e2e 的 `smoke.fixtures.ts` 已 mock 该路由，所以真实页面门禁的耗时不变）。

回归测试：`packages/features/src/extensions/enablement.test.ts`（7 例，含超时与畸形响应）、
`broca-vscode/src/webview/src/extensions.wiring.test.ts`（后端禁用 → `right` 槽无贡献 +
`disabled` 状态 + 手动再打开仍生效）、两端的 `app.wiring.test.ts`（入口顺序：门控 → 宿主 →
激活 → mount）。

### 主题持久化（`broca.theme`）

主题的**唯一持久副本**是 IDE 设置 `broca.theme`（`vscode-follow` / `light` / `dark`）：

- 设置页选择主题 → `ThemeBridge.set` → webview `setTheme` 上行 channel → `ConfigManager.setTheme()` 写 `broca.theme`；
- 扩展监听 `workspace.onDidChangeConfiguration('broca.theme')`，用 `themeChanged` 下行广播给**所有**存活面板（chat / crew / settings / create-session），不依赖某个面板自己 post；
- 首帧仍由 `extension/theme.ts` 把 `broca.theme` 注入 `<html data-broca-theme>`，所以 Reload Window / 重启后主题保留；
- Webview 的 `setState` 快照是 per-panel 的（没有 `WebviewPanelSerializer`），不能再把主题只写在那里。

回归测试：`broca-vscode/src/extension/errors.test.ts`（`setTheme` / 旧键不遮）、`bridge.test.ts`（`postThemeChanged`）、`broca-vscode/src/webview/src/platform/hostBridge.test.ts`（`theme.set` 上行 + `themeChanged` 载荷）、`packages/features/src/themes/{theme,theme-tristate}.test.ts`（reload 回填、跨面板同步）、`packages/ui/src/tokens/theme.test.ts` + `registry/registry.test.ts`（导入时不得抹掉宿主注入的首帧属性）。
### 入口：点图标直接进 chat 页面

activity bar 图标不再弹出「会话管理」树：`broca.sessionManager` 视图恒为空（`extension/launcherView.ts`，
VS Code 的图标只能 reveal 视图、不能绑命令），图标被点开时宿主直接打开 / 聚焦 chat 面板，然后
`workbench.action.closeSidebar` 收起侧边栏。会话的增删切换统一走 chat 页面内的会话抽屉。

默认落点（`extension/sessionLanding.ts`，与 Web 端 `packages/features/src/stores/sessionLanding.ts` 对齐，
但**按 workspace 收敛**）：

1. 本 workspace 的「上次打开的会话」（`context.globalState` 的 `broca_last_session_id:<归一化 workspace 路径>`，
   chat 抽屉切换会话也会更新）且仍然存在、且会话 workspace 属于本目录 → 进它；
2. 否则进当前 workspace 下的第一个会话（按路径边界匹配，`/ws/project2` 不算 `/ws/project`；列表由后端
   `GET /session/sessions?workspace=…` 过滤，不受其他项目会话数量影响）；
3. 当前 workspace 下一个会话都没有 → 打开**空状态聊天页**（顶栏导航栏照常可见，正文中部提示
   「当前工作区（X）还没有会话」+「创建会话」入口，不再弹右下角通知），**绝不跨 workspace 兜底**；
4. 空窗口（没打开文件夹）→ 退回全局最新会话 / 打开空状态聊天页。

> 为什么要按 workspace 分键：`context.globalState` 是**整机共享**的，单键记录会让 A 项目里点过的会话被
> B 项目的窗口读到 —— 表现为「点图标打开了别的项目的会话」。

> 「空状态聊天页」也是真面板：`ChatWebViewManager.openEmptyChat()` 用 `NO_SESSION_PANEL_KEY`（`''`）
> 把它登记进 `panels` 映射，`viewType`/标题/顶栏与普通聊天页一致，但**不连 socket、不拉会话历史、
> 不写 `globalState` 的「上次会话」**（webview 只在 `init-data.sessionId` 非空才 `autoConnectAndSubscribe`）。
> 页面里的「创建会话」走共享抽屉的 `auto-create`：提交后 `selectSession` → `sessionChanged` → 宿主换面板
> （见下节），所以空状态面板被替换、不会多开一个 tab。

回归测试：`broca-vscode/src/extension/{sessionLanding,launcherView,activation,chatWebView}.test.ts`
（`chatWebView.test.ts` 的 no-session panel 用例组覆盖空面板的开/聚焦/刷新/换面板/关闭）。

### 会话抽屉是「聊天页之上的一层」（VS Code 与 Web 一致）

chat 头部 ☰ 进入的会话管理**不是独立页面**，而是浮在聊天页之上的抽屉（Web 端是
`/chat/:session_id?drawer=sessions` 查询参数，chat 始终挂载）。VS Code 的 page adapter 里由
`broca-vscode/src/webview/src/shell/screenLayout.ts` 决定：

- `isChatMounted(screen)`：`chat` 与 `sessionDrawer` 都保持 `ChatWorkspace` 挂载 → 打开抽屉后消息、
  滚动位置、草稿都还在（回归：曾把 `sessionDrawer` 当独立屏，点 ☰ 聊天内容整块消失）；
- `isSessionDrawerOpen(screen)`：抽屉可见性**只**由当前屏幕推导，关闭一律 `navigation.back()`
  （回归：本地 `drawerVisible = false` 会留下「抽屉关了、屏幕还停在 sessionDrawer」的整页空白，
  只能重载 webview 恢复）。

回归测试：`broca-vscode/src/webview/src/shell/{screenLayout.test.ts,navTargets.test.ts}`。

### 抽屉里切会话 = 在同一列换面板（`extension/sessionSwitch.ts`）

`ChatWebViewManager` 里**面板 ↔ 会话是 1:1** 的：`openChat()` 用创建时的 `sessionId` 建 socket、
拉历史、解析 workspace/tools/skills，并把它闭包进 panel 的 message router。所以 webview 抽屉里
切会话时宿主不做「原地改 id」（那需要重建 socket 并重挂 handlers，残留订阅会把旧会话的消息继续
推进同一面板），而是：

1. `planSessionSwitch(当前面板会话, payload.sessionId)`（纯函数，`sessionSwitch.test.ts`）判断动作：
   载荷缺字段 / 空白脏串 / 面板归属未知（`undefined`，不在 `panels` 里）/ 同一会话 → `noop`
   （只更新「上次打开的会话」记录）；**空状态面板**（当前会话是空串，归属已知）→ 与普通会话切换一样走
   `swap`；**真·空串 `''`**（当前工作区最后一个会话被删掉）→ `swap` 到空状态面板；
2. 否则 `openChat(目标会话, 原列)`：目标会话已有面板就 reveal，没有就在同一列新开；
3. 新面板拿到后 `reveal()` 并 **dispose 旧面板**（`disposeSession(旧会话)` 清掉它的 socket 与
   runner 轮询）。打开失败时保留旧面板，不让用户两头空。目标是空状态面板时第 2 步换成
   `openEmptyChat(原列)`，同样 dispose 旧面板。

> 空状态面板也走这条链路：`openEmptyChat()` 把面板登记在 `panels` 的 `''` 键上，所以在空状态页里
> 选中 / 创建会话时 `from` 就是 `''` —— 新会话面板在原列打开后，空面板被 dispose，用户始终只有
> 一个 Broca chat tab。

### 删除当前会话：落点只在当前工作区，删空了就换成空状态面板

抽屉里删掉**当前**会话后，`useSessionDeletion`（两端共用）会重拉列表并按「上次会话 → 列表第一个 →
提示创建」选落点。VS Code 的两处宿主差异（`App.vue` 的注入）：

- `resetFilters` **保留「只看当前项目」筛选**（`setFilterByWorkspace(Boolean(defaultWorkspace))`），
  没打开文件夹时才回退全库 —— 与上面「默认落点」的 workspace 收敛规则一致。回归：以前这里会关掉
  筛选，删掉本工作区最后一个会话后落点挑到别的项目的会话上，看起来像「面板自己换了个陌生会话」；
- 没有落点（当前工作区一个会话都不剩）→ `onNoLanding` 清掉旧会话状态后上行
  `sessionChanged { sessionId: '' }`，宿主按上面的 `swap` 分支换成**空状态面板**（同列 + 关旧面板）。
  回归：以前只清 webview 本地状态，面板仍挂在已删会话的键上 —— 空状态页永远不出现（输入框/左右侧栏
  照旧渲染），顶栏 🔄 还会拿着已删 id 去 `openChat()` 报「打开聊天失败」。由于面板会被整体替换，
  删空后**不再**自动弹「创建新会话」弹窗：创建入口就是空状态页中间的 CTA。
  拉列表失败（`sessionsLoaded === false`）时不上行，避免拿一张空快照误报「当前工作区没有会话」。

回归测试：`broca-vscode/src/extension/sessionSwitch.test.ts`、
`broca-vscode/src/extension/chatWebView.test.ts`（no-session panel 用例组）、
`broca-vscode/src/webview/src/app.wiring.test.ts`（删除当前会话的落点接线）。

webview 侧 `App.vue` 的 `selectSession()` 因此不再 `autoConnectAndSubscribe()`：新面板的
`ready` 会用新会话 id 完整初始化，旧面板重连只会白跑一遍。

### 双击会话卡片 = 在新 tab/面板打开（`SessionCard` → 宿主）

抽屉里**单击**会话是「在当前 tab/面板打开」（Web 是当前路由跳转，VS Code 是同列换面板），
**双击**则在新 tab/面板打开，两个会话可以并存：

| 宿主 | 单击 | 双击 |
|------|------|------|
| VS Code | `sessionChanged` → 同列换面板（上面的 `planSessionSwitch`） | `openChat` + `newPanel: true` → `planOpenInNewPanel` 判定，在**当前列新开一个 tab**（`panel.viewColumn`，**不分屏**），当前面板与其会话都不动；webview 随后 `closeDrawer()` 收起抽屉 |
| Web | `router.push('/chat/:id')` | `window.open(router.resolve('/chat/:id').href, '_blank')`，**浏览器新标签页**；当前标签页不跳转，但同样 `closeDrawer()` 收起抽屉 |

两端共用 `packages/features/src/components/session/SessionCard.vue`，它必须先把单击延后一个
**双击窗口**（250ms）再 emit `open`、双击到达时撤销它：否则第一击就把当前视图切走（VS Code
里甚至直接销毁当前 webview），第二击的 `dblclick` 落在已销毁的视图上，双击会退化成单击。
移动端（`mobile` → `doubleClickOpen=false`）关掉这层语义：触屏没有可靠的 `dblclick`，单击立即打开。

两端双击后都**收起抽屉**：VS Code 的新 tab 一开就抢走焦点，Web 则是新标签页在后台打开 ——
抽屉留着不开，用户切回来时看到抽屉还摊着，会以为双击没生效。收起只回退浮层、不切会话
（VS Code `closeDrawer()` → `navigation.back()`；Web `closeDrawer()` → 去掉 `?drawer=sessions`），
所以当前 tab 仍停在自己的会话上。

回归测试：`packages/features/src/components/session/session.test.ts`（卡片/列表）、
`packages/features/src/screens/screens.test.ts`（抽屉只上抛 `openInNew`，不 `select` 不导航）、
`broca-vscode/src/extension/sessionSwitch.test.ts`（`planOpenInNewPanel`）、
`broca-vscode/src/webview/src/app.wiring.test.ts`（两端接线守卫）、
`broca-web/frontend/src/views/__tests__/chat.view.test.ts`（新标签页）。

## 桌面语音悬浮球（Electron）

`broca-desktop/` — 基于 Electron 的桌面语音交互悬浮球（透明、无边框、置顶、可鼠标穿透）。

- **特性**：Silero VAD 切段 → 后端 `voice-input` 扩展 WebSocket ASR → 发送到选定会话的 Agent；实时消息展示；Edge TTS 朗读回复（含回音消除保护）；会话/Agent 选择面板；配置弹窗
- **安装为系统应用**：`sh scripts/install.sh --desktop`（macOS → `/Applications/Broca Desktop.app`，统一 ad-hoc 签名；Linux → AppImage + 应用入口）
- **命令行启动**：`broca desktop`（`--dev` 开发模式 / `--no-build` 跳过构建）
- **配置**：唯一来源 `~/.broca/desktop/config.json`，默认后端 `http://localhost:9000` / `http://localhost:6868`

详见 [broca-desktop/README.md](../broca-desktop/README.md)。
