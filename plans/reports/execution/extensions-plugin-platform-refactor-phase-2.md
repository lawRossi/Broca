# Extensions Plugin Platform Refactor — Phase 2: 后端扩展宿主与启停协议 — Execution Report

## Overview

| Item | Content |
|------|---------|
| Plan File | `plans/extensions-plugin-platform-refactor-plan.md` |
| Phase | Phase 2: 后端扩展宿主与启停协议 |
| Status | ✅ Pass（1 条 Task AC 因**前置既有失败**受阻，详见 AC 逐条） |
| Date | 2026-11-30 |

## Plan Anchor Confirmation

- [x] 执行前重读 plan 第 375–545 行（Phase 2 全段：阶段目标 / 阶段 AC / 并行执行图 / Task 2.1–2.3 全部步骤与 AC）
- [x] 逐条确认 3 个 Task 的 AC 与依赖关系；核对并行执行图 `2.1 ──┬──→ 2.2 └──→ 2.3` 与各 Task `依赖` 字段一致（2.2/2.3 的 `dependencies` 均为 `[2.1]`，无互相依赖）
- [x] 进入阶段前补录后端基线（Phase 1 只覆盖前端 4 个 vitest project，后端从未纳入），写入 `...-test-baseline.md` 附录 A

## Task Completion

| Task | Status | Plan ACs | Actual Result | Deviation |
|:----:|:------:|----------|---------------|-----------|
| Task 2.1: 后端扩展宿主内核 | ✅ | ①启用 200 / 停用 404 / 核心 health 两种情况 200 ②坏 manifest 启动不失败 + 含目录名 warning ③扩展 `startup()` 抛异常被隔离 ④三种布局解析正确 ⑤pytest + ruff 全绿 ⑥`backend.prefix` 进 Python dataclass 与 TS 契约 | ①`test_router_registered_and_absent_when_disabled` ✅ ②`test_manifest_id_must_match_directory` / `test_invalid_manifest_is_skipped_without_raising` ✅ ③`test_extension_startup_exception_is_isolated` ✅ ④`…in_dev` / `…in_prod_layout` / `…env_overrides_default`；实跑 `settings.extensions_root` = `/Users/luoweiang/code/Broca/extensions` ✅ ⑤`pytest -q` 46 passed（基线 39 + 7）、ruff 53→53 **0 新增** ✅ ⑥`accepts_backend_prefix` + `rejects_backend_prefix_without_slash` 存在且通过 ✅ | 偏离 1、2（见下） |
| Task 2.2: 扩展管理 REST + 协议 op | ⚠️ | ①`GET /api/extensions` 每项含 `id/name/version/enabled/has_backend` ②`PUT` 后状态文件落 `enabled:false` + 响应 `restartRequired:true` ③未知 id 404 且不落盘 ④`verify:inventory` + `verify:test` 全绿 | ①②③ 全部真机验证通过（见「Live Drill」）；④`verify:inventory` exit 0 ✅，`verify:test` **167 files / 2525 tests，1 failed** —— 唯一失败为**前置既有** `guards/scripts/frontend/__tests__/bundle-budget.test.mjs`（与本次改动无因果关系，证据见「失败归因」） | 偏离 3 |
| Task 2.3: 生产部署接线 | ✅ | ①沙箱安装后 `web/extensions/ext-demo/extension.json` 存在且无 `src/node_modules/dist` ②`.env` 含 `BROCA_EXTENSIONS_DIR=` 且 `settings.extensions_root` 输出同一路径 ③真实 `~/.broca/web/extensions` 演练前后不变 ④`git status` 无 `extensions/*/dist/**`、无 `broca-web/frontend/public/**` ⑤rsync 行注释掉后 guards 用例必须变红 | ①沙箱演练 `EXIT=0`，`…/web/extensions/ext-demo/{extension.json,backend/extension.py}` 存在且三类排除目录均不存在 ②`.env` 与 `settings.extensions_root` realpath 一致；另做了一次「临时改 `.env` 值 → Settings 跟着变」的反向验证（证明真读文件，而非布局推导巧合）③`~/.broca/web` mtime 前后同为 `1793689430`，`~/.broca/web/extensions` 仍不存在 ④`git status` 无相关条目 ⑤以**内存变异**替代注释工作区文件（偏离 4），10/10 通过 | 偏离 4、5、6 |

> ✅ = 全部 AC 满足；⚠️ = 部分满足且已报告（原因是前置既有失败，非本阶段回归）；❌ = 未完成

## Test Evidence

| Item | Content |
|------|---------|
| Baseline file | `plans/reports/execution/extensions-plugin-platform-refactor-test-baseline.md`（含 Phase 2 前补录的**附录 A：后端 Python 基线**） |
| Baseline（后端，本阶段新增） | `cd broca-web/backend && poetry run pytest -q` → **39 passed / 0 failed**；`poetry run ruff check app` → **53 errors（全部既有）** |
| Baseline（前端，Phase 1 沿用） | 4 个 project（ui/features/web/vscode）→ 132 files / 2181 tests, 0 failed（Phase 1 末 140 / 2279） |
| Phase-end command #1（后端全量，该范围唯一的「全量」） | `cd broca-web/backend && poetry run pytest -q` |
| Phase-end result #1 | **52 passed / 0 failed**（6.08s）— 基线 39 + Task 2.1 的 7 + Task 2.2 的 6 |
| Phase-end command #2 | `cd broca-web/backend && poetry run ruff check app --output-format=concise` |
| Phase-end result #2 | **53 errors**；对 `file:code` 多重集与基线 `diff` → **完全一致（0 新增，0 消失）** |
| Phase-end command #3 | `pnpm verify:test`（= `pnpm test:all`，**Task 2.2 AC4 明文要求**，属计划授权的一次全量） |
| Phase-end result #3 | **167 files / 2525 tests，1 failed**（唯一失败 = 前置既有 `bundle-budget`，见归因） |
| Phase-end command #4 | `pnpm verify:inventory` → exit 0（`protocol-ops.csv` 286 行 / `protocol-platform-matrix.csv` 75 行 / `settings-field-map` 50 字段均已同步） |
| 新增/受影响用例的窄跑 | `pnpm exec vitest run --config vitest.config.ts --project guards scripts/frontend/__tests__/install-extensions.test.mjs` → **10 passed**；`pnpm --filter @broca/features exec vitest run … src/extensions/manifest.test.ts` → **24 passed** |
| 新文件静态门禁 | `prettier --check`（protocol 两个新/改文件 + 新 guards 用例）→ all matched；`eslint`（protocol 两个文件）→ exit 0 |
| Scope level | L2（后端）+ L3（协议 op 表是跨端公共接口 → 连带 `vscode`/`guards` 守卫）+ 一次**计划授权**的 L4（`verify:test`） |
| Scope rationale | 改动落在 `broca-web/backend/app/**`（→ 后端 pytest）、`packages/protocol/src/**`（→ protocol project + 依赖它的 vscode bridge 守卫）、`scripts/install.sh|gen_backend_env.py|gen-protocol-inventory.mjs`（→ guards project） |
| Delta vs baseline | 后端 +13 通过；前端全量较 Phase 1 末 +27 files / +246 tests（其中 protocol/guards 首次纳入，本阶段新增 ≈ protocol 契约 2 op + guards 10 条）；**无新增失败** |
| Pre-existing failures carried over | ①`guards/…/bundle-budget.test.mjs::keeps every preloaded chunk (and their total) under the warning limit`（600381 B > 512000 B）②`web/e2e/visual/smoke.spec.ts::smoke: default session landing + session drawer…`（Phase 1 结转，属 playwright `verify:visual:web`，非 vitest） |
| Full suite run | ✅ 已跑一次，理由：**Task 2.2 AC4 明文要求 `pnpm verify:test`**（非自我授权） |

### 失败归因（`bundle-budget`）

`bundle-budget.test.mjs` 只读**构建产物** `broca-web/frontend/dist/**`（`DIST = join(ROOT, 'broca-web/frontend/dist')`，见该文件第 24/59 行）。判定为本阶段无关的既有失败，依据：

1. 本阶段 33 个变更/新增文件中**没有任何一个**落在 `broca-web/frontend/dist/`（`git status --short | grep frontend/dist` → 空）；
2. 本阶段**未执行任何前端构建**，`dist/assets/index-CFHCOdCK.js` 的 mtime = `Nov 30 12:00`，早于本阶段第一个文件改动（12:07）；
3. 该测试文件本身是**未跟踪文件**（`?? scripts/frontend/__tests__/bundle-budget.test.mjs`），不属于 HEAD 的测试集合，来自另一条在飞的计划；
4. 超限值是产物体积（600381 B > 512000 B），与后端/协议/安装脚本改动无因果路径。

### `verify:test` 的 1 failed 对应到 AC

Task 2.2 AC4 要求 `verify:inventory` 与 `verify:test` **均全绿**。`verify:inventory` 绿；`verify:test` 因上述**前置既有**失败而非零退出。因此该 AC 判为 ⚠️：新代码引入的 2524 条用例全绿，唯一红点是既有失败。已按 Phase 1 同口径结转，不改、不掩盖。

## Live Drill（Phase 2 阶段 AC1 + AC2 的真机验证）

环境：`cd broca-web/backend && poetry run uvicorn app.main:app --host 127.0.0.1 --port 9001`（dev `.env` → `BROCA_CONFIG=./configs.dev.json`，数据落在 `backend/.local-data`；`BROCA_EXTENSIONS_DIR` 未设置 → 走 dev 布局推导 `<repo>/extensions`；状态文件 `<backend>/extensions.json`）。9001 / 6666 端口空闲，与用户生产实例（9000）不冲突。

| 步骤 | 命令 | 结果 |
|------|------|------|
| 1 | `cp -r broca-web/backend/tests/fixtures/ext-demo/. extensions/ext-demo/` | fixture 就位 |
| 2 | `curl -s -o /dev/null -w '%{http_code}' localhost:9001/api/demo/ping` | **200** |
| 3 | `curl -s localhost:9001/api/demo/ping \| jq -e '.data.pong == true'` | `true` → exit 0 |
| 4 | `curl -s localhost:9001/api/extensions \| jq …` | `extensions: [{id:"ext-demo", name:"扩展示例", version:"0.1.0", loading:"builtin", hosts:["web","vscode"], description:…, enabled:true, error:null, has_backend:true}]` |
| 5 | `… jq -e '.data.extensions[] \| select(.id=="ext-demo") \| .enabled == true'` | `true` → AC1 ✅ |
| 6 | `curl -X PUT …/api/extensions/ext-demo -d '{"enabled":false}'` | `{id:"ext-demo", enabled:false, restartRequired:true}` |
| 7 | `cat broca-web/backend/extensions.json` | `{"extensions":{"ext-demo":{"enabled":false}}}` |
| 8 | 重启 uvicorn（kill + 重新起，health 轮询就绪） | — |
| 9 | `/api/demo/ping` | **404** |
| 10 | `/api/health` | **200** |
| 11 | `/api/extensions` → `ext-demo.enabled == false` | `true` → AC2 ✅ |
| 12（额外） | `PUT /api/extensions/nope-nope` | **404**，状态文件未新增条目 |
| 13（额外） | `PUT {"enabled":"maybe"}` | **422** |

收尾：kill 掉 uvicorn、`rm -rf extensions`、`rm broca-web/backend/extensions.json`；`git status` 已确认无残留。

## Deviations

1. **`ExtensionBackendManifest` 增补 `description` / `loading` 两个字段**（Task 2.1）。计划的 dataclass 字段列表（`id / name / version / api_version / entry / prefix / hosts / dir`）漏了它们，而 Task 2.2 明文规定的 `GET /extensions` 响应必须输出 `loading` 与 `description`。属**计划缺口**的加法式修补，不改任何既有语义。
2. **`manifest.test.ts` 采用「新增」而非「重命名」**（Task 2.1 AC6）。AC 指定的用例名 `accepts_backend_prefix` / `rejects_backend_prefix_without_slash` 与文件里既有的 `accepts a single-host extension and a backend without prefix` / `validates the optional backend prefix` 语义重叠。选择新增两条精确用例（24 条，原 22 条），保留原用例以免丢失 single-host 覆盖。
3. **Task 2.2 的连带守卫维护**（计划文件清单未列）。协议表新增 2 个 op 会让 4 处「op 计数硬断言」变红，做了必要同步：`packages/protocol/src/operations/rest.test.ts`、`scripts/frontend/gen-protocol-inventory.mjs`（`REST 73→75`、`passthrough 27→29`）、`broca-vscode/src/extension/bridge.test.ts`、`broca-vscode/src/extension/bridge.contract.test.ts`。属「新 op ⇒ 分母 +2」的机械维护，无行为变化。
4. **Task 2.3 AC5 的灵敏度证明改用「内存变异」**。AC 原文是「把该 rsync 行注释掉后必须变红（演练后恢复）」；考虑此前用户明确拒绝过「临时改工作区文件再恢复」的破坏性验证（Phase 1 的 `main.ts` 负控），改为把断言抽成纯函数 `assertInstallScript` / `assertBackendEnvScript`，测试对**真实源码字符串**做内存变异（注释掉 rsync / 删 `--exclude 'src'` / 改 `-d` 守卫 / 把 rsync 前移 / 删 `.env` 生成行 / 删 `assert_required_keys` 调用）再断言必抛错，共 6 条灵敏度用例。证明力不低于注释文件，且零工作区风险。
5. **`.gitignore` 未改动** —— 计划要求「复核，若未覆盖则补」。`git check-ignore -v` 实测：`dist/` → 第 427 行、`node_modules/` → 第 324 行、`public` → 第 195 行，三条规则已覆盖 `extensions/*/dist`、`extensions/*/node_modules`、`broca-web/frontend/public`，故按计划「未覆盖才补」的要求保持零改动。
6. **沙箱演练加了环境净化前缀**。本 shell 导出 `VIRTUAL_ENV=/Users/luoweiang/code/Broca/venv`，而 `install.sh` 的 `IS_IN_VENV` 分支会直接对该 venv 做 `pip install`（会破坏工程 venv）。实际命令为 `env -u VIRTUAL_ENV -u PYTHONPATH HOME=/tmp/broca-install-sandbox sh scripts/install.sh --skip-frontend`，语义与原命令一致、隔离更强。演练结束已 `rm -rf /tmp/broca-install-sandbox`。

### 一处「计划假设与库行为不符」的观察（未改代码）

计划 Task 2.2 步骤 1 写「`enabled` 非 bool → 422（pydantic 自动）」。pydantic v2 默认 **lax bool** 解析：`"yes"` / `1` 会被**接受**为 `true`（实跑 200），只有真正非法的值（如 `"maybe"`）才 422。Task 2.2 的 AC 未包含 422 这一条，故未改代码。若需要严格 JSON bool 语义，把 `ExtensionToggleRequest.enabled` 改成 `pydantic.StrictBool` 即可（1 行，无调用方影响）—— 留给评审决定。

## Quality Checklist

- [x] All phase-level ACs satisfied（AC1 ✅ / AC2 ✅ / AC3 ✅）
- [x] All task-level ACs satisfied —— 仅 Task 2.2 AC4 为 ⚠️（被前置既有 `bundle-budget` 失败阻塞，已归因）
- [x] No missing tasks（Phase 2 计划 3 个 Task ↔ 工具 3 个孩子任务，`get_children` 核对）
- [x] No extra functionality（除偏离 1/3 的必要增补外无新功能）
- [x] Manually verified key behaviors（真机 uvicorn + curl 全程走通启用/停用两条链路）
- [x] Targeted tests run **once** at phase end；every failure attributed（新 vs 既有）
- [x] No full-suite run without approval（`verify:test` 由 Task 2.2 AC4 明文要求）
- [x] Code follows project conventions（ruff 0 新增、prettier/eslint 绿、`app/` 分层与既有风格一致）
- [x] Compatible with existing work（既有 39 条后端测试全绿；前端 2524/2525 绿）

## 遗留 / 交接给后续阶段

1. **dev 下会产生 `broca-web/backend/extensions.json`**（`configs.dev.json` 同目录）。该文件未在 `.gitignore` 里（`dev.db` / `.local-data/` 已忽略）。本次演练后已删除。建议在 Phase 5（启停面板）前后补一行忽略规则；本阶段未擅自改（Task 2.3 的 `.gitignore` 复核范围只含 dist/node_modules/public）。
2. **Phase 4 直接消费 `manifest.prefix`**：Python `ExtensionBackendManifest.prefix` 与 TS `ExtensionManifest.backend.prefix` 已在本阶段定型并有测试（`accepts_backend_prefix` / `rejects_backend_prefix_without_slash` / `test_manifest_*`），Phase 4 只负责使用。
3. **结转的既有失败**（非本计划引入，勿当回归）：①`guards/…/bundle-budget.test.mjs`（未跟踪文件 + 陈旧 `frontend/dist` 产物）②`web/e2e/visual/smoke.spec.ts::smoke: default session landing + session drawer…`。
4. **`extensions/` 目录当前不存在**（Task 2.3 演练后按计划清理，Phase 3 才创建三个真实内置扩展）。`resolve_extensions_root()` 在目录缺失时只记 warning，`install.sh` 的 `-d` 守卫保证安装不失败。

---

## 附录 B：`bundle-budget` 失败的真实根因与修复（评审后追加）

评审时用户要求「顺手把有问题那个测试修了」。复查后**推翻了本报告原先的归因**（"陈旧 dist 产物"），
真相是：**Phase 1 Task 1.3 的实现让 Web 首屏体积回退了 2.3 倍**，守卫测试完全正确。

### 根因（A/B 构建实测）

Phase 1 在 `broca-web/frontend/src/main.ts` 里按计划写了：

```ts
import * as vue from 'vue'
import * as ui from '@broca/ui'
import * as features from '@broca/features'
import * as protocol from '@broca/protocol'
bindSharedGlobals({ vue, ui, features, protocol })
```

三个 barrel 的**名字空间对象**被挂到 `window.__brocaExtensionGlobals` 上，从这一刻起不再可 tree-shake
（Rollup 必须保留每个导出）。逐项构建实测（`pnpm build:web` + 读 `dist/index.html` 的 preload 列表）：

| 变体 | entry | vendor-vue | **首屏合计** |
|---|---|---|---|
| HEAD（重构前） | 167 893 | 110 277 | **360 806** |
| 当前（含 4 个 `import * as`） | 600 587 | 150 088 | **833 311** ❌ |
| 去掉 `ui/features/protocol` 名字空间 | 173 438 | 150 088 | **406 162** ✅ |
| 再去掉 `vue` 名字空间 | 173 430 | 110 277 | **366 343** |

即：`ui/features/protocol` ≈ **+427 kB**，`vue` 名字空间 ≈ **+40 kB**。数量级与守卫阈值的关系：
500 kB 总预算 − (vendor-vue 150 + realtime 42 + markdown 41) 只剩 ≈ 280 kB 给 entry，
而 barrel 名字空间一挂上就超过 600 kB。

### 修复（保持契约，只改「求值时机」）

`window.__brocaExtensionGlobals` 的**符号名、4 成员形状、幂等规则、错误文案全部不变**；
外部扩展 bundle 永远看不到半成品（loader 会先 `await completeSharedRuntime()` 再注入脚本）。

1. `packages/features/src/extensions/globals.ts`：新增 `SharedRuntime`（`vue` 必填，其余可选）+
   `completeSharedGlobals(target, { ui, features, protocol })`（**原地补齐**，不覆盖已有成员、永不替换 `vue`）+
   `hasCompleteSharedGlobals()`。`bindSharedGlobals` 现在接受部分绑定。
2. `packages/features/src/extensions/host.ts`：
   - `CreateExtensionHostOptions.ui` 由「整个 `@broca/ui` 名字空间」收窄为 `ExtensionUiPort`
     （`ComponentRegistry` / `registerTheme` / `unregisterTheme` —— host 自己真正用到的三个成员），
     调用方传**具名 import**，其余 barrel 仍可 shake 掉；`features` 选项删除（host 原本只用它拼 ctx）。
   - `ExtensionContext.ui` / `.features` 改为 **getter**，从共享运行时读取；未补齐时抛既有文案
     `host runtime globals missing`（而不是静默给 `undefined`）。
3. 两端宿主适配器（`broca-web/frontend/src/extensions/globals.ts`、`broca-vscode/src/webview/src/extensions/globals.ts`）：
   新增 `completeSharedRuntime()`（`await Promise.all([import('@broca/ui'), import('@broca/features'), import('@broca/protocol')])`
   后原地补齐）与 `sharedRuntimeIsComplete()`。**不做 memo**：`import()` 由模块注册表去重，
   推翻 memo 反而会让失败不可重试。
4. 两端 `main.ts`：`bindSharedGlobals({ vue })` + `ui: { ComponentRegistry, registerTheme, unregisterTheme }`。

### 回归测试（本附录的产出）

| 位置 | 用例 | 防的回归 |
|---|---|---|
| `scripts/frontend/__tests__/bundle-budget.test.mjs` | `keeps the extension runtime barrels lazy (no import * as in the entries)` | 入口再写回 `import * as ui/features/protocol`（并断言适配器里是 `import('…')` 动态形式） |
| `packages/features/src/extensions/globals.test.ts` | 4 条 `lazy completion of the module namespaces` | 补齐必须**原地**（已激活扩展不能换到第二个运行时）、幂等、未绑定即补齐要抛错 |
| `packages/features/src/extensions/host.test.ts` | 3 条 `the shared modules on the context` | `ctx.ui/ctx.features` 必须来自共享运行时同一实例；`{ vue }` 未补齐时**内置**扩展仍能激活；读未补齐成员必须以契约文案失败 |
| `broca-web/frontend/src/extensions/globals.test.ts` | 2 条 | `bind({vue})` → 不完整 → `completeSharedRuntime()` 后**同一对象**补齐且与宿主实例引用相等；并发/重复调用只产生一个运行时 |

灵敏度：新守卫用例的正则对**修复前**的 `main.ts`（存于 `/tmp/main.ts.bak`）返回 `true`、对当前源码返回
`false`，即「写回静态名字空间必然变红」。

### 修复后度量

- `pnpm verify:test`（全量）：**168 files / 2535 tests，全绿，exit 0**（修复前 167/2525，1 failed）。
- Web 首屏实测：**406 443 B**（entry 173 719 + vendor-vue 150 088 + realtime 41 663 + markdown 40 973）
  —— 相对重构前 360 806 B 的差值 = `vue` 名字空间 ≈ +40 kB + 扩展内核 ≈ +5.5 kB，均在预算（512 000 B）内。
- `pnpm build:all` exit 0；`pnpm --filter @broca/features typecheck`、`pnpm --filter frontend typecheck`、
  `verify-arch`、`verify-lint-apps`、prettier 全绿。

### 对后续阶段的约束（重要）

- **Phase 3 的三个内置扩展不得使用 `ctx.ui` / `ctx.features`**：内置扩展是静态编译的，直接
  `import { UiButton } from '@broca/ui'` / `import { useChatStore } from '@broca/features'` 即可（零额外字节）。
  计划 Task 3.3 步骤 2 原文「用 `ctx.features` 暴露的 `useChatStore`」按此执行偏离，语义不变。
- **Phase 5 的 loader 在注入外部 bundle 之前必须 `await completeSharedRuntime()`**（Web）并断言
  `sharedRuntimeIsComplete()`；VS Code 侧无 loader，`completeSharedRuntime` 目前无人调用（动态 chunk 不会下载）。
- 计划总体方案 §1 里「`bindSharedGlobals({ vue, ui, features, protocol })`」的写法应理解为
  **最终状态**，落地形态是「先 `{ vue }`，再由 loader 补齐」。
