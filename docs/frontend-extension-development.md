# 前端扩展开发指南（Task 5.3）

> 面向后续开发者：所有命令都在**仓库根**执行。完整删除/替换清单见 [迁移对照表](frontend-migration-map.md)；构建与回滚口径见 [客户端文档](clients.md)（环境变量与回滚两节归 Task 4.4，本文不重复）。

## 0. 四条不变量

1. 依赖方向只能 `@broca/protocol` → `@broca/ui` → `@broca/features` → `extensions/*` → app；共享包不得反向依赖 Vue/Pinia/axios/vscode/平台 API。
2. 协议表是 REST / socket / webview channel 的**唯一事实源**；app 只调用 `platform.apiClient.call(op, params)`，不写后端路径字面量。
3. 禁止 Element Plus、`el-*` 标签、`ElMessage|ElMessageBox`、显式 `any`、未登记 channel；`pnpm verify:arch` 默认全仓 error。
4. 每个 bug 修复必须带失败→通过回归用例；测试与生产隔离（fake home / mock 传输，不读真实 `~/.broca/`、不占真实端口）。

## 1. 先选扩展点（选择规则来自计划 §状态与屏幕复用）

| 需求 | 用哪个 | 不要做什么 |
|---|---|---|
| **布局差异**（某页多一个 banner、message 区域额外按钮、Crew toolbar） | **slot**：`ChatWorkspace` 的 `header/banner/left/right/dialogs/message-actions/turn-footer/diff-viewer`，动态 `tool-${name}`；`SettingsWorkspace` 的 `*-extra`；`CrewWorkspace` 的 `#crew-toolbar` | 不要复制整块屏幕到 app 或新增平台专用屏幕 |
| **平台原生能力**（VS Code diff editor / 原生选择器 / 语音） | **注册表 token**：`DiffViewer`/`AudioInput`/`FilePicker`/`Feedback`/`SessionPanel`/`HostActions`，在 `createBrocaPlugin({ components })` 注册 | 不要在共享组件里 `import 'vscode'` 或写平台分支；token 列表不可私增 |
| **能力有无**（按钮是否显示） | **CapabilityGate** + `PlatformContext.capabilities`：`nativeAudio`/`nativeFilePicker`/`treeView`/`diffEditor`/`clipboard` | 不要用 `<button v-if="platform === 'vscode'">`，能力位由平台上下文声明 |
| **通用 UI / token** | 直接用 `@broca/ui` 的 `Ui*` 与 `TOKEN_NAMES` 中的 `--broca-*` CSS 变量 | 不要新增 Element Plus 或本地同款组件 |

### 何时用 slot / 运行时扩展 / 组件 token

这张表回答「我要加的东西到底该放哪」，按**从小到大**排列：

| 想要的东西 | 用哪个机制 | 放哪里 | 例子 |
|---|---|---|---|
| 某页多一个按钮/横幅/浮层 | **slot 贡献点**（`ctx.contributions.slot`） | `extensions/<id>/src/frontend/`，或 core 组件里的 `<ExtensionSlot :name>` 渲染位 | 聊天页右上角的 🔍（`header-actions`）、📂 |
| 一整个页面/弹窗/热键+遮罩 | **运行时扩展**（`screen` / `dialogs` 槽 / `root`） | `extensions/<id>/`（清单 + 入口 + 可选后端 router） | 截图、消息搜索、文件预览页 |
| 替换平台原生实现 | **组件 token**（`component(token, impl)`，token 只能来自 `COMPONENT_TOKENS`） | app 的 `createBrocaPlugin({ components })` 或扩展 | VS Code 的 `DiffViewer` / `AudioInput` |
| 换个配色/主题 | **`theme()` 贡献点** | `extensions/<id>/` 或 app 的 `themes` 参数 | 自定义主题 |
| 平台是否具备某能力 | **能力位**（`PlatformContext.capabilities` + `<CapabilityGate>`） | 平台适配层 | `nativeAudio` / `clipboard` |

判断口诀：**能进 `extensions/` 的产品功能就别进 `packages/features`** —— 放进去意味着它不能再被关掉，
而「关掉即消失」正是扩展平台存在的意义（G2）。完整契约见 [扩展开发指南](extensions-development.md)。

### 能力位的声明与消费（显式约定）

**规则**：能力位由**平台上下文声明**（`PlatformContext.capabilities`），由**插件自动派生**，业务代码**不要**再传一遍。

- 声明点：每个平台的 `create*Platform()` / `create*HostBridge()` 里给出 `capabilities` 对象（Web 见 `broca-web/frontend/src/platform/index.ts`，VS Code webview 见 `broca-vscode/src/webview/src/platform/capabilities.ts`）。
- 派生点：`createBrocaPlugin()` 读取 `platform.capabilities` 生成 `CapabilityGate` 的 provider —— 因此 `app.use(createBrocaPlugin({ platform, navigation }))` 之后，`<CapabilityGate :requires="'nativeAudio'">` 立即正确，**无需**在插件参数里重复 `capabilities`。
- 为什么这样约定：能力位有两个来源会立刻失配（宿主真实能力 / 插件参数覆盖）。把唯一来源固定在平台上下文，才能保证「入口可见性」与「端口是否真的可用」永远同源；R3.2 的 I15/I16 缺陷就是插件未派生导致能力位恒为 false。
- 决策表：

  | 场景 | 写法 |
  |---|---|
  | 平台声明能力 | 在 `PlatformContext.capabilities` 里写 |
  | 组件按能力显示/隐藏 | `<CapabilityGate :requires="'diffEditor'">` |
  | 需要读能力值做逻辑分支 | `usePlatform().capabilities.diffEditor` |
  | 插件装配 | `createBrocaPlugin({ platform, navigation, components?, themes? })`（**不要**再传 `capabilities`） |

示例（插件装配，两端入口已是这个形状）：

```ts
import { createBrocaPlugin } from '@broca/features'
app.use(createBrocaPlugin({
  platform,                    // PlatformContext：Web 或 webview 适配层构造
  navigation,                  // NavigationPort：屏幕只 emit navigate({screen, params})
  components: { DiffViewer: MyNativeDiff },  // 仅六个 token
  themes: [myTheme],           // 可选，见 §5
  // 不传 capabilities：插件从 platform.capabilities 自动派生（见上一节约定）
}))
```

## 2. 新增 REST op

1. 在 `packages/protocol/src/operations/rest.ts` 的 `restOperations` 增加描述符：

   ```ts
   getExample: {
     method: 'GET',
     path: '/example/${exampleId}',
     silent: false,
     bindings: { http: true, passthrough: true }, // 或 channel: webViewChannel('<uplink 名>')
   },
   ```

2. 同一个文件里补齐 `RestParamsMap.getExample`（入参）与 `RestResponseMap.getExample`（响应类型）；`AllOpsMapped` / `NoExtraOps` 编译期断言会强制两张映射表覆盖所有 op。入参/响应类型放 `packages/protocol/src/types/`，不要在 app 内重复定义。
3. 绑定选择：`passthrough: true` 表示 webview 直接以 op 名发信封；`channel: webViewChannel('xxx')` 表示复用已有上行 channel；`httpOnly: true` 表示 Web-only（登录等），VS Code 不登记上行。
4. 两端调用点只写 `await usePlatform().apiClient.call('getExample', { exampleId })`；新增 op 会被 `generateContractTests()` 自动纳入成功/错误/超时/错误码/绑定用例，无需手写逐 op 测试。
5. 重新生成并校验清单（第一条会写 `docs/inventory/`，只在确认新 op 后执行）：

   ```bash
   pnpm inventory:gen
   pnpm verify:inventory
   pnpm verify:test
   ```

## 3. 新增 webview channel / socket 事件

1. 在 `packages/protocol/src/operations/events.ts` 用 `uplink<T>()` / `downlink<T>()` 声明，名字即 channel 名；载荷类型必须在 `packages/protocol/src/types/` 声明且无显式 `any`。下行事件用 `extensionToWebViewChannels`，上行请求用 `webViewToExtensionChannels`。
2. 若新 channel 承载 REST op，在 `rest.ts` 用 `webViewChannel('<name>')` 绑定，避免两处字符串漂移。
3. 上行 panel channel（非 REST）必须在宿主侧提供 handler（`broca-vscode/src/extension/bridge.ts` 的 `HostOverrides` 与 `chatWebView.ts` 的 panel overrides）；否则生成契约用例会以 `UNKNOWN_OP` 失败。
4. 刷新清单并跑守卫：

   ```bash
   pnpm inventory:gen
   node scripts/frontend/gen-protocol-inventory.mjs --check
   pnpm verify:arch
   pnpm verify:test
   ```

   `verify:arch` 会扫描 `postMessage({ type: '…' })`、`message.type === '…'` 与 switch case 的字面量，未登记名直接失败；动态订阅只能用已登记的 `crew:<session_id>` 形式。

## 4. 新增组件 / 修改 token

1. 纯展示控件放 `packages/ui/src/primitives/**`（命名 `UiXxx.vue`），在对应 `index.ts` 导出；业务组件放 `packages/features/src/components/**` 并从 `packages/features/src/index.ts` 导出。样式只用 `tokens.css` 中已有的 `--broca-*` 变量。
2. 新增 token：同时改 `packages/ui/src/tokens/tokens.ts` 的 `TOKEN_NAMES`、`tokens.css` 的声明，以及三个主题 CSS（`light.css`/`dark.css`/`vscode-follow.css`）。生成器与漂移检查：

   ```bash
   node scripts/frontend/gen-ui-theme-css.mjs --check
   pnpm verify:arch
   ```

   如需重建生成物，运行 `node scripts/frontend/gen-ui-theme-css.mjs`（会写 `theme-css.generated.ts`）。
3. 组件测试放同目录 `Xxx.test.ts`，jsdom + `@vue/test-utils`；根 vitest 配置已统一加载。`@broca/ui` 不得引用 store/API/业务类型。
4. 验证：

   ```bash
   pnpm verify:test
   pnpm verify:static
   ```

## 5. 新增主题

- **第三方 / 应用级主题**（推荐，不改生成器）：提供 `ThemeDefinition`，随插件注册：

  ```ts
  const myTheme = {
    id: 'accent', label: 'Accent', colorScheme: 'dark' as const,
    extends: 'dark',
    css: ":root[data-broca-theme='accent'] { --broca-color-primary: #7c3aed; }",
  }
  app.use(createBrocaPlugin({ platform, navigation, themes: [myTheme] }))
  ```

  `registerTheme()` 校验 id/label/css/colorScheme 与继承链；`applyTheme('accent')` 只写 `data-broca-theme` 属性并注入 CSS，禁止内联 CSS 变量。

- **内置主题**（需要改生成器）：新增 `packages/ui/src/themes/<id>.css`，把 id 加入 `scripts/frontend/gen-ui-theme-css.mjs` 的 `ids`，再运行 `node scripts/frontend/gen-ui-theme-css.mjs` 与 `pnpm verify:static`。每个主题必须声明 `color-scheme`、不得用 `!important`，token 名必须在 `TOKEN_NAMES` 中。
- 首帧防闪烁由 app 入口负责（Web `index.html` / VS Code host 侧 `chatWebView.ts` 注入同一属性名）；共享层不碰 DOM。
- 主题切换回归由 Playwright 计算样式用例覆盖：`pnpm verify:visual:web`。

## 6. 平台适配（Web / VS Code webview）

1. 实现 `PlatformContext` 六个端口：`apiClient`、`realtime`、`storage`、`feedback`、`hostBridge`、`capabilities`。Web 实现 `broca-web/frontend/src/platform/*`，VS Code webview 实现 `broca-vscode/src/webview/src/platform/*`；Extension Host 侧只消费 `@broca/protocol` 的 bridge/envelope。
2. 装配入口只允许一个 `providePlatform()` / `createBrocaPlugin()` 调用点：Web `ensureWebPlatform()` + `webPlatformNavigation(router)`；webview `createWebviewApp()` + `createWebviewNavigation(screen)`。
3. 能力位在 create 时声明（Web：`nativeAudio/nativeFilePicker/treeView/diffEditor=false, clipboard=true`；webview 全 true），共享组件通过 `CapabilityGate` 消费。
   - **`createBrocaPlugin()` 不需要再传 `capabilities`**：插件从 `platform.capabilities` 自动派生 `CapabilityGate` 的 provider。历史上（Phase 4 前）三个 webview 入口都没有传，导致能力位恒为 false、原生附件/语音入口全部隐藏；R3.2 改为派生后由 `packages/features/src/capabilities.wiring.test.ts` + `broca-vscode/src/webview/src/platform/capabilities.test.ts` 双向锁定（声明为 true → 入口可见；plugin 未派生 → 用例失败）。
4. 新增宿主能力时先加 token 或 capability 位，再改平台实现；不得在共享包中 import 平台模块。
5. **输入框三个端口必须由宿主显式接线**（共享 `ChatInput` 只有一份实现，缺一个端口就是「按钮在、功能死」）：

   | 端口 | 宿主来源 | 缺失后的症状 |
   |---|---|---|
   | `:asr`（`hostBridge.asr`） | Web：`asrClient` + `audioRecorder`（浏览器采集 16k PCM）；VS Code：扩展 `startVoiceInput`（sox/ffmpeg 采集）→ `asrEvent` | 麦克风按钮点了没反应 |
   | `:attachment-adapter`（`hostBridge.uploadFile`） | Web：S3 直传 / 后端落盘；VS Code：webview 读 base64 → 扩展 `uploadFile` → `fileUploaded` | 📎 与**粘贴/拖拽**都不出现、不生效 |
   | `:draft-storage`（`platform.storage`） | 两端 `StoragePort` | 草稿不跨页面保留 |

   事件契约两端同源：宿主转发 `AsrEventPayload` 的 **payload**（`partial`/`final`/`error`/`status`），`final` 追加到输入框、`partial` 仅预览；另有宿主生命周期 `voiceInputStopped`/`voiceInputSupported`。回归由 `packages/features/src/components/input/chatInput.capabilities.test.ts`、`broca-web/frontend/src/views/__tests__/chat.view.test.ts`、`broca-vscode/src/webview/src/app.wiring.test.ts` 与真实页面 smoke（`e2e/visual/smoke.spec.ts` 的「粘贴图片」「点麦克风」两例）共同锁定。

   附件**回显**（消息卡片里的缩略图）也必须由宿主注入一个 API base，否则后端产出的相对地址在 `<img src>` 里 404：

   | 端口 | 宿主来源 | 缺失后的症状 |
   |---|---|---|
   | `createBrocaPlugin({ mediaBaseUrl })` | Web：`VITE_API_BASE_URL \|\| '/api'`（同源反代）；VS Code：`` `${initial.serverUrl}/api` ``（webview 是 `vscode-webview://` 源） | 缩略图破图（只剩文件名） |

   解析逻辑只有一份：`packages/features/src/components/message/mediaUrl.ts` 的 `resolveMediaUrl()`（`TurnCard` 缩略图与 `MessageItem` 预览共用）。它同时兜住历史数据里没带 `/api` 前缀的 `/files/raw?path=…`（旧后端产物），所以修 URL 不需要数据迁移。后端侧约定：`POST /api/files/upload` 与 `read_image` 的 local 媒体引用返回的 `url` 必须已经是可直接展示的 `/api/files/raw?path=…`（回归：`broca-web/backend/tests/test_files_upload.py`、`broca/tests/test_image_tool.py`、`mediaUrl.test.ts`、smoke `I16b`）。

   附件**放大预览**同样只有一份实现，宿主不需要接线：`packages/features/src/components/message/ImageLightbox.vue`（`Teleport` 到 `body`，`z-index 1150`）。`TurnCard` 的历史缩略图与 `MessageItem` 的图片附件都会打开它；哪些算图片、画廊序号如何映射由 `imageGallery.ts` 的 `isImageAttachment()` / `imageGallery()` 决定（MIME 优先，缺 MIME 时按扩展名兜底）。交互：点击放大、点图片在「适应屏幕 / 原始尺寸」间切换、多图 `←/→`、`Esc`/背景/关闭按钮退出、打开时锁页面滚动并在关闭后归还焦点。非图片附件仍走宿主 `previewFile`（Web 打开新标签、VS Code 打开编辑器），所以「点图片放大」不依赖宿主能力。回归：`imageLightbox.test.ts`、`mediaUrl.test.ts`、smoke `I16c`。
6. 验证：

   ```bash
   pnpm typecheck:all
   pnpm verify:static
   pnpm verify:test
   pnpm build:all
   ```

## 7. 验证命令速查

| 目的 | 命令 |
|---|---|
| 一次跑两端全部单测（根 vitest，含覆盖率阈值配置） | `pnpm verify:test` |
| 覆盖率阈值显式门禁（R3.4 起 exit 0；CI 中为非阻塞报告步骤） | `pnpm verify:coverage` |
| typecheck + lint + 架构扫描 + 清单一致性 + `format:check`（5 个工作区包，根 `.prettierrc`） | `pnpm verify:static` |
| 仅架构扫描 / 仅清单一致性 | `pnpm verify:arch` / `pnpm verify:inventory` |
| 视觉 + axe + console + 计算样式 | `pnpm verify:visual:web` |
| 完整门禁（静态 + 测试 + 构建 + 视觉） | `pnpm verify:all` |
| 协议清单 / 字段表 / 主题 CSS 生成物检查 | `node scripts/frontend/gen-protocol-inventory.mjs --check`、`node scripts/frontend/gen-settings-field-map.mjs --check`、`node scripts/frontend/gen-ui-theme-css.mjs --check` |

## 8. 回归测试与隔离约定

- 每个 bug 修复必须新增或更新一个能先失败、修复后通过的用例；用例名保留原有行为描述（尤其 C01–C14 与迁移前的断言）。
- 测试不得读真实 `~/.broca/`、不得监听真实端口；使用临时 fake home（`scripts/frontend/vitest-setup.mjs` 提供）与 mock 传输。`pnpm verify:arch` 静态扫描测试源码中的真实 home/端口字面量。
- 失败→通过记录与隔离证据见 `docs/inventory/phase5-test-isolation.md`（Task 5.1）与 `docs/visual-baseline/phase5-5.2-evidence.md`（Task 5.2）。
