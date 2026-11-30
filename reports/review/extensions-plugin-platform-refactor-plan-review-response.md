# 评审意见处理记录 — 前后端扩展插件平台重构计划

| Item | Content |
|------|---------|
| 被评审计划 | `plans/extensions-plugin-platform-refactor-plan.md` |
| 评审报告 | `reports/review/extensions-plugin-platform-refactor-plan-review.md` |
| 处理时间 | 2026-11-30 |
| 处理结果 | 评审提出的 **1 Critical + 9 Major + 18 Minor + 2 条 Dim 0 补充 AC** 全部处理；计划从 927 行 → 1078 行，17 Task → **19 Task**（18 实现 + 1 验收），102 条 AC → **118 条**（98 条任务 AC + 20 条阶段 AC） |
| 未处理项 | 无（无「不采纳」项） |

## 一、Verdict 要求的 5 项（执行前必须修）

| # | 评审项 | 处理方式 | 落点 |
|:-:|---|---|---|
| 1 | **Dim 4-01（Critical）**：`ExtensionOutlet` 没有任何宿主挂载步骤 → 截图 overlay 真实页面永不渲染，而 jsdom 用例全绿 | Task 1.3 新增**步骤 4**：Web `App.vue`（`<router-view/>` 之后、`<UiToastHost/>` 之前）与 VS Code `webview/src/App.vue`（根容器末尾）各插一个 `<ExtensionOutlet />`；新增**步骤 5**：两份 `app.wiring.test.ts` 断言「注册 root 贡献 → 宿主挂载树出现该节点 / 不注册时 `[data-testid="extension-outlet"]` 计数 0」；新增 AC `1.3-AC4`；Phase 1 阶段 AC 增一条；「相关材料」新增「宿主 root 挂载点」行 | Task 1.3 步骤 4–5、AC4；Phase 1 阶段 AC；相关材料 |
| 2 | **Dim 4-02**：`screen()` / `ExtensionScreen` 没有 props/scope 通道 → `/files?path=` 深链无法实现 | 契约只留**一条**传参路径：`ExtensionScreen` 增 `scope?: Record<string, unknown>` prop 并 `v-bind="scope"` 到贡献组件；契约 `screen()` 的 docblock 明确写「宿主 bind 一份、contract 不给第二通道」；新增 AC `1.2-AC5`（`scope_flows_into_screen_component_as_props`）；Task 3.4 步骤 2 注明 `path` 的来源链路；Task 3.5 新增 AC（`extensionScreenRoute.test.ts::query_path_reaches_extension_screen_scope`） | 总体方案 §2、Task 1.2 步骤 5 / AC5、Task 3.4 步骤 2、Task 3.5 |
| 3 | **Dim 4-03**：`BACKEND_DIR.parents[1]` 在生产算成 `~/.broca/extensions` → 后端扩展静默不发现 | 抽出纯函数 `app/extensions/paths.py::resolve_extensions_root(backend_dir, explicit)`：显式 env > 以 `pnpm-workspace.yaml` 为 repo 标记判定 dev（`parents[1]/extensions`）> 否则生产（`parents[0]/extensions`）；3 条 pytest 覆盖三种布局（dev / 生产 / 显式覆盖）；启动日志打印解析结果；AC 改为「三种布局都正确」 | Task 2.1 步骤 1、AC4；总体方案 §4 新增设计选择行 |
| 4 | **Dim 4-04 / 8-03**：后端测试目录 `app/tests/` 与 `tests/` 两套口径 → 新用例可能从未运行 | 全计划统一到 `broca-web/backend/tests/`（含 fixture）；门禁命令改为 `poetry run pytest -q`（**不带路径参数**）；G4 判定①、Phase 2 阶段 AC、端到端第 1 步同步；Task 4.1 新增 `scripts/backend/run-pytest.mjs` + `pnpm test:backend` 收集扩展侧测试，并配「改名后计数变 0」的负例 AC | Task 2.1 步骤 7 / AC5、Task 2.2、Task 4.1 步骤 6、G4 判定①、Phase 2 阶段 AC、端到端第 1 步 |
| 5a | **Dim 8-01**：`src/backend/` 与 `backend/` 两套布局 → `rsync --exclude 'src'` 会把后端扩展复制成空目录 | 唯一布局 `extensions/<id>/backend/`：改 §1 分层图（并写明原因）、Task 3.1 步骤 2 的 vitest include、Task 5.3 步骤 1 生成器的占位文件路径、Task 5.4 文档要求；新增风险表一行 | 总体方案 §1、Task 3.1、Task 5.3、Task 5.4、风险表 |
| 5b | **Dim 8-02 / 2-01**：共享运行时符号有三个名字，且 `bindSharedGlobals` 只在 Web 调用 → VS Code 侧双实例校验失效 | 全局只留 `window.__brocaExtensionGlobals = { vue, ui, features, protocol }`：§1 增加「唯一共享运行时符号」说明块，`globals.d.ts` / `globals.ts` / `host.ts` 断言 / G3 判定 / 风险表 / 未解决问题 / 文档要求全部改用该名；明确 **VS Code `webview/src/main.ts` 也必须 `bindSharedGlobals()`** | 总体方案 §1、Task 1.3 步骤 1/4、Task 5.1 步骤 1–2/6、Task 5.4 AC3、风险表、未解决问题 2 |

## 二、Dim 0（目标达成）补的两条 AC

| # | 评审路径 | 处理方式 | 落点 |
|:-:|---|---|---|
| 1 | 截图 overlay 在真实页面不渲染（只有人工第 4 步能发现） | 新增 smoke 用例 `smoke: screenshot overlay`：stub `navigator.mediaDevices.getDisplayMedia` → `page.keyboard.press('Control+Shift+X')` → 断言 `[data-testid="screenshot-overlay"]` 可见 → `Escape` 后消失。归入 Task 3.6 步骤 4 + AC4；G1 判定增为 5 条；Phase 3 阶段 AC 增一条 | Task 3.6 步骤 4 / AC4；G1 判定⑤；Phase 3 阶段 AC |
| 2 | 文件页/搜索弹窗**样式**回退无人守护（只有 📂 的 7 个 computed 属性被锁） | ①Task 3.1 新增**步骤 11**：迁移前采集 `open-files`(7) / `files-screen`(5) / `chat-search-dialog`(4) 共 16 个 computed 值写入 `docs/visual-baseline/smoke/web-computed-styles.json` 并单独提交；②Task 3.6 新增 smoke 用例 `smoke: files & search dialog computed styles` 逐字段比对；③G1 判定④ / Task 3.1 AC8 / Task 3.6 AC2–AC3 / Phase 3 阶段 AC 同步 | Task 3.1 步骤 11 / AC8；Task 3.6 步骤 3–4 / AC2–AC3；G1 判定④ |
| 3 | 「后端 404 但前端仍显入口」无降级语义 | 写成 AC + 明写为可接受降级两类：「本地已关」在任何情况下必须保持关闭（`state.test.ts::backend_unreachable_keeps_local_disabled_state`，5.1-AC5）；「本地未关 + 后端不可达」的静默失败列入**非目标**并在文档写明 | Task 5.1 步骤 7 / AC5、Phase 5 阶段 AC、非目标新增条目、风险表新增行 |
| 4 | 生产安装后后端扩展一个都发现不到（dev 全绿） | Task 2.3 AC 改为「沙箱 + fixture 结构正确」+「`.env` 值与 `settings.extensions_root` 一致」；端到端脚本**新增第 21–23 步**在生产布局沙箱里真跑（`HOME=/tmp/...` 重定向，`curl /api/extensions` 返回 3 个、`/files/preview` 200） | Task 2.3、端到端脚本 21–23、G4 判定③、风险表 |

## 三、Dim 2 清晰性

| # | 处理方式 |
|:-:|---|
| 2-01 | 见「一、5b」——统一为 `window.__brocaExtensionGlobals` |
| 2-02 | Task 5.1 步骤 4 显式**导出 `useWebExtensions()`**（`states / setEnabled / reload / syncFromBackend`），并写明「5.2 只依赖该入口，不摸模块内部」；Task 5.2 依赖说明同步 |
| 2-03 | Task 2.1 步骤 3 把状态文件路径写成唯一表达式 `settings.broca_config_path.parent / "extensions.json"`（为 `None` 时回退 `~/.broca/configs/extensions.json`），并要求启动时 `logger.info` 打印一次；Task 2.2 AC 用 `python -c "from app.extensions.state import extensions_state_path; print(...)"` 取实际路径 |
| 2-04 | 已确认 `UiTable` 存在于 `packages/ui/src/primitives/data/`，Task 5.2 步骤 2 直接写死 `UiSwitch / UiButton / UiTable / UiTag`，删掉「若有」 |

## 四、Dim 3 AC 质量

| # | 处理方式 |
|:-:|---|
| 3-01 | `wrapper.html()` 逐字节比较改为「**规范化元素树（剥离注释节点）+ `data-testid` 计数**」，并在 AC 里写明原因（空 slot 会留 `<!---->`，逐字节比较必然假红）；Phase 1 阶段 AC 同步；同时把 `ExtensionOutlet` 改成「无贡献时渲染 `null`」以消除「外层包裹 div 恒存在」与「空渲染无包裹元素」的自相矛盾 |
| 3-02 | Phase 2 的三条 AC 与 Phase 4 的三条 AC 全部改为**内联可复制命令**（`cp` / `curl ... \| jq -e` / `curl -o /dev/null -w '%{http_code}'`），不再出现无编号映射的「编号步骤」；确实需要编号的（10–17 / 18–20 / 21–23）都在 1–23 脚本里有对应条目 |
| 3-03 | Task 5.2 步骤 5 补完整乐观更新代码：`applySwitch(新值)` → `await setExtensionEnabled` → 成功 `useWebExtensions().setEnabled` → `catch` 里 `applySwitch(previous)` + `toast.error`；AC3（回弹）因此可被步骤推出来 |

## 五、Dim 4 可行性

| # | 处理方式 |
|:-:|---|
| 4-01 | 见「一、1」 |
| 4-02 | 见「一、2」 |
| 4-03 | 见「一、3」 |
| 4-04 | 见「一、4」 |
| 4-05 | Task 3.1 步骤 10 的退路补「一份代码只被打包一次」验证：`grep -c "__v_isRef\|createBaseVNode" broca-vscode/dist/webview/*.js` 命中文件数 = 1；新增 AC `3.1-AC6` |
| 4-06 | Task 5.2 步骤 5 的唯一落点写死为 `broca-vscode/src/webview/src/App.vue`，并明写「不要在 `SettingsWorkspace` 里再开一条 props 通道」 |

## 六、Dim 5 内聚与耦合

| # | 处理方式 |
|:-:|---|
| 5-01 | Task 5.2 依赖改为 `Task 2.2, Task 5.1`；Phase 5 并行图改为 `5.1 → 5.2 → 5.3 → 5.4`，并写明为什么不是并行（消费 `useWebExtensions()`） |
| 5-02 | Task 2.3 不再断言「三个内置扩展」（Phase 2 时它们还不存在）：AC 改为沙箱 + `ext-demo` fixture 验证 rsync 生效；三扩展联动移到端到端第 21–23 步；rsync 加 `[[ -d "$EXTENSIONS_SRC" ]]` 守卫；Task 2.3 末尾加「与 Phase 3 的顺序关系」说明 |
| 5-03 | 删掉 Task 5.2 对 Task 1.1 的依赖，并写一段「依赖说明」解释为何不需要 |
| 5-04 | **3.5 拆成两个 Task**：3.5 = 删除 + 宿主接线拆除（完成判据只有 `grep` 无残留 + 类型检查通过，步骤 13 明写「不跑全量门禁」）；3.6 = 全量门禁 + 修溢出 + 计算样式锁定 + overlay smoke |
| 5-05 | 包内 `vitest.config.ts` 标注为「仅供 `--filter` 单跑，用 `mergeConfig` 继承根配置，CI 走根配置自动生成的 project」，避免覆盖率分子算两次 |
| 5-06 | `backend.prefix` **提前到 Task 2.1**（Python dataclass + 校验 + `include_router(prefix=...)`），Task 4.2 只负责使用；Task 2.1 新增 AC6 覆盖 TS 侧 `accepts_backend_prefix` |

## 七、Dim 6 风险

| # | 处理方式 |
|:-:|---|
| 6-01 | 风险表新增「**root 贡献静默不渲染（`ExtensionOutlet` 没有挂载点）**」，应对写明「两端根组件挂载 + `app.wiring.test.ts` + `smoke: screenshot overlay`」 |
| 6-02 | 风险表新增「**前后端启停状态不一致**」，写明两类降级语义及对应 AC / 非目标 |
| 6-03 | 风险表新增「**回滚演练污染真实环境**」，给出 `HOME=/tmp/broca-install-sandbox sh scripts/install.sh` 沙箱命令 + 「演练前后真实 `~/.broca` mtime 不变」AC |

## 八、Dim 7 比例

| # | 处理方式 |
|:-:|---|
| 7-01 | 文档从 5.3 拆出为 **Task 5.4**（`docs/extensions-development.md` 11 节 + 4 处既有文档同步） |
| 7-02 | CI 分档写进 Task 5.4 步骤 1 的文档要求：「PR 跑 `pnpm verify:all`；本地只跑 `verify:static` + `verify:test`」，并说明 `verify:all` 额外含外部扩展构建与 Playwright |

## 九、Dim 8 内部一致性

| # | 处理方式 |
|:-:|---|
| 8-01 | 见「一、5a」 |
| 8-02 | 见「一、5b」 |
| 8-03 | 见「一、4」 |
| 8-04 | TS `ExtensionManifest.backend` 增 `readonly prefix?: string`；`parseExtensionManifest` 校验「以 `/` 开头、不含 `..`」；Python 侧同校；Task 2.1 AC6 覆盖 |
| 8-05 | G2 判定② 的 `grep` 从「判定方式」改为「**一次性前置条件**（由 `no-feature-residue.test.mjs` 固化，停用前后都成立，不能当作停用证据）」，停用后的主判定改用 `curl` 404 + UI 观测 + `state.test.ts` 具名用例 |

## 十、随修订同步更新的元信息

- 规模说明：`17 个 Task = 16 实现 + 1 验收` → **`19 个 Task = 18 实现 + 1 验收`**，并记录 3.5/3.6 与 5.3/5.4 两处拆分理由。
- 端到端脚本：20 步 → **23 步**（新增生产布局沙箱演练 3 步），所有「1–20」「20 步」引用同步。
- 目标覆盖矩阵：按修订后的任务/AC 编号重排（`1.3-AC4`、`1.2-AC5`、`2.1-AC6`、`2.3-AC1..AC5`、`3.1-AC5/AC6/AC8`、`3.5-AC1..AC5`、`3.6-AC1..AC6`、`5.1-AC5`、`5.4-AC4/AC5`）。
- 禁令词复扫：`正常/完善/全量通过/已实现/已创建` 两处命中已改写为可判定观测（「成功激活」、`[data-testid="chat-workspace"]` 存在）。
- 每条 AC 仍保留 `— 验证: … —` 与 `→ G#`（脚本校验：0 条缺失）。
