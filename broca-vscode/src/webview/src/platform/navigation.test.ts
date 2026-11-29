/**
 * 回归：会话管理抽屉「关不掉」。
 *
 * 现场：双击会话卡片 → 宿主在**本列新开一个 tab**（`openChat { newPanel: true }`），
 * 同时 webview 收起抽屉（`closeDrawer()` → `navigation.back()`）。新 tab 抢走焦点后
 * 用户关掉它/切回本 tab，看到的仍是**抽屉还开着**的会话管理页 —— 双击像没生效。
 *
 * 根因不在双击本身：点聊天头部 ☰ 打开抽屉时，共享屏幕的 `useScreenNavigation()`
 * 会「既 emit `navigate`、又调用注入的 NavigationPort」，而 `App.vue` 两条路都接
 * （`v-on="shell.handlers"` → `onNavigate` → 端口；端口本身也被 `createBrocaPlugin` 注入）。
 * 端口被调两次 → 历史栈 `['chat', 'sessionDrawer']`，当前屏还是 `sessionDrawer`；
 * 之后那一次 `back()` 只弹掉重复项，屏幕没退，抽屉自然不动。
 *
 * Web 端没这个症状：它的端口是 vue-router，同一路由重复 push 是 no-op。栈式实现
 * 必须自己保证 `navigate()` 幂等 —— 这就是这里要固化住的契约。
 */
import { describe, expect, it, vi } from 'vitest'
import { createWebviewNavigation } from './navigation'

/** 共享屏幕 `useScreenNavigation().go()` 的真实调用序列：事件 → 端口，端口 → 再次。 */
function goThroughBothWiringPaths(
  navigation: ReturnType<typeof createWebviewNavigation>,
  onEventPath: (ref: { screen: 'sessionDrawer'; params?: Record<string, string> }) => void,
  ref: { screen: 'sessionDrawer'; params?: Record<string, string> },
): void {
  onEventPath(ref)
  navigation.navigate(ref)
}

describe('createWebviewNavigation 幂等导航（抽屉关不掉回归）', () => {
  it('同一次点击走两条接线路径只压一层，back() 真的退出抽屉', () => {
    const navigation = createWebviewNavigation('chat')
    // App.vue 里 `@navigate` 的那条路：`onNavigate` → 端口。
    const onNavigate = (ref: Parameters<typeof navigation.navigate>[0]) => navigation.navigate(ref)

    goThroughBothWiringPaths(navigation, onNavigate, { screen: 'sessionDrawer' })

    expect(navigation.current.screen).toBe('sessionDrawer')
    // 两条路径只算一次跳转。
    expect(navigation.depth).toBe(1)

    // 双击卡片 → openSessionInNewPanel() → closeDrawer() → back()
    navigation.back()
    expect(navigation.current.screen).toBe('chat')
    expect(navigation.depth).toBe(0)
  })

  it('连点两次 ☰ 也不会把抽屉「锁」在栈里', () => {
    const navigation = createWebviewNavigation('chat')
    const ref = { screen: 'sessionDrawer' as const }
    navigation.navigate(ref)
    navigation.navigate(ref)
    navigation.navigate(ref)
    expect(navigation.depth).toBe(1)
    navigation.back()
    expect(navigation.current.screen).toBe('chat')
  })

  it('重复导航不再通知订阅者（避免无谓的屏幕重算）', () => {
    const navigation = createWebviewNavigation('chat')
    const seen = vi.fn()
    navigation.subscribe(seen)
    navigation.navigate({ screen: 'sessionDrawer' })
    navigation.navigate({ screen: 'sessionDrawer' })
    expect(seen).toHaveBeenCalledTimes(1)
  })

  it('同屏但参数不同仍然是新的一层（back 回到上一份参数）', () => {
    const navigation = createWebviewNavigation('chat')
    navigation.navigate({ screen: 'taskDetail', params: { task_id: 't1' } })
    navigation.navigate({ screen: 'taskDetail', params: { task_id: 't2' } })
    expect(navigation.depth).toBe(2)
    navigation.back()
    expect(navigation.current).toEqual({ screen: 'taskDetail', params: { task_id: 't1' } })
  })

  it('`{ k: undefined }` 与「没有这个参数」视为同一目标', () => {
    const navigation = createWebviewNavigation('chat')
    navigation.navigate({ screen: 'sessionDrawer', params: { source: 'chat', session_id: undefined } })
    navigation.navigate({ screen: 'sessionDrawer', params: { source: 'chat' } })
    expect(navigation.depth).toBe(1)
  })

  it('多级返回不受影响（chat → tasks → taskDetail 逐层退）', () => {
    const navigation = createWebviewNavigation('chat')
    navigation.navigate({ screen: 'tasks' })
    navigation.navigate({ screen: 'tasks' })
    navigation.navigate({ screen: 'taskDetail', params: { task_id: 't1' } })
    expect(navigation.depth).toBe(2)
    navigation.back()
    expect(navigation.current.screen).toBe('tasks')
    navigation.back()
    expect(navigation.current.screen).toBe('chat')
  })
})
