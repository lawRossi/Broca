/**
 * 列表类屏幕（`tasks` / `jobs`）共用的「本次进屏按什么范围筛选」解析。
 *
 * 回归背景：任务 / Job 管理页的「按当前会话筛选」曾经只写在 Web 的两个视图里
 * （`views/Jobs.vue` 读 `route.query.session_id`，`views/Tasks.vue` 在重构时连这段
 * 都丢了），VS Code 侧栏入口 `navigate({ screen: 'tasks' })` 压根没带 `session_id`
 * → 同一个共享屏幕在两个宿主上一个滤波、一个不滤波。
 *
 * 两端只需要各自提供「屏幕参数从哪读」（Web：`route.query`；VS Code：
 * `navigation.current.params`），解析规则只留这一份。
 */

/** 屏幕参数（只认列表类屏幕用得到的两个筛选维度）。 */
export interface WorkspaceScopeParams {
  session_id?: string
  parent_id?: string
}

export interface WorkspaceScopeOptions {
  /** 屏幕参数来源。必须是响应式读取（模板/watch 内调用才会重新求值）。 */
  params?: () => WorkspaceScopeParams | undefined
}

export interface WorkspaceScope {
  sessionId: string
  parentId: string
}

/**
 * 解析筛选范围：参数缺失即「不按会话/父任务筛选」（未 trim 的空串同样视为缺失）。
 * 故意不回落到「当前会话」：从全局入口进列表时看全量，只有带参数进来才收窄。
 */
export function resolveWorkspaceScope(options: WorkspaceScopeOptions = {}): WorkspaceScope {
  const params = options.params?.() ?? {}
  return {
    sessionId: String(params.session_id ?? '').trim(),
    parentId: String(params.parent_id ?? '').trim(),
  }
}

/** `watch` 用的稳定 key（参数只含原始值，`\u0000` 不会出现在 id 里）。 */
export function workspaceScopeKey(scope: WorkspaceScope): string {
  return `${scope.sessionId}\u0000${scope.parentId}`
}
