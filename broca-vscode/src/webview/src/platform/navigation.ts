/**
 * Task 4.2 — page-level NavigationPort adapter.
 *
 * The three webview HTML entries are separate extension panels, so a shared
 * screen's `navigate` event is resolved inside the current page: the adapter
 * keeps the current screen reactive and lets the shell swap sub-views. It never
 * imports `vscode` or a router; opening another extension panel stays a host
 * interaction (posted by the shell via the existing legacy uplink).
 *
 * R3.2: `back()` now pops a screen history instead of jumping straight to the
 * initial screen, so `chat → tasks → taskDetail` unwinds one level at a time
 * (Phase 4 review Critical#4: the detail screen had no way back to its list).
 *
 * `navigate()` 是**幂等**的：目标屏幕/参数与当前一致时不压栈（见 `isSameRef`）。
 *
 * 回归背景：共享屏幕的 `useScreenNavigation()` 会「既 emit `navigate`、又调用注入
 * 的 NavigationPort」，而 VS Code 的 `App.vue` 两条路都接（`v-on="shell.handlers"`
 * → `onNavigate` → 端口，且端口本身也被注入）。于是点聊天头部 ☰ 打开会话管理时端口
 * 被调用两次 → 历史栈变成 `['chat', 'sessionDrawer']`、当前屏仍是 `sessionDrawer`。
 * 之后**任何一次** `back()`（双击卡片开新面板后的 `closeDrawer()`、点抽屉关闭按钮、
 * 点遮罩）只弹掉那个重复项，屏幕没退 → 「抽屉关不掉：双击打开新 session 后管理页
 * 抽屉还留着」。Web 端没事是因为 vue-router 对同一路由重复 push 是 no-op，
 * 这里的栈式实现必须显式去重。
 */
import { shallowRef } from 'vue'
import type { NavigationPort, NavigationRef } from '@broca/features'

export type WebviewScreen =
  'chat' | 'settings' | 'crew' | 'tasks' | 'taskDetail' | 'jobs' | 'jobDetail' | 'sessionDrawer'

/** Screens the shell can render in a single panel (kept in sync with App.vue). */
export const WEBVIEW_SCREENS: readonly WebviewScreen[] = [
  'chat',
  'settings',
  'crew',
  'tasks',
  'taskDetail',
  'jobs',
  'jobDetail',
  'sessionDrawer',
]

export function isWebviewScreen(value: string): value is WebviewScreen {
  return (WEBVIEW_SCREENS as readonly string[]).includes(value)
}

export type WebviewNavigation = NavigationPort & {
  /** Subscribe to screen changes (the `current` getter is reactive). */
  subscribe(handler: (ref: NavigationRef) => void): () => void
  /** Depth of the local back-stack (0 = at the initial screen). */
  readonly depth: number
}

/**
 * 两个导航目标是不是「同一屏同一参数」。
 *
 * `params` 的值全是原始类型（`string | number | boolean | undefined`），所以浅比较
 * 就够；`undefined` 等同于「没这个参数」，避免 `{ session_id: undefined }` 与 `{}`
 * 被当成两次不同的跳转。
 */
function isSameRef(left: NavigationRef, right: NavigationRef): boolean {
  if (left.screen !== right.screen) return false
  const leftParams = Object.entries(left.params ?? {}).filter(([, value]) => value !== undefined)
  const rightParams = Object.entries(right.params ?? {}).filter(([, value]) => value !== undefined)
  if (leftParams.length !== rightParams.length) return false
  const rightMap = new Map(rightParams)
  return leftParams.every(([key, value]) => rightMap.get(key) === value)
}

export function createWebviewNavigation(initialScreen: WebviewScreen = 'chat'): WebviewNavigation {
  const initial: NavigationRef = { screen: initialScreen }
  const current = shallowRef<NavigationRef>(initial)
  const history: NavigationRef[] = []
  const handlers = new Set<(ref: NavigationRef) => void>()

  function publish(ref: NavigationRef, push = true): void {
    if (push) history.push(current.value)
    current.value = ref
    for (const handler of handlers) handler(ref)
  }

  return {
    get current() {
      return current.value
    },
    get depth() {
      return history.length
    },
    navigate(ref) {
      // 幂等：两条接线路径（`navigate` 事件 + 注入端口）会各调一次，
      // 重复压栈会让下一次 `back()` 只弹掉重复项（抽屉关不掉，见文件头注释）。
      if (isSameRef(current.value, ref)) return
      publish(ref)
    },
    back() {
      publish(history.pop() ?? initial, false)
    },
    subscribe(handler) {
      handlers.add(handler)
      return () => {
        handlers.delete(handler)
      }
    },
  }
}
