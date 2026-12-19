# 快速开始与部署

> [← 返回 README](../README.md)

环境要求、安装部署、服务管理、CLI 命令以及各客户端的安装方式。

## 环境要求

| 依赖 | 版本 | 说明 |
| ---- | ---- | ---- |
| Python | ≥ 3.12 | 主语言；安装脚本也会检查 ≥ 3.12 |
| Node.js | ≥ 20.19 | 前端/扩展构建（`package.json` 的 `engines`）；未检测到时安装脚本退化为「只装后端」 |
| pnpm | 10.33.x | 仓库根 workspace 的 lockfile 由 pnpm 管理；有 npm 时安装脚本会尝试自动安装 pnpm |
| nginx | 任意版本 | 生产前端部署需要；缺失时可用 `--skip-frontend` 只部署后端 |
| Poetry | 可选 | 本地 Python 开发用；`install.sh` 使用 venv + pip 安装 |

## 一键安装

```bash
# 克隆项目
git clone https://github.com/lawRossi/Broca && cd broca

# 一键安装（也可以运行 broca service install，效果相同）
sh scripts/install.sh
```

安装脚本主要做这些事：

1. 在仓库根执行 `pnpm install --frozen-lockfile`，统一安装前端 workspace 依赖（不再在前端子目录各自安装）；
2. 安装 Broca Python 包到 `~/.broca/venv`（或当前激活的虚拟环境）与 supervisor；
3. 用 `alembic -x db_url=...` 迁移数据库，并由 `scripts/gen_backend_env.py` 生成后端 `.env`（含 `JWT_SECRET` / `CORS_ALLOW_ORIGINS` 生产护栏）；
4. 构建 Web 前端和 VS Code `.vsix`，后端源码部署到 `~/.broca/web/backend/`，前端**只部署构建产物**；
5. 生成 `~/.broca/nginx-broca.conf` 与 supervisor 配置；配置后端/Socket.IO 端口并按需生成 HTTPS 自签证书。

可用参数与环境变量：

| 参数 / 变量 | 默认值 | 说明 |
| ----------- | ------ | ---- |
| `--https` / `--no-https` | 交互询问 | HTTPS 时生成自签证书，HTTP 5166 自动重定向到 8443 |
| `--skip-frontend` | 关闭 | 不构建前端/扩展，只安装后端 |
| `--desktop` | 关闭 | 额外构建桌面应用（Electron 语音悬浮球 `broca-desktop`），打包并安装为系统应用（macOS → `/Applications`，Linux → AppImage + 应用入口） |
| `PORT` | `9000` | 后端 HTTP 端口 |
| `BROCA_SOCKETIO_PORT` | `6868` | Socket.IO 端口 |
| `BROCA_WEB_DIST` | 空 | 使用预构建前端 dist，跳过构建 |
| `BROCA_VSIX` | 空 | 使用预构建 `.vsix`，跳过打包 |

安装目录结构：

```
~/.broca/
├── configs/
│   ├── configs.json               # 全局配置（含 execution 执行参数）
│   ├── llm_config.json            # LLM 配置（由模板生成，需填写 API Key）
│   ├── decision_config.json       # 决策模型配置
│   ├── tool_permission_config.json
│   └── agents/                    # Agent 角色配置
├── data/
│   ├── sessions.db                # 主数据库（会话、消息、Agent）
│   └── backend.db                 # Web 后端数据库（用户、认证）
├── web/backend/                   # FastAPI 后端源码 + 生成的 .env
├── venv/                          # Python 虚拟环境（复用当前 venv 时不新建）
├── frontend-dist/                 # macOS 前端静态产物；Linux 通常是 /var/www/broca/frontend
├── media_cache/                   # 媒体物化缓存（按 session/agent 分目录，3 天 TTL）
├── snapshots/                     # Git 快照仓库
├── certs/                         # HTTPS 自签证书（启用 HTTPS 时）
├── logs/                          # supervisord / 后端日志
├── supervisor/supervisord.conf    # supervisor 配置
├── run/supervisord.pid
├── install.json                   # 安装信息与端口记录
└── nginx-broca.conf               # 由安装脚本生成的 nginx 站点配置
```

**注意**：首次使用需要在 `~/.broca/configs/llm_config.json` 填写 API Key。配置采用 `base_url` / `api_key` / `models` 结构，模型级 `meta.modality` 声明可用模态，`meta.media_limits` 控制图片内联大小；完整示例见仓库中的 `configs/llm_config_template.json`。详见 [配置参考](configuration.md)。

## 服务管理

```bash
# 启动所有生产服务（supervisor 托管后端 + 启用 nginx 站点）
broca service start

# 查看服务状态 / 重启 / 停止
broca service status
broca service restart
broca service stop
```

服务端口取自安装时写入的配置（`install.json` / `configs.json` / 后端 `.env`），不是运行期环境变量。运行时配置是**纯文件驱动**，详见 [CI / 生产环境变量](ci-environment-variables.md)。

## CLI 命令

| 命令 | 说明 |
|------|------|
| `broca` / `broca tui` | 启动 TUI 终端界面（默认行为） |
| `broca web [frontend\|backend]` | 启动 Web 开发服务（默认 7001 / 9001） |
| `broca desktop` | 构建并启动桌面语音悬浮球（Electron）；`--dev` 开发模式、`--no-build` 跳过构建 |
| `broca service install/start/stop/restart/status` | 一键安装 / 管理生产服务 |
| `broca run <yaml>` | 从 YAML 配置运行 Crew 编排（支持 `--validate` 仅校验） |
| `broca worktree create/delete/list` | 管理 git worktree 及关联会话 |
| `broca snapshot gc` | 清理孤儿快照目录 |
| `broca create-user` | 创建 Web 后端用户 |
| `broca --version` | 查看版本 |

## 部署架构

`install.sh` 安装的默认拓扑（单入口，WebSocket 走 nginx 代理）：

```
浏览器 ──→ nginx(:5166 HTTP / :8443 HTTPS)
                    ├── proxy /api/       → FastAPI(:9000)
                    ├── proxy /socket.io/ → Socket.IO(:6868)
                    └── static            → ~/.broca/frontend-dist (macOS)
                                             /var/www/broca/frontend (Linux)
```

- 启用 HTTPS 时，只需放行 8443（5166 用于跳转到 HTTPS）；未启用时访问 `http://localhost:5166`。
- 开发模式 `broca web`：前端 7001、后端 9001、Socket.IO 6666；各端口可通过 CLI 参数或 `.env` 调整。
- `scripts/install.ps1`（Windows）是独立安装路径，仍使用 7001 / 9001 / 6666。
- 端口标准、worktree 端口方案见 [配置参考](configuration.md#端口标准)。

## 前端统一构建与验证

Web 前端与 VS Code webview 共用 `@broca/protocol → @broca/ui → @broca/features` 三层包，app 只保留 `platform/**` 适配层与薄 view；依赖只能在仓库根用 pnpm workspace 安装。

```bash
pnpm install --frozen-lockfile
pnpm verify:all          # typecheck + lint + 架构 + 清单 + 格式 + 测试 + 构建 + 视觉
pnpm dev:web             # Web 开发
pnpm dev:vscode          # VS Code 扩展开发
```

细项与 CI 说明见 [前端与客户端](clients.md#前端统一构建与回滚phase-4)、[前端扩展开发指南](frontend-extension-development.md) 和 [CI 环境变量](ci-environment-variables.md)。

## TUI 终端界面

Broca 提供基于 [Textual](https://textual.textualize.io/) 的终端用户界面（TUI），可在终端中直接使用：

```bash
# 启动 TUI 界面
broca
```

TUI 界面功能：

- 实时会话切换
- Agent 侧边栏（显示 Agent 状态和统计信息）
- 消息历史浏览
- 权限请求对话框
- 键盘快捷键操作

更多见 [前端与客户端](clients.md#tui-终端界面)。

## VS Code 扩展安装

安装脚本会在 `broca-vscode/` 下打包 `.vsix`。安装方式如下：

**方式一：通过 VS Code 界面安装（推荐）**

1. 打开 VS Code
2. 点击左侧活动栏的 **Extensions** 图标（或按 `Ctrl+Shift+X`）
3. 点击扩展面板右上角的 `...` 菜单，选择 **Install from VSIX...**
4. 选择 `broca-vscode/broca-chat-0.1.0.vsix` 文件

**方式二：通过命令行安装**

```bash
code --install-extension broca-vscode/broca-chat-0.1.0.vsix
```

安装完成后，VS Code 左侧活动栏会出现 Broca 图标，点击即可使用。

**配置连接**：扩展设置 `broca.serverUrl` / `broca.wsUrl` 默认指向 `http://localhost:9000` 和 `http://localhost:6868`，与 `install.sh` 的生产端口一致。若连接 `broca web` 开发服务（9001 / 6666）或 worktree，请在 VS Code 设置中搜索 `broca` 改为实际端口。

## 桌面语音悬浮球（Electron）

`broca-desktop/` 是一个 Electron 桌面应用：透明置顶悬浮球，支持语音输入（VAD → 后端 `voice-input` 扩展 ASR）、实时消息展示与 TTS 朗读。

**安装为系统应用**（macOS → `/Applications/Broca Desktop.app`；Linux → AppImage + 应用入口）：

```bash
sh scripts/install.sh --desktop
```

安装脚本会用 `electron-builder` 打包（macOS 统一 **ad-hoc 签名**，不依赖 Apple 账号，任何机器可自行构建运行）。也可在仓库根手动构建/打包：

```bash
pnpm --filter broca-desktop build     # 构建到 out/
pnpm --filter broca-desktop package   # electron-builder 打包
```

**命令行启动**（开发 / 手动）：

```bash
broca desktop              # 构建并启动（electron-vite preview）
broca desktop --dev        # 开发模式（改代码自动重建/热更新）
broca desktop --no-build   # 跳过构建，直接用已有 out/ 启动
```

**配置**：唯一来源 `~/.broca/desktop/config.json`（首次启动生成），默认后端地址 `http://localhost:9000` / `http://localhost:6868`（生产端口）。详见 [broca-desktop/README.md](../broca-desktop/README.md)。
