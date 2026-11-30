# 前后端扩展插件平台重构 + 三个功能外迁为内置扩展 — Phase 6: 端到端目标验收 — Execution Report

## Overview

| Item | Content |
|------|---------|
| Plan File | `plans/extensions-plugin-platform-refactor-plan.md`（Phase 6 = 行 1017–1046；23 步脚本 = 行 50–74） |
| Phase | Phase 6: 端到端目标验收（Task 6.1） |
| Status | ✅ Pass |
| 验收记录 | `reports/extensions-platform-acceptance.md`（G1–G4 逐条证据） |
| 截图证据 | `docs/visual-baseline/extensions/`（37 张，`step-03` … `step-20b`） |

## Plan Anchor Confirmation

- [x] 执行前重读计划：阶段目标、阶段 AC（1 条）、并行执行图（仅 Task 6.1）、Task 6.1 的 4 个步骤与 4 条 AC（= G1–G4）
- [x] 逐条确认 AC 口径：AC 就是目标契约 G1–G4，**不允许**改写为任务清单复述；任何 G# 不成立 → 回对应任务修，不得降级为「已知问题」
- [x] 依赖检查：Task 1.1–1.3 / 2.1–2.3 / 3.1–3.6 / 4.1–4.2 / 5.1–5.4 全部 `completed`（Phase 1–5 parent 已 completed）

## Task Completion

| Task | Status | Plan ACs | Actual Result | Deviation |
|:----:|:------:|----------|---------------|-----------|
| Task 6.1: 端到端目标验收 | ✅ | G1：三项功能在 Web/VS Code 与改造前逐项一致；`verify:visual:web` 全绿；迁移后用例数 ≥ 迁移前 | 第 4–8 步真实浏览器全绿（截图 toast + 剪贴板 PNG、文件页浏览/预览/编辑/深链/图片、搜索 2413 条 + 排序 + Esc）；`verify:visual:web` 17 passed / 34 skipped；用例数 截图 50→54、搜索 17→22、文件 26→45；computed-style 快照三元素逐字段锁定 | 第 8 步用「同一 webview 产物 + harness」代替脚本化 VS Code 窗口；搜索查询在该 harness 内拿不到会话 id（宿主引导未模拟），已在 Web 端用真实会话验证同一份共享实现；真实 vscode webview 无 `getDisplayMedia` 时截图不注册 overlay —— 与改造前一致 |
| Task 6.1 | ✅ | G2：关掉任一内置扩展 → 入口/弹窗/页面与后端路由全消失；重开恢复且跨重启保持；后端不可达按本地状态渲染 | 第 10–17 步：🔍 消失、📂 消失、`/files` 占位页、热键失效；`extensions.json` 唯一真源；后端重启后 4 条扩展端点 404、4 条核心端点 200；重开后前端即时恢复、重启后端端点回到 200；移走 `extensions/screenshot` → 两处构建失败并点名 `@broca/ext-screenshot` | **发现 G2 缺口并修复**：`screenshot`（纯前端扩展）不在 `GET /api/extensions` 里、`PUT` 404 → 开关点了回弹。见下方 Deviations #1 |
| Task 6.1 | ✅ | G3：手写外部扩展不重编宿主即出现；移除即消失；版本错配/`activate` 抛错隔离 | 第 18–20 步：fixture 丢进 `public/extensions/` → `[data-testid="hello-ext"]` 出现（header 顺序 🔍 → 📂 → Hello），点击 toast「hello from extension」；从 `index.json` 移除 → 按钮 0、console.error 空、只留一条 info；`apiVersion:999` → 该行「加载失败 / host api mismatch (plugin 999, host 1)」，宿主 workspace/🔍/📂 全在 | 无 |
| Task 6.1 | ✅ | G4：扩展贡献的 API 可访问；停用并重启后 404；核心路由不受影响；生产安装布局下三个内置扩展都被发现 | 第 13/15/16 步 curl 证据链完整；第 21–23 步沙箱生产布局：`web/extensions` 三个扩展含 `extension.json`、无 `src/node_modules/dist`、`BROCA_EXTENSIONS_DIR` 与 `settings.extensions_root` 同路径、沙箱后端 `GET /api/extensions` 返回 **3**、白名单内文件 `/files/preview` 200 | 第 23 步计划期望 `/etc/hostname` → 200，实测应用级 404（文件白名单拒绝 `/etc`，dev 实例同路径同样 404，属既有安全行为）；白名单内文件 200 |

> ✅ = 全部 AC 满足（含「修复后满足」）

## Test Evidence

| Item | Content |
|------|---------|
| Baseline file | `plans/reports/execution/extensions-plugin-platform-refactor-phase-5-test-baseline.md`（本计划唯一基线，Phase 5 建立：features 56/722、frontend 26/444、broca-chat 33/867、guards 9/81 → 124 files / 2114 passed） |
| Baseline command | `pnpm test:all`(root project 列表) + `pnpm test:backend` |
| Baseline result | 124 files / 2114 passed / 0 failed |
| 计划强制门禁（第 1 步，开工时一次） | `pnpm install --frozen-lockfile` rc=0；`pnpm build:extensions` rc=0；`pnpm verify:static` rc=0；`pnpm verify:test` rc=0（**183 files / 2614 passed** + backend **61 passed**）；`cd broca-web/backend && poetry run pytest -q` rc=0（**42 passed**，不带路径参数） |
| Phase-end command（本阶段改动后，L2） | `pnpm test:backend` → core **45** + file-preview **14** + message-search **5** = **64 passed, 0 failed**；`npx vitest run --config vitest.config.ts --project vscode` → 35 files / **875 passed**；`npx vitest run … --project vscode src/webview/src/extensions.wiring.test.ts` → 4 passed；`cd broca-web/backend && poetry run pytest -q tests/test_extensions_api.py tests/test_extension_host.py` → **16 passed** |
| 另一条 AC 门禁 | `pnpm verify:visual:web` → **17 passed / 34 skipped, exit 0**（与 Phase 3 基线逐条一致，含 `smoke: screenshot overlay` 与 `smoke: files & search dialog computed styles`）；`pnpm build:all` rc=0 |
| Scope level | L2（+ 计划强制的 L4 一次：第 1 步 `verify:test`）。理由：本阶段改动 = `broca-web/backend/app/extensions/{manifest,host}.py` + `app/api/extensions.py`（后端扩展发现/管理面）+ 1 个新测试文件（`broca-vscode/src/webview/src/extensions.wiring.test.ts`），无前端运行时代码改动 |
| Scope rationale | 后端改动 → `broca-web/backend/tests/**`（`test_extensions_api.py`、`test_extension_host.py`）+ 两个扩展后端套件；新测试文件 → `vscode` project |
| Delta vs baseline | 无新增回归：test:all 2614（基线 2114，+500，Phase 1–5 累计）、backend 61 → 64（本阶段 +3 净增用例，见 Deviations #1） |
| Pre-existing failures carried over | 无（基线 0 failed；Phase 1 记录的 `smoke: default session landing + session drawer` 已在 Phase 2–5 修好，本阶段 `verify:visual:web` 17 passed 全绿） |
| Full suite run | ✅ 已跑 `pnpm verify:test`（= `test:all` + `test:backend`）**一次**，因为计划第 1 步明文要求「干净构建」；此后只跑 L2 定向套件，未再重复全量 |

### 并发写入对门禁的影响（如实记录）

收尾复跑 `pnpm verify:static` 时为 **rc=1**，红在 `packages/features/src/components/session/session.capabilities.test.ts` 的 `prettier --check`。该文件与 `packages/ui/src/primitives/form/**` 的 mtime 均为 15:44+，属于**另一个会话**正在做的 LLM provider/model 选择相关改动，与本计划无关：
- 第 1 步同一命令（15:35）为 **exit 0**；
- 本计划自己改动的文件单独校验：`prettier --check broca-vscode/src/webview/src/extensions.wiring.test.ts` → exit 0；`ruff check app/extensions app/api/extensions.py tests/test_extensions_api.py tests/test_extension_host.py` → All checks passed。

## Deviations

| # | 偏差 | 类型 | 处理 |
|:-:|---|---|---|
| 1 | **G2 缺口：截图扩展无法启停**。`GET /api/extensions` 只返回 2 个扩展，`PUT /api/extensions/screenshot` → 404，面板开关点了回弹（第 12/23 步会直接失败）。根因：后端 `ExtensionHost.discover()` 把「无 `backend.entry` 的纯前端扩展」当非扩展丢弃，而计划 Task 2.2-AC1 的口径是「列表长度 = 扩展目录数量」，且 D4 要求启停真源在后端 | 目标不成立 → 回对应任务修复 | 修 `manifest.py`（纯前端扩展也返回 manifest，+`has_backend` 属性）、`host.py`（`discover()` = 全部扩展；`load()` 用 `has_backend` 过滤，把「发现」与「路由装配」分开）、`api/extensions.py`（`has_backend` 走属性）。补 3 条后端回归用例（列表含纯前端扩展 / PUT 落状态文件 / 发现但不装配）。修完第 12/13/14/23 步全绿，backend 61 → 64 |
| 2 | 第 8 步无法脚本化 VS Code 窗口（本机 `screencapture` 无屏幕录制权限、无辅助功能权限点按） | 环境限制 | 改为加载 `pnpm build:vscode` 的**同一个 webview 产物** + harness（信封 → 真实 HTTP）：渲染、扩展装配、快捷键、弹窗都是生产代码；另加 4 条 webview 归属用例 `extensions.wiring.test.ts` 固化 VS Code 侧贡献归属 |
| 3 | 第 8 步「VS Code 上按热键出 overlay」在真实 vscode webview 能力剖面下**不成立**（无 `getDisplayMedia`） | 非回退（与改造前一致） | 迁移前 `isScreenshotSupported()` 的注释就写明「VS Code webviews correctly report false」，那时组件也不可见。本阶段用第二遍 harness（删掉 `getDisplayMedia`）验证：overlay 计数 0 + 扩展走 `ctx.notify('warn')` → 宿主通知；同一条语义由 `extensions.wiring.test.ts` 第 4 例固化 |
| 4 | 第 8 步 harness 内搜索查询未真正发起（`共 0 条`）：扩展宿主不存在的环境下 `chat.sessionId` 为空，所有 `/api/session//…` 调用都是空 id | 环境限制 | 弹窗打开/关闭已验证；查询链路是同一份共享实现，已在第 6 步用真实会话验到 `共 2413 条` 并与后端 `total=2413` 对齐 |
| 5 | 第 5 步计划写「列表显示后端 cwd」，实测默认落点是用户主目录 | 计划文案与实现不符 | `FilesScreen` 是原文件搬入扩展，默认路径逻辑未改动；浏览/预览/编辑/深链/图片全部按预期。记录不改代码 |
| 6 | 第 23 步计划期望 `/etc/hostname` → 200，实测应用级 404（白名单拒绝 `/etc`） | 计划文案与既有安全行为不符 | dev 实例同一路径同样 404 → 非本次重构引入；用白名单内文件（沙箱 `.broca/configs/configs.json` 等）复验 200 |
| 7 | 第 21 步 `--skip-frontend` 仍触发 `pnpm install`（需要 vsix），沙箱 `HOME` 下 pnpm 想重建 `node_modules`（交互式 purge 失败 rc=1） | 执行策略调整 | 改用脚本支持的预构建入口 `BROCA_WEB_DIST` + `BROCA_VSIX`（`ensure_workspace_deps` 跳过、构建次数 0），避免污染真实仓库依赖；AC 的实质（生产布局下的目录结构/`.env`/扩展发现）全部验到 |
| 8 | 第 23 步沙箱后端的 `PORT=9000` / Socket.IO `6868` 与用户正在运行的生产实例冲突 | 隔离要求 | 沙箱后端用 `--port 9100` + 临时关闭内嵌 Socket.IO（`.env` 已还原备份），不影响「生产布局能否发现扩展」的判定 |
| 9 | 计划任务详情里 `docs/extensions-development.md` 的「面板用 has_backend」等描述与本次修复相关 | 一致性 | 本次修复后 `has_backend` 语义更精确（`entry` 非空且文件存在），文档无需改动（Phase 5 文档描述的是同一字段） |

## Quality Checklist

- [x] 全部阶段级 AC 满足（1/1：23 步全部按预期观测到结果）
- [x] 全部任务级 AC 满足（G1–G4 逐条；含修复后满足的 G2）
- [x] 无遗漏任务（对照计划 Phase 6 = 仅 Task 6.1）
- [x] 无额外功能（新增只包括：1 个 bug 修复 + 3 条后端回归用例 + 4 条 VS Code 归属用例，全部由不成立的 G# 直接驱动，非 scope creep）
- [x] 关键行为已手工/真机验证（真实后端 + 真实前端 dev server + 真实浏览器，非 mock）
- [x] 阶段收尾定向测试跑**一次**（L2），每个失败都已归因（本阶段无新失败）
- [x] 除计划第 1 步明文要求外，未擅自跑全量
- [x] 代码风格符合项目约定（自己改动的文件 prettier / ruff 单独校验通过；并发会话的未格式化文件不属于本计划）
- [x] 与既有工作兼容（核心路由、两扩展后端套件、`verify:visual:web` 均绿）

## 产物清单

| 类型 | 路径 |
|---|---|
| 验收记录（本阶段主交付） | `reports/extensions-platform-acceptance.md` |
| 截图证据（37 张） | `docs/visual-baseline/extensions/step-*.png` |
| 修复：后端扩展发现/管理面 | `broca-web/backend/app/extensions/manifest.py`、`app/extensions/host.py`、`app/api/extensions.py` |
| 回归用例（后端 3 例） | `broca-web/backend/tests/test_extensions_api.py`、`tests/test_extension_host.py` |
| 守卫用例（VS Code 4 例） | `broca-vscode/src/webview/src/extensions.wiring.test.ts` |
| 阶段报告 | `plans/reports/execution/extensions-plugin-platform-refactor-phase-6.md` |
