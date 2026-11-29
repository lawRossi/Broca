/**
 * R5.1 — 会话管理抽屉是「聊天页浮层」，打开它不能把聊天页卸载掉。
 *
 * 回归背景（VS Code 独有，Web 端正常）：聊天头部 ☰ 走 `nav.go('sessionDrawer')`，
 * 而 `App.vue` 当时写的是 `v-if="screen === 'chat'"` —— 点一下就
 *  1. `ChatWorkspace` 被卸载 → 聊天内容全没了（只剩一页会话管理）；
 *  2. 关抽屉只把本地 `drawerVisible` 置 false、屏幕仍停在 `sessionDrawer`
 *     → 整页空白，只能重载 webview。
 * Web 端把抽屉做成 `/chat/:session_id?drawer=sessions` 的浮层，chat 始终挂载，
 * 所以这两条规则现在抽成纯函数并在下面固化。
 */
import { describe, expect, it } from 'vitest'
import { WEBVIEW_SCREENS } from '../platform/navigation'
import { CHAT_MOUNTED_SCREENS, isChatMounted, isSessionDrawerOpen } from './screenLayout'

describe('screenLayout — 聊天工作区挂载规则', () => {
  it('chat 与 sessionDrawer 都保持聊天页挂载（对齐 Web 的抽屉浮层）', () => {
    expect(isChatMounted('chat')).toBe(true)
    expect(isChatMounted('sessionDrawer')).toBe(true)
    expect([...CHAT_MOUNTED_SCREENS]).toEqual(['chat', 'sessionDrawer'])
  })

  it('其余屏幕是整页替换，聊天页可以卸载', () => {
    for (const screen of ['settings', 'tasks', 'taskDetail', 'jobs', 'jobDetail', 'crew'] as const) {
      expect(isChatMounted(screen)).toBe(false)
    }
  })

  it('抽屉可见性只由屏幕推导，且只有 sessionDrawer 打开', () => {
    for (const screen of WEBVIEW_SCREENS) {
      expect(isSessionDrawerOpen(screen)).toBe(screen === 'sessionDrawer')
    }
  })

  it('每个 webview 屏幕都被显式归类（新增屏幕必须做决定，不允许默认值）', () => {
    for (const screen of WEBVIEW_SCREENS) {
      expect(typeof isChatMounted(screen)).toBe('boolean')
      expect(isChatMounted(screen)).toBe((CHAT_MOUNTED_SCREENS as readonly string[]).includes(screen))
    }
    // sessionDrawer 在屏幕表里，否则 isSessionDrawerOpen 永远是 false（抽屉打不开）。
    expect(WEBVIEW_SCREENS).toContain('sessionDrawer')
  })
})
