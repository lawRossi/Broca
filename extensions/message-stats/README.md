# @broca/ext-message-stats — 消息统计

> 内置扩展（`loading: "builtin"`），随宿主一起编译：Web（`broca-web/frontend`）与 VS Code webview（`broca-vscode`）。
> 扩展契约（`apiVersion` / 六个贡献点 / 释放顺序 / 内置 vs 外部）见
> [`docs/extensions-development.md`](../../../docs/extensions-development.md)；
> 扩展点怎么选见 [`docs/frontend-extension-development.md`](../../../docs/frontend-extension-development.md) §1。

## 它做什么

聊天页**右侧栏**（会话信息侧栏）的「Message Statistics」卡片：

| 行                  | 数据来源                                                                  |
| ------------------- | ------------------------------------------------------------------------- |
| User Messages       | `messages_by_type['MessageType.USER_MESSAGE']`（或裸 key `USER_MESSAGE`） |
| Assistant Responses | `messages_by_type['MessageType.AGENT_RESPONSE']` / `AGENT_RESPONSE`       |
| Tool Calls          | `messages_by_type['MessageType.TOOL_CALL']` / `TOOL_CALL`                 |
| Tool Call Errors    | `tool_call_errors`（> 0 时标红加粗）                                      |

取数走**端口** `platform.http.get('/session/{id}/stats', { silent: true })`（Web 直连
`/api/session/{id}/stats`，VS Code 由扩展宿主代为执行），**不再经过共享协议表的
`getSessionStats` op**（D9 迁移：这条扩展私有接口一度被协议表结构逼进
`packages/protocol`，现在归本扩展自己）。`silent: true` 让「HTTP 2xx + 业务码≠200」不弹 toast，
失败仍静默保留旧值。
**取数时机不变：挂载时取一次、切会话取一次、宿主点 🔄 取一次，runner 存活时每 10 秒轮询一次**（与迁移前完全一致）。

真实代码（逐字，`src/frontend/MessageStatsCard.vue`；文档示例由
`scripts/frontend/__tests__/docs-http-example.test.mjs` 与 `docs/frontend-extension-development.md` §6 比对锁定）：

```ts
stats.value = await http.get<SessionStats>(`/session/${id}/stats`, { silent: true })
```

**这个端点本身也归本扩展**：`backend/extension.py`（见下文「后端」）。URL 一字未改
（`/api/session/{session_id}/stats`），所以三端客户端零改动。

## 从哪来（本次抽取）

卡片原本内建在 `packages/features/src/components/session/ChatInfoSidebar.vue` 里
（「Message Statistics」面板：模板 + scoped 样式 + `getSessionStats` 取数与轮询 + `stats` prop 链）。
现在它整体搬到这里，核心只剩一个渲染位：

```vue
<!-- packages/features/src/components/session/ChatInfoSidebar.vue -->
<ExtensionSlot name="right" :scope="panelScope" />
```

因此「设置 → 扩展 → 停用消息统计」会让右侧栏少一块，而**不是**留一个空壳或点了没反应
（G2「停用即可观测」）。**后端路由也一起搬过来了**：`broca-web/backend/app/api/session.py`
里的 `GET /{session_id}/stats` 处理器整体移入 `backend/extension.py`，核心 session router
不再拥有 `/stats`。核心侧由三条门禁守住：

| 门禁                                                                                                                                               | 位置                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| 源码级残留扫描（`broca-msg-stats` / `broca-chat-info__stat-loading` / `broca-chat-info__value.is-error` 不得出现在 `packages/**` 与两端 `src/**`） | `scripts/frontend/__tests__/no-feature-residue.test.mjs` |
| 渲染位契约（`right` 槽在侧栏内、位置在 `info-refresh` 之后、scope 真的传到组件上、撤销后消失）                                                     | `packages/features/src/extensions/wiring.test.ts`        |
| 路由归属（不装扩展 → `/stats` 404；核心 session router 路径表里没有 `/stats`）                                                                      | `backend/tests/test_stats.py`                            |

## 后端（`backend/extension.py`）

```jsonc
// extension.json
"backend": { "entry": "backend/extension.py", "prefix": "/session" }
```

最终路径 = `/api`（`app/main.py`）+ `/session`（`backend.prefix`）+ `/{session_id}/stats`
= **`/api/session/{session_id}/stats`**，与迁移前逐字一致。router 自身**不带** `/api`、
也不带 `/session`（后者由 manifest 提供），这一点与 `message-search` 的约定相同。

行为与迁移前逐条对齐（回归测试逐条锁定）：

| 情形                                    | 响应                                                                          |
| --------------------------------------- | ----------------------------------------------------------------------------- |
| 正常                                    | 200 `{code:200, msg:"Session stats retrieved successfully", data: {...stats}}` |
| Runner 存活                             | `data.runner` 为 `RunnerManager.get_status()` 的结果                          |
| 无 Runner（`get_status()` falsy）       | **没有** `data.runner` 这个键（原实现是 `if runner_status:`）                  |
| 会话不存在                              | 404 `Session not found`（先校验会话，再去取统计）                              |
| 取统计时抛错                            | 500 `Internal server error: <原因>`                                            |

`get_message_stats_by_session` **留在核心** `broca/session/service.py`：它是数据层的聚合能力
（与 `search_messages` 同类，TUI / 未来客户端都可能直接用），扩展只拥有 HTTP 面。

> 停用本扩展会让 `/api/session/{id}/stats` 直接 404（立即生效，无需重启后端）—— 这正是
> 「扩展拥有端点」的应有表现（同 `message-search` / `file-preview`）；卡片此时也随 `right`
> 槽一起消失。重新启用则端点与卡片同时回来，点 🔄 后统计数字即为真实值。

## 贡献点（`src/frontend/activate.ts`）

| 贡献点                                                          | 位置                                             | 说明                       |
| --------------------------------------------------------------- | ------------------------------------------------ | -------------------------- |
| `slot('right', MessageStatsCard, { id: 'message-stats-card' })` | `ChatInfoSidebar` 的 `.broca-chat-info__content` | 卡片本体；撤销即从侧栏消失 |

## 槽的输入只有 scope（唯一的宿主依赖）

`ExtensionSlot` 把 `scope` 用 `v-bind` 摊成组件的 props，所以卡片声明三个 props，**不读任何 store**：

| prop          | 类型      | 来源                                      | 语义                                                      |
| ------------- | --------- | ----------------------------------------- | --------------------------------------------------------- |
| `sessionId`   | `string`  | `ChatInfoSidebar.effectiveSessionId`      | 要统计哪个会话；空值 = 不取数（不报错）                   |
| `runnerAlive` | `boolean` | `chat.runnerAlive`                        | 只有 runner 在跑才轮询（迁移前 `if (chat?.runnerAlive)`） |
| `refreshTick` | `number`  | `ChatInfoSidebar.refreshTick`（🔄 时 +1） | 宿主「刷新」按钮的通用信号，谁需要跟随谁 watch            |

> key 名写错等于**没传**（组件只会看到自己的缺省值，宿主测试却全绿）：`sessionId` 丢一环的
> 表现是「卡片永远显示 0」。这条踩过一次，回归是 `activate.test.ts` 里的
> `renders the card in the right sidebar and forwards the slot scope as props`。

## 样式不回退

核心那套 `.broca-chat-info__*` 是 **scoped**（作用域挂在 `ChatInfoSidebar` 的 `data-v-*` 上），
扩展组件的元素匹配不到，所以本扩展用独立前缀 `broca-msg-stats` **复刻同值样式**：
背景/边框/圆角/标题条/正文内边距/行距/字号/等宽数值/危险色/加载条/10px 旋转 spinner 逐条对齐，
颜色全部走 `--broca-*` token（light / dark / vscode-follow 三主题自动跟随）。

**改任一侧都要同步另一侧** —— 与 `@broca/ext-message-search` 的 `SearchEntryButton.vue`
（复刻宿主图标按钮样式）是同一个约定；两处注释互相指向。

## 命令

```bash
pnpm --filter @broca/ext-message-stats typecheck   # vue-tsc，0 error
pnpm --filter @broca/ext-message-stats test        # 单跑（CI 走根 vitest.config.ts 自动生成的 ext-message-stats project）
pnpm --filter @broca/ext-message-stats build       # vite build --config vite.config.ts → dist/（只是编译门禁）
pnpm test:backend                                 # 后端：# 核心 + 每个 extensions/<id>/backend/tests，含本扩展那 8 条
```

## 测试

| 文件                                           | 覆盖                                                                                                                                                                                                 |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/frontend/MessageStatsCard.test.ts`        | 11 条：挂载取数、两种 `messages_by_type` key 口径、错误数标红、加载态、失败保留旧值、切会话重取、`refreshTick` 重取、无 sessionId 不取、10s 轮询受 `runnerAlive` 门控 + 卸载停止、`statCount` 纯函数 |
| `src/frontend/activate.test.ts`                | 4 条：`right` 槽恰好一个贡献、渲染并透传 scope、停用→消失→再启用→回来、清单（builtin / web+vscode / 后端入口与前缀）                                                                                 |
| `backend/tests/test_stats.py`                  | 8 条：stats + runner 块、无 Runner 时无 `runner` 键、404 不查统计、500 包装、不装扩展时 404（核心 `/messages` `/turns` 仍 200）、核心 router 路径表无 `/stats`、manifest 前缀/入口、`ExtensionHost` 真发现出 router |

> `activate.test.ts` 用**真宿主**（`createExtensionHost` + 真 `ExtensionSlot`）挂载，所以本
> project 会编译 `@broca/features` 里的共享 SFC。这依赖根 `vitest.config.ts` 把所有 project 的
> `root` 统一成仓库根（`@vitejs/plugin-vue` 的 `__scopeId` 按「相对 project root 的路径」哈希，
> 且 descriptor 缓存进程内共享）。**别把它改回 per-project root** —— 症状是全量跑时
> `packages/features/.../session.test.ts` 的 `text-overflow` 读到 `clip`，单跑却全绿。
