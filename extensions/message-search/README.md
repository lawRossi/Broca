# @broca/ext-message-search — 消息搜索

> 内置扩展（`loading: "builtin"`），随宿主一起编译：Web（`broca-web/frontend`）与 VS Code webview（`broca-vscode`）。
> 完整的扩展开发约定（`apiVersion` / `loading` / 六个贡献点 / 释放顺序 / 后端契约）见
> [`docs/extensions-development.md`](../../../docs/extensions-development.md)（Phase 5 建立，
> 过渡期看现存的 [`docs/frontend-extension-development.md`](../../../docs/frontend-extension-development.md)），
> 共享 UI 与能力位约定见 [`docs/frontend-extension-development.md`](../../../docs/frontend-extension-development.md)。

## 它做什么

聊天页右上角 🔍（`data-testid="open-search"`）→ 消息搜索弹窗：关键词 / Agent / 类型 / 工具
四个筛选，发送者/类型/内容预览/时间四列（时间列可切换新旧排序），服务端分页（桌面完整分页条、
移动端「上一页 / 页码 / 下一页」简洁条），点结果内联查看详情（友好视图 ↔ 原始 JSON），Esc 关闭。
**打开即搜索**（空关键词列出最近消息），筛选变化 **300ms 防抖**后再次搜索。

## 贡献点（`src/frontend/activate.ts`）

| 贡献点 | 位置 | 说明 |
|---|---|---|
| `slot('dialogs', SearchHost, { id: 'search-dialog' })` | `ChatWorkspace` 的 `#dialogs` 之后 | 弹窗本体。用**函数式组件**包一层：`<component :is>` 只接受组件定义，且 `opened` 必须每次渲染取最新值 |
| `chatAction('search', …)` | 聊天页头部 🔍 | 只负责把扩展持有的 `opened` 置 `true`，不拦截消息 |

两者都在 `registry.removeExtension('message-search')` 时一起撤销 —— 弹窗与 🔍 同时消失，
这是 `activate.test.ts::search_action_opens_dialog_and_is_revocable` 钉住的行为。

## 唯一允许的 store 耦合点

`SearchRoot.vue` 从共享 store 读「当前会话 / Agent 列表 / 是否移动端」：

```ts
import { useAgentStore, useChatStore } from '@broca/features'

const chat = useChatStore()
const agentStore = useAgentStore()
// sessionId ← chat.sessionId，agents ← agentStore.agents，mobile ← chat.isMobile
```

原因：宿主已经不再渲染这个弹窗，也就**没有 props 可以传**；会话/Agent 的单一事实源就在共享
store 里，读同一个 pinia 实例（宿主与扩展共用一份运行时）才能保证「切换会话后搜的是新会话」。
**除这三个只读字段外，本扩展不得再依赖任何 store**；新增依赖需要在本节说明理由。

## 与计划原文的两处偏差（Phase 2 评审后）

1. **不用 `ctx.features`**。计划 step 2 原文要求「用 `ctx.features` 暴露的 store」。Phase 2
   评审后 `ctx.ui` / `ctx.features` 变成**共享运行时的 getter**，只有运行时加载器补全之后才可读，
   内置扩展阶段读取会抛 `host runtime globals missing`。因此改为从 `@broca/features` **具名
   import**（`@broca/features` 在本包里是 devDependency）——语义相同（同一个 store 实例），
   且具名 import 可被 tree-shake，不会把 barrel 拉进首屏。
2. **不接 `ctx.notify`**。计划 step 3 的 `notify: ctx.notify` 没有接线：`ChatSearchDialog`
   只有 `update:visible / close / search / pageChange / resultOpen` 五个 emit，没有 error 事件；
   唯一能挂的位置 `search` 在成功与失败**之前**都会触发，接上去会凭空多一条 toast，既改变可见
   行为，也会撞 `pnpm verify:visual:web` 里「搜索流程不得出现 `.ui-toast--error`」的断言。
   需要宿主级提示时再单独设计（不是本 Task 的范围）。

## 数据来源（`platform.http`，Task 3.2 已迁移）

搜索与筛选下拉走**扩展自己的出网端口** `platform.http`，不再占用共享协议表的 op：

| 能力 | 调用点 | 请求 |
|---|---|---|
| 搜索 | `ChatSearchDialog.vue` 的 `doSearch()` | `http.get('/session/{id}/messages/search', { query })` |
| 筛选项（工具名） | `ChatSearchDialog.vue` 的 `loadFilterOptions()` | `http.get('/session/{id}/messages/search/filters')` |

后端路由由本扩展的 `backend/extension.py:18,75` 提供，**URL 一字不改**；端口 path **不带**
`/api`（宿主拼 baseURL），`session_id` 进路径段、其余参数进 `query`（`buildParams()` 的字段
映射原样保留，只是换个去处）。`query` 的序列化由端口负责（`URLSearchParams`），调用点
**不要**自己 `encodeURIComponent`；值为 `undefined` 的参数由端口丢弃，不会变成 `?keyword=`。
弹窗只依赖 `platform.http`：没有平台上下文时退化为「宿主受控 `results`」模式（不发请求）。

> 端到端验收里 I09 断言的仍是真实浏览器的 `/messages/search` 请求 —— 端口发的是**同一个 URL**，
> 所以那条页面门禁不该因为这次迁移变色。

## 安装 / 开关

- **安装**：本包是 workspace 内置扩展，不需要单独安装；宿主打包时一并编译。
  在生产布局下，扩展目录会被同步到 `~/.broca/web/extensions/message-search/`
  （`extension.json`，不含 `src/` / `node_modules/` / `dist/`）。
- **开关**：宿主按 `extensions.json` 里的持久化状态启停扩展；停用后上表两个贡献点全部撤销。
- **宿主支持**：`hosts: ["web","vscode"]` —— 两端共用同一实现（`ChatSearchDialog` 只依赖
  `vue` / `@broca/ui` / `@broca/protocol`，不含任何平台分支）。

## 测试

| 文件 | 用例 | 来源 |
|---|---|---|
| `src/frontend/chatSearchResults.test.ts` | 15 | `packages/features/src/components/dialog/chatSearchResults.test.ts` 原样搬入（用例名/断言逐条未改，只把内部 `createTestPlatform` 换成 `@broca/protocol/testing#createMockPlatform`） |
| `src/frontend/dialog.test.ts` | 4 | `packages/features/src/components/dialog/dialog.test.ts` 里的 2 条 `ChatSearchDialog` 用例 + Task 3.2 的 2 条 HTTP 端口 AC（`search_passes_same_query_shape` / `filters_come_from_http`） |
| `src/frontend/activate.test.ts` | 5 | 新增：注册点 / 🔍 打开+撤销 / 关闭后能再打开 / 停用即撤销 / 清单 apiVersion |

迁移前基线 = 15 + 2 = **17**；迁移后 = 15 + 4 + 5 = **24**（dialog 的 +2 是 Task 3.2 的端口 AC，activate 的 +5 是本扩展新增）。

`pinia` 是本包的 **devDependency（仅测试用）**：`activate.test.ts` 真的要 mount `SearchRoot`，
而它的 setup 会 `useChatStore()` / `useAgentStore()`，测试必须注入一个 pinia 实例。运行时那个
实例由宿主 App 提供（`app.use(createPinia())`），扩展**不创建**也不持有 pinia。

## 命令

```bash
pnpm --filter @broca/ext-message-search typecheck   # vue-tsc，0 error
pnpm --filter @broca/ext-message-search test        # 单跑（CI 走根 vitest.config.ts 自动生成的 ext-message-search project）
pnpm --filter @broca/ext-message-search build       # vite build --config vite.config.ts → dist/
```

`test` 脚本带 `--passWithNoTests`：只放过「一个文件都没匹配到」，断言失败照样红。
