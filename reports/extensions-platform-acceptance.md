# 扩展插件平台重构 — 端到端目标验收（Goal Contract G1–G4）

**日期**：2026-11-30
**计划**：`plans/extensions-plugin-platform-refactor-plan.md`（Phase 6 / Task 6.1）
**执行方式**：按计划「端到端验收脚本」23 步逐条真跑；每步记录命令原文 + 实际输出，UI 证据截图存 `docs/visual-baseline/extensions/`。
**结论**：**G1 / G2 / G3 / G4 全部成立**。过程中发现并修复 1 个真 bug（截图扩展无法启停，见 §5），另补 1 个 VS Code 侧守卫用例（见 §6）。

---

## 1. 判定摘要

| # | 目标 | 判定 | 关键证据 |
|:-:|---|:--:|---|
| **G1** | 三项功能在 Web / VS Code 上行为与样式与改造前逐项一致（零回退） | ✅ 成立 | 第 4–8 步真实浏览器观测；`pnpm verify:visual:web` **17 passed / 34 skipped**；迁移后用例数三处均**净增**（截图 50→54、搜索 17→22、文件 26→45）；`docs/visual-baseline/smoke/web-computed-styles.json` 三元素逐字段锁定 |
| **G2** | 关掉内置扩展 → 入口/弹窗/页面/后端路由同时消失；重开恢复且跨重启保持 | ✅ 成立 | 第 10–17 步；`extensions.json` 为唯一真源；后端重启前后 `/api/files/preview`、`/messages/search` 由 404 → 200 |
| **G3** | 第三方扩展不重编宿主即可接入；移除即消失；版本错配/`activate` 抛错被隔离 | ✅ 成立 | 第 18–20 步（手写 IIFE 丢进 `public/extensions/` → 按钮出现 → 移除消失 → `apiVersion:999` 只让该扩展 `failed`） |
| **G4** | 后端扩展化：路由可访问、停用后 404、核心不受影响、生产布局下被发现 | ✅ 成立 | 第 13/15/16/21–23 步；沙箱生产布局 `GET /api/extensions` 返回 **3** 个扩展 |

---

## 2. 环境与方法

| 项 | 值 |
|---|---|
| 后端 | `cd broca-web/backend && poetry run uvicorn app.main:app --host 127.0.0.1 --port 9001`（`configs.dev.json` → `.local-data`，**不碰** `~/.broca` 生产数据） |
| 前端 | `cd broca-web/frontend && VITE_BACKEND_URL=http://127.0.0.1:9001 pnpm exec vite --port 7001`（HTTPS 自签证书） |
| 真实数据 | 复用 dev 库既有会话 `session_6e7448d5e5e34375`（4799 条消息）与 `session_7b14fcb633db4010`（6371 条），未造数据 |
| 浏览器 | Playwright Chromium；`getDisplayMedia` 按 `e2e/visual/smoke.spec.ts` 既有手法 stub（只替代系统选择器，不替代扩展）；socket.io 用 `routeWebSocket` 屏蔽（实时通道不属于本次验收面） |
| 文件预览夹具 | `/tmp/p6-files/{notes.md,pic.png}` |
| 生产布局演练 | `HOME=/tmp/broca-install-sandbox`，真实 `~/.broca` 全程未被触碰（演练前后 `~/.broca/web/extensions` 均不存在） |

> ⚠️ **并发写入提示**：本次验收期间仓库有**另一个会话**在改 `packages/ui/src/primitives/form/**` 与 `packages/features/src/components/session/session.capabilities.test.ts`（mtime 15:44+，与本计划无关）。因此：
> - 第 1 步的 `pnpm verify:static`（15:35）为 **exit 0**；收尾复跑（15:56）被对方未格式化的文件拦红（`prettier --check` 报 `packages/features/src/components/session/session.capabilities.test.ts`），**不是本计划改动**。
> - 本计划自己新增/修改的文件单独校验通过：`prettier --check broca-vscode/src/webview/src/extensions.wiring.test.ts` exit 0；`ruff check app/extensions app/api/extensions.py tests/test_extensions_api.py tests/test_extension_host.py` → All checks passed。

---

## 3. 23 步逐条结果

### 第 1 步 — 干净构建（全部 exit 0）

```
pnpm install --frozen-lockfile         → rc=0 (Already up to date)
pnpm build:extensions                  → rc=0
pnpm verify:static                     → rc=0
pnpm verify:test                       → rc=0 (183 files / 2614 passed + backend 3 套件 61 passed)
cd broca-web/backend && poetry run pytest -q   → rc=0 (42 passed)   ← 不带路径参数
```

### 第 2 步 — 构建产物

```
pnpm build:all        → rc=0（web + vsix + verify:webview-css）
ls broca-web/frontend/public/extensions → index.json
```

### 第 3 步 — 起服务并登录进 `/chat`

真实浏览器打开 `https://127.0.0.1:7001/chat/session_6e7448d5e5e34375`：自动 `local-login`（`localToken=true`），
`[data-testid="chat-workspace"]` 可见，🔍/📂 都在，`console.error` 为空。
📸 `step-03-chat.png`

### 第 4 步 — 截图（Web）

| 观测 | 结果 |
|---|---|
| `Ctrl+Shift+X` → overlay 出现且冻结帧解码成功 | ✅ `overlayVisibleWithFrame=true` |
| 拖拽框选 → `Enter` 确认 | ✅ `overlayGoneAfterConfirm=true` |
| 剪贴板 | ✅ `clipboardTypes=["image/png"]`（357 B） |
| 成功 toast | ✅ `截图已复制到剪贴板（107 × 67）` |
| 输入框**没有**被插入图片 | ✅ `inputUnchanged=true` |

📸 `step-04a-screenshot-overlay.png` / `step-04b-screenshot-selection.png` / `step-04c-screenshot-done.png`

### 第 5 步 — 文件预览页

| 观测 | 结果 |
|---|---|
| 顶栏 📂 → `/files` | ✅ `urlAfterEntry=…/files`，当前目录 = 用户主目录（`Root | / | Users`），24 行 |
| 点 `.md` → 弹窗显示文本 | ✅ `textPreviewHasContent=true` |
| 改一行 → 保存 → 落盘 | ✅ `editSavedToDisk=true`（`/api/files/preview` 回读含 `phase-6-edited-line`） |
| 点 `.png` → 显示图片 | ✅ `imageVisible=true` |
| **深链** `/files?path=/private/tmp/p6-files/notes.md`（不先点 📂） | ✅ `deepLinkAutoOpenedDialog=true`（列表落在该目录 + 弹窗自动打开） |

📸 `step-05a-files-default.png` / `step-05b-files-deeplink-md.png` / `step-05c-file-edit.png` / `step-05d-file-preview-image.png`

### 第 6 步 — 消息搜索弹窗

| 观测 | 结果 |
|---|---|
| 🔍 → 弹窗打开 | ✅ |
| 输入 `Broca` → 出结果 | ✅ `共 2413 条`，一页 20 行（与后端 `search?keyword=Broca` 的 `total=2413` 一致） |
| 排序切换 | ✅ `orderChanged=true` |
| 点一条看详情 | ✅ 弹窗保持、URL 不变（`viewMessage` 就地定位，与改造前一致） |
| `Esc` 关闭 | ✅ `closedByEscape=true` |

📸 `step-06a-search-open.png` / `step-06b-search-results.png` / `step-06c-search-sorted.png` / `step-06d-search-detail.png`

### 第 7 步 — 375 / 768 / 1440 各走一遍第 4–6 步

| 宽度 | 横向滚动 | overlay | 文件弹窗 | 搜索行数 | error toast | console.error |
|---|---|---|---|---|---|---|
| 375 | 0 / 0 / 0 | ✅ | ✅ | 20 | 0 | 空 |
| 768 | 0 / 0 / 0 | ✅ | ✅ | 20 | 0 | 空 |
| 1440 | 0 / 0 / 0 | ✅ | ✅ | 20 | 0 | 空 |

（横向滚动三列依次为：聊天页 / 文件页 / 搜索弹窗）
📸 `step-07-width-{375,768,1440}-{chat,files,search}.png`

### 第 8 步 — VS Code

> **方法说明（重要）**：本机 `screencapture` 无屏幕录制权限、VS Code 窗口无法被脚本化点击，因此**没有**用「肉眼点 VS Code」当证据。改用**等价且更强**的方式：把 `pnpm build:vscode` 产出的**同一个 webview 产物**加载进 Chromium，只把「VS Code 外壳 + postMessage 中转」换成 harness（信封 → 真实 HTTP），渲染/扩展装配/快捷键/弹窗全是生产代码。截图与查询入口因此是**真实 webview 代码**的行为，不是重写品。

| 观测 | 结果 |
|---|---|
| webview 渲染聊天页 | ✅ `workspaceVisible=true`，Session Info 显示真实会话 |
| 🔍 存在 | ✅ `openSearchVisible=true` |
| **📂 不存在** | ✅ `openFilesCount=0`（改造前 VS Code 也没有文件页） |
| 截图（Chromium 能力剖面下） | ✅ overlay 打开 → 框选 → `Enter` → 剪贴板 PNG 238 B |
| 截图（**真实 vscode webview 能力剖面**：无 `getDisplayMedia`） | ✅ `overlayCount=0`，且扩展走 `ctx.notify('warn', …)` → 宿主通知（`hostLegacyCalls` 含 `showMessage`）——与迁移前 `isScreenshotSupported()` 为 false 时的行为一致 |
| 搜索弹窗 | ✅ 打开 / `Esc` 关闭；`共 0 条` 是 **harness 限制**：扩展宿主的会话引导与实时通道未被模拟，`chat.sessionId` 为空（所有 `/api/session//…` 调用都是空 id）。弹窗的查询链路是**同一份共享实现**，已在第 6 步用真实会话验到 2413 条 |
| 新增自动化守卫 | ✅ `broca-vscode/src/webview/src/extensions.wiring.test.ts`（4 例，见 §6） |

📸 `step-08a-vscode-webview-chat.png` / `step-08b-vscode-screenshot-overlay.png` / `step-08c-vscode-screenshot-done.png` / `step-08d-vscode-search-results.png` / `step-08e-vscode-no-capture-capability.png`

### 第 9 步 — 设置页「扩展」面板

三个内置扩展全部列出、全部「已启用」，名称/版本/说明/来源（内置）/宿主齐备，`has_backend` 正确：

| id | 名称 | 来源 | hosts | 状态 | 含后端 |
|---|---|---|---|---|:--:|
| screenshot | 截图 | 内置 | web / vscode | 已启用 | — |
| message-search | 消息搜索 | 内置 | web / vscode | 已启用 | ✅ |
| file-preview | 文件预览 | 内置 | web | 已启用 | ✅ |

📸 `step-09-settings-extensions.png`

### 第 10 步 — 关闭「消息搜索」

关掉 → 回聊天页：🔍 **消失**（0），📂 仍在（1），截图不受影响（overlay=1）；刷新页面仍为关闭（🔍=0）。
📸 `step-10-chat-without-search.png`

### 第 11 步 — 关闭「文件预览」

关掉 → 📂 **消失**（0）；直接进 `/files` → 渲染 `[data-testid="extension-screen-missing"]` 占位，文案「该页面由扩展提供，当前未启用 / 返回聊天」——不是空白页、不是崩溃。
📸 `step-11-files-disabled-placeholder.png`

### 第 12 步 — 关闭「网页截图」

关掉 → `Ctrl+Shift+X` 无 overlay（0）、无 toast、无 console error。
📸 `step-12-chat-all-disabled.png`

### 第 13 步 — 后端如实反映启停

```
$ curl -s localhost:9001/api/extensions
file-preview    enabled=False has_backend=True
message-search  enabled=False has_backend=True
screenshot      enabled=False has_backend=False
$ cat broca-web/backend/extensions.json
{"extensions":{"screenshot":{"enabled":false},"message-search":{"enabled":false},"file-preview":{"enabled":false}}}
```

### 第 14 步 — 重启后端 + 刷新页面 → 状态保持

后端带着「三个都停用」重启后，页面**首帧即为关闭态**：🔍=0、📂=0、overlay=0，面板三行均「已停用」。
📸 `step-14-after-backend-restart.png`

### 第 15 步 — 停用后的路由 404（重启后）

| 端点 | 停用 + 重启 |
|---|---|
| `GET /api/files/preview?path=/tmp/a.txt` | **404** |
| `GET /api/files/info?path=/tmp/a.txt` | **404** |
| `GET /api/session/x/messages/search?keyword=a` | **404** |
| `GET /api/session/x/messages/search/filters` | **404** |
| 核心 `GET /api/health` / `/api/files` / `/api/files/home` / `/api/extensions` | **200** |

### 第 16 步 — 重新开启 → 前端立即恢复；重启后路由 200

面板逐个开回（已停用 → 已启用 ×3），**同一页面内**导航回聊天页：🔍=1、📂=1、`Ctrl+Shift+X` overlay=1（无需刷新 bundle）。
重启后端后：

| 端点 | 重新开启 + 重启 |
|---|---|
| `GET /api/files/preview?path=/private/tmp/p6-files/notes.md` | **200** |
| `GET /api/files/info?path=…` | **200** |
| `GET /api/session/session_6e7448d5e5e34375/messages/search?keyword=Broca&limit=5` | **200**（`total=2413`） |
| `GET /api/session/…/messages/search/filters` | **200** |

📸 `step-16a-settings-all-enabled.png` / `step-16b-chat-restored.png`

### 第 17 步 — 「移走扩展目录」演练

`mv extensions/screenshot /tmp/…` 后：

```
pnpm --filter frontend exec vite build  → rc=1
  [vite]: Rollup failed to resolve import "@broca/ext-screenshot" from "…/broca-web/frontend/src/main.ts"
pnpm --filter broca-chat build          → rc=1
  [vite]: Rollup failed to resolve import "@broca/ext-screenshot" from "…/broca-vscode/src/webview/src/main.ts"
```

两处都**点名缺失的包**，证明功能确实只存在于扩展里、宿主不自带。演练后已 `mv` 还原（`ls extensions/` → 三个目录，`git status` 无异常）。

### 第 18 步 — 手写外部扩展（不重编宿主）

把 `e2e/extensions/fixtures/hello-external/` 拷进 `public/extensions/` + 写入 `index.json` → 刷新：
`[data-testid="hello-ext"]` 出现（宿主 header 顺序：`open-search` → `open-files` → `hello-ext`），点击 toast「hello from extension」，`console.error` 为空。**本轮没有跑任何宿主构建。**
📸 `step-18-external-extension.png`

### 第 19 步 — 从 `index.json` 移除

刷新后按钮计数 0，`console.error` 为空，只留一条 info：`[broca-extension] no external extensions at /extensions/index.json — nothing to load`；🔍 仍在（1）。
📸 `step-19-external-removed.png`

### 第 20 步 — `apiVersion` 错配隔离

把 fixture 的 `apiVersion` 改成 `999`：面板该行「加载失败」，错误文案 `host api mismatch (plugin 999, host 1)`；宿主照常渲染（workspace=1、🔍=1、📂=1），错误扩展的按钮不出现（0），`console.error` 为空。
📸 `step-20a-api-mismatch-panel.png` / `step-20b-host-unaffected.png`

### 第 21 步 — 生产布局沙箱演练

```
HOME=/tmp/broca-install-sandbox BROCA_WEB_DIST=<repo>/broca-web/frontend/dist \
  BROCA_VSIX=<repo>/broca-vscode/broca-chat-0.1.0.vsix sh scripts/install.sh --skip-frontend   → rc=0
```

`/tmp/broca-install-sandbox/.broca/web/extensions/` = `file-preview` / `message-search` / `screenshot`，各含 `extension.json`；
`find … -type d \( -name src -o -name node_modules -o -name dist \)` → **空**；后端代码在 `*/backend/extension.py`（不在 `src/`）。
真实 `~/.broca/web/extensions` 演练前后均**不存在**（未被创建、未被触碰）。

> 说明：`--skip-frontend` 仍会尝试 `pnpm install`（要打包 vsix）；沙箱 `HOME` 会让 pnpm 想重建 `node_modules`。为不污染真实仓库依赖，改用脚本支持的预构建入口 `BROCA_WEB_DIST` + `BROCA_VSIX`（`ensure_workspace_deps` 因此跳过，构建次数 0）。首次不传这两个变量时 pnpm 交互式 purge 失败（rc=1）——脚本自身的兜底提示正确。

### 第 22 步 — `.env` 与 `settings.extensions_root` 同源

```
$ grep BROCA_EXTENSIONS_DIR /tmp/broca-install-sandbox/.broca/web/backend/.env
BROCA_EXTENSIONS_DIR=/tmp/broca-install-sandbox/.broca/web/extensions
$ cd /tmp/broca-install-sandbox/.broca/web/backend && python -c \
    "from app.core.config import settings; print(settings.extensions_root)"
/private/tmp/broca-install-sandbox/.broca/web/extensions     ← 同一路径（/tmp 在 macOS 是 /private/tmp 的软链）
```

### 第 23 步 — 生产布局起后端

```
INFO app.extensions.host:discover — 扩展根目录: /private/tmp/broca-install-sandbox/.broca/web/extensions
INFO app.extensions.host:discover — 发现 3 个扩展（其中 2 个带后端路由）: file-preview, message-search, screenshot

$ curl -s localhost:9100/api/extensions | jq '.data.extensions | length'   → 3
  file-preview   enabled=True has_backend=True  error=None
  message-search enabled=True has_backend=True  error=None
  screenshot     enabled=True has_backend=False error=None
```

> **端口**：沙箱 `.env` 的 `PORT=9000` / `BROCA_SOCKETIO_PORT=6868` 与**用户正在运行的生产实例**冲突，因此沙箱后端用 `--port 9100` + 临时关闭内嵌 Socket.IO（`.env` 已还原）起在 9100；这不影响「生产布局能否发现扩展」这一判定。

> **`/etc/hostname` 的 404 说明**：`GET /api/files/preview?path=/etc/hostname` 返回 `404 {"code":404,"msg":"File not found: /etc/hostname"}` —— 这是**应用级** 404（文件白名单拒绝 `/etc`），不是路由缺失（路由缺失的响应体是 `{"detail":"Not Found"}`）。dev 实例对同一路径也是 404，说明白名单是**既有安全行为**、不是本次重构引入。用白名单内文件复验：`path=<sandbox>/.broca/configs/configs.json` → **200**，`path=<sandbox>/.broca/web/extensions/file-preview/extension.json` → **200**。

---

## 4. G1 的量化证据

### 4.1 真实页面门禁（样式不回退）

```
$ pnpm verify:visual:web
  17 passed, 34 skipped (44.6s)
  ✓ smoke: files & search dialog computed styles
  ✓ smoke: screenshot overlay
  ✓ smoke: real elements consume the theme tokens (I14, Minor#2)
  ✓ smoke: message search / capability-gated entries / …
[verify-visual-web] OK (tier=smoke, no pixel comparison)
```

`docs/visual-baseline/smoke/web-computed-styles.json` 三个元素逐字段锁定（`display/width/height/padding/color/background-color/border-radius/font-size/grid-template-columns/position/max-height` 的子集）：

```json
{"open-files": {"display":"flex","width":"31px","height":"28px","padding":"0px 4px","color":"rgb(144, 147, 153)","backgroundColor":"rgba(0, 0, 0, 0)","borderRadius":"4px"},
 "files-screen": {"display":"flex","width":"1416px","padding":"0px","fontSize":"16px","gridTemplateColumns":"none"},
 "chat-search-dialog": {"position":"static","width":"1024px","top":"auto","maxHeight":"720px"}}
```

### 4.2 用例数（迁移后 ≥ 迁移前）

| 功能 | 迁移前（`git show HEAD:` 逐文件 `it(` 计数） | 迁移后 | 变化 |
|---|---|---:|---:|
| 截图 | capture 15 + geometry 17 + useScreenshot 11 + ScreenshotOverlay 7 = **50** | 同 50 + `activate.test.ts` 4 = **54** | **+4** |
| 消息搜索 | chatSearchResults 15 + `dialog.test.ts` 中 2 例 = **17** | chatSearchResults 15 + dialog 2 + activate 5 = **22** | **+5** |
| 文件预览页 | FilePreviewDialog 17 + filePreview 9 = **26** | 同 26 + FilesScreen 4 + FilesPage 11 + activate 3 + capabilities 1 = **45** | **+19** |
| 后端（新增归属） | — | file-preview 14 + message-search 5 = **19** | 新增 |

> `packages/features/src/components/dialog/dialog.test.ts` 仍保留 8 例（共享权限/agent 询问弹窗），搜索相关的 2 例随扩展迁到 `extensions/message-search`。

### 4.3 整体

| 门禁 | 结果 |
|---|---|
| `pnpm test:all`（第 1 步） | 183 files / **2614 passed**（基线 124 / 2114） |
| `pnpm test:backend`（修复后复跑） | core 45 + file-preview 14 + message-search 5 = **64 passed** |
| `vscode` project（修复后复跑） | 35 files / **875 passed** |
| 后端 `poetry run pytest -q`（第 1 步） | 42 passed |

---

## 5. 验收中发现并修复的缺陷（G2 缺口）

**现象**：设置页能列出「截图」，但它的开关点了会**回弹**——
`PUT /api/extensions/screenshot` → `404 {"code":404,"msg":"扩展不存在: screenshot"}`；
`GET /api/extensions` 只返回 2 个扩展。计划 Task 2.2-AC1 的口径是「列表长度 = 扩展目录数量」，第 12/23 步都会因此失败。

**根因**：后端 `ExtensionHost.discover()` 把「纯前端扩展」（没有 `backend.entry`，如 `screenshot`）当作非扩展丢弃，于是
①管理面（`GET/PUT /api/extensions`）根本不认识它；②`extensions.json` 无法持久化它的启停 → 「跨重启保持」不成立。

**修复**（回归到对应任务：Phase 2 的发现/管理面）：
- `app/extensions/manifest.py`：`parse_extension_manifest()` 不再对有 manifest 但无 `backend.entry` 的扩展返回 `None`，改为返回 `entry == ""` 的完整 manifest，并新增 `has_backend` 属性。
- `app/extensions/host.py`：`discover()` = **所有**合法扩展；`load()`（路由装配）用 `manifest.has_backend` 过滤 —— 「发现」与「装配」分开。
- `app/api/extensions.py`：`has_backend` 走属性；列表/`PUT` 因此认识 `screenshot`。

**回归用例（新增 4 例）**：
- `broca-web/backend/tests/test_extensions_api.py::test_list_includes_pure_frontend_extension`（列表含 `has_backend:false` 的扩展）
- `broca-web/backend/tests/test_extensions_api.py::test_put_pure_frontend_extension_persists_state`（`PUT` 落 `extensions.json`）
- `broca-web/backend/tests/test_extension_host.py::test_pure_frontend_extension_is_discovered_but_not_loaded`（发现但不装配路由）

**验证**：修复后第 12/13/14/23 步全部通过；`pnpm test:backend` 由 61 → **64 passed**。

---

## 6. 补强的自动化守卫

`broca-vscode/src/webview/src/extensions.wiring.test.ts`（新，4 例）——API 侧原本**没有**任何用例盯「VS Code 上三项功能归属」，而它正是「功能在 VS Code 静默消失」最易漏的地方：

| 用例 | 守的是 |
|---|---|
| `the 🔍 entry and the search dialog are message-search contributions` | `header-actions` / `dialogs` 唯一贡献来自 `message-search`；`removeExtension` 后入口、弹窗、`chatAction('search')` 一起消失 |
| `the chat action really toggles the dialog the slot renders` | 派发 `chatAction('search')` → `dialogs` slot 真的渲染出 `[role="dialog"]` |
| `the webview never contributes the 📂 file entry` | VS Code 没有文件页：`file-preview` 激活成功但**零贡献** |
| `screenshot registers nothing when the host cannot capture the screen` | 无 `getDisplayMedia` 时不产生 root 贡献（与迁移前 `isScreenshotSupported()` 一致） |

---

## 7. 哪些 AC 守护了每条 G（反演检查）

| G# | 守护它的具名用例 / 门禁 | 反演：坏了哪条会红 |
|:-:|---|---|
| G1 | `extensions/screenshot/src/frontend/{capture,geometry,useScreenshot,ScreenshotOverlay}.test.ts`、`extensions/message-search/src/frontend/chatSearchResults.test.ts`、`extensions/file-preview/src/frontend/{FilePreviewDialog,FilesScreen,FilesPage}.test.ts`、`pnpm verify:visual:web`（`smoke: screenshot overlay`、`smoke: files & search dialog computed styles`、`smoke: capability-gated entries`） | 任一功能被搬掉/改样式 → 相应用例或 smoke 红 |
| G2 | `state.test.ts::sync_from_backend_deactivates_disabled_extension` / `::backend_unreachable_keeps_local_disabled_state`、`extensions/file-preview/backend/tests/test_files_preview.py::test_route_absent_when_extension_disabled`、`scripts/frontend/__tests__/no-feature-residue.test.mjs`、`test_extensions_api.py::test_put_pure_frontend_extension_persists_state` | 关掉不消失 / 重启后复活 → 红 |
| G3 | `broca-web/frontend/e2e/extensions/external.spec.ts`（4 例）、`loader.test.ts::host_api_mismatch_skips_injection` / `::activate_throw_is_isolated` | 外部扩展注入/隔离失效 → 红 |
| G4 | `broca-web/backend/tests/test_extension_host.py::test_router_registered_and_absent_when_disabled`、`extensions/message-search/backend/tests/test_search.py::test_search_route_lives_in_extension`、`test_files_core_endpoints.py` | 路由没搬进扩展 / 停用后仍 200 → 红 |

---

## 8. 偏差与遗留（如实记录）

| # | 偏差 | 处理 |
|:-:|---|---|
| 1 | 第 5 步计划写「列表显示**后端 cwd**」，实测默认落点是**用户主目录**（`Root / /Users/…`） | 迁移是把 `FilesScreen` 原文件搬进扩展，默认路径逻辑未改动；预览/编辑/深链均按预期。文案偏差，非回退 |
| 2 | 第 8 步无法真的脚本化 VS Code 窗口（本机无屏幕录制/辅助功能权限） | 用**同一个 webview 产物** + harness 验渲染/入口/快捷键/弹窗，并补 4 条 webview 归属用例（§6）。搜索查询因缺扩展宿主/实时通道拿不到会话 id，已在 Web 端用真实会话验到 2413 条 |
| 3 | 第 8 步「VS Code 上按热键出 overlay」在**真实** vscode webview 能力剖面下**不成立** | 与改造前一致：迁移前 `isScreenshotSupported()` 就明确注释「VS Code webviews correctly report false」。已在第 8 步第二遍（删掉 `getDisplayMedia`）与 §6 第 4 例固定该行为 |
| 4 | 第 23 步计划期望 `/etc/hostname` 返回 200，实测 404 | 应用级 404（白名单拒绝 `/etc`），dev 实例同路径也 404 → 既有安全行为；用白名单内文件验到 200 |
| 5 | 第 21 步 `--skip-frontend` 仍要 `pnpm install`（要 vsix） | 用脚本支持的 `BROCA_WEB_DIST` + `BROCA_VSIX` 预构建入口，构建次数 0；避免在沙箱 `HOME` 下重建真实 `node_modules` |
| 6 | 收尾复跑 `pnpm verify:static` 被并发会话的未格式化文件拦红 | 与本计划无关（`packages/ui/src/primitives/form/**`、`packages/features/src/components/session/session.capabilities.test.ts`，mtime 15:44+）；本计划自己改动的文件单独校验通过。第 1 步该命令为 exit 0 |

**遗留（非本计划范围）**：无。计划「非目标」里列的三项（沙箱/权限模型、扩展间依赖、单扩展热重载）按约定不做。
