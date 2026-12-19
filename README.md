# Broca — 轻量级 Agent 框架

<div align="center">

**一个可扩展的智能体框架，支持多端实时交互**
· 组件化插件架构 · 多 LLM 供应商 · 多智能体编排 · 子进程隔离 · 跨会话记忆

</div>

### Web Demo

<img width="1920" height="1201" alt="Web UI" src="https://github.com/user-attachments/assets/6e8e40ed-15ca-4a7c-9c41-9bd3ed92780e" />

### Vscode Demo

<img width="1600" height="1001" alt="Vscode UI" src="https://github.com/user-attachments/assets/b1d7abe2-314f-4fbb-894d-06d2d830c491" />

### TUI Demo

<img width="1920" height="1201" alt="TUI" src="https://github.com/user-attachments/assets/eb8fb062-cea1-487b-95c9-8f94fe2e0fbb" />

---

## 为什么选择 Broca

- **模块化装配**：22 个组件接口（ABC，含 AgentMessenger）+ 3 个策略/钩子接口，由 `ComponentRegistry` 统一装配，支持作用域、三级优先级解析与 entry point 惰性加载
- **非阻塞执行**：Strategy + Hook 架构驱动的执行引擎，可在 Agent 运行中追加用户输入或 Agent 通知，无需等待当前 turn 结束
- **多智能体编排**：Pipeline / Supervisor-Worker / Round-Table / Composite 四种拓扑，有向图驱动、共享黑板、并行扇出、条件跳转与人在环路
- **多端实时交互**：基于 Socket.IO，Web / TUI / VS Code 共享同一套消息通道，投递 ACK 保证线序
- **安全隔离**：每个会话运行在独立子进程，心跳监控 + IPC 多路复用；基于 Git Step 级快照的撤销/重做
- **长期记忆**：会话短期压缩 + 跨会话持久化记忆（独立子 Agent 提取），Skill 可由 Agent 自主创建与进化
- **媒体按需物化**：图片/文件以轻量 `ref://` 引用持久化，发往 LLM 前才物化为 base64 或 provider `file_id`
- **前端统一**：Web 与 VS Code 共用 `@broca/protocol → @broca/ui → @broca/features` 三层包，app 仅保留平台适配层与薄 view；pnpm workspace 统一构建、测试与门禁

## 快速开始

环境要求：Python ≥ 3.12、Node.js ≥ 20.19（缺少 Node 时安装脚本可只装后端）、pnpm 10.x（或 npm）、nginx（生产前端部署）。

```bash
git clone https://github.com/lawRossi/Broca && cd broca
sh scripts/install.sh          # 或 broca service install；一键安装到 ~/.broca/
# 首次使用需填写 ~/.broca/configs/llm_config.json 中的 API Key
# 安装脚本会询问是否启用 HTTPS，也可用 --https / --no-https / --skip-frontend 指定
# 加 --desktop 可额外打包并安装桌面语音悬浮球（Electron 应用）
broca service start            # 启动 supervisor 托管的后端 + nginx 前端站点
```

`broca service start` 后访问 `http://localhost:5166`（启用 HTTPS 时为 `https://localhost:8443`，HTTP 自动重定向）。后端默认 `9000`、Socket.IO 默认 `6868`，可用 `PORT` / `BROCA_SOCKETIO_PORT` 覆盖；`broca web` 开发模式使用 7001 / 9001 / 6666。`scripts/install.ps1`（Windows）仍使用 7001 / 9001 / 6666。

> 完整安装目录结构、服务管理、CLI 命令、客户端安装、预构建产物与部署架构见 [快速开始与部署](docs/getting-started.md)。

## 架构一览

![系统架构图](resource/system_architecture.png)

核心思路：**薄编排器 + 可替换组件**。所有核心能力（LLM 客户端、工具执行、通信、权限、压缩、快照、编排等）都通过 `ComponentRegistry` 按作用域装配；执行引擎只负责 turn/step 生命周期，重试、工具并发、快照、记忆分别由 Strategy 与 Hook 承担。`Agent.create()` 是组合根。

```
Agent ──→ LoopEngine (薄编排) ──→ LLM Strategy → Tool Strategy
                    │
                    └──→ Hooks: Snapshot → Broadcast → DeadLoop → Compression → Cleanup
```

| 模块 | 能力 |
|------|------|
| 核心运行时 | Agent 装配、循环引擎、工具系统、会话/子进程隔离、上下文与记忆、快照撤销 |
| 多智能体编排 | 4 种拓扑、有向图路由、共享黑板、HITL、图校验 |
| Skill 与命令 | Markdown 定义技能、Agent 自主创建/进化、`/` 快捷命令 |
| 高级特性 | System One 决策组件、Agent 间通信、媒体按需物化 |
| 客户端 | Web 与 VS Code 共享三层前端包 + 平台适配层、Textual TUI |
| 前端工程 | pnpm workspace、`pnpm verify:*` 静态/测试/构建/视觉门禁、CI |
| 配置 | LLM / 决策 / Agent / MCP / 运行环境 |

## 文档导航

| 文档 | 内容 |
|------|------|
| [快速开始与部署](docs/getting-started.md) | 环境要求、一键安装、服务管理、CLI、部署架构、TUI / VS Code 安装 |
| [核心架构与运行时](docs/architecture.md) | 组件化插件架构、技术栈、Agent/引擎/工具/会话/通信/Runner/记忆/快照、设计模式 |
| [多智能体编排](docs/orchestration.md) | 4 种拓扑的 YAML 示例、有向图模型、黑板、路由、循环控制、Demo |
| [Skill 与命令系统](docs/skills-and-commands.md) | Skill 定义/来源管理/进化、命令架构与可用命令 |
| [决策、通信与媒体](docs/advanced-features.md) | System One 决策、`communicate` 三种模式、`ref://` 媒体物化 |
| [前端与客户端](docs/clients.md) | Web / TUI / VS Code / 桌面语音悬浮球四端能力、三层共享包、workspace/CI 命令、截图能力 |
| [前端扩展开发指南](docs/frontend-extension-development.md) · [迁移对照表](docs/frontend-migration-map.md) | 扩展点/slot/token、平台适配与旧文件迁移索引 |
| [配置参考](docs/configuration.md) | configs.json、LLM、媒体、决策、Agent、MCP、环境变量、端口、环境隔离 |
| [插件开发指南](docs/plugin-development-guide.md) | 组件接口、作用域、注册方式、开发示例、信任边界 |
| [项目结构](docs/project-structure.md) | 完整目录树与各模块职责 |
| [开发环境与 CI](docs/dev-worktree-setup.md) · [CI 环境变量](docs/ci-environment-variables.md) | Worktree 隔离、端口方案、CI 配置 |

## 常用命令速查

| 命令 | 说明 |
|------|------|
| `broca` / `broca tui` | 启动 TUI（默认行为） |
| `broca web [frontend\|backend]` | 启动 Web 开发服务 |
| `broca desktop` | 构建并启动桌面语音悬浮球（Electron） |
| `broca service install/start/stop/restart/status` | 一键安装 / 管理生产服务 |
| `broca run <yaml>` | 从 YAML 配置运行 Crew 编排 |
| `broca worktree create/delete/list` | 管理 git worktree + 会话 |
| `broca snapshot gc` | 清理孤儿快照 |
| `broca create-user` | 创建 Web 后端用户 |
| `broca --version` | 查看版本 |
| `pnpm verify:all` | 前端全量门禁（typecheck/lint/架构/测试/构建/视觉） |

开发测试：后端 `poetry run pytest broca/tests`；前端 `pnpm install --frozen-lockfile` 后运行 `pnpm verify:all`（本地开发可用 `pnpm dev:web` / `pnpm dev:vscode`）。
