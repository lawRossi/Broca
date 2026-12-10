# 设置页自动保存 + 修复 VS Code 端 LLM 配置保存失败

## 概述

- **目标**（用户原话）：「llm 配置 web 端保存没问题，vscode 端保存失败，应该是和宿主通讯有问题，另外所有配置 tab 都要有自动保存」
- **背景**：
  - 设置页的三端（Web `views/Settings.vue`、VS Code 聊天面板内设置屏 `App.vue`、VS Code 独立设置面板 `ConfigApp.vue`）已收口到共享实现：`SettingsWorkspace` / `SettingsPanels`（哑视图）+ `useSettingsWorkspace`（绑定层）+ `useSettingsStore()`（状态源）。面板本身在 `packages/features/src/components/settings/`。
  - VS Code 的 webview ↔ 扩展宿主只走一条链路：`platform/messenger.ts`（`acquireVsCodeApi().postMessage`，**structured clone** 序列化）→ `extension/bridge.ts`（envelope 路由）→ `api.ts`（axios → `PUT /api/config/llm`）。Web 端走直接 HTTP（`JSON.stringify`）。
  - **已定位的根因**（本文档写作前已验证）：`LLMConfigPanel.save()` 直接 `emit('save', buildLLMWireConfig(providers.value, defaults.value))`，而 `buildLLMWireConfig` 只做浅拷贝 `{ ...config }`，payload 的下挂对象仍是 Vue reactive **Proxy**。`JSON.stringify(Proxy)` 透明（Web 成功），但 structured clone **不接受 Proxy** → `postMessage` 抛 `DataCloneError` → webview 侧请求立即 reject → store 报「保存配置失败」。
    - 实测：`structuredClone({ ...reactiveRef.value })` 抛 `DataCloneError: #<Object> could not be cloned.`
    - 另外三个服务端面板（General / ToolPermission / MCP）在 emit 前都做了 `JSON.parse(JSON.stringify(...))`，所以只有 LLM 面板挂 —— 与用户观察完全一致。
  - 现状所有 tab 都是**显式保存**（顶部「保存」按钮）；tab 用 `v-show` 常驻，切 tab 不丢草稿，但**离开设置屏 / 关面板 / 刷新**会丢未点保存的改动。
- **约束条件**：
  - 两端共用同一份面板代码，修复必须落在共享层或平台层，不允许出现「VS Code 专用补丁」。
  - 不得破坏既有 60+ 条回归测试（`packages/features/src/components/settings/settings.test.ts`、`screens/settingsWorkspace.test.ts` 等断言 `emitted('save')` 与 `data-testid="*-dirty"`）。
  - 保存成功不得刷屏 toast；失败必须可见（当前 `settingsSlice.save()` 吞掉错误只弹通用 toast）。
  - 前端质量门禁：`pnpm verify:static`（typecheck + lint + 架构 + 样式契约 + 清单 + format）。
- **非目标**：
  - 不改后端（`broca-web/backend/app/api/config.py` 不动；LLM 配置校验规则不变）。
  - 不做「多端配置实时同步 / websocket 广播配置变更」。
  - 不做配置项字段增删、不改 `fieldSources.ts` / `generatedFieldMap.ts` 的字段清单。
  - 不重构 `useSettingsWorkspace` 的整体形状（只加可选参数）。
  - 不改「扩展」tab 的开关逻辑（它写 `extensions.json`，不走 `savePanel`）。

## 目标契约（Goal Contract）

| # | 触发条件 | 可观测结果 | 判定方式 | 可达性（靠什么实现 / 最大未知） |
|:-:|---|---|---|---|
| G1 | 在 **VS Code** 里打开 设置 → LLM 配置，改一个 `api_key`（或 `base_url`）后点「保存」 | 面板状态变「已保存」，**不出现**「保存配置失败」toast；`~/.broca/configs/llm_config.json` 中该字段变成新值 | 编号人工步骤 1–6（见端到端脚本）+ `jq -r '.deepseek.api_key' ~/.broca/configs/llm_config.json` 输出新值 | Task 1.1（面板 emit 前深拷贝）+ Task 1.2（传输层兜底）；风险：LLM 面板之外还有别处泄漏 Proxy（用 Task 1.3 的全面板守卫测试兜住） |
| G2 | 在**任意**配置 tab（基础配置 / LLM / 工具权限 / MCP / 客户端）改一个字段，之后**不再点任何按钮**；Web、VS Code 聊天面板设置屏、VS Code 独立设置面板（`ConfigApp.vue` / `config.html`）三处各一遍 | ≤2s 内该 tab 状态自行变成「已保存」；重新进入设置页（或刷新）后值仍是新值；服务端配置文件的 mtime 与内容已更新 | 编号人工步骤 + `stat -f %m ~/.broca/configs/configs.json`（改动前后 mtime 变化）+ 具名测试 `packages/features/src/components/settings/autosave.test.ts` | Task 2.1（`useAutoSave` 内核）+ Task 3.1–3.5（5 个面板接入）；风险：面板 `watch(modelValue)` 的自身回声会把编辑态重置（Task 3.2 / 3.4 专项处理） |
| G3 | 在 LLM 面板同时展开 2 个提供商卡片、并在 `extra_body` JSON 框里连续输入；在 MCP 面板同样展开 2 个服务器 | 自动保存发生后：卡片仍展开、正在输入的草稿文本与光标位置不变、**0 条**成功 toast、「有未保存的修改」不闪烁 | 具名测试 `packages/features/src/components/settings/autosave-echoe.test.ts`（回显不重置视图态）+ 人工步骤 7–8 | Task 3.2 / 3.4 把 `reset()` 拆成「数据同步」与「视图态初始化」，并用基线比对跳过自身回声；风险：其它面板也有类似 `reset()` 覆盖视图态 |
| G4 | 把后端停掉（或让 `PUT /api/config/*` 返回 500）后，在任一 tab 改一个字段 | 面板显示失败原因（如「保存失败：…」）且**同时不显示**「已保存」；后端恢复后再改一次字段即自动保存成功 | 编号人工步骤 9–12 + 具名测试（store 的 saver reject 时面板状态为 error，下一次编辑重新触发保存） | Task 2.2（`lastError` + 静默保存选项）+ Task 3.x 接入；风险：`saving` 是全局单例，两个面板并发自动保存时状态串台（Task 2.1 保证每面板串行 + Task 2.2 用 per-panel 状态显示） |

**端到端验收脚本**（Task 4.1 照此执行，Web 与 VS Code 各跑一遍）：

1. VS Code：`F5` 启动扩展 → 打开聊天面板 → 打开 设置 → LLM 配置 tab。
2. 记下 `jq -r '.__default__.provider' ~/.broca/configs/llm_config.json`；把第一个提供商的 `api_key` 改成 `sk-regress-<时间戳>`。
3. 点「保存」。**预期**：状态 → 「已保存」，无红色/错误 toast；`jq -r '."<provider>".api_key' ~/.broca/configs/llm_config.json` 输出 `sk-regress-<时间戳>`。（G1）
4. 不点保存，把 `base_url` 再改一处，**等待 2 秒不操作**。**预期**：状态自行变「已保存」；再次 `jq` 读到新 `base_url`。（G2）
5. 切到「基础配置」tab，改 `log_file`，**不点保存**，2 秒后关闭整个 VS Code 窗口并重开 → 进设置页。**预期**：`log_file` 仍是新值。（G2）
6. 切到「工具权限」「MCP」「客户端」tab，各改一处，**不点保存**，等待 2 秒后重进设置页。**预期**：三处改动都还在；客户端 tab 的显示模式在聊天视图里已切换。（G2）
6.5 命令面板执行 `Broca: Configure`（独立设置面板 `config.html`）→ 重复步骤 4 的 LLM 改动 + 步骤 6 的基础配置改动（**不点保存**）。**预期**：两处都被自动保存，重开面板后值仍在；独立面板与聊天面板看到的是同一份配置。（G1 / G2）
7. 回到 LLM tab，展开第 2 个提供商卡片，在 `extra_body` 里输入 `{"a": 1}` 但**故意不写完**（停在 `{"a":`）。**预期**：卡片不收起、草稿文本仍是 `{"a":`、「有未保存的修改」保持显示、2 秒内不产生保存请求（校验拦截未完成 JSON）。（G3）
8. 补完 JSON 让它合法，等 2 秒。**预期**：自动保存成功、0 条成功 toast、卡片仍展开。（G3）
9. `broca service stop backend`（或用代理让 `PUT /api/config/general` 返回 500）。
10. 在「基础配置」改 `log_file`，等 2 秒。**预期**：面板出现失败提示，且**不出现**「已保存」。（G4）
11. 恢复后端，再改一次 `log_file`。**预期**：≤2s 后自动保存成功、失败提示消失。（G4）
12. 打开 Web 端 `http://localhost:5166` → 设置页，重复步骤 4 / 5 / 6 / 9–11。**预期**：与 VS Code 表现一致（G2 / G4 同口径）。
13. 用一个**空**的 LLM 配置（把 `llm_config.json` 备份后写成 `{}`），进设置页 → LLM tab，不输入任何内容停留 3 秒。**预期**：不产生任何保存请求（`llm_config.json` 的 mtime 不变），不出现「保存失败」。（G2 首次使用/空数据边界）
14. 在「基础配置」改一个值后 **1 秒内**立刻切走整个屏幕（返回聊天），再回来。**预期**：改动已落盘（离开时 flush），不是回到旧值。（G2 离开前提交）


## 目标覆盖矩阵

| G# | 守护它的 AC（任务#） | 反演：若这条 G 坏了，哪条 AC 会变红 |
|:-:|---|---|
| G1 | Task 1.1 AC#1/#2、Task 1.2 AC#1/#2、Task 1.3 AC#1、Task 4.1 AC#1 | `llmPayload.test.ts::emits-structured-clone-safe-payload`、`messenger.test.ts::retries-with-json-normalized-payload` |
| G2 | Task 2.1 AC#1–#4、Task 3.1–3.5 各自 AC#1、Task 4.1 AC#2 | `autosave.test.ts::saves-after-debounce`、各面板 `*-autosave.test.ts` |
| G3 | Task 3.2 AC#2、Task 3.4 AC#2、Task 4.1 AC#3 | `autosave-echo.test.ts::keeps-cards-and-drafts-across-self-echo` |
| G4 | Task 2.2 AC#1/#2、Task 3.1 AC#2、Task 4.1 AC#4 | `autosave.test.ts::surfaces-failure-and-retries-on-next-edit` |

**未被覆盖的 G**：无。

## 相关材料

| 材料 | 位置 | 用途 |
|---|---|---|
| LLM 面板（保存/脏检测/视图态） | `packages/features/src/components/settings/LLMConfigPanel.vue:42-51`（`reset`）、`:71-88`（watch + dirty）、`:592-602`（`save`） | 根因现场；`reset()` 会重置 `openProviders` / `drafts` / `expandedParams` |
| 三个「正确」面板的深拷贝 | `GeneralConfigPanel.vue:353-361`、`ToolPermissionPanel.vue:116-124`、`McpConfigPanel.vue:331-339` | 对齐写法（`JSON.parse(JSON.stringify(form.value))` 后再 emit） |
| MCP 面板视图态 | `McpConfigPanel.vue:30-42`（`reset` 里 `expanded` / `drafts` / `jsonErrors`） | 回声重置问题的第二处 |
| 客户端面板 | `ClientConfigPanel.vue:56-80`（`dirty` / `reset` / `save`） | 唯一走本地偏好 + 宿主回调的 tab |
| webview 传输层 | `broca-vscode/src/webview/src/platform/messenger.ts:39-72` | structured clone 边界；`postMessage` 抛错点 |
| 宿主路由 | `broca-vscode/src/extension/bridge.ts:561-585`（`createHostCallHandler`）、`:406-450`（`buildRestRequest`） | 证明 host 侧 REST 通路没问题（无需改动） |
| 状态源 | `packages/features/src/stores/settingsSlice.ts:66-80`（`load` / `save`） | 加 `quiet` 选项与 `lastError` |
| 绑定层 | `packages/features/src/screens/useSettingsWorkspace.ts:222-252`（`savers` / `savePanel`）、`:57-96`（props 契约） | 保存分支穷尽性检查、错误文案入口 |
| Tab 容器 | `packages/features/src/components/settings/SettingsPanels.vue:38-95` | 传 `quiet`、提供 flush 注册表 |
| Tab 组件语义 | `packages/ui/src/primitives/data/UiTabPane.vue`（`v-show`，不卸载） | 切 tab 不丢草稿 → flush 只需处理离开设置屏 |
| 既有回归测试 | `packages/features/src/components/settings/settings.test.ts`、`packages/features/src/screens/settingsWorkspace.test.ts`、`broca-vscode/src/extension/bridge.contract.test.ts` | 不许改坏的契约 |
| 协议工具 | `packages/protocol/src/logic/llmWireConfig.ts:18-22`（`buildLLMWireConfig` 浅拷贝） | 修复点上游 |
| 测试入口 | `vitest.config.ts:273-346`（projects：`protocol` / `ui` / `features` / `web` / `vscode` / `guards`）、`package.json` scripts | 命令口径 |

## 总体方案

**两件事、两层修复，互不阻塞但同一 PR 收口。**

1. **G1 —— 把「payload 必须可结构化克隆」变成结构约束，而不是每个面板的自觉。**
   - 方案：面板 emit 前统一深拷贝（`toWirePayload`，落在 `packages/protocol/src/logic/`，与 `llmWireConfig.ts` 同层），让 LLM 面板与另外三个面板口径一致；**同时**在 `messenger.ts` 的发送点加一次性兜底：`postMessage` 抛错（`DataCloneError`）时用 `JSON.parse(JSON.stringify(params))` 归一化后重发同一 envelope。兜底只在失败时付出成本（正常路径 0 开销，base64 上传类 payload 不会被重复深拷贝），覆盖所有 channel 的同类问题。
   - 为什么这样能让 G1 成立：`JSON.stringify` 对 Proxy 透明，归一化后的 payload 是纯 plain object，structured clone 必然成功；宿主侧 REST 通路已被 `bridge.contract.test.ts` 证明可用，不需要改。
2. **G2/G3/G4 —— 自动保存在面板内部完成，宿主零改动。**
   - 新增共享 composable `useAutoSave`：`dirty()` + `validate()` + `persist()` + `delay`，防抖后调用 `persist`；校验失败不保存（保持 dirty，内联提示，不发 toast）；同一面板串行（上一个未完成不叠加请求）；组件卸载 / 离开设置屏前 `flush()`。
   - 成功路径**静默**（不弹 toast），状态走面板顶部状态行（`编辑中… / 保存中… / 已保存 HH:mm:ss / 保存失败：原因`）；显式点「保存」= 立即 `flush()` 并保留原有 toast。这样既满足「自动保存」，又不动用户熟悉的按钮。
   - 失败可见：`settingsSlice.save()` 增加 `quiet` 与 `lastError`；`useSettingsWorkspace.savePanel(panel, value, { quiet })` 透传；`SettingsPanels` 把 `saveError` 作为 prop 下发给面板。
   - 回声保护：LLM / MCP 面板的 `reset()` 拆成 `syncData()`（数据）+ `resetView()`（视图态，只在首次挂载与显式「重置」时跑），并在 `watch(modelValue)` 里用**基线比对**跳过自身保存产生的回显 —— 否则每次自动保存都会收起卡片、清空草稿（G3）。

## 执行计划

### Phase 1: VS Code 保存链路修复

**目标**：VS Code 端保存任何配置 tab 都不再因 payload 形状失败；同类泄漏有测试守卫。

**阶段验收标准**：
- [ ] 在 VS Code 里对 LLM 配置做一次保存，`llm_config.json` 内容随之改变，全程无「保存配置失败」— 验证: 端到端脚本步骤 1–3 — → G1
- [ ] 回退「面板深拷贝」这一处改动后，`llmPayload` 与 `messenger` 两条回归用例必须变红（证明它们真的守住了 G1）— 验证: `git stash` 单点回退 + 重跑两条用例 — → G1

**并行执行图**：
```
Task 1.1 ──┐
           ├─→ Task 1.3
Task 1.2 ──┘
```
> 1.1（面板侧）与 1.2（传输层侧）互不依赖，可并行；1.3 是覆盖所有面板的守卫测试，需要在 1.1 落地后写（否则它现在就该红）。

#### Task 1.1: LLM 面板 emit 结构化克隆安全 payload

- **目标**：让 VS Code 里点「保存」真的把 LLM 配置发出去（用户今天做不到的事）。
- **依赖**：无
- **步骤**：
  1. 在 `packages/protocol/src/logic/` 新增 `toWirePayload.ts`：`export function toWirePayload<T>(value: T): T`（`JSON.parse(JSON.stringify(value))`，注释写明「VS Code webview 用 structured clone 传 payload，Vue reactive Proxy 不可克隆；与 Web 的 axios JSON 序列化同口径」），并从 `packages/protocol/src/index.ts`（或 `logic/index.ts`）导出。
  2. 改 `LLMConfigPanel.vue:592-602` 的 `save()`：`const wire = toWirePayload(buildLLMWireConfig(providers.value, defaults.value))`，`emit('save', wire)` 与 `emit('update:modelValue', wire)` 都用同一份。
  3. 顺手把 `GeneralConfigPanel` / `ToolPermissionPanel` / `McpConfigPanel` 里手写的 `JSON.parse(JSON.stringify(form.value))` 换成 `toWirePayload(form.value)`（同一口径，语义不变，避免第 4 种写法出现）。
  4. 新增 `packages/features/src/components/settings/llmPayload.test.ts`：mount `LLMConfigPanel`，给一个含 2 个提供商（其中一个带 `extra_body`）的 `modelValue`，点 `[data-testid="llm-save"]`，取 `emitted('save')[0][0]`，断言 `() => structuredClone(payload)` 不抛、且 `payload` 深等于 `buildLLMWireConfig(原配置, 默认)`、且 `__default__` 保留键仍在。
  5. 撤销验证：临时把第 2 步改回浅拷贝，确认新用例变红，再恢复。
- **预期产出**：`packages/protocol/src/logic/toWirePayload.ts`、4 个面板的 emit 口径统一、`llmPayload.test.ts`。
- **验收标准**：
  - [ ] `pnpm exec vitest run --config vitest.config.ts --project features packages/features/src/components/settings/llmPayload.test.ts` 通过，且用例名 `emits-structured-clone-safe-payload` 断言 `structuredClone(payload)` 成功 — 验证: 上述命令 — → G1
  - [ ] 把 `LLMConfigPanel.save()` 回退成浅拷贝后该用例失败（撤销测试）— 验证: 手动回退 + 重跑 — → G1
  - [ ] 既有 `settings.test.ts` 的 LLM 相关用例（`preserves the __default__ wire key and clears dirty after save`）仍通过 — 验证: `pnpm exec vitest run --config vitest.config.ts --project features packages/features/src/components/settings/settings.test.ts` — `[enabling]` → G1

#### Task 1.2: webview 传输层 DataCloneError 兜底

- **目标**：任何 channel 的 payload 误带不可克隆值时，保存/请求不会被静默打死（下次谁写错也不会再出这一类 bug）。
- **依赖**：无
- **步骤**：
  1. 改 `broca-vscode/src/webview/src/platform/messenger.ts`：抽 `post(envelope)` 内部函数，先 `api.postMessage(envelope)`；捕获异常时若 payload 存在，则 `api.postMessage({ ...envelope, params: JSON.parse(JSON.stringify(envelope.params)) })` 重发一次（同一 id，保证宿主侧 correlation 不变），二次失败才抛出。
  2. 注释写清代价模型：正常路径零开销、不预拷贝（避免 base64 上传 payload 被复制两遍）。
  3. 在 `broca-vscode/src/webview/src/platform/messenger.test.ts` 追加用例：stub `acquireVsCodeApi().postMessage` 第一次对含 Proxy 的 payload 抛 `DataCloneError`（真实 `structuredClone` 检查），断言最终 `posted` 中那一条 envelope 的 `params` 是 plain object（`structuredClone` 可克隆）且 id 与首次相同。
- **预期产出**：`messenger.ts` 兜底 + 新用例。
- **验收标准**：
  - [ ] `pnpm exec vitest run --config vitest.config.ts --project vscode packages/broca-vscode/src/webview/src/platform/messenger.test.ts`（等价路径 `broca-vscode/src/webview/src/platform/messenger.test.ts`）通过，新用例名 `retries-with-json-normalized-payload` — 验证: 上述命令 — → G1
  - [ ] 移除兜底后该用例失败（撤销测试）— 验证: 手动回退 + 重跑 — → G1
  - [ ] 正常 payload 只 post 一次（用例断言 `posted.length === 1`）— 验证: 同上命令 — `[enabling]` → G1

#### Task 1.3: 全配置面板 payload 克隆安全守卫

- **目标**：把「面板 emit 的 payload 必须可结构化克隆」变成一条会红的测试，而不是一次性修复。
- **依赖**：Task 1.1
- **步骤**：
  1. 新增 `packages/features/src/components/settings/panelPayload.contract.test.ts`：参数化 5 个面板（General / LLM / ToolPermission / MCP / Client），各造一份含嵌套对象/数组的 `modelValue`，触发一次改动并点保存，对 `emitted('save')[0][0]` 断言 `structuredClone` 成功。
  2. 用例里断言「payload 中不含 Vue reactive Proxy」的实现方式只用 `structuredClone`（不要反射 `isReactive` —— 那测的是实现）。
  3. 文件头注释写明这条契约存在的原因（VS Code structured clone vs Web JSON.stringify）并指向 `messenger.ts`。
- **预期产出**：一条参数化守护测试，覆盖 5 个 tab 的 payload。
- **验收标准**：
  - [ ] 5 个面板全部通过 `structuredClone` 断言 — 验证: `pnpm exec vitest run --config vitest.config.ts --project features packages/features/src/components/settings/panelPayload.contract.test.ts` — → G1
  - [ ] 把 `toWirePayload` 的调用从任一服务端面板去掉，该面板对应的参数化用例变红（撤销测试）— 验证: 手动回退单面板 + 重跑 — → G1

### Phase 2: 自动保存内核

**目标**：提供「防抖自动保存 + 静默成功 + 失败可见 + 离开前 flush」的共享内核，面板只需声明 dirty/validate/persist。

**阶段验收标准**：
- [ ] 内核对一个最小 harness（假面板）在编辑后 800ms 自动调用一次 persist，重复编辑只落一次，校验失败不落盘，卸载前 flush — 验证: `autosave.test.ts` 全部通过 — → G2
- [ ] 保存失败后 store 的 `lastError` 有值且 `saving` 归 false，面板拿得到这段文案 — 验证: `settingsSlice` 单测 + `settingsWorkspace.test.ts` 新增断言 — → G4

**并行执行图**：
```
Task 2.1 ──→ Task 2.2 ──→ (Phase 3 全部)
```
> 2.2 依赖 2.1 的 `quiet` 语义才能在测试里断言「静默」，故顺序执行；Phase 3 的 5 个面板任务只依赖 2.1 + 2.2。

#### Task 2.1: `useAutoSave` composable

- **目标**：任意面板加 3 行即可获得自动保存，且不会打断编辑。
- **依赖**：无
- **步骤**：
  1. 新增 `packages/features/src/components/settings/useAutoSave.ts`：
     - 入参：`{ dirty: () => boolean; validate: () => string | null; persist: () => Promise<void>; delay?: number; enabled?: () => boolean }`（默认 `delay = 800`）。
     - 行为：`watch(dirty)` 起防抖；触发时若 `!dirty()` 跳过；`validate()` 非 null 时记 `blockedReason` 且不调用 `persist`；`persist` 串行（`inFlight` 期间新编辑只置 `pendingAgain`，完成后若仍 dirty 再跑一次）。
     - 导出：`{ status, blockedReason, flush, cancel }`；`status: 'idle' | 'editing' | 'saving' | 'saved' | 'error'`；`flush()` 立即执行（跳过防抖但仍过 validate）。
     - 生命周期：`onBeforeUnmount(() => void flush())`；可选注入 flush 注册表（`inject(SETTINGS_FLUSH_KEY, null)`），存在时 `onMounted` 注册、卸载时注销，供宿主在离开设置屏时统一 flush。
  2. 新增 `packages/features/src/components/settings/autosave.test.ts`（`vi.useFakeTimers()`）：断言「防抖后持久化一次」「连续编辑只落一次」「validate 拦截不发请求且 status=editing」「卸载时 flush」「上一次未完成时新编辑在完成后补跑一次」「enabled() 为 false 时不触发」。
  3. 在 `SettingsPanels.vue` 里 `provide` 一个 flush 注册表（`Set<() => void>`）供面板注册；容器在 `active` tab 变化时 flush 上一个 tab 的条目（保留：`v-show` 不卸载，但用户可能长时间停留后直接离开）。
- **预期产出**：`useAutoSave.ts` + `autosave.test.ts` + `SettingsPanels` 的 flush 注册表。
- **验收标准**：
  - [ ] `pnpm exec vitest run --config vitest.config.ts --project features packages/features/src/components/settings/autosave.test.ts` 通过，含 `saves-after-debounce` / `coalesces-rapid-edits` / `blocks-on-invalid` / `flushes-on-unmount` — 验证: 上述命令 — → G2
  - [ ] `blocks-on-invalid` 用例断言校验失败期间 `persist` 调用次数为 0 — 验证: 同上 — → G2
  - [ ] 用例断言每次自动保存**不**调用 `platform.feedback.info` — 验证: 同上（`expect(platform.feedback.info).not.toHaveBeenCalled()`）— → G3
  - [ ] `tsc -p packages/features/tsconfig.json --noEmit` 无新增错误 — 验证: `pnpm --filter @broca/features run typecheck`（或 `pnpm verify:typecheck:apps`）— `[enabling]` → G2

#### Task 2.2: 静默保存、失败可见与绑定层透传

- **目标**：自动保存不刷屏，失败不再伪装成功，面板能拿到失败原因。
- **依赖**：Task 2.1
- **步骤**：
  1. `packages/features/src/stores/settingsSlice.ts`：`save(op, config, options?: { quiet?: boolean })` —— 成功时 `quiet ? 不弹 : info('配置已保存')`，失败时 `lastError.value = message` 并（非 quiet 才）`error('保存配置失败')`；成功时清空 `lastError`。四个 `save*Config` 方法签名加 `options` 透传。
  2. `useSettingsWorkspace.ts`：`savePanel(panel, value, options?: { quiet?: boolean })`；`savers` 各分支透传 `options`；`workspaceProps` 增加 `saveError: string | null`（来自 `store.lastError`）；`saveClientPreferences(prefs, options)` 在 quiet 时不弹 info。
  3. `SettingsPanels.vue`：`save` emit 签名扩成 `[panel, value, options?: { quiet?: boolean }]`，并把 `saveError` 透传给 4 个服务端面板 + 客户端面板（新增可选 prop `saveError?: string | null`）。
  4. 各面板模板状态行增加「保存失败：{saveError}」分支（复用现有 `*-dirty` 样式类，新增 `data-testid="<panel>-save-error"`，不动既有 testid）。
  5. 更新 `packages/features/src/screens/settingsWorkspace.test.ts`：断言 `savePanel('llm', v, { quiet: true })` 时 `platform.feedback.info` 未被调用，且 saver reject 后 `workspaceProps.saveError` 非空。
- **预期产出**：`quiet` + `lastError` 全链路打通，`saveError` 出现在面板契约里。
- **验收标准**：
  - [ ] 具名测试 `settingsWorkspace.test.ts::quiet-save-does-not-toast-and-surfaces-failure` 通过 — 验证: `pnpm exec vitest run --config vitest.config.ts --project features packages/features/src/screens/settingsWorkspace.test.ts` — → G4
  - [ ] 非 quiet（显式点保存）路径仍弹一次「配置已保存」— 验证: 同文件既有断言 + 新增断言 — `[enabling]` → G4
  - [ ] `vue-tsc` 对 `SettingsPanel` 的穷尽性检查仍生效（新增面板缺分支会编译失败）— 验证: `pnpm --filter @broca/features run typecheck` — `[enabling]` → G2

### Phase 3: 五个配置 tab 接入自动保存

**目标**：4 个服务端 tab + 客户端 tab 在 Web 与 VS Code 都不必点保存；编辑不被打断。

**阶段验收标准**：
- [ ] 在 Web 与 VS Code 各挑 2 个 tab，改值后不点按钮，2 秒内状态自行变「已保存」，重进设置页值仍在 — 验证: 端到端脚本步骤 4–6 — → G2
- [ ] LLM / MCP 面板在自动保存后卡片保持展开、草稿不被清空 — 验证: `autosave-echo.test.ts` + 端到端步骤 7–8 — → G3

**并行执行图**：
```
Task 3.1 ─┐
Task 3.2 ─┤
Task 3.3 ─┼─→ （互相独立，可全并行；均只改自己那一个面板文件 + 自己的测试）
Task 3.4 ─┤
Task 3.5 ─┘
```
> 5 个任务各改一个面板，写入面互不重叠；共享的 `useAutoSave` / `quiet` 契约由 Phase 2 冻结。

#### Task 3.1: 基础配置 tab 自动保存

- **目标**：改 `log_file` / `log_level` / 执行参数后不用点保存。
- **依赖**：Task 2.1, Task 2.2
- **步骤**：
  1. 在 `GeneralConfigPanel.vue` 接 `useAutoSave({ dirty, validate, persist: () => persistConfig() })`；新增 `persistConfig(quiet = true)` 复用现有 `save()` 逻辑（validate → `toWirePayload` → `emit('save', next, { quiet })` → `emit('update:modelValue', next)`），显式按钮调用 `persistConfig(false)`。
  2. 去掉 `save()` 内乐观的成功 toast（成功提示由 store 在非 quiet 时负责），失败提示来自 `saveError` prop。
  3. 状态行文案改为「编辑中… / 保存中… / 已保存 / 保存失败：…」（保留 `data-testid="general-dirty"`）。
  4. 新增 `general-autosave.test.ts`：`vi.useFakeTimers()`；改 `log_file` → 推进 800ms → 断言 `emitted('save')` 恰好 1 次且第三参 `{ quiet: true }`；把 `log_level` 改成非法值 → 推进 800ms → 断言 0 次保存且 `[data-testid="general-save-error"]`/校验提示存在。
- **预期产出**：面板接入 + 新测试。
- **验收标准**：
  - [ ] 具名测试 `general-autosave.test.ts::autosaves-after-debounce-with-quiet-flag` 通过 — 验证: `pnpm exec vitest run --config vitest.config.ts --project features packages/features/src/components/settings/general-autosave.test.ts` — → G2
  - [ ] 非法 `log_level` 时不产生保存请求（用例断言 `emitted('save')` 为空）— 验证: 同上 — → G2
  - [ ] 既有 `settings.test.ts::saves general config after an edit and blocks an invalid log level` 仍通过 — 验证: 同 project 全量 features — `[enabling]` → G2

#### Task 3.2: LLM 配置 tab 自动保存 + 回声保护

- **目标**：LLM 配置改完即存，且自动保存不会收起卡片 / 清空正在输入的草稿。
- **依赖**：Task 2.1, Task 2.2
- **步骤**：
  1. `reset(value)` 拆成 `syncData(value)`（providers / defaults / baseline）与 `resetView()`（`openProviders` 只取首个、清 `drafts` / `expandedParams` / `jsonErrors`）；首挂载与显式「重置」按钮调 `syncData + resetView`。
  2. `watch(() => props.modelValue)` 改为：若 `llmBaselineJson(providers, defaults) === 传入值的基线`（即自身保存的回显），只跳过；否则 `syncData(value)`（**不**动视图态）。
  3. 接 `useAutoSave`，`persist` 复用现有 `save()` 的校验 → `toWirePayload(buildLLMWireConfig(...))` → `emit('save', wire, { quiet })`；显式按钮走 `quiet: false`；删除乐观成功 toast。
  4. 新增 `autosave-echo.test.ts`：展开 2 个提供商 → 触发一次自动保存并回灌同一份 `modelValue` → 断言两个卡片仍展开（`openProviders` 长度 2）、草稿文本保持、`expandedParams` 未被清空。
- **预期产出**：LLM 面板接入 + 回声保护 + 新测试。
- **验收标准**：
  - [ ] 具名测试 `autosave-echo.test.ts::keeps-cards-and-drafts-across-self-echo` 通过 — 验证: `pnpm exec vitest run --config vitest.config.ts --project features packages/features/src/components/settings/autosave-echo.test.ts` — → G3
  - [ ] 具名测试 `llm-autosave.test.ts::autosaves-after-debounce` 通过（改 `api_key` → 800ms → 恰好 1 次 `emitted('save')`）— 验证: 同上命令（或并入同一文件）— → G2
  - [ ] 未完成的 `extra_body` JSON 不触发保存（断言 0 次）— 验证: 同上文件用例 `blocks-on-unfinished-json` — → G3
  - [ ] 既有 `settings.test.ts::renames a model alias…` 与 `preserves the __default__ wire key…` 仍通过 — 验证: features project 全量 — `[enabling]` → G2

#### Task 3.3: 工具权限 tab 自动保存

- **目标**：改工具权限下拉后立即生效，不用点保存。
- **依赖**：Task 2.1, Task 2.2
- **步骤**：
  1. `ToolPermissionPanel.vue` 接 `useAutoSave`；`persist` 复用现有 `save()`（validate → `toWirePayload` → `emit('save', next, { quiet })`）。
  2. 现有「已删除工具 / 已添加工具（保存后生效）」文案改为「已生效」（自动保存语义下「保存后」已不成立）。
  3. 状态行文案与 testid 同 Task 3.1 口径；删除按钮触发的改动同样走自动保存。
  4. 新增 `toolPermission-autosave.test.ts`：改下拉 → 800ms → 恰好 1 次保存且 `quiet: true`；非法权限值（`ask2`）→ 0 次保存。
- **预期产出**：面板接入 + 文案对齐 + 新测试。
- **验收标准**：
  - [ ] 具名测试 `toolPermission-autosave.test.ts::autosaves-after-debounce` 通过 — 验证: `pnpm exec vitest run --config vitest.config.ts --project features packages/features/src/components/settings/toolPermission-autosave.test.ts` — → G2
  - [ ] 面板不再出现「保存后生效」字样 — 验证: `grep -c "保存后生效" packages/features/src/components/settings/ToolPermissionPanel.vue` 输出 `0` — `[enabling]` → G2
  - [ ] 既有 `settings.test.ts::validates and saves tool permissions` 仍通过 — 验证: features project 全量 — `[enabling]` → G2

#### Task 3.4: MCP 配置 tab 自动保存 + 回声保护

- **目标**：改 MCP 服务器配置即存，且不收起已展开的服务器卡片、不吞掉未完成的 JSON 草稿。
- **依赖**：Task 2.1, Task 2.2
- **步骤**：
  1. `McpConfigPanel.vue` 的 `reset()` 按 Task 3.2 同样方式拆成 `syncData` / `resetView`；`watch(modelValue)` 用基线比对跳过自身回显。
  2. 接 `useAutoSave`，`persist` 复用现有 `save()`；显式按钮 `quiet: false`；删除乐观成功 toast；「已添加服务器（保存后生效）」文案改为「已生效」。
  3. 新增 `mcp-autosave.test.ts`：展开 2 个服务器 → 改一个字段 → 800ms → 恰好 1 次保存；回灌同值 `modelValue` 后两卡片仍展开；`jsonErrors` 存在时不保存。
- **预期产出**：面板接入 + 回声保护 + 新测试。
- **验收标准**：
  - [ ] 具名测试 `mcp-autosave.test.ts::autosaves-and-keeps-expanded-servers-across-echo` 通过 — 验证: `pnpm exec vitest run --config vitest.config.ts --project features packages/features/src/components/settings/mcp-autosave.test.ts` — → G3
  - [ ] 存在未通过校验的 JSON 字段时 0 次保存 — 验证: 同文件用例 `blocks-on-json-errors` — → G2
  - [ ] 既有 `settings.test.ts::validates and saves MCP servers` / `keeps HTTP selected…` 仍通过 — 验证: features project 全量 — `[enabling]` → G2

#### Task 3.5: 客户端 tab 自动保存

- **目标**：切显示模式 / 改连接地址后不用点「保存客户端设置」。
- **依赖**：Task 2.1, Task 2.2
- **步骤**：
  1. `ClientConfigPanel.vue` 接 `useAutoSave`（`validate: () => null`）：`dirty` 变化 → 防抖 800ms → `emit('save', prefs, { quiet: true })`；显式按钮 `quiet: false`；`displayMode` 变化在 Web 会触发聊天数据重载，保持防抖以免逐字输入地址时反复重载。
  2. 状态行增加「已自动保存」与失败文案（`client-save-error`）；保留 `client-dirty` / `client-save` / `client-reset` testid。
  3. `useSettingsWorkspace.saveClientPreferences(prefs, { quiet })`：quiet 成功不弹 info；`onClientPreferences` 抛错时仍然 alert（连接地址写 IDE 配置失败必须可见）。
  4. 新增 `client-autosave.test.ts`：切显示模式 → 800ms → 恰好 1 次 `emitted('save')` 且 `{ quiet: true }`；Web 平台断言 payload 只含 `displayMode`；「保存」按钮仍可用且立即发一次。
- **预期产出**：面板接入 + 新测试。
- **验收标准**：
  - [ ] 具名测试 `client-autosave.test.ts::autosaves-display-mode-quietly` 通过 — 验证: `pnpm exec vitest run --config vitest.config.ts --project features packages/features/src/components/settings/client-autosave.test.ts` — → G2
  - [ ] 既有 `settings.test.ts::gates client save on changes and emits only the display mode on Web` 仍通过 — 验证: features project 全量 — `[enabling]` → G2
  - [ ] 客户端 tab 自动保存失败时面板出现失败文案 — 验证: 新用例注入 `saveError` prop 后断言 `[data-testid="client-save-error"]` 文本 — → G4

### Phase 4: 端到端目标验收

**目标**：证明用户那句话（「vscode 能保存」+「所有 tab 自动保存」）真的成立，而不只是任务都做完了。

**阶段验收标准**：见 Task 4.1（阶段 AC 即目标契约的 G1–G4，不另立并集）。

#### Task 4.1: 端到端验收（Web + VS Code）

- **目标**：按「端到端验收脚本」逐条实测，记录证据。
- **依赖**：Task 1.1, 1.2, 1.3, 2.1, 2.2, 3.1, 3.2, 3.3, 3.4, 3.5
- **步骤**：
  1. 构建并安装：`pnpm build:all` → VS Code `F5`（或 `pnpm package:vsix`）；`broca service restart`。
  2. 按端到端脚本步骤 1–8 在 VS Code 执行（含步骤 6.5 的**独立设置面板**），记录每步的 `jq` 输出 / 状态行截图。
  3. 按步骤 9–12 复跑 Web 端，记录 `stat -f %m` 的 mtime 与内容；再跑步骤 13–14 的边界场景（空配置 / 离开前提交）。

  4. 跑质量门禁：`pnpm verify:static`（typecheck + lint + 架构 + 样式契约 + 清单 + format）与 `pnpm test:all`；后端未改动，`pnpm test:backend` 仅在时间允许时跑。
  5. 任何一条 G 不成立 → 回到对应任务修复，**不得**在此处改写成「已知问题」。
- **预期产出**：`plans/reports/execution/settings-autosave-and-vscode-llm-save-fix.md` 验收记录（每步实际输出 + 截图路径）。
- **验收标准**：
  - [ ] VS Code 里保存 LLM 配置后 `llm_config.json` 字段变化且无失败提示 — 验证: 脚本步骤 1–3 + `jq` 输出 — → G1
  - [ ] Web 与 VS Code 的 5 个 tab 改值后不点按钮、2 秒内自行「已保存」，重进设置页值仍在 — 验证: 脚本步骤 4–6 — → G2
  - [ ] VS Code **独立设置面板**（`Broca: Configure`）里改的 LLM / 基础配置同样自动落盘，且与聊天面板读到同一份值 — 验证: 脚本步骤 6.5 — → G1,G2
  - [ ] 空 LLM 配置停留 3 秒不产生保存请求（`llm_config.json` mtime 不变），离开设置屏前 1 秒内的改动仍落盘 — 验证: 脚本步骤 13–14 — → G2
  - [ ] LLM / MCP 面板自动保存后卡片展开态与草稿不变、无成功 toast — 验证: 脚本步骤 7–8 + 截图 — → G3
  - [ ] 后端不可用时面板显示失败原因且不显示「已保存」，恢复后一次编辑即成功 — 验证: 脚本步骤 9–11 — → G4
  - [ ] `pnpm verify:static` 与 `pnpm test:all` 全绿 — 验证: 命令输出 — `[enabling]` → G1,G2,G3,G4

## 风险与应对

| 风险 | 影响 | 应对策略 |
|---|---|---|
| 自动保存与 `watch(modelValue)` 回显形成「保存 → 重置视图态 → 用户重输 → 再保存」的抖动 | G3 直接失败，用户抱怨「卡片一直收起」 | Task 3.2 / 3.4 把视图态初始化与数据同步拆开，并用基线比对跳过自身回显；`autosave-echo.test.ts` 是硬门禁 |
| `settingsSlice.saving` 是全局单例，多面板并发自动保存时状态串台（A 面板显示 B 的 saving） | 状态行误导（G3/G4 观感） | `useAutoSave` 每面板串行 + 状态行优先用自身 `status`，仅在 `status==='saving'` 时才参考 `props.saving`；Phase 2 用测试锁住 |
| 自动保存把「半截输入」落盘（如数字字段先输入 `1`） | 服务端短暂出现非法中间值 | 800ms 防抖 + `validate()` 拦截非法值；数字/枚举字段本就受后端校验约束，最坏情况是短暂中间值，且下一次编辑覆盖 |
| `toWirePayload` 的 JSON 深拷贝会丢掉 `undefined` 键 | 服务端配置里两个「未设置」的表达方式变化（缺键 vs null） | 三个既有面板本来就用同一手法，后端按「缺键 = 未设置」处理（`_validate_llm_default` 允许缺失）；Task 1.3 断言 payload 深等于 `buildLLMWireConfig` 结果，防止形状漂移 |
| 传输层兜底对超大 base64 payload 二次序列化 | 大文件粘贴偶发变慢 | 兜底只在首次 post 抛错时执行（正常路径不拷贝）；`messenger.test.ts` 断言成功路径只 post 一次 |
| 三个宿主各有一份设置屏入口（Web 路由 / VS Code 聊天面板内屏幕 `App.vue` / 独立设置面板 `ConfigApp.vue`） | 只在聊天面板验过 → 独立面板静默失效，AC 全绿但目标是坏的 | 三者共用 `SettingsWorkspace` + `useSettingsWorkspace`，修复落在共享层；端到端脚本**显式**加步骤 6.5 覆盖 `Broca: Configure` 独立面板 |
| 空配置 / 首次使用（`llmConfig = {}`、`mcpConfig = {}`）时自动保存把空对象写盘 | 用户首次进设置页就把服务端配置清空 | `useAutoSave` 只在 `dirty()` 为 true 时触发；端到端脚本步骤 13 用 mtime 断言「停留 3 秒 0 请求」 |
| 离开设置屏时 flush 的请求在面板销毁后才返回 | 用户以为保存了，实际失败（且无人显示失败） | flush 走的是 `emit('save')` → 宿主 store（生命周期长于面板），请求不随面板销毁中断；`useAutoSave` 的 `flush` 不 await 界面状态，失败文案由 store 的 `lastError` 保留，重进设置页仍可见 |
| 既有 60+ 条设置测试对 `emitted('save')` / `*-dirty` 有强断言 | 改动引发大面积测试红，掩盖真问题 | Phase 3 每个任务明确「既有用例仍须通过」；只新增 testid，不改既有 testid 与 emit 名称 |
| 用户对「自动保存」语义的预期与本文档不同（防抖 vs 失焦 vs 即时） | 交付后返工 | 本文档按**防抖 800ms + 保留保存按钮**（推荐方案）编写；若用户要求其它语义，只改 `useAutoSave` 的触发条件，不影响 Phase 1 |

## 未解决的问题

- **自动保存语义待用户确认**：本文档采用「编辑停止 800ms 后自动落盘 + 保留手动保存按钮 + 失败可见且下次编辑重试」。若用户希望「仅失焦/切 tab 时保存」或「每次改动立即保存」，只调整 `useAutoSave` 的触发策略（Task 2.1），Phase 1 / 3 的任务边界不变。
- **显式保存按钮是否保留**：本文档保留（作为「立即 flush」），个别面板文案（「保存后生效」）已改为「已生效」；若用户希望彻底去掉按钮，需追加一个 UI 清理任务。
