/**
 * R3.2 — the shell's nav entries point at screens the panel can actually render.
 *
 * Regression (Phase 4 review Critical#4): `App.vue` had `screen === 'tasks'` /
 * `'jobs'` branches but nothing in the webview could produce those screens, so
 * the pre-refactor `currentPage === 'tasks' | 'jobs'` sub-pages were lost.
 *
 * NOTE: the root `vscode` vitest project has no Vue plugin (root config is out of
 * this task's write face), so the template itself is asserted through a source
 * guard here; the screens/behaviour are covered by the `features` project tests
 * (`screens/detail.test.ts`, `capabilities.wiring.test.ts`).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createWebviewNavigation, isWebviewScreen, WEBVIEW_SCREENS } from '../platform/navigation'
import { goToShellScreen, SHELL_DETAIL_SCREENS } from './navTargets'

// vitest-setup chdirs the `vscode` project into broca-vscode/ (BROCA_TEST_PROJECT_ROOT).
const appSource = () => readFileSync(resolve(process.cwd(), 'src/webview/src/App.vue'), 'utf8')

/**
 * 源码契约断言必须对格式化免疫：`prettier` 会把 `function f(): void { g() }`
 * 展开成三行、也会重排属性换行。先压掉所有空白再匹配，断言的语义只剩「这段代码在」。
 */
const flat = (source: string) => source.replace(/\s+/g, ' ')

describe('shell navigation entries', () => {
  // 顶部那条 Tasks/Jobs/Settings 导航栏已删除：tasks/jobs 由会话信息侧栏的
  // 「Agent Task / 后台Job」行进入，settings 由聊天头部的 ⚙ 进入。这里固化
  // 「入口 → 屏」这条契约，防止再次出现页面可达性回退。
  it('每个入口都能发布到 createWebviewNavigation 认识的屏', () => {
    for (const screen of ['tasks', 'jobs', 'settings'] as const) {
      const navigation = createWebviewNavigation('chat')
      expect(isWebviewScreen(screen)).toBe(true)
      expect(goToShellScreen(navigation, screen)).toBe(true)
      expect(navigation.current.screen).toBe(screen)
      expect(WEBVIEW_SCREENS).toContain(screen)
    }
  })

  // 回归：侧栏「Agent Task / 后台Job」入口此前只发布屏幕名，不发布 `session_id`，
  // 于是同一个共享列表在 VS Code 上是「全部会话」的数据，Web 上却是当前会话的。
  // 两端等价：Web `router.push({ path: '/tasks', query: { session_id } })`。
  it('把侧栏入口的 session_id 一起发布出去（对齐 Web 的 ?session_id=）', () => {
    const navigation = createWebviewNavigation('chat')
    expect(goToShellScreen(navigation, 'tasks', { session_id: 's-1' })).toBe(true)
    expect(navigation.current).toEqual({ screen: 'tasks', params: { session_id: 's-1' } })

    expect(goToShellScreen(navigation, 'jobs', { session_id: 's-1' })).toBe(true)
    expect(navigation.current).toEqual({ screen: 'jobs', params: { session_id: 's-1' } })
  })

  it('没有会话时发布无参屏幕（列表看全量，不塞空串参数）', () => {
    const navigation = createWebviewNavigation('chat')
    goToShellScreen(navigation, 'tasks', { session_id: '' })
    expect(navigation.current).toEqual({ screen: 'tasks' })
  })

  it('reports a missing navigation port instead of throwing', () => {
    expect(goToShellScreen(null, 'tasks')).toBe(false)
    expect(goToShellScreen(undefined, 'jobs')).toBe(false)
  })

  it('pairs every detail screen with its list screen', () => {
    for (const [detail, list] of Object.entries(SHELL_DETAIL_SCREENS)) {
      expect(isWebviewScreen(detail)).toBe(true)
      expect(isWebviewScreen(list)).toBe(true)
      expect(WEBVIEW_SCREENS).toContain(list)
    }
  })
})

describe('createWebviewNavigation back-stack', () => {
  it('unwinds one level at a time (chat → tasks → taskDetail)', () => {
    const navigation = createWebviewNavigation('chat')
    navigation.navigate({ screen: 'tasks' })
    navigation.navigate({ screen: 'taskDetail', params: { task_id: 't1' } })
    expect(navigation.depth).toBe(2)
    navigation.back()
    expect(navigation.current.screen).toBe('tasks')
    navigation.back()
    expect(navigation.current.screen).toBe('chat')
    navigation.back()
    expect(navigation.current.screen).toBe('chat')
  })

  it('notifies subscribers on navigate and back', () => {
    const navigation = createWebviewNavigation('chat')
    const seen: string[] = []
    const off = navigation.subscribe((ref) => seen.push(ref.screen))
    navigation.navigate({ screen: 'jobs' })
    navigation.back()
    off()
    navigation.navigate({ screen: 'settings' })
    expect(seen).toEqual(['jobs', 'chat'])
  })

  it('starts on the panel-specific initial screen (settings/crew panels)', () => {
    const settings = createWebviewNavigation('settings')
    expect(settings.current.screen).toBe('settings')
    settings.navigate({ screen: 'tasks' })
    settings.back()
    expect(settings.current.screen).toBe('settings')
  })
})

describe('App.vue shell wiring (source guard)', () => {
  it('renders both detail screens and no top nav bar', () => {
    const source = appSource()
    expect(source).toContain('TaskDetailScreen')
    expect(source).toContain('JobDetailScreen')
    expect(source).toContain("screen === 'taskDetail'")
    expect(source).toContain("screen === 'jobDetail'")
    // 回归：Tasks/Jobs/Settings 曾经单独占一行，压在聊天头部上方。
    expect(source).not.toContain('broca-vscode-nav')
    expect(source).not.toContain('SHELL_NAV_TARGETS')
  })

  it('keeps tasks/jobs reachable from the info sidebar and settings from the header gear', () => {
    const source = appSource()
    // ChatInfoSidebar 的 `navigate` 事件 → goToShellScreen
    expect(source).toMatch(
      /@navigate="\(target\) => goToShellScreen\(navigation, target, \{ session_id: chat\.sessionId \}\)"/,
    )
  })

  it('lets the shell fill the webview viewport (input box + 上拉翻页 depend on it)', () => {
    const source = appSource()
    // 回归：容器只有 `min-height: 100%` → 聊天屏高度不确定，消息列表拿不到滚动容器，
    // 输入框被顶到视口之外，`loadMore`（scrollTop 触发）也永远打不开。
    expect(source).toMatch(/\.broca-vscode-chat\s*\{[^}]*height:\s*100%/s)
    expect(source).toMatch(/\.broca-vscode-chat\s*\{[^}]*overflow:\s*hidden/s)
    expect(source).toMatch(/\.broca-vscode-chat > \.broca-chat-workspace\s*\{[^}]*flex:\s*1 1 auto/s)
    // 侧栏贴边（flush）由 VS Code 宿主开启，Web 保持卡片式留白。
    // （props 已收口到共享绑定层 `useChatShell`，所以开关在这里声明。）
    expect(source).toMatch(/flush: true/)
  })

  it('loads the detail on row select (list → detail is actually wired)', () => {
    const source = appSource()
    expect(source).toContain('@open="openTaskDetail"')
    expect(source).toContain('@open="openJobDetail"')
    expect(source).toContain('taskWorkspace.openTask(')
    expect(source).toContain('jobWorkspace.openJob(')
  })

  /**
   * 回归：任务 / Job 列表的「筛选 → 重新拉取」和「会话筛选」原本只写在 Web 视图里，
   * VS Code 的 `App.vue` 一个 watch 都没有 —— 点状态筛选只改 ref、列表不动；
   * 侧栏入口也不带 session_id。收口到共享 `useTaskWorkspace` / `useJobWorkspace` 后，
   * 宿主只允许声明「参数从哪来」+「离开详情去哪」，不得再自己写一份拉取逻辑。
   */
  it('任务 / Job 屏走共享绑定层（同一份筛选与会话逻辑）', () => {
    const source = appSource()
    expect(source).toMatch(/useTaskWorkspace\(\{/)
    expect(source).toMatch(/useJobWorkspace\(\{/)
    // 屏幕参数（含 session_id）来自 webview 导航端口
    expect(source).toMatch(/params: \(\) => navigation\?\.current\.params \?\? \{\}/)
    // 长驻面板：进入列表屏时补一次拉取
    expect(source).toMatch(/active: \(\) => screen\.value === 'tasks' \|\| screen\.value === 'taskDetail'/)
    expect(source).toMatch(/active: \(\) => screen\.value === 'jobs' \|\| screen\.value === 'jobDetail'/)
    expect(source).toMatch(/v-bind="taskWorkspace\.listProps"/)
    expect(source).toMatch(/v-on="taskWorkspace\.listHandlers"/)
    expect(source).toMatch(/v-bind="jobWorkspace\.listProps"/)
    expect(source).toMatch(/v-on="jobWorkspace\.listHandlers"/)

    // 不允许宿主再持有一份「筛选 → 请求」或分页重拉
    expect(source).not.toMatch(/tasks\.fetchTasks\(/)
    expect(source).not.toMatch(/jobs\.fetchJobs\(/)
    expect(source).not.toMatch(/function changeTaskPage/)
    expect(source).not.toMatch(/function changeJobPage/)
  })

  it('does not mount a second ThemeSelector next to the built-in one (Medium#4)', () => {
    const source = appSource()
    expect(source).not.toContain('#client-extra')
    expect(source).not.toContain('ThemeSelector')
  })

  // 回归（VS Code 独有，Web 正常）：聊天头部 ☰ → `sessionDrawer` 屏幕曾让
  // `v-if="screen === 'chat'"` 把 ChatWorkspace 卸载 → 点开会话管理后聊天内容全没了；
  // 关抽屉只置本地 `drawerVisible=false`（屏幕没回退）→ 整页空白。
  it('keeps the chat workspace mounted while the session drawer overlay is open', () => {
    const source = appSource()
    expect(source).toMatch(/<ChatWorkspace\s+v-if="chatMounted"/)
    expect(source).toMatch(/const chatMounted = computed\(\(\) => isChatMounted\(screen\.value\)\)/)
    expect(source).not.toMatch(/<ChatWorkspace\s+v-if="screen === 'chat'"/)
  })

  it('derives the drawer visibility from the screen and closes it through navigation', () => {
    const source = appSource()
    expect(source).toMatch(/const drawerVisible = computed\(\(\) => isSessionDrawerOpen\(screen\.value\)\)/)
    // 抽屉始终挂载、只切换显隐（对齐 Web），关闭时才有关闭动画。
    expect(source).toMatch(/<SessionDrawerScreen\s+:visible="drawerVisible"/)
    expect(source).toMatch(/@close="closeDrawer"/)
    expect(flat(source)).toContain('function closeDrawer(): void { navigation?.back() }')
    // 本地置 false 会留下「抽屉关了但屏幕还是 sessionDrawer」的空白中间态。
    expect(source).not.toMatch(/drawerVisible\.value = false/)
  })
})
