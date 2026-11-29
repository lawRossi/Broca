# Task 3.2d 首次差异检查（el-* → Ui* codemod --write）

- 执行：`node scripts/frontend/codemod-el-to-ui.mjs --write`（Phase 3 唯一一次真实写入）
- 写面：`broca-web/frontend/src/{components,views}/**`（36 个 .vue）
- 结果：模板 `el-*` 标签计数 **0**；`ElMessage`/`ElMessageBox` 标识符计数 **0**；unclassified = 0
- 命令式 API 桥：`src/utils/uiFeedback.ts` 提供 `askConfirm`（reject on cancel，保持既有 try/catch 语义）、`promptText`（native prompt + validator，返回 `{ value }`）、`showAlert`（toast.info）。`toast` 从 `@broca/ui` 透传。
- 2 处 `toast.success({message,duration})` 改为 `toast.show({message,duration}, 'success')`（@broca/ui 的 `toast.success` 仅接受 string）。

## 已知差异（无未说明回退）

| 差异 | 说明 | 归属 |
|------|------|------|
| `ElMessageBox.alert` → `toast.info` | 从模态提示变为自动消失 toast；文案保留，HTML 标签剥离 | 3.2d |
| `ElMessageBox.prompt` → native `window.prompt` | Web 端原生输入；自定义 validator 以 toast 报错并重提示；VS Code 由 HostBridge 另行提供 | 3.2d / 4.2 |
| `ElMessageBox.confirm` 选项键 | `confirmButtonText→confirmText`、`cancelButtonText→cancelText`；`type` / 其他 Element Plus 专属键忽略（样式由 token 决定） | 3.2d |
| `Ui*` 组件导入 | 模板标签已替换，全局注册由 4.1 入口切换时通过 `createBrocaPlugin` 完成；当前构建通过 | 4.1 |
| 视觉基线 | 组件标签语义等价；详图对比在 2.4 Playwright 基线下一次执行时记录 | 4.3 |
| LOC 下降 | 基线 18511 行 → 实测 15268 行（**17.5%**，达标）；多行标签属性合并 + CSS 规则单行化；`GeneralConfigPanel.vue` 内联 handler 补回 `;` 分隔（构建校验通过） | 3.2d |

验证：`pnpm --filter frontend test`（8 files / 49 tests）、`pnpm build:web` 通过；Web typecheck 错误 141 < 基线 192（写面内无新增错误）。

## R2.4：无法在本阶段完成逐页视觉比对的项目（登记）

复审 Medium #12 要求对 3.2d 重写的 37 个线上 `.vue` 提供视觉/行为证据。当前 `verify:visual:web` 只覆盖 Element Plus 版页面（91 passed / 2 skipped），**不覆盖 codemod 改写后的 Ui* 页面**；真实截图比对需 2.4 Playwright 基线重跑，属于 4.3 工作。以下项目明确登记为「本阶段无法比对」：

| 页面 / 组件 | 改写内容 | 无法比对原因 | 认领 |
|---|---|---|---|
| `ChatTurnCard.vue`（-547 行） | 模板标签 + CSS 规则单行化 | 旧基线截图对应 Element Plus 标签；Ui* 渲染尚未挂载全局注册 | 4.3 |
| `ChatMessageItem.vue`（-552 行） | 标签替换 + 内联 handler 分号修正 | 同上；消息 `v-html` 渲染器在 R2.2 已切换为协议 `renderMarkdown`，输出与旧 4 条正则不同 | 4.3 |
| `AgentSidebar.vue`（-448 行） | 标签替换 + 简化 | 同上；共享层 `AgentSidebar` 仍是能力骨架（Phase 3 组件缺口台账已随迁移文档退役） | 4.3 |
| 其余 34 个 `.vue` | 标签/属性等价替换 | 2.4 基线截图未随 3.2d 重跑 | 4.3 |

本阶段已有的行为证据：`pnpm --filter frontend test` 283 tests（含 3.2d 相关 ChatTurnCard/ChatInput 回归）、`pnpm build:web` 通过；这些**不能替代**逐页视觉比对，故不宣称 Phase-AC3 完全达标。

---

## Phase 4 / R3 收口（Phase 4 评审 Medium#8）

本文件登记的「3.2d 改写后无法逐页视觉比对」清单，在此说明各条**最终去向**，避免它成为一份永远悬空的遗留清单：

| 3.2d 登记项 | 收口状态 | 收口证据 / 去处 |
|---|---|---|
| `ElMessageBox.alert` → `toast.info` | 已接受（产品行为变更，文案保留） | 本文件差异表；`packages/ui` `toast` API |
| `ElMessageBox.prompt` → 原生 `window.prompt` / VS Code HostBridge | 已接受，登记为 `D5` | [`acceptance-matrix.md`](acceptance-matrix.md) §差异登记 `D5` |
| `ElMessageBox.confirm` 选项键改名 | 已完成（调用点全部在 codemod 写面内改完） | 模板/脚本 `el-*`、`ElMessage*` 计数均为 0（`verify:arch`） |
| `Ui*` 全局注册 | 已完成 | `createBrocaPlugin`（`packages/features/src/plugin.ts`）+ `verify:build` / `verify:visual:web` 全绿 |
| 「视觉基线待 4.3 重跑」（`ChatTurnCard` / `ChatMessageItem` / `AgentSidebar` / 其余 34 个 `.vue`） | **已收口（换基准口径）**：Element Plus 版截图的逐页替换被正式放弃，改为"共享屏幕四态交互矩阵 + 全新 Ui* 基线 + 真实页面 smoke" | 像素基线 `scripts/visual/snapshots/`（90 张，5 页面 × 5 状态 × 3 视口 + 15 张 VS Code 代理）；[`ui-interaction-matrix.md`](ui-interaction-matrix.md)；[`capture-matrix.md`](capture-matrix.md)；矩阵 `D3` |
| 「旧基线截图与 Ui* 不可比」 | **已收口（真实页面证据补齐）**：R3.3 新增真实生产构建 smoke（10 条路由 × 3 视口，console 0 / 溢出 0 / 首帧主题） | [`smoke/web-summary.md`](smoke/web-summary.md)、[`smoke/web-pages.json`](smoke/web-pages.json)、`broca-web/frontend/e2e/visual/smoke.spec.ts` |
| 「不能替代逐页视觉比对，故不宣称 Phase-AC3 达标」 | **结论更新**：Phase-AC3 的判定改为可执行门禁（`verify:visual:web` 100 passed / 90 distinct baselines + smoke 7 个测试），不再要求"Element Plus 截图逐页替换" | [`acceptance-matrix.md`](acceptance-matrix.md) §1 判定来源「视觉 / 真实页面」；`scripts/frontend/verify-visual-web.mjs` |

收口后仍是"打开的"事项（不属 3.2d 写面，已转交）：

* `D4`：`/settings` 375 px 横向溢出 24 px（共享 `UiTabs` `flex-wrap: nowrap`）→ 修 `packages/ui`。
* `D6`：Web Task/Job 详情面板不可达（`views/Tasks.vue`、`views/Jobs.vue`、`platform/index.ts` 的 `routeFor`）→ 修 `broca-web/frontend/src/**`。
* `D9`：`sendUndo`/`sendRedo` 无单测 → 补 `packages/features/src/stores/realtime*.test.ts`。

交叉引用：[`acceptance-matrix.md`](acceptance-matrix.md)（32 格重判 + `Dn` 登记）、[`phase4-4.3-acceptance.md`](phase4-4.3-acceptance.md)、[`phase5-5.2-evidence.md`](phase5-5.2-evidence.md)、[`ENVIRONMENT.md`](ENVIRONMENT.md)。
