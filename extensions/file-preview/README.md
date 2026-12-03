# @broca/ext-file-preview — 文件预览

> 内置扩展（`loading: "builtin"`），随宿主一起编译：只在 Web（`broca-web/frontend`）激活，
> VS Code webview 没有文件浏览页（`hosts: ["web"]`）。
> 完整的扩展开发约定（`apiVersion` / `loading` / 六个贡献点 / 释放顺序 / 后端契约）见
> [`docs/extensions-development.md`](../../../docs/extensions-development.md)（Phase 5 建立，
> 过渡期看现存的 [`docs/frontend-extension-development.md`](../../../docs/frontend-extension-development.md)），
> 共享 UI 与能力位约定见 [`docs/frontend-extension-development.md`](../../../docs/frontend-extension-development.md)。

## 它做什么

`/files` 整页 + 聊天页右上角 📂（Task 3.4 从 `packages/features` / `broca-web/frontend`
迁入）：

迁移来源：`packages/features/src/screens/FilesScreen.vue`、
`packages/features/src/components/file/{FilePreviewDialog.vue,filePreview.ts}`、
`broca-web/frontend/src/views/Files.vue`；原件在 Task 3.5 删除。

| 文件                                                    | 角色                                                                                                    |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `src/frontend/FilesPage.vue`                            | 整页容器：`path` prop（宿主从 `?path=` 读出）+ `NavigationPort`；`listFiles` 取数、目录切换、保存后刷新 |
| `src/frontend/FilesScreen.vue`                          | 列表 / 面包屑 / 搜索 / 能力门禁的 📁「选择目录」（共享屏，逐字搬入）                                    |
| `src/frontend/FilePreviewDialog.vue` + `filePreview.ts` | 预览 / 编辑弹窗（文本 UTF-8、媒体 base64、保存走 `platform.http`）与纯函数层                            |
| `src/frontend/FilesEntryButton.vue`                     | 聊天页右上角 📂（`slot('header-actions')`）                                                             |
| `src/frontend/activate.ts`                              | 贡献点注册 + 宿主门禁                                                                                   |

### 宿主契约（改这里之前先读）

- **`path` prop 是「预览打开」的唯一真源**：宿主路由 `/files` 渲染
  `<ExtensionScreen name="files" :scope="{ path }" />`，`path` 来自 `?path=`。
  本扩展**不 import `vue-router`**，因此深链 / 前进后退 / 点文件三种入口收敛在同一个
  query 上（沿用 `/jobs?job_id=`、`/tasks?task_id=` 的既有约定）。
- **导航走 `NavigationPort`**：`FilesPage` / `FilesEntryButton` 注入的
  `BrocaNavigationKey` 就是 `activate(ctx)` 收到的 `ctx.navigation` 同一实例。
  打开预览 = `navigate({ screen: 'filePreview', params: { path } })`，关闭 = `navigate({ screen: 'files' })`；
  `screenRoute()` 到 URL 的映射归宿主（`packages/features/src/screens/routes.ts`）。
- **登录守卫不在这里**：Web router 的 `/files` 是 `meta.requiresAuth`，全局 `beforeEach`
  已经先把未登录用户送去 `/auth`，组件不再重复判断（原先的 `useUserStore` 分支已删）。
- **VS Code 侧零变化**：`hosts: ["web"]`，`activate` 里还有一层 `ctx.host !== 'web'` 兜底；
  VS Code 现在没有文件浏览屏也没有 📂，迁移不能凭空多出来（`activate.test.ts`
  的 `vscode_host_registers_nothing` 锁死这一点）。
- **📂 的类名与宿主同名**：`broca-chat-workspace__icon-button` 那条样式规则在
  `packages/features/src/screens/ChatWorkspace.vue` 与本包 `FilesEntryButton.vue`
  各有一份**同值副本**（后者保证挂载点变化时不丢样式）。改一处必须改另一处，
  `data-testid="open-files"` / `title` / `aria-label` 也不许改（e2e 与视觉基线靠它们定位）。

## 数据来源

**保存走 `platform.http`**（Task 3.3），**列表 / 预览仍走共享协议表 op**：

| 能力 | 通道                                                                                                                            | 后端路由                                |
| ---- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 列表 | `platform.apiClient.call('listFiles', …)`（`FilesPage.vue`）                                                                    | `GET /files/list`                       |
| 预览 | `platform.apiClient.call('previewFile', …)`（`FilePreviewDialog.vue` 的 `load()`）                                              | `GET /files/preview`                    |
| 保存 | `platform.http.put('/files/edit', { content }, { query: { path, ...sessionParams() } })`（`FilePreviewDialog.vue` 的 `save()`） | `PUT /files/edit?path=…[&session_id=…]` |

- `listFiles` / `previewFile` 是**核心也在消费的共享面**（聊天页附件、任务详情等），因此留在
  协议表里不迁；`getFileInfo` 在本扩展零消费者。
- 保存曾占用共享 op 表的 `editFile`，现已迁到端口：路径原值放 `query`，序列化由端口负责
  （自己再 `encodeURIComponent` 就是双重编码）；`session_id` **必须**跟着走 —— 后端
  `_guard_session_workspace()` 只在给了会话时才生效，漏掉它等于静默关掉「不许爬出会话
  工作区」的 403 边界（见 `backend/extension.py:35-51`）。
- 后端路由由本扩展的 `backend/extension.py` 提供（`/files/{info,preview,edit}`），**URL 一字不改**。

## 安装 / 开关

- **安装**：本包是 workspace 内置扩展，不需要单独安装；宿主打包时一并编译。
  在生产布局下，扩展目录会被同步到 `~/.broca/web/extensions/file-preview/`
  （`extension.json`，不含 `src/` / `node_modules/` / `dist/`）。
- **开关**：宿主按 `extensions.json` 里的持久化状态启停扩展；停用后本文档描述的贡献点
  （root / slot / screen / chatAction / component / theme）全部随 `dispose()` 撤销。
- **宿主支持**：`hosts: ["web"]` —— VS Code webview 不在列表里，永远不会激活本扩展。

## 贡献点用法

本包的 `src/frontend/index.ts` 默认导出 `ExtensionModule`（`activate(ctx)` /
可选的 `deactivate()`），通过 `ctx.contributions` 注册 UI，通过 `ctx.notify` 提示用户：

```ts
import { manifest, extension } from '@broca/ext-file-preview'
// 宿主侧：createExtensionHost({ ... }).activate(extension, manifest)
```

一条硬约定：**扩展不读宿主全局**。需要 Vue / UI 组件 / 平台能力时，从 `ctx.vue`、
`ctx.platform` 或具名 import（`@broca/ui` / `@broca/protocol`）拿，
`ctx.ui` / `ctx.features` 是运行时加载器补全的共享运行时，内置扩展不依赖它。

## 命令

```bash
pnpm --filter @broca/ext-file-preview typecheck   # vue-tsc，0 error
pnpm --filter @broca/ext-file-preview test        # 单跑（CI 走根 vitest.config.ts 自动生成的 project）
# 期望 6 个文件 / 44 条用例全绿；脚本仍带 `--passWithNoTests`（只放过「一个文件都没匹配到」，
# 断言失败照样红），保留是为了让新增扩展的骨架期不必先写用例。
pnpm --filter @broca/ext-file-preview build       # vite build --config vite.config.ts → dist/
```
