# Broca Desktop — 桌面语音悬浮球

基于 Electron 的桌面语音交互悬浮球：透明、无边框、置顶、可鼠标穿透，用语音或文本与 Broca 会话/Agent 实时交互并朗读回复。

## 功能

- **悬浮球窗口**：透明无边框、`alwaysOnTop`，非交互区鼠标穿透；支持拖动改位置（位置持久化）。
- **语音输入**：Silero VAD（`@ricky0123/vad-web`）切段 → 后端 `voice-input` 扩展 WebSocket ASR → 文本可自动/回车发送到选定会话的 Agent。
- **实时消息**：展示思考中 / 工具调用 / 回复等最新一条动态。
- **TTS 朗读**：回复通过 Edge TTS（`@andresaya/edge-tts`）合成并朗读，支持手动停止与回音消除保护（原生 TTS 无法做 AEC，朗读期间半双工静默）。
- **会话 / Agent 选择面板**：列出会话与 Agent，二级菜单选择目标 Agent；可新建会话。
- **配置弹窗**：修改后端地址、VAD 阈值、发送模式、TTS 开关/音色、可见性等，保存即生效并落盘。
- **顶栏图标菜单**：显示/隐藏悬浮球、退出应用。

## 配置

唯一配置来源：`~/.broca/desktop/config.json`（首次启动按默认值生成）。

关键字段：

| 字段 | 默认 | 说明 |
| ---- | ---- | ---- |
| `backend.restUrl` | `http://localhost:9000` | 后端 REST 地址（生产默认） |
| `backend.socketUrl` | `http://localhost:6868` | Socket.IO 地址（生产默认） |
| `vad.minSilenceMs` | `400` | 静音切段阈值（ms） |
| `sendMode` | `auto` | 识别文本发送方式（`auto` / `enter`） |
| `tts.enabled` | `true` | 是否朗读回复 |
| `window.x` / `window.y` | — | 悬浮球位置（拖拽后持久化） |

> 若连接 `broca web` 开发服务，请把地址改为 `9001` / `6666`。

## 安装

推荐通过安装脚本安装为系统应用：

```bash
sh scripts/install.sh --desktop
```

脚本会依次 `electron-vite build` → `electron-builder` 打包 → 安装为系统应用：

- **macOS**：拷贝到 `/Applications/Broca Desktop.app`（`/Applications` 不可写时 `sudo`，再回退 `~/Applications`）
- **Linux**：AppImage 安装到 `~/.local/bin/BrocaDesktop.AppImage`，并创建 `~/.local/share/applications/broca-desktop.desktop` 应用入口

安装后即可从系统应用列表（macOS 的「应用程序」/ Spotlight 搜索 “Broca Desktop”）启动。

## 命令行启动（开发 / 手动）

```bash
broca desktop              # 构建并启动（electron-vite preview）
broca desktop --dev        # 开发模式（改代码自动重建/热更新）
broca desktop --no-build   # 跳过构建，直接用已有 out/ 启动
```

## 开发

在仓库根执行（`broca-desktop` 是 pnpm workspace 成员）：

```bash
pnpm install

pnpm --filter broca-desktop dev         # 开发模式（electron-vite dev）
pnpm --filter broca-desktop build       # 构建到 out/
pnpm --filter broca-desktop typecheck   # 类型检查
pnpm --filter broca-desktop test        # 单元测试（vitest，desktop 项目）
pnpm --filter broca-desktop package     # electron-builder 打包成系统应用
pnpm --filter broca-desktop dist        # 构建 + 打包一步到位
```

## 打包（electron-builder）

配置见 [`electron-builder.yml`](./electron-builder.yml)：

- `appId: com.broca.desktop`，`productName: Broca Desktop`
- **macOS**：`dir` 目标产出 `dist/mac*/Broca Desktop.app`，统一 **ad-hoc 签名**（`identity: "-"`，不依赖任何 Apple 账号，任何机器可自行构建运行；如需对外分发请改为 Developer ID 并开启 hardenedRuntime + 公证）
- **Linux**：AppImage 产物

构建产物在 `broca-desktop/dist/`。

## 目录结构

```
broca-desktop/
├── electron.vite.config.ts   # electron-vite 构建配置
├── electron-builder.yml      # 打包/签名配置
├── src/
│   ├── main/                 # 主进程（窗口 / 托盘 / 配置 IPC / TTS / REST 代理）
│   ├── preload/              # 预加载脚本（暴露 voiceApi）
│   ├── renderer/             # 渲染进程（悬浮球 UI / VAD / ASR / TTS / socket）
│   └── shared/               # 主/渲染共享的纯逻辑（配置、VAD 门控、回音消除、消息展示等）
└── out/                      # 构建产物（git 忽略）
```
