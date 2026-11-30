# @broca/ext-screenshot — 截图

> 内置扩展（`loading: "builtin"`），随宿主一起编译：Web（`broca-web/frontend`）与 VS Code webview（`broca-vscode`）。
> 完整的扩展开发约定（`apiVersion` / `loading` / 六个贡献点 / 释放顺序 / 后端契约）见
> [`docs/extensions-development.md`](../../../docs/extensions-development.md)（Phase 5 建立，
> 过渡期看现存的 [`docs/frontend-extension-development.md`](../../../docs/frontend-extension-development.md)），
> 共享 UI 与能力位约定见 [`docs/frontend-extension-development.md`](../../../docs/frontend-extension-development.md)。

## 它做什么

Ctrl/Cmd+Shift+X 框选截图：PNG 直接写进剪贴板并提示（不自动插入输入框）

## 安装 / 开关

- **安装**：本包是 workspace 内置扩展，不需要单独安装；宿主打包时一并编译。
  在生产布局下，扩展目录会被同步到 `~/.broca/web/extensions/screenshot/`
  （`extension.json`，不含 `src/` / `node_modules/` / `dist/`）。
- **开关**：宿主按 `extensions.json` 里的持久化状态启停扩展；停用后本文档描述的贡献点
  （root / slot / screen / chatAction / component / theme）全部随 `dispose()` 撤销。
- **宿主支持**：`hosts: ["web","vscode"]` —— 不在列表里的宿主不会激活本扩展。

## 贡献点用法

本包的 `src/frontend/index.ts` 默认导出 `ExtensionModule`（`activate(ctx)` /
可选的 `deactivate()`），通过 `ctx.contributions` 注册 UI，通过 `ctx.notify` 提示用户：

```ts
import { manifest, extension } from '@broca/ext-screenshot'
// 宿主侧：createExtensionHost({ ... }).activate(extension, manifest)
```

一条硬约定：**扩展不读宿主全局**。需要 Vue / UI 组件 / 平台能力时，从 `ctx.vue`、
`ctx.platform` 或具名 import（`@broca/ui` / `@broca/protocol`）拿，
`ctx.ui` / `ctx.features` 是运行时加载器补全的共享运行时，内置扩展不依赖它。

## 实现结构（Task 3.2 迁移后）

| 文件                    | 职责                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------- |
| `capture.ts`            | 浏览器原生采集：`getDisplayMedia` → 冻结一帧 → 裁剪 → 写剪贴板；失败降级为 PNG 下载 |
| `geometry.ts`           | 容器内坐标 ↔ 源图像素坐标换算（`contain` 适配 + 选区归一化）                        |
| `ScreenshotOverlay.vue` | 纯视图：全窗口裁剪遮罩，只 `emit` 源图像素 rect                                     |
| `useScreenshot.ts`      | 编排：热键 → 采集 → 裁剪 → 复制 → 通知；`notify` **必填**（见下）                   |
| `ScreenshotRoot.vue`    | root 贡献的组件：热键监听 + `v-if="frame"` 渲染遮罩                                 |
| `activate.ts`           | 只在宿主支持采集时注册一个 `root` 贡献（`id: 'overlay'`）                           |

两条迁移时刻意保留的约束：

1. **`notify` 必填，扩展不 import `@broca/ui` 的通知单例。** 提示走宿主反馈端口
   （`ctx.notify`），否则扩展会绕过宿主的反馈通道与能力位开关，
   并把整个 UI barrel 拽进首屏。`grep -c toast src/frontend/useScreenshot.ts` 必须为 `0`。
2. **不支持采集的宿主（VS Code webview / 非安全上下文）不注册任何贡献。** 挂不上遮罩
   的 root 贡献比没有更糟：`Ctrl+Shift+X` 在 VS Code 里属于宿主自己（扩展视图），
   遮罩也永远不会出现。此时只通过 `ctx.notify('warn', …)` 说明原因。

## 命令

```bash
pnpm --filter @broca/ext-screenshot typecheck   # vue-tsc，0 error
pnpm --filter @broca/ext-screenshot test        # 单跑（CI 走根 vitest.config.ts 自动生成的 project）
# 脚本带 `--passWithNoTests`：只放过「一个文件都没匹配到」，断言失败照样红。
# 截图已迁移完成：5 个测试文件 / 54 条用例（迁移前 packages/features 同目录为 50 条）。
pnpm --filter @broca/ext-screenshot build       # vite build --config vite.config.ts → dist/
```
