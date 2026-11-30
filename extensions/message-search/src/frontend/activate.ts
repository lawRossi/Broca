/**
 * Task 3.3 — 消息搜索扩展的激活逻辑。
 *
 * 三个贡献点，各自可撤销（`removeExtension('message-search')` 后一起消失）：
 * - `slot('dialogs', SearchRoot)` —— 弹窗本体。用**函数式组件**包一层的原因：`<component
 *   :is>` 只接受组件定义（VNode 不算），而 `opened` 必须每次渲染都取最新值（注册时求值
 *   会把状态冻死）。
 * - `slot('header-actions', SearchEntryButton, { order: -1 })` —— 聊天页右上角的 🔍
 *   （Task 5.2 从核心 `ChatWorkspace` 迁入：入口必须随扩展一起消失，否则「停用扩展」
 *   在界面上不可观测）。`order: -1` 保持它在 📂 之前，与迁移前的视觉顺序一致。
 * - `chatAction('search', …)` —— 把弹窗打开。扩展只负责「打开弹窗」，不拦截消息本身。
 */
import { h, ref, type Component } from 'vue'
import type { ExtensionContext } from '@broca/features'
import SearchEntryButton from './SearchEntryButton.vue'
import SearchRoot from './SearchRoot.vue'

export function activate(ctx: ExtensionContext): void {
  /** 打开状态由扩展自己持有（不依赖宿主的 props / 路由）。 */
  const opened = ref(false)

  const SearchHost: Component = () =>
    h(SearchRoot, {
      opened: opened.value,
      'onUpdate:opened': (value: boolean) => {
        opened.value = value
      },
    })

  ctx.contributions.slot('dialogs', SearchHost, { id: 'search-dialog' })
  // `order: -1`：迁移前 🔍 在 `__actions` 里排第一（📂 由 file-preview 贡献，默认 order 0）。
  ctx.contributions.slot('header-actions', SearchEntryButton, { id: 'search-entry', order: -1 })
  ctx.contributions.chatAction('search', () => {
    opened.value = true
  })
}
