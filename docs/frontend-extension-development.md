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
| **聊天页右侧栏多一块面板**（会话信息侧栏里的卡片） | **slot `right`**：渲染位在 `ChatInfoSidebar` 的 `.broca-chat-info__content` 里（Runner Status 之后、`#actions` 之前），scope = `{ sessionId, runnerAlive, refreshTick }`，见 `extensions/message-stats` | 不要往 `ChatInfoSidebar` 里再加一块产品面板（进了 `packages/features` 就关不掉） |
| **平台原生能力**（VS Code diff editor / 原生选择器 / 语音） | **注册表 token**：`DiffViewer`/`AudioInput`/`FilePicker`/`Feedback`/`SessionPanel`/`HostActions`，在 `createBrocaPlugin({ components })` 注册；**语音的 `AudioInput` 已由内置扩展 `extensions/voice-input` 实现**（扩展侧用 `ctx.contributions.component('AudioInput', …)`，不再由 app 注册） | 不要在共享组件里 `import 'vscode'` 或写平台分支；token 列表不可私增 |
| **能力有无**（按钮是否显示） | **CapabilityGate** + `PlatformContext.capabilities`：`nativeAudio`/`nativeFilePicker`/`treeView`/`diffEditor`/`clipboard`/`screenCapture` | 不要用 `<button v-if="platform === 'vscode'">`，能力位由平台上下文声明 |
| **通用 UI / token** | 直接用 `@broca/ui` 的 `Ui*` 与 `TOKEN_NAMES` 中的 `--broca-*` CSS 变量 | 不要新增 Element Plus 或本地同款组件 |

### 何时用 slot / 运行时扩展 / 组件 token

这张表回答「我要加的东西到底该放哪」，按**从小到大**排列：

| 想要的东西 | 用哪个机制 | 放哪里 | 例子 |
|---|---|---|---|
| 某页多一个按钮/横幅/浮层 | **slot 贡献点**（`ctx.contributions.slot`） | `extensions/<id>/src/frontend/`，或 core 组件里的 `<ExtensionSlot :name>` 渲染位 | 聊天页右上角的 🔍（`header-actions`）、📂；右侧栏的消息统计卡片（`right`） |
| 一整个页面/弹窗/热键+遮罩 | **运行时扩展**（`screen` / `dialogs` 槽 / `root`） | `extensions/<id>/`（清单 + 入口 + 可选后端 router） | 截图、消息搜索、文件预览页 |
| 替换平台原生实现 | **组件 token**（`component(token, impl)`，token 只能来自 `COMPONENT_TOKENS`） | app 的 `createBrocaPlugin({ components })` 或扩展 | VS Code 的 `DiffViewer`（app 注册）/ `AudioInput`（`extensions/voice-input` 注册） |
| 换个配色/主题 | **`theme()` 贡献点** | `extensions/<id>/` 或 app 的 `themes` 参数 | 自定义主题 |
| 侧栏里的一块「带标题卡片」 | **`@broca/ui` 原语 `<UiPanel>`**（标题 + `#actions` + 内容，形态由原语固定） | `extensions/<id>/src/frontend/`，`right` 槽里渲染 | 消息统计卡片（`extensions/message-stats`） |
| 面板要长得和内置面板不一样 | **覆写组件级 token `--broca-panel-*`**（12 个，全部是对基础 token 的别名） | 扩展自己的作用域选择器 | `--broca-panel-bg: var(--broca-color-info-soft)` |
| 平台是否具备某能力 | **能力位**（`PlatformContext.capabilities` + `<CapabilityGate>`） | 平台适配层 | `nativeAudio` / `clipboard` |

> 面板形态（底色、边框、圆角、标题栏、分隔线、内边距、动作区高度）**只有一份实现**：
> `packages/ui/src/primitives/data/UiPanel.vue`。不要复制 `ChatInfoSidebar` 的
> `.broca-chat-info__panel` 那套 CSS —— 那正是本计划要消灭的「逐条同值复制」。

判断口诀：**能进 `extensions/` 的产品功能就别进 `packages/features`** —— 放进去意味着它不能再被关掉，
而「关掉即消失」正是扩展平台存在的意义（G2）。完整契约见 [扩展开发指南](extensions-development.md)。

### `AudioInput` 组件 token 的完整契约（由 `extensions/voice-input` 实现）

**生效时机**：注册发生在扩展激活时（页面加载即可用）；**运行期撤销即时生效** —— `ComponentRegistry`
的 `register()`/`unregister()` 会 bump 内部 revision，`useComponentToken()` 返回的 `computed`
当场失效，所以「设置页关掉语音扩展 → 麦克风消失」**不需要刷新页面**（DOM 重渲染仍需一个 tick）。
`ws_router` 那侧同样即时：停用后后端把该扩展的 REST / WS 路由一并摘掉，`/api/asr/stream`
立刻 404（下一次请求即可见，无需重启后端）。

**挂载点**（核心侧唯一残留，`packages/features/src/components/input/ChatInput.vue`）：
`inject(BrocaRegistryKey, defaultRegistry)` + `useComponentToken(registry, 'AudioInput')`，有实现就
`<component :is="AudioInputImpl">` 挂载，没有就渲染 `data-testid="voice-hidden"` 占位。

| 方向 | 名字 | 类型 | 语义 |
|---|---|---|---|
| prop | `disabled` | `boolean`（默认 `false`） | 输入框禁用 / busy。`true` 时麦克风**不可点但仍渲染** |
| prop | `runnerAlive` | `boolean`（默认 `true`） | 会话 runner 是否在跑。`false` 时标题为「进程未运行」 |
| emit | `text` | `(chunk: string) => void` | final 文本或**已提交的残句**片段；消费方负责追加到输入框值 |
| emit | `recording` | `(recording: boolean) => void` | 录音状态；消费方据此「发送前先落残句」 |
| expose | `commitAndStop()` | `() => Promise<void>` | 先 emit 残句，再释放采集（submit / busy→idle 时调用） |
| expose | `stop()` | `() => Promise<void>` | **只**释放采集，幂等（卸载 / token 被撤销时调用） |

不可回退的 UX 约定（回归见 `extensions/voice-input/src/frontend/AudioInput.test.ts`）：

1. **按钮始终渲染**，不可用时 `disabled` + `title` 说明原因（不静默消失）。`title` 的五种取值：
   `进程未运行` / `当前环境不支持语音输入（未检测到可用音频采集）` / `当前环境不支持语音输入` /
   `点击开始语音输入` / `点击停止录音`。
2. 识别出错 → 状态条出现 `role="alert"` 文案 + ✕ 关闭；出错不会静默失败。
3. 卸载 / token 被撤销 → `stop()` **恰好调用一次**，之后不再 emit（否则浏览器麦克风常亮）。
4. **`stop()` 只释放采集，不许注销适配器订阅。** `adapter.onEvent()` 返回的 detach 是「永久退订」
   （Web 适配器里 `handler` 会被置 `null`，之后服务端事件全部静默丢弃）。订阅的生命周期 = 组件
   生命周期，只在 `onUnmounted` 退订一次。写在 `stop()` 里的后果是「停一次录音后，第二次点麦克风
   能进录音态但永远不出字」—— 这条踩过一次，回归用例是 `AudioInput.test.ts::a second recording
   session still receives recognition results`。
5. 采集层（`AudioRecorder`）的 `stop()` **必须真的 stop 掉 `MediaStream` 的 tracks**。只拆音频图、
   留着 live track 会让浏览器 tab 的录音指示一直亮着（用户看到的是「关掉了还在录音」）。麦克风
   权限按 origin 记住，重新 `getUserMedia` 不会重复弹窗。

> ⚠️ **消费方（`ChatInput`）必须在 `onBeforeUnmount` 里调用 `commitAndStop?.()` + `stop?.()`，
> 不能用 `onUnmounted`** —— Vue 在卸载子组件的同一步就把模板 ref 置 `null`，`onUnmounted` 里拿到的
> 是 `null`，清理会变成空操作（麦克风不释放）。这条踩过一次，已在代码注释与回归用例里锁定。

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

### 屏幕/槽的输入只有 `scope`（会话上下文也必须走这里）

`<ExtensionScreen :scope>` / `<ExtensionSlot :scope>` 用 `v-bind` 把对象摊成组件的 props，
**key 名对不上就等于没传**（扩展侧只会看到自己的缺省值，宿主侧测试全绿）。最典型的一课：
文件预览页的默认目录应该是「当前会话的 workspace」，但入口按钮、`screenRoute`、路由壳、
扩展页任何一环把 `session_id` 丢掉，用户看到的就是 uvicorn 进程 cwd 而不是项目目录 ——
workspace 是服务端字段，所以链路是「`session_id` 进 URL → `/api/files` 用
`Session.workspace` 换算」（`path` 缺省/`'.'` 时才生效，显式路径永远优先）。这类上下文的
回归**宿主侧也要断言一次**（见 `broca-web/frontend/src/views/__tests__/extensionScreenRoute.test.ts`），
扩展自己的用例看不出「宿主没传」。

同一个 `session_id` 还是**目录边界**：带会话时 `/api/files` 与 `file-preview` 扩展的
`/files/{info,preview,edit}` 都拒绝 workspace 之外的路径（403），workspace 根目录的
`parent_path` 为 null（「‹ 返回」自动禁用），`/api/files` 还会回 `root_path` 让面包屑只渲染
边界以内的部分。不带 `session_id` 的调用（聊天页附件预览、VS Code 宿主侧）完全不受影响 ——
边界是文件浏览页的收敛规则，不是这套 API 的鉴权。

## 2. 新增 REST op

> **先判断这个 op 该不该存在。** 协议表是**宿主所有**的封闭注册表：只有「两个 app 都要调、
> 且属于宿主自己的接口」才配一条 op。**扩展私有端点不要加 op** —— 用 `platform.http`
> 在扩展里直接打自己的后端（见 §6 的 `http` 端口）。加一条扩展私有 op 的代价是 7 处改动
> （`rest` + `events` + `signals` + 类型 + 两份清单 + 文档），`getSessionStats` 就是被这个
> 结构逼进去、后来又被 `platform.http` 替换掉的先例。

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

### 「声明处」与「消费处」（D8）

token 的**取值**只允许出现在声明处，组件的**样式**里不允许再写一遍默认值：

| | 文件 | 允许出现 | 不允许出现 |
|---|---|---|---|
| **声明处** | `packages/ui/src/tokens/tokens.css`、`packages/ui/src/themes/*.css` | 基础值（`1.25rem` / `#c8ccd4`）、必要的 `1px` 边框宽度、`rgba()`、`var(--vscode-*)` | — |
| **消费处** | `.vue` 的 `<style>`、`broca-web/frontend/src/**/*.css`、`extensions/*/src/**/*.css` | `var(--broca-*)`、`calc()`、白名单关键字（`transparent` / `currentColor` / `inherit` / `0` / 百分比） | `var(--broca-X, <fallback>)`、裸 hex / 裸 px |

```css
/* ✅ 消费处：只用 token */
.broca-card { color: var(--broca-color-fg); padding: var(--broca-space-2) var(--broca-space-3); }

/* ❌ 消费处：fallback 是死代码（tokens.css 必然已加载），只会掩盖 token 名写错 */
.broca-card { color: var(--broca-color-fg, #303133); }

/* ❌ 消费处：裸字面量 */
.broca-card { padding: 8px 12px; }
```

`packages/ui/src/index.ts → tokens/index.ts → import './tokens.css'` 保证任何宿主（Web / VS Code webview / 扩展）都加载了声明处，所以 fallback **永远不生效** —— 唯一作用是让 `--broca-color-muted` 这类拼错的 token 静默降级到某个看似合理的值。

### 局部变量：`--broca-local-*`

组件内部的私有 CSS 变量（只在某个组件的 CSS 规则树里传递，不属于语义色板/尺度）必须用 `--broca-local-<owner>-<name>` 前缀：

```css
/* ✅ 局部变量：不会与语义 token 混淆，校验器只检查命名格式 */
.broca-file-preview { --broca-local-file-preview-body-height: clamp(200px, calc(95vh - 200px), 760px); }
.broca-file-preview__code { height: var(--broca-local-file-preview-body-height); }

/* ❌ 局部变量误用语义前缀：看起来像语义 token，却不在 TOKEN_NAMES 里 */
.broca-file-preview { --broca-file-preview-body-height: clamp(200px, calc(95vh - 200px), 760px); }
```

校验器对 `--broca-local-*` 只校验命名格式 `/^--broca-local-[a-z0-9-]+$/`，不做「必须在 `TOKEN_NAMES` 里」的成员校验；其它 `--broca-*` 引用一律必须能在 `TOKEN_NAMES` 找到。

### 样式门禁：`verify-style-contract.mjs`（R1 / R2 / R3 / R4）

「消费处只用 token」不靠自觉，靠 `pnpm verify:static` 里的一道门禁：

```bash
node scripts/frontend/verify-style-contract.mjs   # 单独跑；verify:static 会自动跑它
```

| 规则 | 抓什么 | 放行什么 |
|---|---|---|
| **R1 `bare-color`** | `color` / `background*` / `border*` / `box-shadow` / `fill` / `stroke` / `outline*` 里的 `#rgb`、`#rrggbb`、`#rrggbbaa`、`rgb()`、`rgba()`、`hsl()`、`hsla()` | `var(--broca-*)`、`transparent`、`currentColor`、`inherit` |
| **R2 `bare-size`** | `font-size` / `padding*` / `margin*` / `gap` / `border-radius` / `line-height` 的值为裸 `<数字>px\|rem\|em`；**以及 `font:` 简写里的字号分量** | `var(--broca-*)`、`calc(var(--broca-…) * 1.5)`、百分比、`0`、无单位 `line-height` |
| **R2 `bare-font-family`** | `font:` 简写的 family 不是 `var(--broca-font-*)` | `var(--broca-font-sans)` / `var(--broca-font-mono)` |
| **R3 `inline-style`** | `<template>` 里的 `style="padding: 8px"` 一类内联裸值 | `style="--…"` 由 `verify-ui-tokens` 单独拦（那里是**禁止**的） |
| **R4 baseline ratchet** | 新增违规 | `scripts/frontend/style-baseline.json` 里的历史遗留 |

`font:` 简写与内联 `style` 单独成规则，是因为它们是这套约束仅有的两个**整条绕过**口子：

```css
/* ❌ R2 抓字号分量（family 也必须是 token） */
.title { font: 600 12px/1.4 var(--broca-font-sans); }

/* ✅ 仓库里通行的写法：字重 / 字号 / 行高 / 字体族全部 token 化 */
.title { font: var(--broca-font-semibold) var(--broca-text-sm) / 1.4 var(--broca-font-sans); }
```

```vue
<!-- ❌ R3：内联裸值同样计入「自己维护一份形状」 -->
<div style="padding: 8px" />

<!-- ✅ 写进 <style scoped>，用 token -->
<div class="xx-body" />
```

**R4 是 ratchet（只降不升）**：`baseline` 收录的是历史遗留，命中不报错，因此门禁第一天就绿、可以直接挂进阻塞 CI。想提升上限必须显式 `--force`，且会在 stderr 留下记录：

```bash
node scripts/frontend/verify-style-contract.mjs --update-baseline           # 只允许条目减少
node scripts/frontend/verify-style-contract.mjs --update-baseline --force   # 增加条目（欠债，需评审）
```

baseline 与 `verify-ui-tokens` **共用**同一个文件（按 `file` + `rule` + `text` 认条目，行号不参与），所以格式化重排不会让历史违规「复活」，两个脚本也各管各的条目。

### 什么时候用组件级 token / `@broca/ui` 原语

判据是**这个形状会不会被第二处需要**：

| 需求 | 做法 |
|---|---|
| 通用控件（按钮、输入、下拉、开关、对话框…） | 用 `@broca/ui` 的 `UiXxx`，别在业务组件里重画 |
| 「带标题栏的面板」（标题 + 动作区 + 内容） | 用 `@broca/ui` 的 `<UiPanel>`（结构由组件固定），**不要**照抄别处的面板 CSS |
| 想让面板长得不一样 | 在自己的作用域覆写组件级 token `--broca-panel-*`（见下），不要复制一份骨架 |
| 一次性布局（这个页面独有的栅格、间距） | 自己写，但只用 `var(--broca-*)` |
| 某个值只在这个组件内部传递 | `--broca-local-<owner>-<name>`（上一节） |

组件级 token（`--broca-panel-*`）是**对基础 token 的别名**：默认值都指向 `--broca-space-*` / `--broca-color-*` / `--broca-text-xs` / `--broca-font-semibold`，所以三套主题无需重复声明、随主题自动翻转。扩展的差异化就写在自己的选择器里：

```vue
<template>
  <UiPanel title="Message Statistics" data-testid="message-stats-card">
    <!-- 自己的内容；形态一行都不用写 -->
  </UiPanel>
</template>

<style scoped>
/* ✅ 只改自己那块面板的圆角与标题底色，内置面板不受影响 */
[data-testid='message-stats-card'] {
  --broca-panel-radius: var(--broca-radius-full);
  --broca-panel-title-bg: var(--broca-color-info-soft);
}

/* ❌ 复制 `ChatInfoSidebar.vue` 的面板骨架：以后两侧必须同步改 */
[data-testid='message-stats-card'] {
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg);
  display: flex;
}
</style>
```

> 上面这段 ✅ 示例**就是** `smoke: documented panel override snippet behaves as documented` 的输入
> （它把这段 CSS 原样注入真实页面，再量计算样式：圆角 `9999px`、标题底色 `rgb(244, 244, 245)`、
> 相邻内置面板仍是 `8px`）。改文档请同时改那条用例，否则会出现「文档说得对、代码不这么干」。
>
> 12 个可覆写的 token：`--broca-panel-bg` / `-border-color` / `-radius` / `-title-bg` /
> `-title-color` / `-title-border-color` / `-title-padding` / `-title-gap` / `-title-font-size` /
> `-title-font-weight` / `-body-padding` / `-actions-height`。它们**全部是对基础 token 的别名**，
> 所以三套主题不用重复声明；覆写其中一个不会牵动其它（这正是「只写差异化」的边界）。

### 曾经的病灶（已收敛）：`MessageStatsCard` 复制 `ChatInfoSidebar`

`extensions/message-stats/src/frontend/MessageStatsCard.vue` 曾经把 `.broca-chat-info__panel` /
`__panel-title` / `__panel-body` 的取值**逐条复刻**一份（同样的边框、圆角、`8px 10px` 的
padding、`12px` 标题字号、`600` 字重、`18px` 的图标按钮高度），靠注释约定「改一侧必须改另一侧」。
漏改不会报错，只会让三块面板慢慢长歪。

现在三块面板都由 `<UiPanel>` 渲染，扩展侧一行形态样式都不留，只剩自己的内容样式
（`.broca-msg-stats__row` 等）。这个「相等」由两条用例守着，别把复制贴回来：

- `smoke: ui-panel consumes panel tokens` —— 三块面板 14 个契约字段逐项等于契约表、彼此相等，
  切 dark 后 5 个随主题字段一起变、9 个不变；
- `smoke: extension can override panel tokens without forking core` —— 扩展覆写
  `--broca-panel-bg` / `--broca-panel-radius` 生效，且相邻内置面板不受影响。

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

1. 实现 `PlatformContext` **七个**端口：`apiClient`、`realtime`、`hostBridge`、`http`、`storage`、`feedback`、`capabilities`（`platform` 是平台标识，不是端口，`PlatformContext` 共 8 个成员）。Web 实现 `broca-web/frontend/src/platform/*`，VS Code webview 实现 `broca-vscode/src/webview/src/platform/*`；Extension Host 侧只消费 `@broca/protocol` 的 bridge/envelope。`http` 的契约见下一小节 —— 它是扩展取**自己的**数据的唯一出网通道，缺了它就只能改共享协议表。
2. 装配入口只允许一个 `providePlatform()` / `createBrocaPlugin()` 调用点：Web `ensureWebPlatform()` + `webPlatformNavigation(router)`；webview `createWebviewApp()` + `createWebviewNavigation(screen)`。
3. 能力位在 create 时声明（Web：`nativeAudio/nativeFilePicker/treeView/diffEditor=false, clipboard=true, screenCapture=getDisplayMedia 是否存在`；webview 除 `screenCapture` 外全 true），共享组件通过 `CapabilityGate` 消费。
   - **`createBrocaPlugin()` 不需要再传 `capabilities`**：插件从 `platform.capabilities` 自动派生 `CapabilityGate` 的 provider。历史上（Phase 4 前）三个 webview 入口都没有传，导致能力位恒为 false、原生附件/语音入口全部隐藏；R3.2 改为派生后由 `packages/features/src/capabilities.wiring.test.ts` + `broca-vscode/src/webview/src/platform/capabilities.test.ts` 双向锁定（声明为 true → 入口可见；plugin 未派生 → 用例失败）。
4. 新增宿主能力时先加 token 或 capability 位，再改平台实现；不得在共享包中 import 平台模块。
5. **输入框端口必须由宿主显式接线**（共享 `ChatInput` 只有一份实现，缺一个端口就是「按钮在、功能死」）：

   | 端口 | 宿主来源 | 缺失后的症状 |
   |---|---|---|
   | `:attachment-adapter`（`hostBridge.uploadFile`） | Web：S3 直传 / 后端落盘；VS Code：webview 读 base64 → 扩展 `uploadFile` → `fileUploaded` | 📎 与**粘贴/拖拽**都不出现、不生效 |
   | `:draft-storage`（`platform.storage`） | 两端 `StoragePort` | 草稿不跨页面保留 |

   **语音输入不是端口，是组件 token**（Phase 3 起）：`ChatInput` 只注入 `BrocaRegistryKey`，用
   `useComponentToken(registry, 'AudioInput')` 判断「有没有实现」，有就挂载、没有就渲染
   `data-testid="voice-hidden"`。实现由 `extensions/voice-input` 通过
   `ctx.contributions.component('AudioInput', …)` 注册，完整契约（props/emits/expose + UX 约定）
   见本文 §1「`AudioInput` 组件 token 的完整契约」与该扩展的 README。
   三条必须知道的推论：

   - **宿主必须往 `createBrocaPlugin` 传 `extensions`**（或直接传同一个 `registry`），否则
     `ChatInput` 用 `defaultRegistry` 兜底 —— 那只是单测用的空表，生产上表现为「扩展激活了但麦克风不出现」；
   - **停用扩展 = 撤销 token = 麦克风消失，无需刷新**：`ComponentRegistry` 的 register/unregister 会
     bump 内部 revision，`useComponentToken` 的 `computed` 立刻失效（回归：`chatInput.voiceToken.test.ts`
     的 `unregister removes mic without remount`）；
   - **`HostBridge.asr` 可选**：Web 不再实现它（ASR 客户端与采集器都在扩展里），VS Code 仍由扩展宿主
     提供原生采集，扩展的 `resolveAdapter()` 有桥用桥、无桥用自带 Web 实现，两端因此不装第二份麦克风。

   附件**回显**（消息卡片里的缩略图）也必须由宿主注入一个 API base，否则后端产出的相对地址在 `<img
   src>` 里 404：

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

### `http` 端口：扩展取**自己的**数据的唯一出网通道

> 契约：`packages/protocol/src/ports/http.ts`（纯函数 + 类型，零平台依赖）；两端适配器：
> `broca-web/frontend/src/platform/http.ts`、`broca-vscode/src/webview/src/platform/http.ts`
> 与宿主执行端 `broca-vscode/src/extension/api.ts`。

**为什么有它**：`apiClient.call('<op>')` 打的是**宿主所有的封闭注册表**
（`packages/protocol/src/operations/rest.ts`）。扩展要取一个自己的数据（会话统计 / 消息搜索 /
保存文件），就必须往那张共享表里塞一条 op —— 而一条扩展私有接口因此膨胀成 7 处改动
（`rest` + `events` + `signals` + 类型 + 两份清单 + 文档），`getSessionStats` 就是被这个结构逼进去的。
`http` 让扩展私有端点**归扩展自己**，共享协议表不再知道它。

**签名**（逐字来自 `packages/protocol/src/ports/http.ts`）：

```ts
interface HttpPort {
  request<T = unknown>(request: HostHttpRequest): Promise<T>
  get<T = unknown>(path: string, options?: HttpOptions): Promise<T>
  post<T = unknown>(path: string, body?: unknown, options?: HttpOptions): Promise<T>
  put<T = unknown>(path: string, body?: unknown, options?: HttpOptions): Promise<T>
  patch<T = unknown>(path: string, body?: unknown, options?: HttpOptions): Promise<T>
  delete<T = unknown>(path: string, options?: HttpOptions): Promise<T>
}

/** get/delete 的第 2 个参数、post/put/patch 的第 3 个参数 */
interface HttpOptions {
  /** 查询串；`null` / `undefined` 表示「这个过滤器没选」，会被丢掉（不发 `?k=null`）。 */
  readonly query?: Readonly<Record<string, string | number | boolean | null | undefined>>
  /** 默认 12000，夹取到 [1000, 12000]（上限的理由见下）。 */
  readonly timeoutMs?: number
  /** 失败不弹全局 toast（Web 生效，VS Code 无 toast 故忽略）。 */
  readonly silent?: boolean
}
```

`path` 是**相对宿主后端的路径**，**不带 `/api` 前缀**（宿主拼 baseURL）：Web 上
`get('/session/s1/stats')` 打的是 `GET /api/session/s1/stats`，VS Code 上是
`${serverUrl}/api/session/s1/stats`、由扩展宿主代为执行（Bearer 只存在于宿主侧）。非法形态由
`normalizeHostHttpRequest` 统一拒绝，两端同一条规则、同一段文案：绝对 URL、`//evil`、
含 `..` 段、含 `#`，以及非 GET/POST/PUT/PATCH/DELETE 的方法。

**三个可复制的例子**

1）会话统计 —— 下面是 `extensions/message-stats/src/frontend/MessageStatsCard.vue` 里
`fetchStats()` 的**逐字副本**（`scripts/frontend/__tests__/docs-http-example.test.mjs` 会比对
这段与真实源码，改一边不改另一边就红）：

```ts
async function fetchStats(): Promise<void> {
  const id = props.sessionId
  const http = platform?.http
  if (!id || !http) return
  loading.value = true
  try {
    stats.value = await http.get<SessionStats>(`/session/${id}/stats`, { silent: true })
  } catch {
    /* 静默：统计失败不影响聊天（迁移前的行为，保留旧值而不是清空） */
  } finally {
    loading.value = false
  }
}
```

失败要**静默**（保留旧值 + 复位 loading），10 秒轮询失败时尤其不能每 10 秒弹一次错。

2）消息搜索 —— `extensions/message-search` 的端点（`GET /session/{id}/messages/search`）：

```ts
const result = await platform.http.get<MessageSearchResult>(`/session/${id}/messages/search`, {
  query: { keyword, message_type: type || null, tool_name: tool || null, skip, limit: 50, order: 'desc' },
})
// 筛选下拉的来源是同一前缀下的另一个端点
const filters = await platform.http.get<SearchFilters>(`/session/${id}/messages/search/filters`)
```

3）保存文件 —— `extensions/file-preview` 的 `PUT /files/edit?path=…`（body 是 `{content}`）：

```ts
await platform.http.put<void>('/files/edit', { content }, { query: { path, session_id: sessionId } })
```

**错误语义**：失败一律抛 `HttpError`（`packages/protocol/src/ports/http.ts`），两端返回
**逐字段相同**的三元组 —— 判定逻辑只有 `readHttpWireResult` 一份实现：

| 字段 | 含义 |
|---|---|
| `code` | **业务码** = 后端信封的 `code`（后端允许 `HTTP 200 + code≠200`，所以状态码不足以判定成功）。没有信封时退化为传输层 `status` |
| `status` | **传输层状态码**（`200` = 请求到达；`404`/`500` = 后端应答）。请求根本没到后端时是 `0`（网络不可达 / 超时 / 被 CORS 拦下），此时 `code` 也是 `0` |
| `message` | 后端信封的 `msg`；后端没给时是确定性兜底文案：`status` 非 0 → `HTTP <status>`，`status` 为 0 → `request failed before reaching the host` |

```ts
import { HttpError } from '@broca/protocol'

try {
  await platform.http.get('/session/s1/stats')
} catch (error) {
  if (error instanceof HttpError && error.status === 404) return null   // 会话没了
  throw error                                                          // 其它错误照旧抛给宿主
}
```

非法请求（见上面的 path 规则）抛的是 `HttpError(400, 0, 'invalid http request: …')`：
`code=400`（请求在到达传输层之前就被拒），`status=0`。

**超时**：`timeoutMs` 默认 `12000`，并**夹取**到 `[1000, 12000]`（`HTTP_TIMEOUT_MS` /
`HTTP_TIMEOUT_MIN_MS`）。上限刻意小于 VS Code 的信封超时 15s（`packages/protocol/src/ports/envelope.ts`
的 `EnvelopeDispatcher.request`）—— 若允许 `timeoutMs >= 15000`，慢请求会同时踩到「宿主 HTTP 超时」
与「信封超时」两条计时器，错误可能是 `HttpError` 也可能是 `TIMEOUT`，那是不可测的 flake。夹到
12000 让 **HTTP 超时永远先触发**，于是「慢请求」这个场景只有一种可断言的结局。

**禁止裸网络**：`extensions/**` 里出现 `fetch(` / `axios` / `XMLHttpRequest` / `EventSource`
一律判失败，`pnpm verify:arch` 会以**文件路径**为违规项退出非零（`scripts/frontend/verify-arch.mjs`
的 `1-zero-network` 段）。`new WebSocket` 只有一个白名单：`extensions/voice-input/` —— ASR 是
流式协议，本端口明确不支持 WebSocket / 流式响应。

## 7. 第三方 API 与出网策略

**一问一答**：扩展要调第三方 API（飞书 / GitHub / 内部服务）怎么办？

> **走扩展自己的后端**（`backend/extension.py` 的 `router`，宿主统一挂在 `/api` 下），
> 前端只 `platform.http.get('/<你的前缀>/...')` 打自己的宿主。**不要**在浏览器里直接
> 打第三方域名。

三条理由，按重要性排序：

1. **CORS 不存在了**。浏览器直连第三方域名要过对方的 CORS 策略（多数不给你开），还要把
   token 暴露在页面里；走后端是服务端到服务端，没有 CORS，凭据留在**扩展自己的配置文件**
   （`extensions/<id>/configs.json`，`ctx` 读不到、前端 bundle 也读不到）。
2. **两端同一份语义**。VS Code webview 没有可用的网络身份（Bearer 只在扩展宿主手里），
   Web 同源代码虽然能自己 `fetch`，但那会让「同一份扩展代码在两端跑」当场破功 —— 端口
   本来就是为这件事存在的。
3. **可审计**。出网只发生在宿主后端，日志、超时、重试、限流都在一处；前端 bundle 里没有
   任何第三方 URL，`pnpm verify:arch` 也禁止裸网络（见 §6）。

先例：**`extensions/feishu-bridge`** —— 它在后端用 `lark-oapi` 建**出向 WebSocket 长连接**
收飞书消息，凭据在 `configs.json`，前端只查 `GET /api/feishu-bridge/status`。它连端口都不用，
因为方向是「服务端主动拉」；同理，需要调第三方 REST 的扩展应该在自己的 `backend/extension.py`
里 `httpx` 一次，再把结果以 `/api/<prefix>/...` 暴露给前端。

> **这层是约定，不是沙箱**：端口把目的地钉死为宿主后端 `/api`，但扩展仍是**同源同权限**代码
> —— 它能读 DOM、拿 token、发任何同源请求，`platform.http` 对 `/api` 也**全量开放**（连
> `DELETE /session/{id}` 这类破坏性端点都能打）。这是**已知且接受**的边界：本端口买到的是
> 一致性 + 可审计，不是安全隔离。完整的安全边界说明见
> [`docs/extensions-development.md`](extensions-development.md) §8。

## 8. 验证命令速查

| 目的 | 命令 |
|---|---|
| 一次跑两端全部单测（根 vitest，含覆盖率阈值配置） | `pnpm verify:test` |
| 覆盖率阈值显式门禁（R3.4 起 exit 0；CI 中为非阻塞报告步骤） | `pnpm verify:coverage` |
| typecheck + lint + 架构扫描 + 清单一致性 + `format:check`（5 个工作区包，根 `.prettierrc`） | `pnpm verify:static` |
| 仅架构扫描 / 仅清单一致性 | `pnpm verify:arch` / `pnpm verify:inventory` |
| 仅样式合约门禁（R1 裸颜色 / R2 裸尺寸含 `font` 简写 / R3 内联 style / R4 baseline ratchet） | `node scripts/frontend/verify-style-contract.mjs` |
| 仅 token 引用校验（未知 token / 死 fallback / 主题契约） | `node scripts/frontend/verify-ui-tokens.mjs` |
| 视觉 + axe + console + 计算样式 | `pnpm verify:visual:web` |
| 完整门禁（静态 + 测试 + 构建 + 视觉） | `pnpm verify:all` |
| 协议清单 / 字段表 / 主题 CSS 生成物检查 | `node scripts/frontend/gen-protocol-inventory.mjs --check`、`node scripts/frontend/gen-settings-field-map.mjs --check`、`node scripts/frontend/gen-ui-theme-css.mjs --check` |

## 9. 回归测试与隔离约定

- 每个 bug 修复必须新增或更新一个能先失败、修复后通过的用例；用例名保留原有行为描述（尤其 C01–C14 与迁移前的断言）。
- 测试不得读真实 `~/.broca/`、不得监听真实端口；使用临时 fake home（`scripts/frontend/vitest-setup.mjs` 提供）与 mock 传输。`pnpm verify:arch` 静态扫描测试源码中的真实 home/端口字面量。
- 失败→通过记录与隔离证据见 `docs/inventory/phase5-test-isolation.md`（Task 5.1）与 `docs/visual-baseline/phase5-5.2-evidence.md`（Task 5.2）。
