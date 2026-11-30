# 前后端扩展插件平台重构 + 三个功能外迁为内置扩展

## 概述

- **目标**（用户原话）：`将前后端重构成支持外部拓展插件，并将前端截图，文件预览页，消息搜素弹窗提取为插件，放到extensions目录作为内置插件（默认开启），相关测试同步迁移。要求功能和样式都不能回退。`
- **背景**：
  - 现状已有**编译期**插件装配：`packages/features/src/plugin.ts`（`createBrocaPlugin`）、`packages/ui/src/registry`（6 个 component token / 8 个 slot 名 / 5 个 capability 位 / 主题注册表）。它只服务「宿主自己装配」，**无法运行期增删、无法启停、无法第三方接入**。
  - 三个目标功能的现状落点：

    | 功能 | 前端实现 | 宿主接线 | 后端 |
    |---|---|---|---|
    | 前端截图 | `packages/features/src/components/screenshot/**`（5 源 + 4 测，约 825/586 行） | 共享 `screens/ChatWorkspace.vue`（`useScreenshot()` + `<ScreenshotOverlay>`）→ **Web + VS Code 都有** | 无 |
    | 文件预览页 | `screens/FilesScreen.vue`(364) + `components/file/FilePreviewDialog.vue`(460) + `filePreview.ts`(185) + 2 测 | Web `views/Files.vue` + 路由 `/files` + `ChatWorkspace` 右上角 📂（`showFilesEntry`，Web 传 true） | `app/api/files.py` 的 `/files/preview`、`/files/info`、`/files/edit` |
    | 消息搜索弹窗 | `components/dialog/ChatSearchDialog.vue`(1230) + `chatSearchResults.test.ts`(279) + `dialog.test.ts` 中 2 例 | Web `views/Chat.vue` 与 VS Code `webview/src/App.vue` 各自 `#dialogs` 里渲染；开关状态在共享 `screens/useChatShell.ts`（`searchVisible`/`openSearch`，由 `ChatWorkspace` 头部 🔍 的 `action(...,'search')` 触发） | `app/api/session.py` 的 `/session/{id}/messages/search`、`/messages/search/filters` |

- **约束条件**（全部为硬约束）：
  1. 不破坏 `docs/frontend-extension-development.md` 的四条不变量；依赖方向扩展为 `protocol → ui → features → extensions → app`（extensions 可 `import type` 与值导入 features，反向禁止）。
  2. `pnpm verify:static` / `verify:test` / `verify:build` / `verify:visual:web` 必须全绿；新增门禁不得降低既有强度（`any`、测试隔离、token 白名单）。
  3. 每个 bug 修复带失败→通过回归用例；测试与生产隔离（fake home / mock 传输，不读真实 `~/.broca/`，不占真实端口）。
  4. 插件与宿主**同源、同权限、无沙箱**；文档必须写明安全边界；加载器拒绝非相对 `entry`/`style`、拒绝远程 URL。
  5. 扩展 bundle 若运行期加载，必须与宿主共享**同一个 Vue / @broca/ui / @broca/features 实例**（双实例会静默丢响应式）。
  6. 后端停用扩展需重启进程（路由已注册不可热拔）；前端停用即时生效。二者真源统一在后端。
  7. 三个内置扩展必须按现状在 **Web 与 VS Code 两端**工作（VS Code 目前没有文件浏览屏，故 file-preview 只在 Web 注册页面；截图与消息搜索必须两端保持现状）。
- **已确认的四个决策**（与用户逐条对齐）：
  - **D1 双轨加载**：内置扩展由两端宿主**编译期静态装配**（保证不回退）；同时提供 **Web 运行期加载器**，第三方 IIFE 扩展从 `public/extensions/index.json` 注入，不重编宿主。两者共用同一套契约与 `activate(ctx)`。
  - **D2 后端 = 机制 + 部分迁移**：扩展可贡献 `APIRouter` + 生命周期钩子；只迁移功能专属端点（`/files/preview`、`/files/info`、`/files/edit`、`/messages/search`、`/messages/search/filters`），被聊天附件/输入框补全/工作区选择器复用的 `/files/raw`、`/files/upload`、`/files`、`/files/home`、`/files/complete` **留在核心**。
  - **D3 文件预览页 = 整个页面**：`FilesScreen` + `FilePreviewDialog` + `filePreview.ts` + Web `views/Files.vue` 的宿主逻辑 + 📂 入口 + `/files` 页面挂载全部进扩展。
  - **D4 开关真源在后端**：新增 `GET /api/extensions`、`PUT /api/extensions/{id}`；设置页新增「扩展」面板（Web / VS Code 共用），前端即时生效，后端提示需重启。
- **非目标**（本计划明确不做）：
  - 不做沙箱 / 权限模型 / 签名校验；不做远程 URL 安装与应用市场。
  - 不做扩展间依赖声明与拓扑排序；不做单扩展热重载（只有整体 reload）。
  - 不新增 `CAPABILITIES` 项；不新增 component token；只新增 1 个 slot 名 `header-actions`。
  - 不改动任何现有 REST op 的路径/语义（新增 2 个 op 除外）。
  - 不给 VS Code 新增文件浏览屏；不迁移 `/files/raw`、`/files/upload`、`/files`、`/files/home`、`/files/complete`。
  - 不改 `packages/features/src/screens/routes.ts` 与 `screens/navigation.ts` 的 `ScreenName` 联合（保持 `routes.test.ts` 原样绿）。
  - 不做 `extensions/` 下的 Python 打包发布（PyPI entry point）；后端扩展只支持「目录发现」。
  - **不消除「后端不可达 + 本地未关」时的静默失败**：此时前端仍按本地状态渲染入口（用户没关过它），点击后端路由可能 404 且前端不弹错——这是**已知且接受的降级**，写进 `docs/extensions-development.md`。反之「本地已关」的状态在任何情况下都必须保持关闭（有 AC 守护）。

## 目标契约（Goal Contract）

> 执行完计划后逐条走这里，而不是只对任务清单打勾。

| # | 触发条件 | 可观测结果 | 判定方式 | 可达性（靠什么实现 / 最大未知） |
|:-:|---|---|---|---|
| **G1** | 用户在 Web 与 VS Code 上分别使用「截图」「文件预览页」「消息搜索弹窗」 | 三项功能的行为与样式与改造前**逐项一致**：截图 `Ctrl/Cmd+Shift+X` → 框选 → PNG 进剪贴板 + toast；`/files` 页可浏览/预览/编辑/保存；🔍 可搜索、筛选、排序、分页、点开详情 | ① `pnpm verify:visual:web` 全绿（smoke 内含 `message search`、`capability-gated entries`，以及本计划新增的 `screenshot overlay` 与两张 computed-style 锁定用例）② 具名用例：截图/预览/搜索的迁移后用例数 ≥ 迁移前，且**回退本次改动后必须变红** ③ 编号操作步骤 4–8（见端到端脚本）④ 三个元素的 `display / width / height / padding / color / background-color / border-radius / font-size / grid-template-columns / position / max-height` 与迁移前快照逐字段相同：`[data-testid="open-files"]`、`[data-testid="files-screen"]`、`[data-testid="chat-search-dialog"]`（快照存 `docs/visual-baseline/smoke/web-computed-styles.json`）⑤ 真实页面按热键后 `[data-testid="screenshot-overlay"]` 可见（托管在宿主挂载的 `<ExtensionOutlet />` 里） | 靠 Phase 3 六个任务的「复制→改导入→迁移测试→删除原件」；风险：VS Code webview 静态 import workspace 扩展包是否会打偏（假设 A2） |
| **G2** | 在设置页「扩展」面板关闭某个内置扩展，或把 `extensions/<id>` 整个目录移走 | 该功能的**所有痕迹**同时消失：前端入口按钮 / 弹窗 / 页面挂载，后端对应路由返回 404；重新开启后恢复且状态跨重启保持 | ① 编号操作步骤 10–17 ② 后端：`curl -o /dev/null -w '%{http_code}' 'localhost:9001/api/files/preview?path=/tmp/a.txt'` → 停用后 `404`、启用后 `200` ③ 具名用例 `state.test.ts::sync_from_backend_deactivates_disabled_extension`（后端 `enabled:false` → 前端贡献被撤销）与 `::backend_unreachable_keeps_local_disabled_state`（后端不可达时按本地已关状态渲染，不得把用户关掉的入口又亮起来） | 靠 Task 3.5/3.6（宿主拆除 + 残留门禁）+ Phase 4（后端路由迁移）+ Task 5.2（开关面板）；风险：`screens/routes.ts` 的 `/files` 映射**刻意留在 features**（避免 `routes.test.ts` 回归），因此「路由消失」的口径是「挂载点渲染占位页 + 📂 入口消失」，验收必须按此口径判定。**注意**：`grep 无输出` 是「实现只在 extensions/」的**一次性前置条件**（由 `no-feature-residue.test.mjs` 固化），它在停用前后都成立，**不能**当作「停用生效」的证据 |
| **G3** | 把一个**未参与宿主构建**的第三方扩展产物目录放进 `public/extensions/<id>/` 并把目录名加进 `index.json`，刷新页面 | 不重编任何宿主代码，页面上出现该扩展贡献的 UI，点击后按其逻辑 toast；把它从 `index.json` 移除后 UI 消失且无 console 错误；版本不匹配 / `activate` 抛错 / 脚本 404 时只该扩展 `failed`，宿主与其余扩展不受影响 | ① 具名 Playwright 用例 `broca-web/frontend/e2e/extensions/external.spec.ts`（4 个场景：成功激活 / 移除后消失 / `apiVersion` 不匹配 / `activate` 抛错隔离）② 可复制命令 `node scripts/frontend/build-web-extensions.mjs --plugin=hello-external --skip-build` 生成 `public/extensions/{index.json,hello-external/…}` | 靠 Task 5.1（loader）+ Task 5.3（fixture + 脚手架）；风险：`ctx.vue === window.__brocaExtensionGlobals.vue` 双实例校验、`@broca/features` 也需要经同一对象暴露（假设 A1） |
| **G4** | 任一扩展声明 `backend.entry` 并导出 `router: APIRouter` | 后端启动后该扩展的路由可访问；在设置页停用（或从 `extensions.json` 移除）并重启后端后该路由 404，其他扩展与核心路由不受影响 | ① 具名用例 `broca-web/backend/tests/test_extension_host.py::test_router_registered_and_absent_when_disabled` 与 `extensions/file-preview/backend/tests/test_files_preview.py::test_route_absent_when_extension_disabled` ② 可复制命令：`curl -X PUT localhost:9001/api/extensions/file-preview -H 'content-type: application/json' -d '{"enabled":false}'` → 重启 → `curl -o /dev/null -w '%{http_code}' 'localhost:9001/api/files/preview?path=/tmp/a.txt'` → `404` ③ 编号操作步骤 21–23（生产布局下后端扩展真的被发现） | 靠 Phase 2（host + 启停）+ Phase 4（真实迁移两个扩展的后端路由）；风险：FastAPI 路由顺序与 `/session/{id}/...` 前缀冲突、`/files/preview` 被 `Chat.vue::onPreviewFile` 复用时停用需静默降级（该处代码已有 `catch` 空实现） |

**端到端验收脚本**（Task 6.1 照此逐条执行；编号步骤即上文「判定方式」引用的 1–23）：

1. 干净构建：`pnpm install` → `pnpm build:extensions` → `pnpm verify:static` → `pnpm verify:test` → `cd broca-web/backend && poetry run pytest -q`（**不带路径参数**，避免新用例被静默漏收集）。全部 exit 0。
2. `pnpm build:all` 成功；`ls broca-web/frontend/public/extensions` 存在 `index.json`。
3. 起后端 + Web（`broca service start` 或 `broca web`），登录进 `/chat`。
4. 按 `Ctrl/Cmd+Shift+X` → 屏幕冻结 → 框选 → 确认 → 剪贴板有 PNG、出现 success toast、输入框**没有**被插入图片（与改造前一致）。
5. 顶栏 📂 → 落到 `/files`，列表显示后端 cwd；点一个 `.md` → 弹窗显示文本；改一行点保存 → 列表 SIZE/MODIFIED 刷新；点一个 `.png` → 显示图片。**再直接在新标签页打开 `/files?path=<同一个 .md 的绝对路径>`** → 列表落在该文件所在目录且预览弹窗自动打开（深链不依赖先点 📂）。
6. 顶栏 🔍 → 搜索弹窗打开；输入关键词 → 300ms 后出结果；切换排序/翻页/点一条看详情 → 与改造前一致；`Esc`/关闭。
7. 浏览器宽 375/768/1440 各走一遍第 4–6 步，无横向滚动、无 error toast、`console.error` 为空。
8. VS Code：打开 Broca Chat 面板，重复第 4、6 步；第 5 步的 📂 入口**不应出现**（改造前也没有）。
9. 设置页 → 「扩展」tab：三个内置扩展列出且为启用态，各显示名称/版本/说明/来源（内置）。
10. 关闭「消息搜索」→ 返回聊天页：🔍 按钮消失，弹窗不再出现；刷新页面仍为关闭。
11. 关闭「文件预览」→ 返回聊天页：📂 消失；地址栏直接进 `/files` → 显示「该页面由扩展提供，当前未启用」占位并给出返回聊天按钮（不是空白页、不是崩溃）。
12. 关闭「网页截图」→ `Ctrl/Cmd+Shift+X` 无任何反应、无 toast、无 overlay。
13. `curl -s localhost:9001/api/extensions | jq '.data.extensions[] | {id,enabled}'` → 被关掉的那几个为 `enabled:false`。
14. 重启后端 + 刷新页面 → 第 10–12 步的效果保持（状态持久化）。
15. `curl -o /dev/null -w '%{http_code}' 'localhost:9001/api/files/preview?path=/tmp/a.txt'` → `404`；`curl 'localhost:9001/api/session/x/messages/search?keyword=a'` → `404`。
16. 重新开启三个扩展 → 前端立即恢复（🔍/📂 回归、截图可用）；重启后端后两条 `curl` → `200`（用真实存在的 path / session）。
17. 「移走扩展目录」演练（对 `extensions/screenshot` 做临时备份再恢复）：`pnpm --filter frontend build` 与 `pnpm --filter broca-chat build` 失败并明确指出缺失的包（证明功能确实只存在于扩展，宿主不再自带）。**演练后必须 `git checkout` 恢复**。
18. 把 `broca-web/frontend/e2e/extensions/fixtures/hello-external/` 拷到 `public/extensions/hello-external/` 并在 `index.json` 里加目录名 → 刷新页面 → 出现「Hello」按钮，点击 toast「hello from extension」。
19. 从 `index.json` 移除该目录名 → 刷新 → 按钮消失，console 无 error。
20. 把该 fixture 的 `extension.json` 的 `apiVersion` 改成 `999` → 刷新 → 面板中该扩展显示 `failed: host api mismatch`，宿主仍渲染聊天页且 `[data-testid="open-search"]` / `[data-testid="open-files"]` 仍在。
21. **生产布局沙箱演练**（不触碰真实 `~/.broca`，见风险表「回滚演练」）：`HOME=/tmp/broca-install-sandbox sh scripts/install.sh --skip-frontend` → `ls /tmp/broca-install-sandbox/.broca/web/extensions` 含三个内置扩展的 `extension.json`，且各扩展目录下**没有** `src/`、`node_modules/`、`dist/`。
22. `grep BROCA_EXTENSIONS_DIR /tmp/broca-install-sandbox/.broca/web/backend/.env` → 指向 `/tmp/broca-install-sandbox/.broca/web/extensions`；再 `cd /tmp/broca-install-sandbox/.broca/web/backend && python -c "from app.core.config import settings; print(settings.extensions_root)"` → **同一路径**（证明后端真的读得到，而不是只有变量被写进文件）。
23. 用该沙箱布局起后端 → `curl -s localhost:9001/api/extensions | jq '.data.extensions | length'` → `3`；`curl -o /dev/null -w '%{http_code}' 'localhost:9001/api/files/preview?path=/etc/hostname'` → `200`（生产布局下后端扩展真的被发现，不是只在 dev 仓库里能跑）。

## 目标覆盖矩阵

| G# | 守护它的 AC（任务#） | 反演：若这条 G 坏了，哪条 AC 会变红 |
|:-:|---|---|
| G1 | 1.2-AC4/AC5、1.3-AC1/AC4、3.1-AC5/AC6/AC8、3.2-AC2、3.3-AC2、3.4-AC2/AC4、3.5-AC3/AC4、3.6-AC1/AC2/AC3/AC4、6.1-AC1 | `extensions/screenshot/src/frontend/useScreenshot.test.ts`、`extensions/message-search/src/frontend/chatSearchResults.test.ts`、`extensions/file-preview/src/frontend/FilePreviewDialog.test.ts`、`pnpm verify:visual:web` 的 `smoke: message search` / `smoke: capability-gated entries` / `smoke: screenshot overlay` / `smoke: files & search dialog computed styles` |
| G2 | 1.2-AC2、2.3-AC3、3.5-AC1/AC2、3.6-AC5/AC6、4.1-AC2、4.2-AC2、5.1-AC4/AC5、5.2-AC1/AC2/AC3、5.4-AC4/AC5、6.1-AC2 | `scripts/frontend/__tests__/no-feature-residue.test.mjs`、`extensions/file-preview/backend/tests/test_files_preview.py::test_route_absent_when_extension_disabled`、`packages/features/src/components/settings/extensionToggle.test.ts`、`broca-web/frontend/src/extensions/__tests__/state.test.ts` |
| G3 | 1.1-AC2/AC3、1.2-AC3/AC6、1.3-AC2/AC3、2.3-AC4、3.1-AC2、5.1-AC1/AC2/AC3、5.3-AC1/AC2/AC3/AC4/AC5、6.1-AC3 | `broca-web/frontend/e2e/extensions/external.spec.ts` 的 4 个用例、`broca-web/frontend/src/extensions/__tests__/loader.test.ts::host_api_mismatch_skips_injection` / `::activate_throw_is_isolated` |
| G4 | 2.1-AC1/AC2/AC3/AC4/AC6、2.2-AC1/AC2、2.3-AC1/AC2/AC5、4.1-AC1/AC5、4.2-AC1、6.1-AC4 | `broca-web/backend/tests/test_extension_host.py::test_router_registered_and_absent_when_disabled`、`extensions/message-search/backend/tests/test_search.py::test_search_route_lives_in_extension` |

**未被覆盖的 G**：无。

## 相关材料

| 材料 | 路径 / 锚点 |
|---|---|
| 前端扩展指南（四条不变量、op/channel/token 新增流程） | `docs/frontend-extension-development.md` §0–§8 |
| 前端迁移对照表 / 客户端文档 | `docs/frontend-migration-map.md`、`docs/clients.md`（含「对话页截图（快捷键）」一节，需改写） |
| 现有编译期插件契约（**要扩展，不要重造**） | `packages/features/src/plugin.ts`（`createBrocaPlugin` / `CreateBrocaPluginOptions` / `BrocaPlugin`）、`plugin.test.ts`、`plugin.example.ts` |
| UI 扩展面（可撤销化对象） | `packages/ui/src/registry/tokens.ts`（`COMPONENT_TOKENS` 6 / `SLOT_NAMES` 8 / `CAPABILITIES` 5）、`registry/registry.ts`（`register/unregister/resolve/has`，**无 `get`**）、`registry/plugin.ts`（内部 `new ComponentRegistry()`，**不可注入**）、`tokens/theme.ts`（模块级 `registry` Map，**无 `unregisterTheme`**）、`registry/keys.ts`、`registry/SlotHost.ts` |
| 宿主 slot 接点（要插 `<ExtensionSlot>` 的位置，**用代码锚点不要用行号**） | `packages/features/src/screens/ChatWorkspace.vue`：`<div class="broca-chat-workspace__actions">` 末尾（现为 📂 `data-testid="open-files"`）、`<slot name="dialogs" />` 之后；`packages/features/src/components/settings/SettingsPanels.vue` 的 `<UiTabs>` 内 |
| 宿主 **root 挂载点**（`<ExtensionOutlet />`，截图 overlay 唯一的渲染入口；漏了它 root 贡献永不出现） | `broca-web/frontend/src/App.vue`：`<router-view />` 之后、`<UiToastHost />` 之前（当前该文件只有 `<router-view/> + <UiToastHost/> + <UiConfirmHost/>`）；`broca-vscode/src/webview/src/App.vue`：根容器 `.broca-vscode-chat` 模板末尾、`<UiToastHost />` 之前 |
| 截图迁移源 | `packages/features/src/components/screenshot/{capture,geometry,useScreenshot,canvasStubs}.ts`、`ScreenshotOverlay.vue` + `{capture,geometry,useScreenshot,ScreenshotOverlay}.test.ts`；接线锚点：`ChatWorkspace.vue` 顶部 `import ScreenshotOverlay/useScreenshot`、`const { frame: screenshotFrame, … } = useScreenshot()`、模板 `<ScreenshotOverlay v-if="screenshotFrame" …>` |
| 文件页迁移源 | `packages/features/src/screens/FilesScreen.vue`、`components/file/{FilePreviewDialog.vue,filePreview.ts,FilePreviewDialog.test.ts,filePreview.test.ts}`、`broca-web/frontend/src/views/Files.vue`、`broca-web/frontend/src/views/__tests__/files.view.test.ts`；接线锚点：`ChatWorkspace.vue` 的 `showFilesEntry` prop + 📂 按钮、`useChatShell.ts` 的 `showFilesEntry`、`broca-web/frontend/src/views/Chat.vue` 的 `showFilesEntry: true`、`broca-web/frontend/src/router/index.ts` 的 `/files` 路由；`DiffDialog.vue` 对 `../file/filePreview.ts` 的 `fileBaseName` 依赖（拆除时需内联） |
| 搜索弹窗迁移源 | `packages/features/src/components/dialog/{ChatSearchDialog.vue,chatSearchResults.test.ts,dialog.test.ts}`；接线锚点：`ChatWorkspace.vue` 头部 🔍 `data-testid="open-search"` → `emit('action', {}, 'search')`；`useChatShell.ts` 的 `searchVisible`/`openSearch`/`action`；`broca-web/frontend/src/views/Chat.vue` 与 `broca-vscode/src/webview/src/App.vue` 的 `#dialogs` |
| 后端装配点 | `broca-web/backend/app/main.py`（`app = FastAPI()`、`@app.on_event("startup")`）、`app/api/__init__.py`（12 个 `include_router`）、`app/core/config.py`（`class Settings`、`BACKEND_DIR = Path(__file__).resolve().parents[2]`、**`settings_customise_sources` 移除了 env source → 只读 `.env` 文件，不读 `os.environ`**）、`app/core/exception_handlers.py`（`ApiResponse` 统一格式）、`broca/configs.py::resolve_configs_path()`（configs 目录语义） |
| 后端迁移源 | `app/api/files.py`（`preview_file` / `get_file_info` / `edit_file` / `_PREVIEW_MAX_SIZE` / `FileEditRequest`）、`app/api/session.py`（`search_session_messages` / `get_search_filters`）、`broca-web/backend/tests/test_files_preview.py`、`broca-web/backend/tests/conftest.py`（`sys.path` 前置技巧，`app/tests/` 目前只有一个空 `__init__.py`） |
| 启停协议接入点 | `packages/protocol/src/operations/rest.ts`（`restOperations`、`RestParamsMap`(475)、`RestResponseMap`(673)、`AllOpsMapped`/`NoExtraOps`(758)）、`packages/protocol/src/types/`、`broca-vscode/src/extension/bridge.ts`（`buildRestRequest` 由协议表生成，`passthrough` op **无需**宿主代码） |
| 门禁与工具链 | 根 `package.json`（`verify:static` / `verify:test` / `verify:build` / `verify:visual:web` / `lint:all` / `dev:web` / `build:web`）、`pnpm-workspace.yaml`、`vitest.config.ts`（6 个手写 project + coverage thresholds）、`eslint.config.mjs`（`files: ['packages/**/*.ts']`）、`scripts/frontend/verify-arch.mjs`（`PACKAGES`/`APPS`/`TEST_ROOTS`/`anyType`）、`scripts/frontend/verify-ui-tokens.mjs`（`scanRoots`）、`scripts/frontend/gen-protocol-inventory.mjs`、`scripts/frontend/gen-settings-field-map.mjs`（`PANEL_ORDER` 5 项，新面板 0 字段 → 无需改） |
| 构建 / 部署 | `broca-web/frontend/vite.config.ts`（`publicDir` 默认 `public`）、`broca-vscode/vite.config.ts`（webview 多入口）、`scripts/install.sh`（后端 rsync @633、`WEB_DIST_DIR` @267/713、`NGINX_DIST_DIR` @786）、`.gitignore`（`public` / `dist` 已被忽略） |
| 真实页面门禁 | `broca-web/frontend/e2e/visual/smoke.spec.ts`（已有 `smoke: message search` @304、`smoke: capability-gated entries` @356、`smoke: real elements consume the theme tokens` @717 的 `getComputedStyle` 手法可复用）、`smoke.fixtures.ts`（`installSmokeRoutes` 227 行拦截 `**/api/**`，`apiPayload` 需补 `/api/extensions`）、`scripts/frontend/verify-visual-web.mjs`、**计算样式基线落点 `docs/visual-baseline/smoke/web-computed-styles.json`**（与既有 `web-pages.json` / `web-interactions.json` 同目录） |
| 部署与 env 生成 | `scripts/install.sh`（`BROCA_HOME="${HOME}/.broca"` → 沙箱演练只需改 `HOME`；后端 rsync 在 633–643；`BACKEND_ENV_FILE` @657）、`scripts/gen_backend_env.py`（真正写 `.env` 的地方，`BROCA_CONFIG=` 那一行旁边加 `BROCA_EXTENSIONS_DIR=`）、`scripts/install.sh` 的参数只有 `--https/--no-https/--skip-frontend` |
| 参考模式（后端插件） | `examples/plugins/sandbox_tool_executor/`、`docs/plugin-development-guide.md`（目录与文档风格可参考，机制不共用） |

## 总体方案

### 1. 分层与职责

```
extensions/<id>/                        ← 内置扩展（独立 workspace 包 @broca/ext-<id>）
├── extension.json                      ← 唯一 manifest（前后端共用）
├── package.json / tsconfig / vite.config.ts / README.md
├── src/frontend/                       ← 前端扩展：index.ts 导出 ExtensionModule + 组件 + 测试
└── backend/                            ← 后端扩展：extension.py 导出 router/startup/shutdown + tests/
                                          ⚠ 后端代码**不进 src/**：install.sh 的扩展 rsync 带 `--exclude 'src'`
                                          （src 是前端源码，产物在 dist），若放 src/backend 会被同步成空目录。
                                          与 extension.json 的 `backend.entry: "backend/extension.py"` 自洽。
        │
        ├── 编译期：Web main.ts 与 VS Code webview main.ts 静态 import @broca/ext-* 并注册（内置，默认开启）
        └── 运行期：Web loader 从 public/extensions/index.json 注入第三方 IIFE，
                    共享 window.__brocaExtensionGlobals = { vue, ui, features, protocol }
                │
packages/features/src/extensions/        ← 平台内核：契约 + manifest 校验 + 注册表 + 挂载组件 + 扩展宿主
packages/ui/src/registry/                ← 既有扩展面（本次最小可撤销化：get / registry 注入 / unregisterTheme）
broca-web/backend/app/extensions/        ← 后端扩展宿主：发现 / 校验 / 装配 / 启停 / 状态持久化 / 路径解析
broca-web/frontend/src/extensions/       ← Web 运行期加载器（发现 / 版本协商 / 注入 / 启停 / 状态）
```

> **唯一共享运行时符号**（本计划只用这一个名字，不再出现 `window.Vue` / `globalThis.__brocaExtensionGlobals?.vue` 等变体）：由 `bindSharedGlobals()` 写入
> `window.__brocaExtensionGlobals: { vue, ui, features, protocol }`，在 `globals.d.ts` 里声明；
> **Web `main.ts` 与 VS Code `webview/src/main.ts` 都必须调用它**（否则 VS Code 侧 `ctx.vue === undefined` 的双实例校验会恒真而失效）；
> `createExtensionHost().activate()` 首行用 `ctx.vue === window.__brocaExtensionGlobals.vue` 校验，未绑定时抛 `host runtime globals missing`。

### 2. 扩展契约 v1（`packages/features/src/extensions/contract.ts`）

```ts
export const EXTENSION_API_VERSION = 1

export type ExtensionNotify = (type: 'info' | 'warn' | 'error' | 'success', message: string) => void
export type ExtensionHostKind = 'web' | 'vscode'

export interface ExtensionManifest {
  readonly id: string                 // ^[a-z][a-z0-9-]{1,31}$，必须等于所在目录名
  readonly name: string               // 展示名（中文）
  readonly version: string            // ^\d+\.\d+\.\d+
  readonly apiVersion: number         // 必须 === EXTENSION_API_VERSION
  readonly loading: 'builtin' | 'external'   // builtin=编译期装配；external=Web 运行期注入
  readonly entry?: string             // external 必填：'./index.js'（相对、禁 '..'、禁协议头、禁前导 '/'）
  readonly style?: string             // 可选 './index.css'，loader 注入 <link>
  readonly requires?: readonly CapabilityName[]   // 取值必须来自 @broca/ui 的 CAPABILITIES
  readonly hosts?: readonly ExtensionHostKind[]   // 缺省 ['web','vscode']
  readonly description?: string
  readonly author?: string
  readonly backend?: {                // 缺省=无后端；有则该扩展可贡献 API
    readonly entry: string            // 'backend/extension.py'（相对扩展目录）
    readonly prefix?: string          // 可选挂载前缀，如 '/session'；缺省 ''。必须 '/' 开头且不含 '..'
  }
}

export interface ExtensionDisposable { dispose(): void }

/** 前端贡献点：全部可撤销，停用即完全消失。 */
export interface ExtensionContributions {
  /** 全局挂载（overlay/toast 类，无布局位置）：截图 overlay 用它。 */
  root(component: Component, options?: { id?: string; order?: number }): ExtensionDisposable
  /** 命名 slot：'header-actions' | 'dialogs' | 'right' | … | `tool-${string}`。 */
  slot(name: SlotName, component: Component, options?: { id?: string; order?: number }): ExtensionDisposable
  /** 整屏页面（Web）；宿主无 screen 能力时是 no-op 并返回空 disposable。
   *  **入参通道**：宿主把 `<ExtensionScreen name="files" :scope="{ path }" />` 的 `scope` 用 `v-bind` 透传给贡献组件，
   *  扩展侧把它声明成自己的 props（如 `FilesPage` 的 `path`）。契约**不**给 `screen()` 加 props 回调——
   *  只保留这一条传参路径，避免出现「宿主 bind 一份、contract 又给一份」的双通道。 */
  screen(name: string, component: Component, options?: { id?: string }): ExtensionDisposable
  /** 接管聊天「动作」（如 'search'）：ChatWorkspace 头部 🔍 派发到它。 */
  chatAction(name: string, handler: (message: Message) => void): ExtensionDisposable
  /** 覆盖 @broca/ui 的 component token，停用恢复原实现。 */
  component(token: ComponentToken, implementation: Component): ExtensionDisposable
  /** 注册主题，停用注销（若正被使用先回退 light）。 */
  theme(definition: ThemeDefinition): ExtensionDisposable
}

export interface ExtensionContext {
  readonly manifest: ExtensionManifest
  readonly extensionId: string
  readonly host: ExtensionHostKind
  readonly vue: typeof import('vue')
  readonly ui: typeof import('@broca/ui')
  readonly features: typeof import('@broca/features')  // 宿主唯一 features 实例
  readonly platform: PlatformContext
  readonly navigation: NavigationPort
  readonly contributions: ExtensionContributions
  readonly notify: ExtensionNotify
  onDispose(fn: () => void): void
}

export interface ExtensionModule {
  activate(context: ExtensionContext): void | Promise<void>
  deactivate?(): void | Promise<void>
}
```

- `parseExtensionManifest(value: unknown): ExtensionManifest` 是**纯函数**，非法时抛带字段名的 `Error`；校验项：id / version / apiVersion / loading / entry / style / `requires` ∈ `CAPABILITIES` / `hosts` ⊆ `['web','vscode']` / `loading==='external'` 时 `entry` 必填 / `backend.entry` 相对且不含 `..` / `backend.prefix` 以 `/` 开头且不含 `..`（缺省 `''`）。**TS 与 Python 两侧都校验 `backend.prefix`**，否则 `extension.json` 里多一个键会让 `src/frontend/index.ts` 里带类型标注的 `manifest` 触发 excess property 报错。
- **释放语义**：`removeExtension(id)` 顺序固定 —— ① 倒序执行该扩展登记的 disposer（token 恢复 / 主题注销 / `onDispose` 回调）② 删除其所有 slot 贡献 ③ 删除其所有 root 贡献 ④ 删除其 `chatAction` ⑤ 删除其 `screen`。单个 disposer 抛错被 `try/catch` 隔离，不阻断其余释放。
- `screens/routes.ts` 与 `ScreenName` **不改**：`screen-${name}` 沿用既有 `files` 屏名，`/files` 路由仍然存在，但挂载的是 `ExtensionScreen`（无贡献时渲染占位面板而不是空白页）。

### 3. 为什么这个方案能让 G1–G4 成立

- **G1（零回退）**：迁移采用「先复制 → 改 import → 迁测试 → 最后删除原件」（禁止 `git mv`，保证中间态可编译）；行为不变由**原用例原样迁过去**保证（同一批 `it` 名称与断言），**样式不变由三层守卫保证**：① 两端根组件都挂 `<ExtensionOutlet />`（否则 root 贡献永不渲染，见 Task 1.3）② `smoke: screenshot overlay` 在真实页面按热键后断言 overlay 可见 ③ `open-files` / `files-screen` / `chat-search-dialog` 三个元素的 computed style 逐字段写进 `docs/visual-baseline/smoke/web-computed-styles.json` 并在 smoke 里比对。VS Code 侧因为内置扩展走**静态装配**，`App.vue` 只差「`<ChatSearchDialog>` 换成扩展贡献」，渲染树等价。
- **G2（归属与装卸）**：三处宿主接线在 Task 3.5 一次性拆除，并用新增守卫 `scripts/frontend/__tests__/no-feature-residue.test.mjs` 把「宿主不得再出现功能符号」变成门禁 —— 「实现只在 `extensions/`」不再靠人工 review。后端路由迁进扩展 + `load()` 不装配停用扩展的 router，使「停用 = 404」可被 `curl` 与 pytest 直接观测。
- **G3（第三方接入）**：loader 只依赖 `window.__brocaExtensionGlobals`（`{ vue, ui, features, protocol }`，两端宿主都绑）与 `public/extensions/index.json`；IIFE 产物断言（无 Vue 运行时符号、无 `import` 语句、体积上限）+ 运行期 `ctx.vue === window.__brocaExtensionGlobals.vue` 硬校验，把「双实例静默失效」变成可见失败；失败一律降级为 `failed` 状态，不抛出到宿主。
- **G4（后端扩展）**：`importlib.util.spec_from_file_location` 按路径加载，避免连字符目录名的包名限制；`ExtensionHost.load()` 在 `api_router` 装配时运行，`api_router.include_router(ext.router)` 复用既有 `ApiResponse` 与异常处理器，因此错误响应格式与核心路由完全一致。停用只需不装配 + 重启。

### 4. 关键设计选择与理由

| 选择 | 理由 |
|---|---|
| 内置扩展**静态装配**，另有 Web 运行期 loader | VS Code webview 没有 HTTP 源，无法运行期拉取目录清单；静态装配是两端零回退的唯一稳妥路径（用户决策 D1） |
| 目录名为 `extensions/` 而非 `plugins/` | 用户明确指定；同时与 `examples/plugins/`（Broca 核心组件插件）区分，文档写一句说明 |
| 后端扩展代码固定 `extensions/<id>/backend/`，**不进 `src/`** | install.sh 的扩展 rsync 必须 `--exclude 'src'`（src 是前端源码，产物在 dist）；若后端代码落在 `src/backend/` 会被同步成空目录，生产环境三个功能的后端路由全 404，而 dev/pytest 全绿——这是最隐蔽的失效点，布局必须唯一 |
| 扩展根目录用**确定性函数**解析，不靠 `parents[N]` 猜 | `BACKEND_DIR.parents[1]` 在 dev 下是 `<repo>`（正确）但在生产下是 `~/.broca`（错误）；`parents[0]` 反之。改为 `app/extensions/paths.py::resolve_extensions_root(backend_dir, explicit)`：显式 env 优先 → 以 `pnpm-workspace.yaml` 为 repo 标记判定 dev（`parents[1]/extensions`）→ 否则生产（`parents[0]/extensions`），并在启动日志打印实际解析结果 |
| 唯一共享运行时符号 `window.__brocaExtensionGlobals` | 只保留一个名字（`{vue,ui,features,protocol}`），两端宿主都 `bindSharedGlobals()`；避免出现「断言读 A、写入写 B」导致双实例校验恒真而失效 |
| `screen-${name}` 复用既有屏幕名，不改 `routes.ts` | `screens/routes.test.ts` 有一批针对 `files`/`filePreview` 的断言；改映射会引入与「抽功能」无关的回归面 |
| 位置差异用 **slot**（新增 1 个 `header-actions`），不用 component token | token 是「平台原生替换」，slot 是「位置注入」，语义不同；且 token 白名单是硬约束 |
| 后端状态文件 `extensions.json` + REST 双入口 | 真源唯一（D4）；重启后可复现；`PUT` 只写状态不重装配，响应体带 `restartRequired: true` |
| 覆盖率给 `extensions/*/src/**` 单独阈值 60% | 代码搬迁会同时改变 features 分子分母（迁走约 2900 行源 + 1400 行测试），沿用 features 的 70% 会误红 |
| 不引入 Element Plus / 新 token / 新 capability | 硬约束 |

## 执行计划

> 规模说明（为什么 6 个 Phase / 19 个 Task = 18 个实现任务 + 1 个端到端验收任务）：本计划横跨**两个前端宿主 + 一个后端 + 一个共享包族 + 三个真实功能迁移**，每层都有独立契约与门禁，压成 3 个 Phase 会造出巨型任务。已做的合并与拆分：
> - 后端「部署接线」独立成 2.3（触碰 `install.sh`/`gen_backend_env.py`，与 host 内核无耦合）；
> - **3.5 与 3.6 拆开**：3.5 只做「删除 + 宿主接线拆除」，完成判据是「`grep` 无残留」；3.6 只做「跑全量门禁 + 修迁移溢出 + 样式锁定」。混在一个任务里时，卡住就无法判断「是迁移错了还是门禁没跟上」。
> - **5.3 与 5.4 拆开**：5.3 = 脚手架 + 外部扩展 fixture/e2e；5.4 = 开发文档 + 既有文档同步 + CI 分档。文档不影响任何 AC 通过，容易被牺牲，必须独立成任务。
> - Phase 6 只留 1 个端到端验收任务。

### Phase 1: 扩展平台内核（`@broca/ui` + `@broca/features`）

**目标**：把「扩展面可撤销化 + 扩展契约 + 贡献点注册表 + 挂载组件 + 扩展宿主装配 + 共享屏幕接点」落地。本阶段**不迁出任何真实功能**，宿主行为必须零变化。

**阶段验收标准**（独立于任务 AC 的并集：描述本阶段结束时系统的**可演示状态**）：
- [ ] 在 `packages/features` 的测试里 `createExtensionHost(...)` + 一个内联假扩展 `activate()` 之后：`ChatWorkspace` 头部多出一个按钮、点头部 🔍 被该扩展的 `chatAction('search')` 捕获（`vi.fn()` 调用 1 次）；而**没有扩展时** `data-testid` 计数与规范化后的元素树（剥离注释节点，因为 `<ExtensionSlot>` 空贡献会留一个 `<!---->` 占位）与插桩前基线相同 — 验证: `pnpm --filter @broca/features exec vitest run --config vitest.config.ts src/extensions src/screens` — → G3
- [ ] 两端根组件都挂载了 `<ExtensionOutlet />`：注册一个 `root` 贡献后，Web `App.vue` 与 VS Code webview `App.vue` 的挂载树里都能找到该贡献渲染出的节点；不注册时 `[data-testid="extension-outlet"]` 不产生任何可见节点 — 验证: `pnpm --filter frontend test`（`app.wiring.test.ts`）+ `pnpm --filter broca-chat test`（`app.wiring.test.ts`）各自新增的 `root_contribution_renders_through_host_outlet` 用例 — → G1
- [ ] `pnpm test:packages` 与 `pnpm verify:static` 全绿；`pnpm verify:visual:web` 全绿（证明共享屏幕插桩没有改动任何像素/DOM 结构） — 验证: 三条命令 exit 0 — → G1
- [ ] `grep -R "document\.\|window\.\|fetch(" packages/features/src/extensions` 无匹配（共享层不感知 DOM/网络） — 验证: 该 grep 无输出 — → G3

**并行执行图**：

```
Task 1.1 ──┐
           ├──→ Task 1.3
Task 1.2 ──┘
```

> Task 1.1（`@broca/ui`）与 Task 1.2（契约 + 注册表）文件集不重叠、无互相依赖，可并行。Task 1.3 同时消费二者产出。

#### Task 1.1: `@broca/ui` 扩展面可撤销化 + `header-actions` slot

- **目标**：让宿主能（a）拿到自己的 `ComponentRegistry` 实例，（b）快照并恢复 token 覆盖，（c）注销主题，（d）把 `header-actions` 纳入 slot 协议 —— 这三件事是「扩展停用后不留残余」的前提。
- **依赖**：无
- **步骤**：
  1. `packages/ui/src/registry/registry.ts`：`ComponentRegistry` 增加 `get(token: ComponentToken): Component | undefined`，**只返回 override**，不回落 `DEFAULT_COMPONENTS`（否则无法区分「本来就没覆盖」）。`resolve`/`has`/`register`/`unregister` 语义不变。
  2. `packages/ui/src/registry/plugin.ts`：`CreateUIPluginOptions` 增加 `registry?: ComponentRegistry`；install 内 `const registry = options.registry ?? new ComponentRegistry()`。同步更新该文件 docblock（说明注入点存在是为了让 `createBrocaPlugin` 与扩展运行时共享同一实例）。
  3. `packages/ui/src/tokens/theme.ts`：新增 `unregisterTheme(id: string): void` —— 若 `currentTheme()` 等于 `id` 先 `applyTheme('light')` 再删除；id 不存在时静默返回（幂等）。
  4. `packages/ui/src/registry/tokens.ts`：`SLOT_NAMES` **末尾**追加 `'header-actions'`（保持既有顺序稳定）。
  5. 测试（扩展现有文件为主）：
     - `registry.test.ts`：`get()` 有/无覆盖两态、`unregister` 后 `get()` 为 `undefined`、`resolve` 在无覆盖时仍返回默认实现。
     - 新增 `registry/plugin.test.ts`（若不存在）：传入 `registry` 时 `app.runWithContext(() => inject(BrocaRegistryKey))` **引用相等**。
     - `theme.test.ts`：`unregisterTheme` 幂等；注销当前主题回退 `light`；注销后 `listThemes()` 不含该 id。
- **预期产出**：4 个源文件小改 + 3 个测试扩展（≥8 条新用例）。
- **验收标准**：
  - [ ] `pnpm --filter @broca/ui test` 与 `pnpm --filter @broca/ui typecheck` 全绿 — 验证: 两条命令 exit 0 — → G3
  - [ ] 有覆盖时 `get(token)` 返回覆盖、`unregister` 后返回 `undefined`，而 `resolve(token)` 前后都返回默认实现 — 验证: `packages/ui/src/registry/registry.test.ts::get_returns_override_only_then_undefined_after_unregister` — → G3
  - [ ] 注销「当前正在使用的主题」后 `currentTheme()` 变成 `'light'`，页面不残留指向已删除主题的 `data-broca-theme` — 验证: `packages/ui/src/tokens/theme.test.ts::unregister_theme_in_use_falls_back_to_light` — → G3
  - [ ] `COMPONENT_TOKENS` 与 `CAPABILITIES` 未变，`SLOT_NAMES` 只多 `header-actions` — 验证: `git diff packages/ui/src/registry/tokens.ts` 只显示该一行 — `[enabling]` — → G3

#### Task 1.2: 扩展契约 + manifest 校验 + 贡献点注册表 + 挂载组件

- **目标**：让「一个扩展能声明自己是谁、能做哪些贡献、被撤销时如何干净退出」成为可测试的类型与运行时。
- **依赖**：无（只依赖已导出的 `@broca/ui` 类型；不依赖 Task 1.1 的运行时改动）
- **步骤**：
  1. 新建 `packages/features/src/extensions/contract.ts`：按「总体方案 §2」定义 `EXTENSION_API_VERSION`、`ExtensionNotify`、`ExtensionHostKind`、`ExtensionManifest`、`ExtensionDisposable`、`ExtensionContributions`、`ExtensionContext`、`ExtensionModule`（全 `readonly`，禁止 `any`）。
  2. 新建 `packages/features/src/extensions/manifest.ts`：`parseExtensionManifest(value: unknown): ExtensionManifest` 与 `isExtensionManifest`。`requires` 白名单必须**从 `@broca/ui` 导入 `CAPABILITIES`**，不得在 features 内复制。
  3. 新建 `packages/features/src/extensions/registry.ts`：
     - `createExtensionRegistry()` 用 `shallowRef` 保存 `{ roots, slots: Map<SlotName, Entry[]>, screens: Map<string, Entry>, chatActions: Map<string, fn>, disposers: Map<extensionId, fn[]> }`；
     - `addRoot/addSlot/addScreen/addChatAction` 负责 id 缺省（= `extensionId`）、同扩展同 id **原地替换**、按 `order` 稳定排序；
     - `contributionsFor(slot)` 返回响应式只读数组；`screenFor(name)`；`chatActionFor(name)`；
     - `trackDisposer(extensionId, fn)` 追加；
     - `removeExtension(id)` 严格按「总体方案 §2」的 ①–⑤ 顺序，disposer 异常逐个 `try/catch` + `console.warn`；
     - `clear()` 幂等。
  4. 新建 `packages/features/src/extensions/keys.ts`：`BrocaExtensionsKey = Symbol.for('broca.extensions')`、`BrocaChatActionsKey = Symbol.for('broca.chatActions')`、`useExtensionRegistry()`（缺失抛明确错误）、`useExtensionRegistryOrNull()`。
  5. 新建 3 个挂载组件：
     - `ExtensionOutlet.vue`：`v-for roots`，`:key="entry.extensionId + ':' + entry.id"`；**无 root 贡献时渲染 `null`**（不产生 `<div class="broca-extension-outlet" data-testid="extension-outlet">` 包裹元素，保证不插桩就等于不存在；有贡献时才渲染该包裹元素）；
     - `ExtensionSlot.vue`：`props { name: SlotName; scope?: Record<string, unknown> }`，**空贡献渲染 `null`（不产生任何包裹元素）**，贡献组件用 `v-bind="scope"`；
     - `ExtensionScreen.vue`：`props { name: string; scope?: Record<string, unknown> }`，渲染 `screenFor(name)` 并用 **`v-bind="scope"` 把入参透传给贡献组件**（这是 `screen` 唯一的传参通道，`?path=` 深链靠它把 `path` 传给 `FilesPage`）；为空时渲染占位面板（`data-testid="extension-screen-missing"`，文案「该页面由扩展提供，当前未启用」+ 返回聊天按钮，走 `BrocaNavigationKey`）。
  6. `packages/features/src/index.ts` 增加 `export * from './extensions/contract'` / `manifest` / `registry` / `keys` 与 3 个 `.vue` 的导出。
  7. 测试：
     - `extensions/manifest.test.ts`：合法 manifest + ≥10 类非法（缺字段、id 大写、id 含下划线、id 与目录名不符、version 非法、apiVersion 非正整数、`loading:'external'` 缺 entry、entry 绝对路径、entry 含 `..`、entry 协议头、style 指向 `.js`、`requires` 含未知能力名、`hosts` 含未知宿主、`backend.entry` 绝对路径）。
     - `extensions/registry.test.ts`：顺序稳定、同扩展多贡献 id 唯一、原地替换不改 order 位置、`contributionsFor` 响应式、`removeExtension` 只清该扩展、**disposer LIFO 顺序为 `[c,b,a]`**、某 disposer 抛错后其余仍执行且 `roots/slots/screens/chatActions` 全清空、`clear` 幂等。
     - `extensions/components.test.ts`：`ExtensionOutlet` 无 root 贡献时**不渲染** `[data-testid="extension-outlet"]`（即不产生包裹元素）、有贡献时 `:key` 唯一、`removeExtension` 后 DOM 消失；`ExtensionSlot` 空贡献 `wrapper.html()` 为空、`v-bind="scope"` 透传；`ExtensionScreen` 无贡献时渲染占位且点「返回聊天」触发 navigation、**有贡献时 `scope` 的每个键都变成贡献组件的 props**（`scope_flows_into_screen_component_as_props`）。
- **预期产出**：5 个源文件 + 3 个 `.vue` + 3 个测试文件。
- **验收标准**：
  - [ ] `pnpm --filter @broca/features exec vitest run --config vitest.config.ts src/extensions` 全绿（≥30 条用例） — 验证: 该命令 exit 0 — → G3
  - [ ] 停用一个扩展后它的 root/slot/screen/chatAction 贡献**全部**从注册表消失，且某个 disposer 抛错不会阻断其余释放 — 验证: `src/extensions/registry.test.ts::remove_extension_releases_everything_even_if_a_disposer_throws` — → G2
  - [ ] 非法 manifest 一律被拒且错误信息含字段名；`requires` 里的能力名必须在 `CAPABILITIES` 内（将来新增能力位会让用例变红） — 验证: `src/extensions/manifest.test.ts` 全绿 — → G3
  - [ ] `ExtensionSlot` 空贡献时组件树不新增任何元素 — 验证: `src/extensions/components.test.ts::slot_renders_nothing_without_contributions` — → G1
  - [ ] `ExtensionScreen` 把 `scope` 的每个键透传成贡献组件的 props（`?path=` 深链唯一的传参通道） — 验证: `src/extensions/components.test.ts::scope_flows_into_screen_component_as_props` — → G1
  - [ ] `src/extensions/**` 内无 `document.` / `window.` / `fetch(` 引用 — 验证: `grep -R "document\.\|window\.\|fetch(" packages/features/src/extensions` 无输出 — `[enabling]` — → G3

#### Task 1.3: 扩展宿主装配 + 共享屏幕接点 + 聊天动作派发

- **目标**：让宿主（Web / VS Code）用三行代码创建扩展宿主、激活内置扩展，并让「头部按钮」「对话框」「整屏页面」三类贡献真正落到 DOM；同时不改变任何现有像素。
- **依赖**：Task 1.1, Task 1.2
- **步骤**：
  1. 新建 `packages/features/src/extensions/host.ts`：

     ```ts
     export interface CreateExtensionHostOptions {
       readonly platform: PlatformContext
       readonly navigation: NavigationPort
       readonly host: ExtensionHostKind
       readonly vue: typeof import('vue')
       readonly ui: typeof import('@broca/ui')
       readonly features: typeof import('@broca/features')
       readonly registry?: ExtensionRegistry
       readonly screenHost?: boolean                    // 只有 Web 传 true；false 时 contributions.screen() 为 no-op
       readonly enabled?: (m: ExtensionManifest) => boolean  // 缺省 true（内置默认开启）
     }
     export interface ExtensionHost {
       readonly registry: ExtensionRegistry
       activate(module: ExtensionModule, manifest: ExtensionManifest): Promise<boolean>
       deactivate(extensionId: string): Promise<void>
       setEnabled(extensionId: string, enabled: boolean): Promise<void>
       readonly states: Ref<readonly ExtensionStateEntry[]>
       disposeAll(): void
     }
     export function createExtensionHost(options: CreateExtensionHostOptions): ExtensionHost
     ```

     - `activate` 内首行断言 `ctx.vue === window.__brocaExtensionGlobals.vue`，不一致抛 `vue instance mismatch`；全局未绑定时抛 `host runtime globals missing`（不静默跳过——否则双实例校验形同不存在）；
     - `activate` 抛错 → 捕获、`registry.removeExtension(id)`、状态 `failed`、**不向调用方抛出**（返回 `false`）。
  2. `packages/features/src/plugin.ts`：`CreateBrocaPluginOptions` 增加 `extensions?: ExtensionHost`；install 内 `app.provide(BrocaExtensionsKey, options.extensions.registry)` 与 `app.provide(BrocaChatActionsKey, options.extensions.registry)`；`BrocaPlugin` 增加 `readonly extensions?: ExtensionHost`。保持 `createUIPlugin` 先 install 的既有顺序约定。
  3. `packages/features/src/screens/ChatWorkspace.vue`（用**代码锚点**，不要行号）：
     - 在 `<div class="broca-chat-workspace__actions">` **末尾**（现为 📂 按钮之后）插入 `<ExtensionSlot name="header-actions" />`；
     - 在 `<slot name="dialogs" />` 之后插入 `<ExtensionSlot name="dialogs" />`；
     - 新增 import。**本 Task 不删截图代码**（删除属 Task 3.5）。
  4. **两端根组件挂载 `<ExtensionOutlet />`**（`root` 贡献的唯一渲染入口；漏掉这步，截图 overlay 在真实页面永不出现，而 jsdom 单测照样全绿）：
     - `broca-web/frontend/src/App.vue`（现在只有 `<router-view/> + <UiToastHost/> + <UiConfirmHost/>`）：在 `<router-view />` 之后、`<UiToastHost />` 之前插入 `<ExtensionOutlet />`——overlay 要**盖住页面**但在 toast / confirm 之下；
     - `broca-vscode/src/webview/src/App.vue`：在根容器 `.broca-vscode-chat` 的模板末尾（`<UiToastHost />` / `<UiConfirmHost />` 之前）插入 `<ExtensionOutlet />`；
     - 两端 `main.ts` 都调用 `bindSharedGlobals({ vue, ui, features, protocol })`（写入 `window.__brocaExtensionGlobals`）。**VS Code 侧必须也绑**，否则 `activate` 的双实例校验在 VS Code 上恒真、形同失效。
  5. 新增 `broca-web/frontend/src/views/__tests__/app.wiring.test.ts`（Web 端目前没有 `App` 的测试），并**扩展现有** `broca-vscode/src/webview/src/app.wiring.test.ts`（该文件已存在，与其入口同目录），各 1 条用例：注册 `contributions.root(() => h('div', { 'data-testid': 'root-probe' }))` 的假扩展 → 宿主挂载树里出现 `root-probe`；`removeExtension` 后消失；不注册任何扩展时 `[data-testid="extension-outlet"]` 计数为 0。
  6. `packages/features/src/screens/useChatShell.ts`：`action` 处理器改为「先查扩展」——

     ```ts
     const chatActions = inject(BrocaChatActionsKey, null)
     action: (_message, name) => {
       const handler = chatActions?.chatActionFor(name)
       if (handler) { handler(_message); return }
       if (name === 'search') openSearch()      // 保留既有回退；Task 3.5 再删除
     }
     ```

  7. 测试：
     - `extensions/host.test.ts`：`activate` 成功后 `states` 为 `active`；`activate` 抛错 → `failed` + 注册表无残留 + 不抛出；`setEnabled(false)` → 贡献消失且 `deactivate?.()` 被调用；`screenHost:false` 时 `contributions.screen()` 不报错且返回空 disposable；`enabled` 返回 false 时 `activate` 直接跳过；`window.__brocaExtensionGlobals` 未绑定时 `activate` 抛 `host runtime globals missing`。
     - `plugin.test.ts` 扩展：传 `extensions` 时 `app.runWithContext(() => useExtensionRegistry())` **引用相等**；不传时 `useExtensionRegistryOrNull()` 为 `null`。
     - 新增 `extensions/wiring.test.ts`：`mount(ChatWorkspace)` 无扩展时对 `data-testid` 计数与**规范化元素树**（剥离注释节点）做基线比对（基线在插桩前生成并写进用例常量）；注册 `header-actions` 贡献后只多出该组件。
     - `screens/useChatShell.test.ts` 扩展：注册 `chatAction('search', spy)` 后 `handlers.action({}, 'search')` 调用 spy 且 `searchVisible` 保持 false；无注册时行为与现在一致（`searchVisible` 变 true）。
- **预期产出**：`extensions/host.ts` 新增 + `plugin.ts` / `ChatWorkspace.vue` / `useChatShell.ts` / Web `App.vue` / VS Code webview `App.vue` / 两端 `main.ts` 修改 + 6 个测试文件（新增 `wiring.test.ts`；Web 新增 `app.wiring.test.ts`；VS Code 扩展现有 `app.wiring.test.ts`；`plugin.test.ts` / `host.test.ts` / `useChatShell.test.ts` 各扩展）。
- **验收标准**：
  - [ ] 无任何扩展注册时聊天页 DOM 与改造前一致（`<ExtensionSlot>` 不产生包裹元素；比较方式为**规范化元素树 + `data-testid` 计数**，剥离注释节点——空 slot 会留一个 `<!---->`，逐字节比较必然假红） — 验证: `pnpm verify:visual:web` 全绿 + `extensions/wiring.test.ts::no_contributions_keeps_dom_identical` — → G1
  - [ ] 注册 `chatAction('search')` 后点头部 🔍 调用扩展处理器一次，且共享 shell 的 `searchVisible` 不再被置位 — 验证: `src/screens/useChatShell.test.ts::extension_chat_action_takes_precedence_over_builtin_search` — → G3
  - [ ] `activate` 抛错时宿主不受影响：状态 `failed`、注册表清空、其余扩展仍能激活 — 验证: `src/extensions/host.test.ts::activate_throw_is_isolated` — → G3
  - [ ] **两端根组件真的挂了 `<ExtensionOutlet />`**：注册一个 root 贡献后，Web `App.vue` 与 VS Code webview `App.vue` 的挂载树里都出现该贡献渲染的节点；移除后消失；不注册时 `[data-testid="extension-outlet"]` 计数为 0 — 验证: `broca-web/frontend/src/views/__tests__/app.wiring.test.ts::root_contribution_renders_through_host_outlet` + `broca-vscode/src/webview/src/app.wiring.test.ts::root_contribution_renders_through_host_outlet` — → G1
  - [ ] `git diff --stat packages/features/src/screens/ChatWorkspace.vue` 只有 2 处 `<ExtensionSlot>` + 1 行 import（本 Task 不碰截图） — 验证: 该命令输出 — `[enabling]` — → G1
  - [ ] `pnpm test:packages` 与 `pnpm verify:arch` 全绿 — 验证: 两条命令 exit 0 — `[enabling]` — → G1

### Phase 2: 后端扩展宿主与启停协议

**目标**：让后端能发现 `extensions/*`、校验 manifest、装配扩展的 `APIRouter` 与生命周期，并让「启用/停用」成为可持久化、可查询的状态。

**阶段验收标准**：
- [ ] 把 `broca-web/backend/tests/fixtures/ext-demo/`（含 `extension.json` + `backend/extension.py`，导出带 `GET /demo/ping` 的 router）复制到 `$BROCA_EXTENSIONS_DIR/ext-demo/` 并重启后端，`curl localhost:9001/api/demo/ping` 返回 `200`；`GET /api/extensions` 列表中出现 `ext-demo` 且 `enabled:true` — 验证: `cp -r broca-web/backend/tests/fixtures/ext-demo "$BROCA_EXTENSIONS_DIR/"` → 重启后端 → `curl -s localhost:9001/api/demo/ping \| jq -e '.data.pong == true'` 与 `curl -s localhost:9001/api/extensions \| jq -e '.data.extensions[] \| select(.id=="ext-demo") \| .enabled == true'` 均 exit 0 — → G4
- [ ] 对同一扩展 `PUT /api/extensions/ext-demo {"enabled":false}` 并重启后端，`curl /api/demo/ping` 返回 `404`，而核心 `GET /api/health` 仍 `200`，`GET /api/extensions` 中 `ext-demo.enabled=false` — 验证: 承接上一条的 `cp`，`curl -X PUT localhost:9001/api/extensions/ext-demo -H 'content-type: application/json' -d '{"enabled":false}'` → 重启 → `curl -o /dev/null -w '%{http_code}' localhost:9001/api/demo/ping` 输出 `404`，`curl -o /dev/null -w '%{http_code}' localhost:9001/api/health` 输出 `200`，`curl -s localhost:9001/api/extensions \| jq -e '.data.extensions[] \| select(.id=="ext-demo") \| .enabled == false'` exit 0 — → G4
- [ ] `cd broca-web/backend && poetry run pytest -q` 全绿（**不带路径参数**：新用例一律落在 `broca-web/backend/tests/`，`app/tests/` 只有一个空 `__init__.py`，带 `tests` 参数会漏收集）；`ruff check app` 无新增告警 — 验证: 两条命令 exit 0 — → G4

**并行执行图**：

```
Task 2.1 ──┬──→ Task 2.2
           └──→ Task 2.3
```

> 2.2（REST + 协议 op）与 2.3（部署接线）互相独立，可并行；二者都依赖 2.1 的 `ExtensionHost` / `parse_extension_manifest` API。

#### Task 2.1: 后端扩展宿主内核

- **目标**：后端能可靠地「发现 → 校验 → 装配 → 释放」扩展，坏扩展只会被跳过而不会让服务起不来。
- **依赖**：无
- **步骤**：
  1. 新建 `app/extensions/paths.py`：把「扩展根目录怎么算」做成**纯函数**，不靠 `parents[N]` 猜：

     ```python
     def resolve_extensions_root(backend_dir: Path, explicit: str | Path | None = None) -> Path:
         """显式 env 优先；否则按 repo 标记判定 dev / 生产布局。

         dev:  backend_dir = <repo>/broca-web/backend → parents[1] = <repo> 且存在 pnpm-workspace.yaml
               → <repo>/extensions
         prod: backend_dir = <broca_home>/web/backend    → 无 repo 标记
               → <broca_home>/web/extensions   (即 parents[0]/extensions)
         """
     ```
     - 说明为什么不能只用 `parents[1]`：它在 dev 下正好是 `<repo>`（对），在生产下是 `<broca_home>`（错，会去 `~/.broca/extensions` 找一个不存在的目录，**所有后端扩展静默不发现**，而 dev/pytest 全绿）；`parents[0]` 反之。用 `pnpm-workspace.yaml` 作 repo 标记即可确定性二选一。
     - 解析结果在 `ExtensionHost.discover()` 首行用 `logger.info` 打印一次；目录不存在时 `warning` 一次（不抛）。
     - `app/core/config.py` 的 `Settings` 增加 `extensions_dir: str = ""`（`validation_alias=AliasChoices("extensions_dir","BROCA_EXTENSIONS_DIR","EXTENSIONS_DIR")`）与 `@property extensions_root -> Path`（委托上面的函数，传 `BACKEND_DIR`）。
     - **注意 `Settings.settings_customise_sources` 已移除 env source → 只读 `.env` 文件，不读 `os.environ`**；所以生产环境必须由 `gen_backend_env.py` 把 `BROCA_EXTENSIONS_DIR=` 写进 `.env`（Task 2.3）。
  2. 新建 `app/extensions/__init__.py`、`app/extensions/manifest.py`：`ExtensionBackendManifest` dataclass（`id / name / version / api_version / entry / prefix: str = "" / hosts / dir`）+ `parse_extension_manifest(path)` —— 读 `extension.json`，校验 `id` 与目录名一致、`apiVersion == EXTENSION_API_VERSION`、`backend.entry` 相对且不含 `..`、`backend.prefix` 以 `/` 开头且不含 `..`（**本阶段就把 `prefix` 定下来**，Phase 4 只负责使用它，避免后端契约在 Phase 2 验收后被改）；存在 `backend.entry` 才视为后端扩展；非法条目记 `warning` 并跳过，**绝不抛到启动流程**。
  3. 新建 `app/extensions/state.py`：状态文件路径唯一写法 —— `settings.broca_config_path.parent / "extensions.json"`（即与 `configs.json` 同目录；`broca_config_path` 为 `None` 时回退 `Path.home() / ".broca" / "configs" / "extensions.json"`），格式 `{"extensions": {"<id>": {"enabled": false}}}`；`is_enabled(id, default=True)`、`set_enabled(id, bool)`、`list_overrides()`；文件缺失/损坏时退化为全默认并 `warning`。启动时用 `logger.info` 打印实际路径一次。
  4. 新建 `app/extensions/host.py`：

     ```python
     @dataclass
     class LoadedExtension:
         manifest: ExtensionBackendManifest
         module: ModuleType | None
         router: APIRouter | None
         enabled: bool
         error: str | None

     class ExtensionHost:
         def discover(self) -> list[ExtensionBackendManifest]
         def load(self) -> list[LoadedExtension]   # 只 import 且返回 enabled 的扩展
         async def startup(self) -> None           # 调各扩展 module.startup()，异常隔离
         async def shutdown(self) -> None
     ```

     - 模块加载：`importlib.util.spec_from_file_location(f"broca_ext_{id_underscored}", root/id/entry)` —— 按路径加载，绕开连字符目录名的包名限制；
     - `router` 缺失或不是 `APIRouter` → 该扩展 `error`，跳过，不影响其余。
  5. `app/api/__init__.py`：`api_router` 装配完核心路由后追加

     ```python
     from app.extensions.host import get_extension_host
     for ext in get_extension_host().load():
         if ext.router is not None:
             api_router.include_router(
                 ext.router,
                 prefix=ext.manifest.prefix or "",
                 tags=[f"ext:{ext.manifest.id}"],
             )
     ```

     （顺序在核心之后，避免扩展路径抢占；扩展 router **不得**自带 `/api` 前缀，由装配端统一前缀；manifest 的 `prefix` 用于 `/session` 这类公共前缀。）
  6. `app/main.py` 的 `@app.on_event("startup")` 末尾 `await get_extension_host().startup()`；`shutdown` 事件对称调用 `shutdown()`。
  7. fixture + 测试（**一律放 `broca-web/backend/tests/`**：`app/tests/` 只有一个空 `__init__.py`，写在那里 pytest 收集不到，`pytest tests -q` 会「全绿但新用例从未运行」）：
     - `broca-web/backend/tests/fixtures/ext-demo/{extension.json,backend/extension.py}`（`GET /demo/ping` 返回 `ApiResponse.success({"pong": True})`）；
     - `broca-web/backend/tests/test_extension_host.py`：`test_manifest_id_must_match_directory`、`test_invalid_manifest_is_skipped_without_raising`、`test_router_registered_and_absent_when_disabled`（用 `FastAPI()` 手工 include 两次搬演：装配时 200、不装配时 404）、`test_extension_startup_exception_is_isolated`、`test_extensions_root_resolves_to_repo_extensions_in_dev`、`test_extensions_root_resolves_to_web_dir_in_prod_layout`（用 `tmp_path` 造 `<tmp>/web/backend` 且**没有** `pnpm-workspace.yaml` → 断言解析到 `<tmp>/web/extensions`）、`test_extensions_dir_env_overrides_default`。
- **预期产出**：`app/extensions/{__init__,paths,manifest,state,host}.py`、`app/core/config.py` / `app/api/__init__.py` / `app/main.py` 修改、fixture + 7 条 pytest（均在 `broca-web/backend/tests/`）。
- **验收标准**：
  - [ ] 启用态扩展的 `GET /demo/ping` 返回 200，停用态同一路径 404，且核心 `/api/health` 两种情况都 200 — 验证: `broca-web/backend/tests/test_extension_host.py::test_router_registered_and_absent_when_disabled` — → G4
  - [ ] 目录名与 `extension.json` 的 `id` 不一致、或 manifest 是坏 JSON 时后端启动**不失败**，该扩展被跳过并在日志留一条含目录名的 warning — 验证: `::test_manifest_id_must_match_directory` / `::test_invalid_manifest_is_skipped_without_raising` — → G4
  - [ ] 某扩展的 `startup()` 抛异常时其余扩展与核心路由仍可用 — 验证: `::test_extension_startup_exception_is_isolated` — → G4
  - [ ] 三种布局都解析正确：dev（`<repo>` 有 `pnpm-workspace.yaml`）→ `<repo>/extensions`；生产（`<broca_home>/web/backend`）→ `<broca_home>/web/extensions`；显式 `BROCA_EXTENSIONS_DIR` 覆盖一切 — 验证: `::test_extensions_root_resolves_to_repo_extensions_in_dev` + `::test_extensions_root_resolves_to_web_dir_in_prod_layout` + `::test_extensions_dir_env_overrides_default`；再跑 `cd broca-web/backend && python -c "from app.core.config import settings; print(settings.extensions_root)"` 应为 `<repo>/extensions` — → G4
  - [ ] `cd broca-web/backend && poetry run pytest -q` 与 `ruff check app` 全绿 — 验证: 两条命令 exit 0 — `[enabling]` — → G4
  - [ ] `backend.prefix` 在**本阶段**就进了 Python dataclass 与 TS `ExtensionManifest.backend`（`extension.json` 里带 `prefix` 不会触发 excess property 报错） — 验证: `packages/features/src/extensions/manifest.test.ts::accepts_backend_prefix` + `rejects_backend_prefix_without_slash` — → G4

#### Task 2.2: 扩展管理 REST + 协议 op

- **目标**：任何客户端都能列出扩展与切换启停，且 VS Code 侧**零额外宿主代码**即可用（`passthrough` op 由 `bridge.ts` 的 `buildRestRequest` 从协议表自动转 HTTP）。
- **依赖**：Task 2.1
- **步骤**：
  1. 新建 `app/api/extensions.py`：
     - `GET /extensions` → `{extensions: [{id,name,version,loading,hosts,description,enabled,error,has_backend}]}`（合并 `ExtensionHost.discover()` 与 `state.list_overrides()`）；
     - `PUT /extensions/{extension_id}`，body `{"enabled": bool}` → 写状态文件，响应 `{id, enabled, restartRequired: true}`；未知 id → 404；`enabled` 非 bool → 422（pydantic 自动）。
  2. `app/api/__init__.py` 注册 `api_router.include_router(extensions_router, tags=["extensions"])` —— **不受扩展启停影响**（属于核心管理面）。
  3. `packages/protocol/src/types/extensions.ts`：`ExtensionSummary` / `ExtensionListResponse` / `ExtensionToggleRequest` / `ExtensionToggleResult`（无显式 `any`）。
  4. `packages/protocol/src/operations/rest.ts`：

     ```ts
     listExtensions:       { method: 'GET',  path: '/extensions',              silent: false, bindings: { http: true, passthrough: true } },
     setExtensionEnabled:  { method: 'PUT',  path: '/extensions/${extensionId}', silent: false, bindings: { http: true, passthrough: true } },
     ```

     补齐 `RestParamsMap` / `RestResponseMap`，`AllOpsMapped` / `NoExtraOps` 编译期断言必须过。
  5. `pnpm inventory:gen` 重新生成 `docs/inventory/**`；`pnpm verify:inventory` 通过。
  6. 测试：`broca-web/backend/tests/test_extensions_api.py`（列表含 fixture 扩展、PUT 后状态文件内容变化、未知 id 404、重复 PUT 幂等）；协议侧由 `generateContractTests()` 自动纳入成功/错误/超时/绑定用例，无需手写。
- **预期产出**：`app/api/extensions.py`、`app/api/__init__.py`、`packages/protocol/src/types/extensions.ts`、`operations/rest.ts`、`docs/inventory/**` 生成物、1 个后端测试文件。
- **验收标准**：
  - [ ] `curl -s localhost:9001/api/extensions | jq '.data.extensions | length'` 返回扩展目录数量，每项含 `id/name/version/enabled/has_backend` — 验证: 该 curl — → G2
  - [ ] `curl -X PUT .../api/extensions/file-preview -d '{"enabled":false}'` 后状态文件出现该 id 且 `enabled:false`，响应含 `restartRequired: true` — 验证: `curl -s -X PUT localhost:9001/api/extensions/file-preview -H 'content-type: application/json' -d '{"enabled":false}' \| jq -e '.data.restartRequired == true'` 后 `cd broca-web/backend && python -c "from app.extensions.state import extensions_state_path; print(extensions_state_path())"` 打印的路径里 `jq '.extensions["file-preview"].enabled'` 为 `false` — → G2
  - [ ] 未知扩展 id 的 PUT 返回 `404` 且状态文件不被写入 — 验证: `broca-web/backend/tests/test_extensions_api.py::test_put_unknown_extension_returns_404_and_does_not_write` — → G2
  - [ ] `pnpm verify:inventory` 与 `pnpm verify:test` 全绿（新增 2 个 op 的契约用例自动生成并通过） — 验证: 两条命令 exit 0 — `[enabling]` — → G2

#### Task 2.3: 生产部署接线

- **目标**：让「外部拓展插件」在真实安装（`~/.broca/` 布局）下也生效，而不是只在开发仓库里能跑。
- **依赖**：Task 2.1
- **步骤**：
  1. `scripts/install.sh`：在「复制后端代码」段（`if [[ -d "$PROJECT_ROOT/broca-web/backend" ]]; then … rsync … fi` 那个 `fi` 之后、`BACKEND_ENV_FILE=…` 之前）追加（**用 `-d` 守卫，`extensions/` 还不存在时不得让安装失败**）：

     ```bash
     EXTENSIONS_SRC="$PROJECT_ROOT/extensions"
     if [[ -d "$EXTENSIONS_SRC" ]]; then
         rsync -a --delete \
           --exclude 'node_modules' --exclude 'dist' --exclude 'src' \
           "$EXTENSIONS_SRC/" "$BROCA_WEB_DIR/extensions/"
         info "扩展已部署: $BROCA_WEB_DIR/extensions/"
     else
         mkdir -p "$BROCA_WEB_DIR/extensions"
         warn "未发现扩展目录，跳过: $EXTENSIONS_SRC"
     fi
     ```

     （`--exclude 'src'` 只排前端源码；后端代码在 `extensions/<id>/backend/`，所以不会被排除——这正是「后端扩展代码不许放 `src/` 下」的原因，见总体方案 §1。）
  2. `.env` 里的 `BROCA_EXTENSIONS_DIR` 不能在 install.sh 里手写：真正生成 `.env` 的是 `scripts/gen_backend_env.py`（`f"BROCA_CONFIG={broca_home}/configs/configs.json\n"` 那一行的紧邻位置）。在该处追加
     `f"BROCA_EXTENSIONS_DIR={broca_home}/web/extensions\n"`，并在它的「内容自检」里断言该键存在。（后端 `Settings` 只读 `.env` 文件、不读 `os.environ`，所以写在 shell 里无效。）
  3. `.gitignore` 复核：确认 `extensions/*/node_modules/` 与 `extensions/*/dist/` 被既有规则覆盖（已有 `node_modules`、`dist` 规则），若未覆盖则补两行；`broca-web/frontend/public/` 已被 `public` 规则忽略，无需改动。
  4. guards 用例 `scripts/frontend/__tests__/install-extensions.test.mjs`：读 `scripts/install.sh` 文本，断言含 `--exclude 'node_modules'`、含 `[[ -d "$EXTENSIONS_SRC" ]]` 守卫、且该 rsync 出现在后端 rsync 之后（防「装了后端忘了扩展」）；再读 `scripts/gen_backend_env.py`，断言含 `BROCA_EXTENSIONS_DIR=`。
  5. **沙箱演练**（不允许在真实 `~/.broca` 上做）：`HOME=/tmp/broca-install-sandbox sh scripts/install.sh --skip-frontend`，演练完 `rm -rf /tmp/broca-install-sandbox`。
- **预期产出**：`scripts/install.sh` 一处修改、`scripts/gen_backend_env.py` 一处修改、`.gitignore` 复核、1 个 guards 用例。
- **验收标准**：
  - [ ] 沙箱安装后扩展目录结构与源一致：先放一个 `extensions/ext-demo/extension.json`（复用 Task 2.1 的 fixture），`HOME=/tmp/broca-install-sandbox sh scripts/install.sh --skip-frontend` → `/tmp/broca-install-sandbox/.broca/web/extensions/ext-demo/extension.json` 存在，且该目录下**没有** `src/`、`node_modules/`、`dist/` — 验证: 该命令 + `ls -R` — → G4
  - [ ] 生成的后端 `.env` 含 `BROCA_EXTENSIONS_DIR=` 且**后端真的读得到**：`grep BROCA_EXTENSIONS_DIR <sandbox>/.broca/web/backend/.env` 与 `cd <sandbox>/.broca/web/backend && python -c "from app.core.config import settings; print(settings.extensions_root)"` 输出**同一路径**（只验 `.env` 里有这个字符串是不够的） — 验证: 两条命令输出比对 — → G4
  - [ ] 演练不污染真实环境：演练前后 `ls ~/.broca/web/extensions` 的结果与 mtime 不变（沙箱用 `HOME` 重定向，见风险表「回滚演练」） — 验证: 演练前后各一次 `stat ~/.broca/web/extensions` — → G2
  - [ ] `git status` 中不出现 `extensions/*/dist/**` 或 `broca-web/frontend/public/**` — 验证: 该命令 — `[enabling]` — → G3
  - [ ] `install-extensions.test.mjs` 在把该 rsync 行注释掉后必须变红 — 验证: 手工注释 + 跑该用例（演练后恢复） — → G4

> **与 Phase 3 的顺序关系**：本 Task 在 Phase 2 执行时 `extensions/` 里只有 fixture，AC 也只要求「已存在的扩展被正确同步」。三个**真实**内置扩展在生产布局下被发现的验证放在端到端脚本第 21–23 步（Task 6.1），不在本 Task 里提前断言。

### Phase 3: 三个内置扩展迁移（前端）

**目标**：把三项功能的前端实现、宿主接线与测试**完整**搬进 `extensions/<id>`，并让宿主不再包含它们的任何实现符号。

**阶段说明（重要）**：
- 采用**先复制、后删除**：3.2 / 3.3 / 3.4 只做「复制 + 改 import + 迁移测试」，`packages/features` 侧原件保持不动；3.5 才删除原件并拆除宿主接线。因此 `3.1 完成 ~ 3.5 完成` 之间功能代码短暂存在两份（都编译通过）。**禁止 `git mv`**（会让 `packages/features` 在整个阶段不可编译）。
- **3.5 与 3.6 分工**：3.5 的完成判据只有「`grep` 无残留 + 宿主接线已拆 + 两端 `main.ts` 已装配」；3.6 才跑全量门禁、修迁移溢出、并补样式锁定。拆开是因为「迁移错了」和「门禁没跟上」必须能区分。
- 该窗口内**不做逐 Task 全量门禁**：只在 3.6 统一跑 `pnpm verify:static` + `pnpm test:all` + `pnpm verify:visual:web`。
- 3.2 / 3.3 / 3.4 文件集互不重叠（各自的功能目录 + 各自的测试），可并行；3.5 依赖三者，3.6 依赖 3.5。

**阶段验收标准**：
- [ ] `extensions/{screenshot,file-preview,message-search}` 是三个独立 workspace 包，各自 `extension.json` 通过 `parseExtensionManifest`、`loading:'builtin'`、`apiVersion === EXTENSION_API_VERSION` — 验证: 各包 `manifest.test.ts` 或 `activate.test.ts` 的断言 — → G2
- [ ] 三项功能的前端实现与测试只存在于 `extensions/` 下 — 验证: `grep -rn "ScreenshotOverlay\|useScreenshot\|ChatSearchDialog\|FilePreviewDialog\|FilesScreen" packages broca-web/frontend/src broca-vscode/src` 无输出（由 3.5 的守卫固化） — → G2
- [ ] 每项功能的迁移后测试用例数 **≥ 迁移前**，且至少各有 1 条「回退本次改动后会变红」的行为用例 — 验证: 3 个包 `vitest run --reporter=json` 的 `numTotalTests` 与迁移前对比 + 各包 README 记录的用例清单 — → G1
- [ ] Web 与 VS Code 两端实际页面行为与改造前一致（截图在两端、搜索在两端、文件页在 Web），**且截图 overlay 在真实页面按热键后真的可见** — 验证: `pnpm verify:visual:web` 全绿（含 `smoke: screenshot overlay`）+ 端到端脚本第 4–8 步 — → G1
- [ ] 三个元素的 computed style 与迁移前逐字段相同（`open-files` / `files-screen` / `chat-search-dialog`） — 验证: `pnpm verify:visual:web` 的 `smoke: files & search dialog computed styles` — → G1

**并行执行图**：

```
Task 3.1 ──┬──→ Task 3.2 ──┐
           ├──→ Task 3.3 ──┼──→ Task 3.5 ──→ Task 3.6
           └──→ Task 3.4 ──┘
```

#### Task 3.1: 扩展包骨架 + 工具链与门禁接入

- **目标**：`extensions/` 一被创建就享受与 `packages/` 同等的构建、类型、lint、token、测试隔离与覆盖率约束，新增扩展零 CI 改动。
- **依赖**：Task 1.2（契约类型）
- **步骤**：
  1. `pnpm-workspace.yaml`：`packages` 增加 `'extensions/*'`，随后 `pnpm install`（不做这步 `--filter @broca/ext-*` 解析不到）。
  2. 创建三个包 `extensions/{screenshot,file-preview,message-search}/`，每个含：
     - `extension.json`：`{ id: <目录名>, name: <中文名>, version: "1.0.0", apiVersion: 1, loading: "builtin", hosts: [...], description, author: "broca" }`（`screenshot` / `message-search` 的 `hosts` 为 `["web","vscode"]`；`file-preview` 为 `["web"]`）。**本 Task 不写 `entry` / `style` / `backend`**（`backend` 由 Phase 4 补）。
     - `package.json`：`name: "@broca/ext-<id>"`、`private: true`、`type: "module"`、`main: "./src/frontend/index.ts"`、`exports: { ".": "./src/frontend/index.ts" }`；`dependencies: { "@broca/protocol": "workspace:*", "@broca/ui": "workspace:*" }`、`devDependencies: { "@broca/features": "workspace:*", vue, @vitejs/plugin-vue, vite, vitest, jsdom, @vue/test-utils, vue-tsc }`、`peerDependencies: { vue: "^3.5.0" }`；**`scripts` 必须显式写全** `build / typecheck / test / format / format:check`（否则 `-r --if-present` 会静默跳过本包）。
     - `tsconfig.json`（`include: ["src/**/*.ts","src/**/*.vue"]`）、`vite.config.ts`（`build.lib = { entry: 'src/frontend/index.ts', formats: ['es','iife'], name: 'BrocaExt<Id>' }`，`rollupOptions.external = ['vue','@broca/ui','@broca/features','@broca/protocol']`，`output.globals = { vue: 'Vue', '@broca/ui': 'BrocaUI', '@broca/features': 'BrocaFeatures', '@broca/protocol': 'BrocaProtocol' }`）、`vitest.config.ts`（jsdom + `@vitejs/plugin-vue`，`include: ['src/**/*.test.ts']`；**只用于 `pnpm --filter @broca/ext-<id> test` 单跑**，用 `mergeConfig` 继承根配置，CI 一律走根 `vitest.config.ts` 自动生成的 project —— 避免同一批测试被两套驱动、覆盖率分子被算两次）、`README.md`（安装 / 开关 / 贡献点用法，指向 `docs/extensions-development.md`）。
     - `src/frontend/index.ts` 占位：`export const manifest = <extension.json 内容>; export const extension: ExtensionModule = { activate() {} }`。
  3. 根 `vitest.config.ts`：
     - **按目录自动生成** project：`readdirSync(fromHere('./extensions'))` 中每个存在 `extension.json` 的目录 → 一个 jsdom project（`root: ./extensions/<id>/`、`plugins: [vue()]`、`include: ['src/**/*.test.ts']`、`setupFiles`、`env: cwdEnv('./extensions/<id>/')`）；
     - coverage `include` 追加 `'extensions/*/src/**/*.{ts,vue}'`，`thresholds` 追加 `'extensions/*/src/**': { lines: 60, statements: 60, functions: 60, branches: 60 }`。
  4. `scripts/frontend/verify-arch.mjs`：
     - `APPS` 追加 `path.join(ROOT, 'extensions')`（带来 Element Plus 计数、深链 import 检查、`types.ts` 重复协议类型，以及由 `TEST_ROOTS = [...APPS, …]` 派生的**扩展测试隔离扫描**）；
     - **新增独立 `any` 循环**：`for (const file of walk(path.join(ROOT, 'extensions'), ['.ts','.vue','.tsx']))` → `anyType.test(source)` 即违规 —— 现有 `anyType` 只遍历 `PACKAGES`，把 `extensions` 加进 `APPS` **不会**带来 `any` 覆盖；
     - **新增反向依赖规则**：`packages/**` 不得 import `@broca/ext-*`（依赖方向 `features → extensions → app`）。
  5. `scripts/frontend/verify-ui-tokens.mjs`：`scanRoots` 追加 `'extensions'`；`walk` 增加 `if (name === 'node_modules' || name === 'dist') continue`（否则会走进软链与产物）。
  6. `eslint.config.mjs`：`files: ['packages/**/*.ts', 'extensions/**/*.ts']`。
  7. 新建 `scripts/frontend/build-web-extensions.mjs`（CLI 契约先定死，guard 测试依赖它）：

     | 参数 | 默认 | 语义 |
     |---|---|---|
     | `--root=<dir>` | 仓库根 | 扫描 `<dir>/extensions/*/extension.json` |
     | `--plugin=<id>` | 全部 | 只处理指定扩展 |
     | `--skip-build` | 关 | 跳过 `pnpm --filter <pkg> build`，只复制 + 断言（供 fixture 测试） |
     | `--out=<dir>` | `<root>/broca-web/frontend/public/extensions` | 产物目录 |
     | `--max-size=<kb>` | 300 | 单扩展 `dist` 总体积上限 |

     流程：枚举 `extensions/*/extension.json` → 从 `package.json` 的 `name` 读包名（**不硬编码**）→ `spawnSync('pnpm', ['--filter', pkg, 'build'])` → **整目录复制** `dist/**` → 写 `out/index.json = {"extensions":[<按 id 升序>]}`（**只收 `loading:'external'` 的扩展**；本仓库内 0 个 → `{"extensions":[]}`）→ 断言（`entry` / `style` 存在、entry 不含 `createBaseVNode|__v_isRef|__v_skip`、无 `import ` 语句、体积 ≤ max-size）→ 失败 `exit 1` + 修复提示。

     > 命名说明：`scripts/frontend/bundle-extension.mjs` **已存在**，它打的是 VS Code **Host 扩展**（`broca-vscode/src/extension/activation.ts` → `dist/extension/activation.js`），与本脚本毫无关系，**不要合并、不要复用**。
  8. 根 `package.json`：`"build:extensions": "node scripts/frontend/build-web-extensions.mjs"`；`"dev:web": "pnpm build:extensions && pnpm --filter frontend dev"`；`"build:web": "pnpm build:extensions && pnpm --filter frontend exec vite build"`；`"lint:all": "eslint packages extensions && node scripts/frontend/verify-lint-apps.mjs"`；**`verify:build` 不加前缀**（`build:all → build:web` 已覆盖，加了会重复构建）。
  9. guards 用例：
     - `scripts/frontend/__tests__/build-web-extensions.test.mjs`：临时 `--root` fixture 下校验「缺 manifest → 报错」「`index.json` 与目录名一致且按 id 升序」「external 扩展 entry 体积超限报错」；
     - 扩展 `scripts/frontend/__tests__/verify-arch.test.mjs`：在 `--root` fixture 的 `extensions/x/src/frontend/a.ts` 写 `const v: any = 1` → 断言失败；再在 `packages/features/src/bad.ts` 写 `import '@broca/ext-x'` → 断言反向依赖规则报错。
  10. **前置 spike（假设 A2，必须先做）**：本计划最脆弱的假设是「VS Code webview（`broca-vscode/vite.config.ts`，`root: src/webview`、alias `@`）能静态 import 一个跨 workspace 的 `@broca/ext-*` 包并正确打包」。在动手迁移任何功能**之前**用 5 行验证：在 `broca-vscode/src/webview/src/main.ts` 临时加 `import { manifest as spikeManifest } from '@broca/ext-screenshot'` 并 `console.log(spikeManifest.id)`，然后 `pnpm --filter broca-chat build`。
      - 通过 → 删掉该临时行，按计划走「VS Code 静态 import workspace 扩展包」。
     - 失败（解析不到 / SFC 未编译 / externals 冲突）→ 退路：改由 `broca-vscode/tsconfig.json` + `vite.config.ts` 用路径别名直接引用 `extensions/*/src/frontend/index.ts`，并把该决策写入 Task 3.5 步骤 12 的注释与 `docs/extensions-development.md`。**退路生效时必须额外验证「一份代码只被打包一次」**：`pnpm --filter broca-chat build` 后 `grep -c "__v_isRef\|createBaseVNode" broca-vscode/dist/webview/*.js` 的合计出现文件数 = 1（Vue 运行时只有一份），否则双实例会静默丢响应式。
     - 两种结果都必须在此 Task 完成时记录下来（PR 描述或计划旁的执行备注），**不允许带着未知假设进入 Phase 3 的迁移**。
  11. **采集计算样式基线（必须在 3.5 删除原件之前完成）**：在 `broca-web/frontend/e2e/visual/smoke.spec.ts` 里临时加一段采集（`page.evaluate` + `getComputedStyle`，沿用同文件 `smoke: real elements consume the theme tokens` 的 `computedOf` 手法），把下列三组值写进新建的 `docs/visual-baseline/smoke/web-computed-styles.json` 并**单独提交**（它是「样式不回退」的唯一判据，必须能在 3.5/3.6 里读到迁移前的值）：
     - `[data-testid="open-files"]`：`display / width / height / padding / color / background-color / border-radius`
     - `[data-testid="files-screen"]`：`display / width / padding / font-size / grid-template-columns`
     - `[data-testid="chat-search-dialog"]`：`position / width / top / max-height`
     （分别访问 `/chat` 与 `/files`；弹窗元素需要先点 🔍 再读。）
- **预期产出**：`pnpm-workspace.yaml`、3 个包骨架（约 24 个文件）、根 `vitest.config.ts`、`verify-arch.mjs`、`verify-ui-tokens.mjs`、`eslint.config.mjs`、`build-web-extensions.mjs`、根 `package.json`、2 个 guards 用例 + 1 个 fixture、`docs/visual-baseline/smoke/web-computed-styles.json`、A2 spike 结论。
- **验收标准**：
  - [ ] `pnpm install` 后 `pnpm --filter @broca/ext-screenshot typecheck` 能解析并 0 error（新包已被 workspace 识别） — 验证: 该命令 exit 0 — `[enabling]` — → G2
  - [ ] `node scripts/frontend/build-web-extensions.mjs` 生成 `broca-web/frontend/public/extensions/index.json`，内容 `{"extensions":[]}`（当前无 external 扩展），且 `git status` 中不出现 `public/extensions/**` — 验证: `cat` + `git status --porcelain` — → G3
  - [ ] `vitest.config.ts` 内**不再出现**任何 `extensions/<id>` 字面量（按目录生成）；新建一个含 `extension.json` 的目录无需改配置即被收集 — 验证: `grep -c "extensions/screenshot" vitest.config.ts` 为 0 + guards 用例 — `[enabling]` — → G2
  - [ ] 负例生效：`extensions/**: any` 与 `packages/**` 反向依赖 `@broca/ext-*` 两条守卫都判失败 — 验证: `scripts/frontend/__tests__/verify-arch.test.mjs` 对应两个用例通过 — → G2
  - [ ] **A2 spike 有明确结论**：VS Code webview 能 import `@broca/ext-*` 并 `pnpm --filter broca-chat build` 通过；若不能，退路已落地且记录 — 验证: 该 build 命令 exit 0（含临时 import 行的那次运行记录） — → G1
  - [ ] A2 退路生效时（仅退路情形需要）：VS Code webview 产物里 Vue 运行时只有一份实例 — 验证: `grep -c "__v_isRef\|createBaseVNode" broca-vscode/dist/webview/*.js` 命中的文件数 = 1 — → G1
  - [ ] `pnpm verify:static` 全绿 — 验证: 该命令 exit 0 — `[enabling]` — → G1
  - [ ] 迁移前的计算样式基线已落库：`docs/visual-baseline/smoke/web-computed-styles.json` 含 `open-files`（7 属性）、`files-screen`（5 属性）、`chat-search-dialog`（4 属性）三个键，且每个值是 `getComputedStyle` 的实测串（不是手填的期望值） — 验证: `node -e "const b=require('./docs/visual-baseline/smoke/web-computed-styles.json');console.log(Object.keys(b), Object.values(b).map(o=>Object.keys(o).length))"` 输出 `[open-files, files-screen, chat-search-dialog]` 与 `[7,5,4]` — → G1

#### Task 3.2: 截图扩展迁移（复制 → 改 → 迁测试）

- **目标**：让 `Ctrl/Cmd+Shift+X` 截图完整由 `@broca/ext-screenshot` 提供，行为与现在一致（PNG 进剪贴板 + toast，不自动插入输入框），共享包原件本 Task 内保持不动。
- **依赖**：Task 3.1
- **步骤**：
  1. **复制**（`cp`，不用 `git mv`）：`capture.ts`、`geometry.ts`、`canvasStubs.ts`、`ScreenshotOverlay.vue`、`useScreenshot.ts` → `extensions/screenshot/src/frontend/`；修正相对 import（保留 `.ts` 后缀风格）。
  2. **在扩展侧副本上**改 `useScreenshot.ts`：删除 `import { toast } from '@broca/ui'` 与 `defaultNotify`；`notify` 改为 **required** 选项（类型沿用 `ScreenshotNotifyType`，与 `ExtensionNotify` 兼容）。features 侧原文件不动。
  3. 新增 `src/frontend/ScreenshotRoot.vue`：props `{ notify: ExtensionNotify; capture?: () => Promise<CapturedFrame>; copy?: (blob: Blob) => Promise<void> }`，内部 `useScreenshot({ notify, capture, copy })`，`v-if="frame"` 渲染 `ScreenshotOverlay`（`@confirm` / `@cancel` / `:busy`）。逻辑来源是 `ChatWorkspace.vue` 里「`const { frame: screenshotFrame, busy: screenshotBusy, confirm: confirmScreenshot, cancel: cancelScreenshot } = useScreenshot()` 及其实参 + 其上方 docblock」与「模板 `<ScreenshotOverlay v-if="screenshotFrame" …>` 及上方注释」两处**代码锚点**。
  4. 新增 `src/frontend/activate.ts`：`activate(ctx)` → `if (!isScreenshotSupported()) { ctx.notify('warn', unsupportedReason()); return }` → `ctx.contributions.root(() => h(ScreenshotRoot, { notify: ctx.notify }), { id: 'overlay' })`（`h` 取自 `ctx.vue`；**`<component :is>` 只接受组件定义、不吃 VNode，必须包一层函数式组件**）。
  5. `src/frontend/index.ts`：`export const manifest = <extension.json>`；`export const extension: ExtensionModule = { activate }`；`export { activate }` 便于测试。
  6. `extension.json` 补 `requires: ["clipboard"]`。
  7. **复制并调整** 4 个测试：`geometry.test.ts`、`capture.test.ts`、`ScreenshotOverlay.test.ts`、`useScreenshot.test.ts`（后者把 `toast` spy 改成传入 `notify` 并断言调用参数）。
  8. 新增 `src/frontend/activate.test.ts`：① `getDisplayMedia` 缺失（jsdom 默认）→ `activate` **不注册任何贡献**且 `notify('warn', …)`；② 伪造 `navigator.mediaDevices.getDisplayMedia` → `activate` 通过 `contributions.root` 注册 1 个 root（`extensionId === 'screenshot'`、`id === 'overlay'`）；③ 挂载 `ScreenshotRoot` 并用可选 props 注入 fake `capture` / `copy`，派发 `keydown`（`ctrlKey+shiftKey+key:'x'`）→ fake capture 调用一次、overlay 出现；④ `parseExtensionManifest(manifest).apiVersion === EXTENSION_API_VERSION`。
- **预期产出**：`extensions/screenshot/`（5 源 + `ScreenshotRoot.vue` + `activate.ts` + `index.ts` + 5 测试）；`packages/features` **无改动**。
- **验收标准**：
  - [ ] 迁移后截图相关 `it` 数量 ≥ 迁移前（迁移前 = `pnpm --filter @broca/features exec vitest run --config vitest.config.ts src/components/screenshot --reporter=json` 的 `numTotalTests`） — 验证: 两侧 json reporter 计数对比 — → G1
  - [ ] `Ctrl/Cmd+Shift+X` 触发一次 capture，确认后 `copy` 被调用且出现 success toast；用户取消（`NotAllowedError`）**不**报 error toast — 验证: `extensions/screenshot/src/frontend/useScreenshot.test.ts`（原同名用例）+ `activate.test.ts::hotkey_captures_once_and_copies` — → G1
  - [ ] 浏览器不支持采集时 `activate` 不注册任何贡献（页面不出现 overlay 根节点），只提示 warn — 验证: `extensions/screenshot/src/frontend/activate.test.ts::unsupported_host_registers_nothing` — → G1
  - [ ] `grep -c "toast" extensions/screenshot/src/frontend/useScreenshot.ts` 为 0（扩展不再直接依赖 `@broca/ui` 的 toast 单例） — 验证: 该 grep — `[enabling]` — → G2
  - [ ] `pnpm --filter @broca/ext-screenshot test` 与 `typecheck` 全绿；`git status --porcelain packages/features` 为空 — 验证: 三条命令 — `[enabling]` — → G1

#### Task 3.3: 消息搜索扩展迁移（复制 → 改 → 迁测试）

- **目标**：让 1230 行的搜索弹窗与它的 `search` 触发完全由 `@broca/ext-message-search` 提供，两端体验与现在一致（🔍 打开、300ms 防抖、筛选、排序、分页、点开详情、Esc 关闭）。
- **依赖**：Task 3.1
- **步骤**：
  1. **复制** `ChatSearchDialog.vue` → `extensions/message-search/src/frontend/`。它的 import 只涉及 `vue` / `@broca/ui` / `@broca/protocol`（`UiButton/UiInput/UiPagination/UiSelect`、`formatTimeShort/usePlatform/ApiClient/Message`），无需改 import 路径。
  2. 新增 `src/frontend/SearchRoot.vue`：持有本地 `visible` ref，渲染 `<ChatSearchDialog v-model:visible="visible" :session-id="…" :agents="…" :mobile="…" />`。`sessionId` / `agents` / `mobile` 的来源不能是宿主的 props（宿主已不再渲染该组件）：用 `ctx.features` 暴露的 `useChatStore` / `useAgentStore` 读取（features 已导出这三个 store，见 `packages/features/src/index.ts`）。**这是唯一允许的 store 耦合点，README 里写明**。
  3. 新增 `src/frontend/activate.ts`：

     ```ts
     const opened = ref(false)
     ctx.contributions.slot('dialogs', () => h(SearchRoot, { opened, notify: ctx.notify }), { id: 'search-dialog' })
     ctx.contributions.chatAction('search', () => { opened.value = true })
     ```

     （`opened` ref 由扩展自己持有；`slot` 与 `chatAction` 都在 `removeExtension` 时撤销。）
  4. `src/frontend/index.ts` + `extension.json`（`hosts: ["web","vscode"]`）。
  5. **复制并调整**测试：`chatSearchResults.test.ts` 原样复制（只 `mount(ChatSearchDialog, …)`，依赖 props/apiClient）；把 `packages/features/src/components/dialog/dialog.test.ts` 中 2 条 `ChatSearchDialog` 用例复制过去；新增 `activate.test.ts`：① `chatAction('search')` 注册成功、调用后弹窗出现（`visible` 变 true）；② `removeExtension('message-search')` 后 `chatActionFor('search')` 为 `undefined` 且 `dialogs` 贡献为空；③ `parseExtensionManifest(manifest).apiVersion` 断言。
- **预期产出**：`extensions/message-search/`（`ChatSearchDialog.vue` + `SearchRoot.vue` + `activate.ts` + `index.ts` + 3~4 测试）；`packages/features` 无改动。
- **验收标准**：
  - [ ] 迁移后搜索相关 `it` 数量 ≥ 迁移前（`chatSearchResults.test.ts` + `dialog.test.ts` 中 2 例） — 验证: 两侧 json reporter 计数对比 — → G1
  - [ ] 打开弹窗即自动搜索、关键词变化 300ms 防抖、排序/分页/详情切换与改造前一致 — 验证: `extensions/message-search/src/frontend/chatSearchResults.test.ts` 全绿（原用例名逐一保留） — → G1
  - [ ] 注册后点 🔍 弹窗出现；`removeExtension` 后弹窗与 action 一起消失 — 验证: `extensions/message-search/src/frontend/activate.test.ts::search_action_opens_dialog_and_is_revocable` — → G2
  - [ ] `pnpm --filter @broca/ext-message-search test` 与 `typecheck` 全绿 — 验证: 两条命令 exit 0 — `[enabling]` — → G1

#### Task 3.4: 文件预览页扩展迁移（复制 → 改 → 迁测试）

- **目标**：让 `/files` 整页（列表 + 面包屑 + 搜索 + 预览/编辑弹窗 + `?path=` 深链 + 📂 入口）完全由 `@broca/ext-file-preview` 提供，Web 端体验与现在一致，VS Code 侧行为**完全不变**（不新增屏、不新增入口）。
- **依赖**：Task 3.1
- **步骤**：
  1. **复制**：`screens/FilesScreen.vue`、`components/file/{FilePreviewDialog.vue,filePreview.ts}` → `extensions/file-preview/src/frontend/`。`FilePreviewDialog` 的 `./filePreview.ts` 相对 import 不变；`FilesScreen` 的 `../navigation`（`useScreenNavigation`）改为 `import { useScreenNavigation } from '@broca/features'`。
  2. 新增 `src/frontend/FilesPage.vue`：由 `broca-web/frontend/src/views/Files.vue` 迁移。为同时兼容「有 router / 无 router」两种宿主，改为**通过 props 拿路径、通过 `ctx.navigation` 导航**：
     - props `{ path?: string }`（等价于现在的 `route.query.path`；宿主侧由 `broca-web/frontend/src/views/ExtensionScreenRoute.vue` 用 `<ExtensionScreen name="files" :scope="{ path }" />` 把 `?path=` 传进来，`ExtensionScreen` 再 `v-bind="scope"` 到本组件 —— 见 Task 1.2 步骤 5 与 Task 3.5 步骤 7）；
     - 内部 `loadFiles` / `initialDir` / `openPreview` / `closePreview` / `openEntry` / `onSaved` / `navigateUp` / `onNavigate` 逻辑原样搬迁；
     - **必须保留** `views/Files.vue` 头部 docblock 里的三处修复不变量注释（`?path=` 是唯一真源、`navigate` 必须走 `screenRoute`、`parentPath` 必须透传）；
     - **不要**在扩展里 `import 'vue-router'`。
  3. 新增 `src/frontend/FilesEntryButton.vue`：即现在 `ChatWorkspace` 右上角的 📂（`aria-label="文件预览"`、`title="文件预览"`、`data-testid="open-files"`、`UiButton size="small" text`、样式类 `broca-chat-workspace__icon-button`），点击 `nav.go('files')`。**类名必须沿用宿主类名以保证样式零回退**；README 里说明该依赖。为保证该类在扩展包内可用，把 `.broca-chat-workspace__icon-button` 的必要声明在 `FilesEntryButton.vue` 的 scoped 样式里**再声明一次**（值取自 `ChatWorkspace.vue` 的同名规则），并在 README 记录「与宿主类同名，改动需双向同步」。
  4. 新增 `src/frontend/activate.ts`：

     ```ts
     activate(ctx) {
       if (ctx.host !== 'web') return        // VS Code 目前没有文件浏览屏（现状一致）
       ctx.contributions.screen('files', FilesPage)
       ctx.contributions.slot('header-actions', FilesEntryButton, { id: 'files-entry' })
     }
     ```

  5. `src/frontend/index.ts` + `extension.json`（`hosts: ["web"]`；`backend` 字段由 Task 4.1 补）。
  6. **复制并调整**测试：
     - `FilePreviewDialog.test.ts`、`filePreview.test.ts` → 原样复制（仅改 `BASE` 路径常量）；
     - `packages/features/src/screens/screens.test.ts` 中 4 条 `FilesScreen` 用例（`FilesScreen opens files/dirs …`、`FilesScreen hides the native picker entry …`、`FilesScreen keeps only the name column on narrow screens` 等）→ 复制；
     - `packages/features/src/capabilities.wiring.test.ts` 中 `FilesScreen` 的 2 条 capability 用例 → 复制；
     - `broca-web/frontend/src/views/__tests__/files.view.test.ts` → 复制为新 `FilesPage.test.ts`（把 `useRoute/useRouter` mock 换成 `path` prop + fake navigation port）。
  7. 新增 `activate.test.ts`：① `host: 'web'` 时注册 1 个 `screen('files')` + 1 个 `header-actions` 贡献；② `host: 'vscode'` 时**不注册任何贡献**；③ 点 📂 触发 navigation 到 `{ screen: 'files' }`。
- **预期产出**：`extensions/file-preview/`（`FilesScreen.vue` + `FilePreviewDialog.vue` + `filePreview.ts` + `FilesPage.vue` + `FilesEntryButton.vue` + `activate.ts` + `index.ts` + 6 测试）；`packages/features` 与 `broca-web/frontend/src` 无改动（删除在 3.5）。
- **验收标准**：
  - [ ] 迁移后文件页相关 `it` 数量 ≥ 迁移前（2 个组件测试 + `screens.test.ts` 的 4 例 + `capabilities.wiring.test.ts` 的 2 例 + `files.view.test.ts` 全部） — 验证: 两侧 json reporter 计数对比 — → G1
  - [ ] 深链 `/files?path=/abs/a.md` 打开即显示该文件所在目录的列表并弹出预览；点目录进目录、点「‹ 返回」回上级、保存后 SIZE/MODIFIED 刷新 — 验证: `extensions/file-preview/src/frontend/FilesPage.test.ts`（原 `files.view.test.ts` 的 3 条修复回归用例） — → G1
  - [ ] 扩展在 `host: 'vscode'` 下不注册任何贡献（VS Code 侧没有新增 📂、没有新屏） — 验证: `activate.test.ts::vscode_host_registers_nothing` — → G1
  - [ ] 📂 按钮的 `data-testid` / `aria-label` / 样式类与改造前一致 — 验证: `FilesEntryButton` 渲染断言 + 端到端脚本第 5 步 — → G1
  - [ ] `pnpm --filter @broca/ext-file-preview test` 与 `typecheck` 全绿 — 验证: 两条命令 exit 0 — `[enabling]` — → G1

#### Task 3.5: 宿主接线拆除与「功能残留」门禁

- **目标**：让三个功能在宿主侧**彻底消失**——不是「注释掉」而是删除导出、删除接线，并把「不得回流」变成门禁。这是 G2 的落点。
- **依赖**：Task 3.2, Task 3.3, Task 3.4
- **步骤**：
  1. **删除** `packages/features/src/components/screenshot/`（整目录）、`components/file/`（整目录）、`components/dialog/ChatSearchDialog.vue` 与 `chatSearchResults.test.ts`、`screens/FilesScreen.vue`。
  2. `packages/features/src/index.ts`：删掉对应导出块（`ScreenshotOverlay` / `useScreenshot` / `isUserCancellation` / `capture.*` / `geometry.*` 全套、`FilePreviewDialog` / `filePreview.*`、`ChatSearchDialog`、`FilesScreen`）。注意 `components/message/DiffDialog.vue` 依赖 `../file/filePreview.ts` 的 `fileBaseName` —— 在 features 内新建 `components/message/pathUtil.ts` 保留该实现（含单测），把 `DiffDialog.vue` 的 import 改过去，**避免 features 反向依赖扩展**。
  3. `packages/features/src/screens/ChatWorkspace.vue`：删掉 `ScreenshotOverlay` / `useScreenshot` 两个 import、`useScreenshot()` 解构块及其 docblock、模板里的 `<ScreenshotOverlay v-if=…>`；删掉 `showFilesEntry` prop、其默认值与 📂 按钮块。**保留** Task 1.3 加的 `<ExtensionSlot name="header-actions" />` 与 `<ExtensionSlot name="dialogs" />`。
  4. `packages/features/src/screens/useChatShell.ts`：删掉 `showFilesEntry` 选项与 `props.showFilesEntry`；删掉 `searchVisible` / `openSearch` 及其在 `action` 里的 `search` 回退分支（改为「无扩展处理器时静默 no-op」，即「扩展被停用」的语义）。
  5. `packages/features/src/components/dialog/dialog.test.ts`：删掉 2 条 `ChatSearchDialog` 用例（已在 3.3 复制走）。`packages/features/src/screens/screens.test.ts`：删掉 4 条 `FilesScreen` 用例与 `showFilesEntry` 相关断言。`packages/features/src/capabilities.wiring.test.ts`：删掉 2 条 `FilesScreen` 用例。
  6. `broca-web/frontend/src/views/Files.vue` **删除**；`broca-web/frontend/src/views/__tests__/files.view.test.ts` **删除**（已迁移）。
  7. `broca-web/frontend/src/router/index.ts`：`/files` 路由的 component 从 `() => import('@/views/Files.vue')` 改为 `() => import('@/views/ExtensionScreenRoute.vue')`。新建 `broca-web/frontend/src/views/ExtensionScreenRoute.vue`（~15 行）：读 `route.query.path` → `<ExtensionScreen name="files" :scope="{ path }" />`。
  8. `broca-web/frontend/src/views/Chat.vue`：删掉 `ChatSearchDialog` import 与 `<ChatSearchDialog …>` 块；`useChatShell(...)` 调用里删掉 `showFilesEntry: true`。
  9. `broca-vscode/src/webview/src/App.vue`：删掉 `ChatSearchDialog` import 与 `<ChatSearchDialog …>` 块。
  10. `broca-web/frontend/src/views/__tests__/chat.view.test.ts`：删掉 `ChatSearchDialog` stub、`searchVisible` 相关断言、`showFilesEntry === true` 断言；改为断言 `ChatSearchDialog` **不再**由宿主渲染（`findComponent({name:'ChatSearchDialog'}).exists() === false`）且 `#dialogs` 里存在 `ExtensionSlot`（`name="dialogs"`）。
  11. 新增门禁 `scripts/frontend/__tests__/no-feature-residue.test.mjs`：扫描 `packages/**`、`broca-web/frontend/src/**`、`broca-vscode/src/**`（排除 `*.test.ts` 与被允许的文档），断言以下符号**均不出现**：`ScreenshotOverlay`、`useScreenshot`、`ChatSearchDialog`、`FilePreviewDialog`、`FilesScreen`、`components/screenshot`、`views/Files.vue`。命中即失败并打印文件:行号。同时断言 `packages/**` 不含 `@broca/ext-` 的 import。
  12. 两端 `main.ts` 静态装配三个内置扩展（**本 Task 只做最小接线以便验证**，完整状态对账在 Task 5.1）：

      ```ts
      import screenshotExtension, { manifest as screenshotManifest } from '@broca/ext-screenshot'
      import filePreviewExtension, { manifest as filePreviewManifest } from '@broca/ext-file-preview'
      import messageSearchExtension, { manifest as messageSearchManifest } from '@broca/ext-message-search'

      const extensions = createExtensionHost({
        platform, navigation, host: 'web',
        vue: VueRuntime, ui: BrocaUIRuntime, features: FeaturesRuntime,
        screenHost: true,
      })
      await extensions.activate(screenshotExtension, screenshotManifest)
      await extensions.activate(messageSearchExtension, messageSearchManifest)
      await extensions.activate(filePreviewExtension, filePreviewManifest)
      ```

      VS Code `webview/src/main.ts` 同样三行，但 `host: 'vscode'`、`screenHost: false`（`file-preview` 的 `activate` 会在 `host !== 'web'` 时自行 return，这是双保险）。
  13. 本 Task 到此为止：**不跑全量门禁、不修迁移溢出**（这两件事归 Task 3.6），完成判据只有「`grep` 无残留 + 接线已拆 + 两端 `main.ts` 已装配 + 类型检查通过」。
- **预期产出**：features 侧净删除约 2900 行源 + 1300 行测试；`views/Files.vue` 与 `files.view.test.ts` 删除；`ExtensionScreenRoute.vue` + `pathUtil.ts` 新增；3 处宿主模板/逻辑收敛；新守卫 `no-feature-residue.test.mjs`；两端 `main.ts` 接线。**本 Task 不跑全量门禁**（归 3.6）。
- **验收标准**：
  - [ ] 宿主侧不再存在三项功能的任何实现或引用 — 验证: `grep -rn "ScreenshotOverlay\|useScreenshot\|ChatSearchDialog\|FilePreviewDialog\|FilesScreen" packages broca-web/frontend/src broca-vscode/src` 无输出 — → G2
  - [ ] 上述符号一旦回流即门禁红灯 — 验证: `scripts/frontend/__tests__/no-feature-residue.test.mjs` 用 fixture 目录注入 `ScreenshotOverlay` 字样并断言失败 — → G2
  - [ ] `/files?path=<abs>.md` 的 query 经 `ExtensionScreenRoute.vue` → `<ExtensionScreen :scope="{ path }" />` 一路传到 `FilesPage` 的 `path` prop（单测层面，不依赖真实浏览器） — 验证: `broca-web/frontend/src/views/__tests__/extensionScreenRoute.test.ts::query_path_reaches_extension_screen_scope` — → G1
  - [ ] VS Code webview 聊天页仍能打开搜索弹窗（由扩展提供），且没有出现 📂 与新屏 — 验证: `broca-vscode/src/webview/src/app.wiring.test.ts` 增补用例 + 端到端脚本第 8 步 — → G1
  - [ ] 两端宿主与 `packages/features` 均通过类型检查（删除导出后没有悬挂引用） — 验证: `pnpm typecheck:all` exit 0 — `[enabling]` — → G1

#### Task 3.6: 迁移后全量门禁、溢出修复与样式锁定

- **目标**：把「迁移是否真的零回退」变成可判定的绿/红，并**把「样式不回退」从人眼变成机器断言**（用户硬要求里唯一没有自动守护的部分）。
- **依赖**：Task 3.5
- **步骤**：
  1. 统一跑 `pnpm verify:static` → `pnpm test:all` → `pnpm verify:arch` → `pnpm verify:build`；记录每条命令的失败项。
  2. 修迁移带来的断言溢出（预期项：`broca-web/frontend/src/views/__tests__/chat.view.test.ts`、`broca-vscode/src/webview/src/app.wiring.test.ts`、`packages/features/src/capabilities.wiring.test.ts`、`packages/features/src/components/settings/settings.test.ts`、`packages/features/src/screens/settingsWorkspace.test.ts`）。**只改断言与 stub，不改产品代码**；若必须改产品代码，说明理由并回到对应 Task。
  3. **计算样式基线**：读 Task 3.1 步骤 11 采集、已提交在 **迁移前的主干**上的 `docs/visual-baseline/smoke/web-computed-styles.json`（它必须包含下列元素的下列属性，缺任何一个都要补采——补采必须在 `git stash` 掉 3.5 的删除后于旧代码上做）：
     - `[data-testid="open-files"]`：`display / width / height / padding / color / background-color / border-radius`
     - `[data-testid="files-screen"]`：`display / width / padding / font-size / grid-template-columns`
     - `[data-testid="chat-search-dialog"]`：`position / width / top / max-height`
     （基线 JSON 的格式：`{ "<元素>": { "<属性>": "<值>" } }`，由新用例读取并逐字段 `toBe`。）
  4. **新增 smoke 用例**（`broca-web/frontend/e2e/visual/smoke.spec.ts`）：
     - `smoke: files & search dialog computed styles`：`/files` 页与 `/chat` 页分别读取上述元素属性，与基线 JSON 逐字段比对；
     - `smoke: screenshot overlay`：`page.addInitScript` 里 stub `navigator.mediaDevices.getDisplayMedia` 返回一个假 `MediaStream`（或 `page.route` 拦截），`page.keyboard.press('Control+Shift+X')` → 断言 `[data-testid="screenshot-overlay"]` 可见（`ScreenshotOverlay.vue` 的根节点 testid）；再按 `Escape` 断言消失。**这条是「root 贡献真的挂到了页面上」的唯一真实页面证据**。
  5. 跑 `pnpm verify:coverage`，核对 `extensions/*/src/**` 的新阈值 60% 与 `packages/features` 的 70% 同时成立。
- **预期产出**：5 处测试断言更新；`docs/visual-baseline/smoke/web-computed-styles.json`；`smoke.spec.ts` 两条新用例；覆盖率核对记录。
- **验收标准**：
  - [ ] Web 端 `/chat` 与 `/files` 真实页面行为与改造前一致（🔍 可开、📂 可跳、弹窗可取内容），375/768/1440 三档无横向溢出、无 `console.error`、无 error toast — 验证: `pnpm verify:visual:web` 全绿 — → G1
  - [ ] 📂 按钮「搬出 ChatWorkspace 后样式不变」被计算样式锁定：`display / width / height / padding / color / background-color / border-radius` 7 个值与基线逐字段相同 — 验证: `smoke: files & search dialog computed styles` — → G1
  - [ ] 文件页与搜索弹窗的**布局**没有回退：`files-screen` 的 `display/width/padding/font-size/grid-template-columns` 与 `chat-search-dialog` 的 `position/width/top/max-height` 与基线逐字段相同（这两处是「功能全对、样式悄悄变窄/错位」的唯一拦截点） — 验证: 同一条 smoke 用例 — → G1
  - [ ] 截图 overlay 在真实页面按 `Ctrl+Shift+X` 后可见、`Escape` 后消失 — 验证: `smoke: screenshot overlay` — → G1
  - [ ] `pnpm typecheck:all`、`pnpm test:all`、`pnpm verify:arch`、`pnpm verify:build` 全绿 — 验证: 四条命令 exit 0 — `[enabling]` — → G2
  - [ ] `pnpm verify:coverage` 全绿（`extensions/*/src/**` 60% 与 `packages/features` 70% 同时成立） — 验证: 该命令 exit 0 — `[enabling]` — → G2

### Phase 4: 后端路由迁移（两个扩展的后端部分）

**目标**：让「功能专属」的后端路由真正住在扩展里，从而让「停用扩展 → 路由 404」可被观测。共享端点（`/files`、`/files/home`、`/files/complete`、`/files/raw`、`/files/upload`）**留在核心**。

**阶段验收标准**：
- [ ] `app/api/files.py` 不再包含 `preview_file` / `get_file_info` / `edit_file`；`app/api/session.py` 不再包含 `search_session_messages` / `get_search_filters` — 验证: `grep -n "def preview_file\|def get_file_info\|def edit_file" broca-web/backend/app/api/files.py` 与 `grep -n "def search_session_messages\|def get_search_filters" broca-web/backend/app/api/session.py` 均无输出 — → G2
- [ ] 启用两个扩展时 4 个 GET 端点 + 1 个 PUT 端点全部非 404；停用并重启后全部 404，而共享端点仍 200 — 验证: 可复制命令（启用态）：`for p in 'files/preview?path=/etc/hostname' 'files/info?path=/etc/hostname' 'files?path=/' 'session/s-1/messages/search?keyword=a' 'session/s-1/messages/search/filters'; do curl -o /dev/null -w "$p %{http_code}\n" "localhost:9001/api/$p"; done` 无 404；`curl -X PUT localhost:9001/api/files/edit -H 'content-type: application/json' -d '{"path":"/tmp/a.txt","content":"x"}'` 非 404。再 `PUT /api/extensions/{file-preview,message-search}` 关掉并重启 → 前四条中 `files/preview` / `files/info` / 两个 `messages/search` 全为 `404`、`files?path=/` 仍 `200` — → G2, G4
- [ ] 附件缩略图与输入框 @ 补全在扩展停用后仍工作（`/files/raw`、`/files/upload`、`/files/complete`、`/files`、`/files/home` 仍在核心） — 验证: 新增用例 `broca-web/backend/tests/test_files_core_endpoints.py::test_shared_endpoints_registered_without_any_extension`（扩展宿主加载 0 个扩展时，5 条共享路由都在 `app.routes` 里）+ 既有 `test_files_raw.py` / `test_files_upload.py` 全绿 — → G1

**并行执行图**：

```
Task 4.1 ──┐
           ├──→ （由 Task 6.1 收口）
Task 4.2 ──┘
```

> 二者文件集不重叠（不同扩展目录 + 不同 `app/api` 文件），可并行；都需要 Task 2.1 的 `ExtensionHost` 与 Task 3.1 的扩展目录骨架。

#### Task 4.1: file-preview 后端路由迁移

- **目标**：文件预览/编辑/信息的三个端点由 `extensions/file-preview/backend/extension.py` 提供，核心 `app/api/files.py` 只剩共享端点。
- **依赖**：Task 2.1, Task 3.1
- **步骤**：
  1. 新建 `extensions/file-preview/backend/__init__.py`、`backend/extension.py`：把 `preview_file`（含 `_PREVIEW_MAX_SIZE`、二进制/base64 分支）、`get_file_info`、`edit_file`（含 `FileEditRequest`）整段搬过来，`router = APIRouter()` 路径保持 `/files/preview`、`/files/info`、`/files/edit`（**不加** `/api` 前缀）。只 import 实际用到的模块。
  2. `app/api/files.py`：删除这三个端点及仅它们使用的辅助（`_PREVIEW_MAX_SIZE` 若 `raw` 也用则保留）。
  3. `extensions/file-preview/extension.json` 补 `"backend": { "entry": "backend/extension.py" }`。
  4. `broca-web/backend/tests/test_files_preview.py` **迁移**为 `extensions/file-preview/backend/tests/test_files_preview.py`：fixture 改为「装配核心 router + 该扩展 router」；新增 2 条：`test_route_absent_when_extension_disabled`（只装配核心 router → `GET /files/preview` 404）与 `test_mounted_under_api_prefix`（装配后路径为 `/api/files/preview`）。
  5. `grep -rn "files/edit\|files/info" broca-web/backend/tests` 检查是否有其他测试依赖被迁移的端点，一并迁移/更新。
  6. **pytest 收集（一条命令跑「核心 + 扩展」全部后端测试）**：扩展后端测试在 `extensions/<id>/backend/tests/`，不在 `broca-web/backend` 的 `testpaths` 里，必须显式收口：
     - 新建 `scripts/backend/run-pytest.mjs`：① `spawnSync('poetry', ['run','pytest','-q'], {cwd:'broca-web/backend'})`；② 对每个存在 `extensions/*/backend/tests/` 的目录，`spawnSync('poetry', ['run','pytest','-q','tests'], {cwd:'extensions/<id>/backend', env: {...process.env, PYTHONPATH: '<repo>/broca-web/backend'}})`；任一失败即整体非 0。
     - 根 `package.json` 增加 `"test:backend": "node scripts/backend/run-pytest.mjs"`，并把它加进 `verify:test`（`verify:test = pnpm test:all && pnpm test:backend`）。
     - 每个 `extensions/<id>/backend/tests/conftest.py` 里前置 `sys.path.insert(0, <repo>/broca-web/backend)`（**照抄** `broca-web/backend/tests/conftest.py` 的既有做法），使扩展测试能 `import app.*`。
- **预期产出**：`extensions/file-preview/backend/{__init__,extension}.py`、`app/api/files.py` 精简、`extension.json` 补 `backend`、迁移后的 `backend/tests/test_files_preview.py`（+2 用例）、`broca-web/backend/tests/test_files_core_endpoints.py`（新增）、`scripts/backend/run-pytest.mjs` + 根 `package.json` 的 `test:backend`。
- **验收标准**：
  - [ ] `GET /api/files/preview?path=<tmp>/notes.md` 在扩展装配后返回 200 且 `data.preview` 为文件内容（与迁移前逐字一致） — 验证: `extensions/file-preview/backend/tests/test_files_preview.py::test_text_preview_returns_content_and_mime` — → G1
  - [ ] 同一路径在扩展不装配时返回 404，且核心 `/api/files` 列表端点仍 200 — 验证: 同文件 `::test_route_absent_when_extension_disabled` — → G2
  - [ ] 二进制 `encoding=base64`、超大文件 `truncated/message` 的行为与迁移前完全一致 — 验证: 该文件剩余原用例全绿（用例名不改） — → G1
  - [ ] `grep -n "def preview_file\|def get_file_info\|def edit_file" broca-web/backend/app/api/files.py` 无输出 — 验证: 该命令 — `[enabling]` — → G2
  - [ ] 扩展侧后端测试**真的被收集**（不是「全绿但从未运行」）：`pnpm test:backend` 的汇总里同时出现 `broca-web/backend/tests` 与 `extensions/file-preview/backend/tests` 两个套件的计数；把它临时改名后计数变 0 — 验证: 该命令输出对比（演练后恢复） — `[enabling]` — → G4

#### Task 4.2: message-search 后端路由迁移

- **目标**：消息搜索的两个端点由 `extensions/message-search/backend/extension.py` 提供，且首次为该端点补上后端回归测试（现状 `broca-web/backend/tests/` 里没有搜索相关用例）。
- **依赖**：Task 2.1, Task 3.1
- **步骤**：
  1. 新建 `extensions/message-search/backend/__init__.py`、`backend/extension.py`：把 `search_session_messages` 与 `get_search_filters` 整段搬过来，`router = APIRouter()` 路径保持 `/{session_id}/messages/search` 与 `/{session_id}/messages/search/filters`；装配时由 host 统一加 `/session` 前缀 —— 该前缀能力**已在 Task 2.1 就绪**（`ExtensionBackendManifest.prefix` + `host.load()` 里的 `include_router(..., prefix=manifest.prefix)`），本 Task 只写 `extension.json`：`"backend": { "entry": "backend/extension.py", "prefix": "/session" }`。
  2. `app/api/session.py`：删除这两个端点（及其仅用到的 import，若仍被其他端点使用则保留）。
  3. 核对路由顺序：核心 router 里 `/{session_id}`、`/{session_id}/agents`、`/{session_id}/messages` 与扩展的 `/{session_id}/messages/search` 段数不同，不会互相吞；用一个用例显式锁定（`GET /session/{id}/messages` 仍 200 且不被 search 路由截获）。
  4. 新增 `extensions/message-search/backend/tests/test_search.py`：
     - `test_search_returns_matching_messages`（沿用 `app/api/session.py` 里 `get_message_service().search_messages` 的语义：关键词/类型/发送者/工具/排序/分页）；
     - `test_filters_returns_tool_names`；
     - `test_limit_is_capped_at_200`；
     - `test_search_route_lives_in_extension`（不装配扩展 router 时 `GET /session/{id}/messages/search` 返回 404，而 `/session/{id}/messages` 仍 200）；
     - `test_core_messages_route_not_shadowed_by_extension_route`。
     - 需要 mock `get_session_service()` / `get_message_service()`（参照现有 `tests/test_session_messages_total.py` 的做法，不连真实 DB）。
- **预期产出**：`extensions/message-search/backend/{__init__,extension}.py`、`extension.json` 的 `backend.prefix`、`app/api/session.py` 精简、1 个后端测试文件（5 用例）。
- **验收标准**：
  - [ ] 装配后 `GET /api/session/{id}/messages/search?keyword=a` 返回 200 且结构与迁移前一致（`messages/total/skip/limit`）；`filters` 返回 `tool_names` — 验证: `extensions/message-search/backend/tests/test_search.py::test_search_returns_matching_messages` / `::test_filters_returns_tool_names` — → G1
  - [ ] 不装配扩展时两个 search 端点 404，而 `/session/{id}/messages` 与 `/session/{id}/turns` 仍 200 — 验证: `::test_search_route_lives_in_extension` + `::test_core_messages_route_not_shadowed_by_extension_route` — → G2
  - [ ] `limit=500` 被截到 200（与迁移前 `min(limit, 200)` 一致） — 验证: `::test_limit_is_capped_at_200` — → G1
  - [ ] `grep -n "def search_session_messages\|def get_search_filters" broca-web/backend/app/api/session.py` 无输出 — 验证: 该命令 — `[enabling]` — → G2

### Phase 5: 外部扩展运行期加载 + 启停面板

**目标**：让「第三方扩展不重编宿主即可接入」与「用户可启停扩展」这两件用户可直接感知的事成立。

**阶段验收标准**：
- [ ] 往 `broca-web/frontend/public/extensions/` 放入一个手写 IIFE 扩展并把目录名写进 `index.json`，刷新页面即出现该扩展贡献的按钮；把它从 `index.json` 删掉再刷新即消失，全程无 console error、无 error toast — 验证: 编号步骤 18–19（端到端脚本） — → G3
- [ ] 设置页「扩展」tab 列出全部扩展（内置 + 外部），开关可切换、状态可读、失败原因可见；关掉「消息搜索」立即生效（🔍 消失），刷新后仍为关闭；后端不可达时**不会**把用户关掉的入口重新亮起来 — 验证: 编号步骤 9–14 + `broca-web/frontend/src/extensions/__tests__/state.test.ts::backend_unreachable_keeps_local_disabled_state` — → G2
- [ ] `hostApi`（`apiVersion`）不匹配的扩展被标为 `failed: host api mismatch`，**不注入脚本**，宿主仍渲染聊天页且 `[data-testid="open-search"]` / `[data-testid="open-files"]` 仍在 — 验证: 编号步骤 20 + `loader.test.ts::host_api_mismatch_skips_injection` — → G3
- [ ] 一个从没见过本仓库的开发者，只读 `docs/extensions-development.md` + 跑 `pnpm gen:extension`，能把一个新扩展从零跑到「页面上出现它的按钮」 — 验证: 按文档走一遍（5.4-AC3） — → G3

**并行执行图**：

```
Task 5.1 ──→ Task 5.2 ──→ Task 5.3 ──→ Task 5.4
```

> **不是并行**：5.2 的第 5 步消费 5.1 产出的前端扩展状态（`useWebExtensions()` / `setEnabled`），5.1 未完成时 5.2 的「点开关后入口 300ms 内消失」无法实现；5.3 的 fixture 脚本用 5.1 的 loader 契约与 5.2 的面板做端到端观察；5.4 的「5 步新增流程」必须与 5.3 的 `gen-extension.mjs` 实际行为一致。

#### Task 5.1: Web 运行期加载器 + 宿主状态对账

- **目标**：让 Web 能在运行时发现、校验、注入、激活、停用外部扩展，并与后端的启用状态对账；任何失败都只影响那一个扩展。
- **依赖**：Task 1.2, Task 1.3, Task 2.2
- **步骤**：
  1. 新建 `broca-web/frontend/src/extensions/globals.d.ts`：**只声明一个符号** `window.__brocaExtensionGlobals?: { vue; ui; features; protocol }` + `window.__brocaExtensionHost?`（全部 optional）。不再声明 `window.Vue` / `window.BrocaUI` / … 这些名字（本计划全局只有一套名字，见总体方案 §1）。
  2. 新建 `broca-web/frontend/src/extensions/globals.ts`：

     ```ts
     export interface BrocaRuntimeGlobals {
       vue: typeof import('vue'); ui: typeof import('@broca/ui')
       features: typeof import('@broca/features'); protocol: typeof import('@broca/protocol')
     }
     export function ensureSharedGlobals(): BrocaRuntimeGlobals   // 只校验不动态 import；缺失即抛 'host runtime globals missing'
     export function bindSharedGlobals(g: BrocaRuntimeGlobals): void  // 幂等（??=），写入 window.__brocaExtensionGlobals
     ```
     **两端宿主都调用** `bindSharedGlobals`：Web `main.ts`（本 Task 步骤 5）与 VS Code `webview/src/main.ts`（Task 3.5 步骤 12 里一起做；漏了它，`activate` 的双实例校验在 VS Code 上恒真而失效）。

  3. 新建 `broca-web/frontend/src/extensions/loader.ts`：
     - `loadExternalExtensions(options)`：`base = import.meta.env.BASE_URL + 'extensions/'`（`options.baseUrl` 可覆盖）→ `fetch(base+'index.json')` → **网络失败 / 返回 HTML（nginx SPA fallback）/ JSON 解析失败一律视为「无外部扩展」**，只 `console.info`，不弹 toast；
     - 每个目录 `fetch(base+dir+'/extension.json')` → `parseExtensionManifest`；id 非法或重复 → 该条 `failed`，继续下一个；
     - **版本协商**：`manifest.apiVersion !== EXTENSION_API_VERSION` → `failed: 'host api mismatch (plugin X, host Y)'`，**不注入脚本**；
     - **能力预检**：`manifest.requires` 中任一 `platform.capabilities[name] !== true` → `unsupported`，不注入；
     - 停用列表中 → `disabled`，跳过注入；
     - 安装一次性握手 `window.__brocaExtensionHost = { register(id, module) {...} }`（每次加载前 reset 收集器；`id` 必须与 manifest 一致，否则 `failed: 'id mismatch'`）；
     - 若有 `manifest.style` → 注入 `<link rel="stylesheet" data-broca-extension-style="<id>">` 并等 `load`/`error`（CSS 失败只 warn，不阻断）；
     - 注入 `<script src=base+dir+entry async=false>`，等注册（默认 8000ms，`options.timeoutMs` 可注入）；`error`/超时 → `failed`；
     - 激活统一走 `extensionHost.activate(module, manifest)`（**与内置同一实现，不复制第二套**），首行断言 `ctx.vue === window.__brocaExtensionGlobals.vue`；
     - 日志前缀统一 `[broca-extension] <id> activated | failed: <reason> | disabled | unsupported`；
     - `bootstrapWebExtensions(...)` **永不 reject**。
  4. 新建 `broca-web/frontend/src/extensions/state.ts`：模块级单例 store（不引入 Pinia），并**导出组合式入口 `useWebExtensions()`**（后续 Task 5.2 的开关面板只依赖这个入口，不直接摸模块内部）：

     ```ts
     export function useWebExtensions() {
       return {
         states,                       // Ref<readonly ExtensionStateEntry[]>
         setEnabled,                   // (id: string, enabled: boolean) => Promise<void>
         reload,                       // () => Promise<void>
         syncFromBackend,              // () => Promise<void>
       }
     }
     ```
     `setEnabled(id, false)` → `extensionHost.setEnabled(id, false)`（撤销贡献）+ 写后端；`syncFromBackend()`（`GET /api/extensions` → 对 `enabled:false` 的扩展 `setEnabled(id, false)`，**失败时保持本地状态不变、不抛**）；`reload()` = `registry.clear()` → `states = []` → 重跑 loader。
  5. `broca-web/frontend/src/main.ts` 接线：

     ```ts
     import * as VueRuntime from 'vue'
     import * as BrocaUIRuntime from '@broca/ui'
     import * as BrocaFeaturesRuntime from '@broca/features'
     import * as BrocaProtocolRuntime from '@broca/protocol'
     import { bindSharedGlobals } from '@/extensions/globals'
     import { bootstrapWebExtensions } from '@/extensions/loader'

     bindSharedGlobals({ vue: VueRuntime, ui: BrocaUIRuntime, features: BrocaFeaturesRuntime, protocol: BrocaProtocolRuntime })
     // createExtensionHost / createBrocaPlugin / app.use / app.mount …
     void bootstrapWebExtensions({ platform, navigation, extensionHost: extensions, screenHost: true })
     void syncFromBackend()          // 异步对账，后端是真源
     ```

     > 内置三扩展在 `main.ts` 里**同步** `activate`（Task 3.5 已接），因此首屏不受网络影响；`syncFromBackend()` 只负责把「用户关掉的」再撤下来（关掉的内置扩展会有一次闪现，可接受并在文档写明）。
  6. `broca-vscode/src/webview/src/main.ts`：**不接** loader（webview 无 HTTP 源），只静态装配内置扩展 + 调用 `bindSharedGlobals(...)` —— 与改造前行为一致。
  7. 测试 `broca-web/frontend/src/extensions/__tests__/`：
     - `loader.test.ts`：① `index.json` 404 → 返回空且**不**抛、不打 error toast（spy `console.info`）；② 返回 HTML → 同上；③ `apiVersion` 不匹配 → `failed` 且 `document.querySelectorAll('script[src*=ext-id]')` 为 0；④ `activate` 抛错 → `failed` + `registry` 无残留 + 其余扩展仍 `active`；⑤ `requires` 里能力缺失 → `unsupported` 且不注入脚本；⑥ 握手 id 与 manifest 不符 → `failed: 'id mismatch'`；⑦ 脚本 404 → `failed`（用 `timeoutMs: 20` 缩短）。用例名固定为 `missing_index_json_is_not_an_error` / `html_instead_of_json_is_not_an_error` / `host_api_mismatch_skips_injection` / `activate_throw_is_isolated` / `script_404_marks_failed`。
     - `globals.test.ts`：`bindSharedGlobals` 幂等（二次调用不覆盖首次对象）；未绑定时 `ensureSharedGlobals()` 抛 `host runtime globals missing`；绑定后 `window.__brocaExtensionGlobals.vue` 与传入的模块对象**引用相等**。
     - `state.test.ts`：`sync_from_backend_deactivates_disabled_extension`（后端 `enabled:false` → `setEnabled(false)` 被调）；`backend_unreachable_keeps_local_disabled_state`（先本地关掉 → 让 `GET /api/extensions` 抛错 → 该扩展仍为关闭、入口仍隐藏、不抛）；`toggle_failure_rolls_back_switch` 的 store 侧（`PUT` 500 时 `states` 回到原值）。
  8. `broca-web/frontend/e2e/visual/smoke.fixtures.ts` 的 `apiPayload` 补 `/api/extensions`（返回三个内置扩展 + `enabled: true`），避免 smoke 拦截到未知路径。
- **预期产出**：`src/extensions/{globals.d.ts,globals.ts,loader.ts,state.ts}`、`main.ts` 接线、3 个测试文件、`smoke.fixtures.ts` 补一处。
- **验收标准**：
  - [ ] `index.json` 不存在、返回 HTML、或扩展脚本 404 时，页面仍渲染聊天页（`[data-testid="chat-workspace"]` 存在）、无 error toast、`console.error` 为空，只在 `console.info` 留一条说明 — 验证: `loader.test.ts::missing_index_json_is_not_an_error` / `::html_instead_of_json_is_not_an_error` / `::script_404_marks_failed` — → G3
  - [ ] `apiVersion` 不匹配时该扩展 `failed` 且**没有**注入 `<script>`；其余扩展仍 `active` — 验证: `loader.test.ts::host_api_mismatch_skips_injection` — → G3
  - [ ] 外部扩展 `activate` 抛错只让该扩展 `failed`，宿主与其余扩展不受影响 — 验证: `loader.test.ts::activate_throw_is_isolated` — → G3
  - [ ] 后端返回 `enabled:false` 的内置扩展在页面加载后被撤销（🔍/📂 消失、截图热键无效） — 验证: `state.test.ts::sync_from_backend_deactivates_disabled_extension` + 端到端脚本第 10–11 步 — → G2
  - [ ] 后端不可达时（`GET /api/extensions` 抛错）前端**保持本地已关状态**：用户关掉的扩展入口不会被重新点亮，且不抛、不弹 error toast — 验证: `state.test.ts::backend_unreachable_keeps_local_disabled_state` — → G2
  - [ ] `pnpm --filter frontend test` 与 `typecheck` 全绿 — 验证: 两条命令 exit 0 — `[enabling]` — → G3

#### Task 5.2: 设置页「扩展」面板 + 启停即时生效

- **目标**：用户能在 UI 里看到「有哪些扩展、是否启用、为什么失败」，并直接开关；开关状态由后端持有。
- **依赖**：Task 2.2, Task 5.1
- **依赖说明**：第 5 步消费 Task 5.1 产出的 `useWebExtensions()`（`states / setEnabled`）与 `extensionHost.states`，所以**不能与 5.1 并行**；不依赖 Task 1.1（`header-actions` slot 的开关效果由 5.1/3.6 的门禁覆盖，本 Task 不做 slot 相关断言）。
- **步骤**：
  1. `packages/features/src/components/settings/panels.ts`：`SettingsPanel` 联合追加 `'extensions'`（`SERVER_SETTINGS_PANELS` **不变** —— 扩展状态不属于 `configs.json`）。
  2. 新建 `packages/features/src/components/settings/ExtensionsPanel.vue`（纯展示 + emit，不直接发请求，沿用该目录其它 panel 的风格）：
     - props：`{ extensions: readonly ExtensionSummary[]; busy?: boolean }`；
     - emit：`toggle: [id: string, enabled: boolean]`、`reload: []`；
     - 列表每行：名称 / 版本 / 来源（`loading==='builtin'` → 「内置」，否则「外部」）/ `hosts` / `requires` / 状态徽标（`active` 绿、`disabled` 灰、`unsupported` 黄、`failed` 红 + 原因文本）/ `UiSwitch`；
     - 根元素 `data-testid="extensions-panel"`，空列表渲染「未发现扩展」；
     - 只使用 `@broca/ui` 的 `UiSwitch` / `UiButton` / `UiTable` / `UiTag`（`UiTable` 已确认存在于 `packages/ui/src/primitives/data/`，直接用，不要再写「若有」）与 `--broca-*` token；**不引入** Element Plus。
  3. `packages/features/src/components/settings/SettingsPanels.vue`：在 `<UiTabs>` 内追加 `<UiTabPane name="extensions" label="扩展">`，内含 `<slot name="extensions-extra" />` 与 `<ExtensionsPanel …>`；新增对应 props/emits 透传。
  4. `packages/features/src/screens/SettingsWorkspace.vue`：转发 `#extensions-extra` slot；`packages/features/src/screens/useSettingsWorkspace.ts` 的 `savePanel` 增加 `'extensions'` 的分支处理（`if (panel === 'client' || panel === 'extensions') return`，因为扩展启停不走 `savers`）。该文件用的是 `Record<ServerSettingsPanel, …>` 穷尽性检查，加分支后 `vue-tsc` 必须仍 0 error。
  5. 宿主接线（两端都要，因为面板共用；**开关的乐观更新与失败回弹都写在这一步**）：
     - `broca-web/frontend/src/views/Settings.vue`：调用 `listExtensions` op 取列表，接 `toggle`：
       ```ts
       async function onToggle(id: string, enabled: boolean) {
         const previous = extensions.find(e => e.id === id)?.enabled ?? true
         applySwitch(id, enabled)                       // 乐观更新 UI，开关立刻改到新值
         try {
           const r = await setExtensionEnabled({ extensionId: id, enabled })
           await useWebExtensions().setEnabled(id, enabled)   // 前端即时生效（撤销/恢复贡献）
           if (r.restartRequired) toast.info('后端扩展路由变更需重启服务生效')
         } catch (e) {
           applySwitch(id, previous)                    // 失败回弹到原值
           toast.error(`切换失败：${errorMessage(e)}`)
         }
       }
       ```
     - `broca-vscode/src/webview/src/App.vue`：**唯一落点就是这里**（设置页由共享 `SettingsWorkspace` 渲染，`App.vue` 是它的宿主）。同样两个 op（`passthrough` 已自动转 HTTP，无需写 bridge 代码），同样走「乐观更新 → 成功则 `extensionHost.setEnabled` → 失败回弹 + toast」；VS Code 无 loader，`states` 取自 `extensionHost.states`。**不要**在 `SettingsWorkspace` 里再开一条 props 通道。
  6. `packages/features/src/index.ts` 导出 `ExtensionsPanel`；`packages/protocol` 的 `ExtensionSummary` 类型被 panel 复用（`import type`）。
  7. 测试：
     - 新增 `packages/features/src/components/settings/extensions.test.ts`：渲染 3 行、状态徽标文案、`failed` 显示原因、点开关 emit `toggle` 带正确参数、空列表文案；
     - 新增 `extensionToggle.test.ts`（同目录）：`ExtensionsPanel` + 一个 fake 宿主 store 组合，断言「关掉 → `setEnabled(id,false)` 被调用一次 → 贡献消失」；
     - `packages/features/src/components/settings/settings.test.ts` / `broca-web/frontend/src/views/__tests__/settings.view.test.ts` / `screens/settingsWorkspace.test.ts`：更新 tab 数量/名称断言（6 个 tab）。
- **预期产出**：`ExtensionsPanel.vue`、`panels.ts`、`SettingsPanels.vue`、`SettingsWorkspace.vue`、`useSettingsWorkspace.ts`、Web `views/Settings.vue`、VS Code 宿主、2 个新测试 + 3 处测试更新。
- **验收标准**：
  - [ ] 设置页「扩展」tab 列出全部扩展，每行显示名称/版本/来源/状态；`failed` 的行显示失败原因文本 — 验证: `packages/features/src/components/settings/extensions.test.ts` 全绿 + 端到端脚本第 9 步 — → G2
  - [ ] 点某扩展的开关后 300ms 内该扩展的入口从聊天页消失（🔍 / 📂 / 截图热键），刷新页面后仍为关闭 — 验证: `extensionToggle.test.ts::toggling_off_removes_entry_immediately` + 端到端脚本第 10–14 步 — → G2
  - [ ] 开关只写后端真源：`PUT /api/extensions/{id}` 被调用一次，响应 `restartRequired: true` 时页面提示需重启；失败（500）时开关回弹并 toast 错误 — 验证: `extensionToggle.test.ts::toggle_failure_rolls_back_switch` — → G2
  - [ ] VS Code 设置页同样出现「扩展」tab，且切换开关不报错（`passthrough` op 走 HTTP） — 验证: 端到端脚本第 9 步在 VS Code 重复 + `broca-vscode/src/webview/src/shell/settingsWiring.test.ts` 增补 — → G2
  - [ ] `pnpm verify:static` 与 `pnpm test:all` 全绿（含 6 tab 的既有断言更新） — 验证: 两条命令 exit 0 — `[enabling]` — → G1

#### Task 5.3: 扩展脚手架 + 外部扩展端到端证明

- **目标**：让「写一个新扩展」与「证明外部扩展真的能跑」都有可重复的机械路径，而不是靠手工抄 6 个配置文件和口口相传（文档编写见 Task 5.4）。
- **依赖**：Task 5.1, Task 5.2
- **步骤**：
  1. 新建 `scripts/frontend/gen-extension.mjs <id> --name=<中文名> [--root=<dir>] [--external]`：生成 11 个文件（`extension.json`、`package.json`、`tsconfig.json`、`vite.config.ts`、`vitest.config.ts`、`README.md`、`src/frontend/env.d.ts`、`src/frontend/index.ts`、`src/frontend/activate.ts`、`src/frontend/activate.test.ts`、`backend/extension.py`（占位，可选））。**后端占位文件是 `backend/extension.py` 而不是 `src/backend/extension.py`**（`src/` 在部署时被 `--exclude 'src'` 排除，见总体方案 §1）。目录已存在 → `exit 1` 且**不覆盖**；成功后打印后续三步（`pnpm install` → `pnpm --filter @broca/ext-<id> build` → `pnpm build:extensions`）。`--external` 时 `loading: "external"`、`entry: "./index.js"`。
  2. 根 `package.json` 增加 `"gen:extension": "node scripts/frontend/gen-extension.mjs"`。
  3. guards 用例 `scripts/frontend/__tests__/gen-extension.test.mjs`：临时 `--root` 下生成 → 断言 11 个文件存在、`extension.json` 可被 `parseExtensionManifest` 解析、`package.json` 的 `name`/`scripts` 齐全、重复生成失败且不改文件（用 mtime 或 `git status --porcelain` 断言）。
  4. **外部扩展 fixture**：新建 `broca-web/frontend/e2e/extensions/fixtures/hello-external/{extension.json,index.js}`（**手写纯 JS、无构建**、`loading: "external"`、`apiVersion: 1`、`entry: "./index.js"`；`index.js` 里 `window.__brocaExtensionHost.register('hello-external', { activate })`，`activate` 里用 `ctx.contributions.slot('header-actions', () => ctx.vue.h('button', { 'data-testid': 'hello-ext', onClick: () => ctx.notify('info', 'hello from extension') }, 'Hello'))`）。
  5. 新建 `broca-web/frontend/e2e/extensions/external.spec.ts`（Playwright，独立 `vite.config`/port，复用 `smoke.fixtures.ts` 的 `installSmokeRoutes` / `mockSocketConnect` 手法）：在 `beforeAll` 把 fixture 拷进 `public/extensions/hello-external/` 并写 `index.json`，再 `buildSmokeBundle()` + `startSmokeServer()`；`afterAll` 清理。4 个用例：
     - `external_extension_contributes_ui_without_rebuilding_host`：页面出现 `[data-testid="hello-ext"]`，点击后出现 `hello from extension` toast，`console.error` 为空；
     - `removing_from_index_json_hides_ui`：改写 `index.json` 为 `{"extensions":[]}` + `reload()` → 按钮消失；
     - `api_version_mismatch_marks_failed`：把 fixture 的 `apiVersion` 改 999 → 按钮不出现，且 `GET /api/extensions` 之外没有任何未捕获错误；
     - `activate_throw_is_isolated`：把 `index.js` 的 `activate` 改成 `throw` → 按钮不出现，页面其余部分（聊天输入框、🔍、📂）仍工作。
  6. `scripts/frontend/verify-visual-web.mjs` **不纳入**该 spec（避免每次 `verify:visual:web` 都要构建外部扩展）；改为在根 `package.json` 增加 `"test:extensions:e2e": "node scripts/frontend/verify-extensions-e2e.mjs"`，并在 `verify:all` 里追加它（`verify:all = verify:static && verify:test && verify:build && verify:visual:web && verify:extensions:e2e`）。`verify-extensions-e2e.mjs` 只 `spawnSync` playwright 跑该 spec。CI 分档（PR 跑 `verify:all` / 本地只跑 `verify:static` + `verify:test`）写进 Task 5.4 的文档。
- **预期产出**：`gen-extension.mjs`、1 个 guards 用例、fixture（2 文件）、`external.spec.ts`（4 用例）、`verify-extensions-e2e.mjs`、根 `package.json` 3 处修改。
- **验收标准**：
  - [ ] `pnpm gen:extension demo --name "示例"` 后 `extensions/demo/` 含 11 个文件（后端占位在 `backend/extension.py`，不在 `src/backend/`）且 `extension.json` 通过校验；同名目录已存在时第二次执行 `exit 1` 且不改任何文件 — 验证: `scripts/frontend/__tests__/gen-extension.test.mjs` — → G3
  - [ ] 外部扩展在不重编宿主的前提下出现 UI 并可交互 — 验证: `broca-web/frontend/e2e/extensions/external.spec.ts::external_extension_contributes_ui_without_rebuilding_host` — → G3
  - [ ] 从 `index.json` 移除即消失，`console.error` 为空 — 验证: `::removing_from_index_json_hides_ui` — → G3
  - [ ] `apiVersion` 不匹配与 `activate` 抛错都只影响该扩展：按钮不出现，且聊天页仍渲染、`[data-testid="open-search"]` 与 `[data-testid="open-files"]` 仍在 — 验证: `::api_version_mismatch_marks_failed` + `::activate_throw_is_isolated` — → G3
  - [ ] `pnpm test:extensions:e2e` 通过且可在 CI 里独立运行（不污染 `public/extensions/`，跑完 `git status` 干净） — 验证: 该命令 + `git status --porcelain` — `[enabling]` — → G3

#### Task 5.4: 扩展开发文档与既有文档同步

- **目标**：把契约、两条接入路径、失败语义与安全边界写清楚，并让「后来者照着文档就能接一个新扩展」成立；同时把既有问答式文档里已经失效的描述改掉。
- **依赖**：Task 5.3
- **步骤**：
  1. **新建 `docs/extensions-development.md`**，独立小节覆盖（每节都要有可复制示例）：
     - 目录布局（`extensions/<id>/{extension.json,src/frontend,backend}`，**强调后端不进 `src/`**）与「`extensions/` 与 `examples/plugins/`（Broca 核心组件插件）不是同一套机制」的区分说明；
     - `extension.json` **字段表**（含 `apiVersion` / `loading` / `entry` / `style` / `requires` / `hosts` / `backend.entry` / `backend.prefix` 的语义与升级规则）；
     - 六个贡献点（`root` / `slot` / `screen` / `chatAction` / `component` / `theme`）+ `ExtensionDisposable` + 释放顺序（LIFO，`deactivate` 可选，组件卸载为最终清理）；
     - `ExtensionContext` API 表（`vue` / `ui` / `features` / `platform` / `navigation` / `notify` / `host`）；
     - 两条接入路径：**内置**（宿主静态装配，改动 `main.ts` 三行 + 两端根组件已有 `<ExtensionOutlet />`）与**外部**（`pnpm build:extensions` → 丢产物到 `public/extensions/` → 在 `index.json` 加目录名 → 刷新，无需重编宿主）；
     - 后端扩展：`backend/extension.py` 的 `router` / `startup()` / `shutdown()` 契约、`prefix` 语义、停用需重启；
     - 启停：`GET/PUT /api/extensions`、状态文件位置（与 `configs.json` 同目录的 `extensions.json`）、前端即时生效 / 后端需重启；
     - **安全边界**（同源、同权限、无沙箱；插件可读 DOM/发请求/覆盖任何 token；只允许可信来源；拒绝远程 URL）；
     - 失败隔离语义（`failed` / `unsupported` / `disabled` 三态）与日志前缀 `[broca-extension]`；
     - **唯一共享运行时符号 `window.__brocaExtensionGlobals = { vue, ui, features, protocol }`**（两端都绑定）与「禁止把 Vue 打进 bundle、不支持 code splitting」的说明；
     - 「新增扩展 5 步流程（优先用 `pnpm gen:extension`）」+ **CI 分档**（PR 跑 `pnpm verify:all`；本地开发只跑 `pnpm verify:static` + `pnpm verify:test`，因为 `verify:all` 额外包含外部扩展构建与 Playwright）。
  2. **同步既有文档**：
     - `docs/frontend-extension-development.md`：加一节「何时用 slot / token / 运行时扩展」的选择表，并把依赖方向改成 `protocol → ui → features → extensions → app`；
     - `docs/clients.md`：「对话页截图（快捷键）」改写为「Web / VS Code 截图（内置扩展 `extensions/screenshot`，默认启用，可在设置 → 扩展里关闭）」；
     - `docs/architecture.md`：模块表新增 `extensions/`、`app/extensions/`、`src/extensions/` 三行；
     - `docs/frontend-migration-map.md`：三个功能的归属从 `packages/features` 改为 `extensions/*`。
- **预期产出**：`docs/extensions-development.md`（11 节）+ 4 处既有文档同步。
- **验收标准**：
  - [ ] `docs/extensions-development.md` 中 `apiVersion` / `loading` / 六个贡献点 / 释放顺序 / 两条接入路径 / 后端契约 / 启停 / 安全边界 / 单实例约定 / CI 分档 **各有独立小节**且含可复制示例 — 验证: `grep -c "^## \\|^### " docs/extensions-development.md` 与该文件的小节清单逐项核对 — `[enabling]` — → G3
  - [ ] 文档里的「5 步新增流程」与 `pnpm gen:extension` 实际行为一致（文件集 11 个、命令、`index.json` 由 `build:extensions` 自动维护） — 验证: 按文档从零走一遍到外部扩展出现在页面上（一条命令不改） — → G3
  - [ ] 文档写明的共享符号与代码一致：`grep -n "__brocaExtensionGlobals" docs/extensions-development.md` 命中的名字与 `broca-web/frontend/src/extensions/globals.ts`、`globals.d.ts`、`packages/features/src/extensions/host.ts` 里使用的**完全相同**（不存在 `window.Vue` 之类第二种写法） — 验证: `grep -rn "window.Vue\|window.BrocaUI\|window.BrocaFeatures\|window.BrocaProtocol" docs packages extensions broca-web broca-vscode` 无输出 — → G3
  - [ ] 既有文档不再把三项功能指向 `packages/features` — 验证: `grep -rn "packages/features/src/components/screenshot" docs packages README.md` 无残留，且 `docs/clients.md` 的截图小节已指向 `extensions/screenshot` — `[enabling]` — → G2
  - [ ] 四份既有文档（`frontend-extension-development.md` / `clients.md` / `architecture.md` / `frontend-migration-map.md`）都已更新，无一处仍写旧归属 — 验证: `grep -rn "screenshot\|FilesScreen\|ChatSearchDialog" docs/clients.md docs/architecture.md docs/frontend-migration-map.md` 逐行人工确认归属正确 — `[enabling]` — → G2

### Phase 6: 端到端目标验收

**目标**：证明用户最初那句话真的成立，而不只是任务都做完了。

**阶段验收标准**：
- [ ] 端到端脚本 23 步全部按预期观测到结果，每条 G# 都有实际证据（命令输出 / 用例名 / 截图） — 验证: 本任务的验收记录 — → G1, G2, G3, G4

**并行执行图**：

```
Task 6.1（依赖全部实现任务）
```

#### Task 6.1: 端到端目标验收

> 这是本计划的收尾任务，依赖全部实现任务。它的 AC 就是「目标契约」里的 G#，**不允许改写成任务清单的复述**。

- **目标**：逐条走一遍目标契约，把「AC 全绿」升级为「目标成立」。
- **依赖**：Task 1.1–1.3, 2.1–2.3, 3.1–3.6, 4.1–4.2, 5.1–5.4
- **步骤**：
  1. 按「端到端验收脚本」23 步逐条执行；每步记录实际输出（命令原文 + 结果、截图存 `docs/visual-baseline/extensions/`）。
  2. 逐条填写 G1–G4 的实际观测结果，附证据链接/命令输出。
  3. 任何一条 G# 不成立 → 回到对应任务修复，**不得在此处把 AC 改成「已知问题」**。
  4. 把验收记录写入 `reports/extensions-platform-acceptance.md`（仓库既有 `reports/` 约定），含每条 G 的证据与「哪些 AC 守护了它」。
- **预期产出**：`reports/extensions-platform-acceptance.md` + 截图证据目录。
- **验收标准**：
  - [ ] G1：Web 与 VS Code 上三项功能行为与改造前逐项一致，`pnpm verify:visual:web` 全绿（含 `smoke: screenshot overlay` 与 `smoke: files & search dialog computed styles`），迁移后用例数 ≥ 迁移前（附两侧计数截图） — 验证: 端到端脚本第 4–8 步 + `pnpm verify:visual:web` — → G1
  - [ ] G2：关闭任一内置扩展后其入口/弹窗/页面与后端路由全部消失（`curl` 404、UI 观测），重新开启后恢复且跨重启保持；后端不可达时按本地状态渲染 — 验证: 端到端脚本第 10–17 步 — → G2
  - [ ] G3：手写外部扩展不重编宿主即出现 UI；移除即消失；版本错配与 `activate` 抛错都被隔离 — 验证: 端到端脚本第 18–20 步 + `external.spec.ts` — → G3
  - [ ] G4：扩展贡献的 API 可访问；停用并重启后 404，核心路由不受影响；**生产安装布局下三个内置扩展都被发现** — 验证: 端到端脚本第 13、15、16 步 + 第 21–23 步 — → G4

## 风险与应对

| 风险 | 影响 | 应对策略 |
|---|---|---|
| **插件 bundle 打入第二份 Vue** | 组件渲染不更新、`inject` 失效，且无报错，极难排查 | 三层防护：①`external: ['vue','@broca/ui','@broca/features','@broca/protocol']` + `output.globals`；②`build-web-extensions.mjs` 产物断言（无 Vue 运行时符号 / 无 `import ` 语句 / 体积上限）；③运行期硬校验 `ctx.vue === window.__brocaExtensionGlobals.vue`，不一致即 `failed`；两端宿主都必须 `bindSharedGlobals()`，否则该校验形同不存在 |
| **root 贡献静默不渲染（`ExtensionOutlet` 没有挂载点）** | 截图 overlay 在真实页面永不出现，而 `activate.test.ts` / `useChatShell.test.ts` 全部照绿——最贵的返工被推到最后一刻 | Task 1.3 显式要求两端根组件（Web `App.vue`、VS Code webview `App.vue`）挂载 `<ExtensionOutlet />`，并配 `app.wiring.test.ts`（注册 root 贡献 → 宿主挂载树里出现该节点）；真实页面另由 Task 3.6 的 `smoke: screenshot overlay`（stub `getDisplayMedia` + 按热键 → 断言 overlay 可见）兜底 |
| **前后端启停状态不一致（后端路由 404 / 前端仍显示入口）** | 用户关掉扩展后，后端已 404 但前端入口还在，点了静默无反应 | 明确定义降级语义并写成用例：`syncFromBackend()` **失败时保持本地状态不变、不抛、不弹 toast**；「后端不可达 + 本地已关」时入口仍隐藏（`state.test.ts::backend_unreachable_keeps_local_disabled_state`）；「后端不可达 + 本地未关」时入口保留但点击可能静默失败——这是**已知且可接受的降级**，写进 `docs/extensions-development.md` |
| **回滚演练污染真实环境** | 演练 `install.sh` 会改写 `~/.broca`，把用户正在运行的生产实例搞坏，且难以还原 | 所有安装演练一律用 `HOME=/tmp/broca-install-sandbox sh scripts/install.sh`（安装脚本的 `BROCA_HOME="${HOME}/.broca"` 使 `HOME` 重定向即可整体沙箱化），演练后 `rm -rf` 沙箱；AC 里显式断言「演练前后真实 `~/.broca/web/extensions` 的 mtime 不变」；端到端脚本第 17 步的「移走扩展目录」演练后必须 `git checkout` 恢复 |
| **插件停用后残留贡献（幽灵覆盖）** | 插件已禁用但 component token 仍是插件实现 / 主题仍在 / slot 仍有内容，且无报错 | 全部贡献点返回 `ExtensionDisposable`；`removeExtension` 按 LIFO 释放；`component()` 快照 `ComponentRegistry.get` 后恢复；`theme()` 走 `unregisterTheme`；`registry.test.ts` 有「停用后 `get()` 回到 `undefined`」用例 |
| **迁移窗口双份代码导致的红树** | 任何人（含 CI/并行分支）在 `3.1→3.5` 窗口 pull 到不可编译的树 | 禁止 `git mv`；3.2/3.3/3.4 只复制不改宿主；Phase 3 明确「不做逐 Task 全量门禁」；每个迁移 Task 带「`packages/features` 仍能 tsc / 无改动」的护栏 AC |
| **门禁覆盖缺口（以为覆盖、实际没覆盖）** | `extensions/` 代码绕过 `any` / token / 测试隔离约束，绿灯失真 | `verify-arch.mjs` 追加 `extensions` 到 `APPS`**并单独新增 `any` 循环**；`verify-ui-tokens.mjs` 的 `scanRoots` 追加 `extensions` 且 `walk` 跳过 `node_modules`/`dist`；两条负数用例证明规则真的生效 |
| **VS Code webview 打包 workspace 扩展包失败** | `pnpm build:vscode` 红，或 webview 缺扩展导致截图/搜索回归 | 假设 A2 必须**前置验证**：Task 3.1 步骤 10 的 5 行 spike（`broca-vscode` 里 import `@broca/ext-screenshot` 并 build），失败则在 Phase 3 改为「VS Code 也静态内联源码」的退路（在 3.5 记录决策） |
| **`showFilesEntry` / `searchVisible` 公开 API 删除引发宿主回归** | 宿主模板/测试引用旧字段，编译或运行时红 | 3.5 一次性删除并同步更新 4 处宿主/测试；`useChatShell.test.ts` 保留「无扩展时 `search` 静默 no-op」的用例作为新契约 |
| **`/files` 路由仍在但扩展被停用** | 用户看到「空页」 | `ExtensionScreen` 无贡献时渲染带返回按钮的占位面板（`data-testid="extension-screen-missing"`），端到端脚本第 11 步显式验收该画面 |
| **覆盖率阈值因代码搬迁而变红** | `verify:coverage` 失败 | `extensions/*/src/**` 单独阈值 60%；`packages/features` 保持在 70% 但分子分母同时下降（测试一起迁走）；执行后跑一次 `pnpm verify:coverage` 核对 |
| **FastAPI 路由顺序/前缀冲突** | `/session/{id}/messages` 被 search 路由截获，或 `/files/preview` 404 | 扩展 router **不带** `/api` 前缀，由 host 统一 include；`test_core_messages_route_not_shadowed_by_extension_route` 显式锁定 |
| **`/files/preview` 停用后聊天附件回退失效** | 用户点附件无反应 | 该处代码本来就有 `catch` 空实现并在注释里写明「Degrades silently when preview is unavailable」；端到端脚本第 15 步之后仍验证附件缩略图（`/files/raw`）返回 200 且消息卡片仍显示缩略图 |
| **install.sh 未同步扩展 / 扩展根目录算错导致生产三功能全失** | 生产安装后功能消失（最坏情况）；或后端去 `~/.broca/extensions` 找不存在的目录，前端 UI 全在而后端 404 | 两件事一起守：①Task 2.1 用 `resolve_extensions_root()` 纯函数确定性区分 dev / 生产布局，并有 3 条 pytest 覆盖三种情况；②Task 2.3 专项落 rsync + `gen_backend_env.py` 写 `BROCA_EXTENSIONS_DIR`，AC 要求「`.env` 里的值」与「`settings.extensions_root` 实际输出」**一致**（只验字符串不够）；③端到端脚本第 21–23 步在沙箱生产布局下真跑一次 |
| **`extensions/<id>/src/backend/` 与 `backend/` 两套布局并存** | `rsync --exclude 'src'` 会把后端扩展同步成空目录，生产环境后端路由全 404，而 dev/pytest 全绿 | 唯一布局：后端一律 `extensions/<id>/backend/`（与 `extension.json` 的 `backend.entry` 自洽）；`gen-extension.mjs` 生成的占位也是 `backend/extension.py`；`docs/extensions-development.md` 显式写明「后端代码不许放 `src/`」 |
| **后端测试写在 `app/tests/` 导致漏收集** | `poetry run pytest tests -q` 只收 `broca-web/backend/tests/`，新用例一条都没跑，却拿到「全绿」 | 所有后端测试（含 fixture）一律落 `broca-web/backend/tests/`；门禁命令不带路径参数（`poetry run pytest -q`）；扩展侧测试由 `pnpm test:backend` 显式收集，并有「改名后计数变 0」的负例 AC |
| **smoke 门禁因新增 `/api/extensions` 拦截失败** | `verify:visual:web` 红 | `smoke.fixtures.ts` 的 `apiPayload` 同步补该路径（Task 5.1 步骤 8） |
| **`public/` 被 `.gitignore` 忽略，误以为要入库产物** | 产物被误提交或丢失 | 文档与脚本写明「产物不入库，只由 `build:extensions` 生成」；`git status` 校验项列入 AC |

## 未解决的问题

无（加载形态、后端迁移范围、文件页粒度、开关真源四项已与用户逐条确认）。

执行期需要确认但不阻塞开工的点：
1. **VS Code 扩展包静态 import 的构建可行性（假设 A2）** —— 已在 Task 3.1 步骤 10 安排 5 行 spike（迁移任何功能之前）。若失败，退路是「VS Code 侧不 import workspace 包，而是由 `broca-vscode` 的 tsconfig paths + vite alias 直接引用 `extensions/*/src/frontend/index.ts`」，需在 3.5 记录决策与实际做法。
2. **外部扩展的 `@broca/features` 暴露面** —— 本计划允许 `window.__brocaExtensionGlobals.features` 全量暴露（含 store）。若执行者认为风险偏高，可在 Task 5.1 收紧为一个显式白名单对象（`{ stores: {...}, navigation: {...} }`），但必须同步更新 `docs/extensions-development.md` 与 fixture 扩展。
3. **停用内置扩展时的首屏闪现** —— 采用「先按 manifest 默认同步激活、再按后端状态撤销」的策略，被停用的扩展会有一次闪现。若执行者/用户认为不可接受，可改为「阻塞 `GET /api/extensions` 后再 mount」，代价是首屏多一次网络往返；两种方案在 Task 5.1 里都能落地，执行时择一并写进文档。
