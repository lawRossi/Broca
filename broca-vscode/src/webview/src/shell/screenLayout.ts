/**
 * R5.1 — 「哪些屏幕下聊天工作区必须保持挂载」的单一决策点。
 *
 * 回归背景：会话管理在 Web 是「当前会话之上的浮层」
 * （`/chat/:session_id?drawer=sessions`，`Chat.vue` 里 chat 始终挂载），
 * 但 VS Code 宿主的 page adapter 把 `sessionDrawer` 当成了独立屏幕：
 * 模板写成 `v-if="screen === 'chat'"`，于是点聊天头部 ☰ 打开会话管理时
 * `ChatWorkspace` 直接被卸载 —— 用户看到的是「会话管理页 + 聊天内容全没了」；
 * 再关掉抽屉（只把本地 `drawerVisible` 置 false，没有回退屏幕）就整页空白。
 *
 * 现在两条规则都收敛到这里：
 *   - `isChatMounted`：`chat` 与 `sessionDrawer`（浮层）都保持 chat 挂载；
 *   - `isSessionDrawerOpen`：抽屉的可见性**只**由当前屏幕推导（单一真相来源），
 *     关闭抽屉一律走 `navigation.back()`，不再有「本地 drawerVisible 与 screen
 *     不一致」的中间态。
 *
 * 纯数据 + 纯函数（不 import vue / .vue），因此 `vscode` project 可以直接单测。
 */
import type { WebviewScreen } from '../platform/navigation'

/** 这些屏幕渲染的是「聊天页面之上的一层」，聊天工作区必须继续挂着。 */
export const CHAT_MOUNTED_SCREENS = ['chat', 'sessionDrawer'] as const

export function isChatMounted(screen: WebviewScreen): boolean {
  return (CHAT_MOUNTED_SCREENS as readonly string[]).includes(screen)
}

/** 会话管理抽屉是浮层：当前屏幕是 `sessionDrawer` 即视为打开。 */
export function isSessionDrawerOpen(screen: WebviewScreen): boolean {
  return screen === 'sessionDrawer'
}
