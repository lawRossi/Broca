/**
 * Task 3.4 — 文件预览扩展的激活逻辑。
 *
 * 只在 Web 注册（`hosts: ["web"]` 的运行时兜底）：VS Code 目前没有文件浏览屏，
 * 也没有 📂 入口 —— 现状一致，**不能因为迁进扩展就多出来**。
 *
 * 两个贡献点：
 * - `screen('files', FilesPage)` —— 整页。`ExtensionScreen` 用 `v-bind="scope"` 把宿主的
 *   `{ path }`（来自 `?path=`）绑到组件 props 上，所以这里**直接注册** `FilesPage`，
 *   不再包一层函数式组件（少一层就少一次属性透传）。
 * - `slot('header-actions', FilesEntryButton, { id: 'files-entry' })` —— 聊天页右上角 📂。
 *
 * 导航端口不额外传参：`FilesPage` / `FilesEntryButton` 注入的 `BrocaNavigationKey` 就是
 * `ctx.navigation` 这同一个对象（`createBrocaPlugin({ navigation })` 用它 provide，
 * `createExtensionHost({ navigation })` 收到的也是它）。
 */
import type { ExtensionContext } from '@broca/features'
import FilesPage from './FilesPage.vue'
import FilesEntryButton from './FilesEntryButton.vue'

export function activate(ctx: ExtensionContext): void {
  if (ctx.host !== 'web') return

  ctx.contributions.screen('files', FilesPage)
  ctx.contributions.slot('header-actions', FilesEntryButton, { id: 'files-entry' })
}
