/**
 * R3.2 — shared screen→route table.
 *
 * The Web router and the VS Code page adapter both map `NavigationRef.screen`
 * to something concrete; before this module only the Web host had a mapping and
 * it silently dropped `taskDetail`/`jobDetail`/`filePreview` (Phase 4 review
 * Critical#4). Hosts keep their own transport (`vue-router` vs. reactive
 * screen), but the screen→path decision lives here once, in a pure function
 * that is unit-tested and can be consumed without pinia/vue-router.
 *
 * Detail screens are query-parameter driven on purpose: the Web app has no
 * `/tasks/:id` route, and `views/Tasks.vue`/`Jobs.vue` already open detail with
 * `router.push({ path: '/tasks', query: { task_id } })`.
 */
import type { NavigationRef } from '../navigation'

export const SCREEN_PATHS = {
  chat: '/chat',
  settings: '/settings',
  crew: '/crews',
  tasks: '/tasks',
  jobs: '/jobs',
  files: '/files',
  auth: '/auth',
} as const

export type RoutedScreen = keyof typeof SCREEN_PATHS

const enc = (value: string | number | boolean): string => encodeURIComponent(String(value))

function param(ref: NavigationRef, key: string): string {
  const value = ref.params?.[key]
  return value === undefined ? '' : String(value)
}

/**
 * Map a screen ref to a Web path. Unknown screens degrade to `/chat` instead of
 * throwing so a newer host can run against an older shared package.
 */
export function screenRoute(ref: NavigationRef): string {
  const session = param(ref, 'session_id')
  switch (ref.screen) {
    case 'chat': {
      if (!session) return SCREEN_PATHS.chat
      // 编排会话的「查看聊天日志」需要带上 execution_id 过滤执行产生的消息。
      const execution = param(ref, 'execution_id')
      const base = `${SCREEN_PATHS.chat}/${enc(session)}`
      return execution ? `${base}?execution_id=${enc(execution)}` : base
    }
    case 'sessionDrawer': {
      // 抽屉是「当前会话之上的浮层」：会话 id 保留在路径里（/chat/<id>?drawer=sessions），
      // 否则打开/关闭抽屉会把用户踢回 /chat（丢失当前会话，Phase 4 回归）。
      const base = session ? `${SCREEN_PATHS.chat}/${enc(session)}` : SCREEN_PATHS.chat
      return `${base}?${new URLSearchParams({ drawer: 'sessions' }).toString()}`
    }
    case 'settings':
      return SCREEN_PATHS.settings
    case 'crew':
      return session ? `${SCREEN_PATHS.crew}?session_id=${enc(session)}` : SCREEN_PATHS.crew
    case 'tasks':
      return SCREEN_PATHS.tasks
    case 'taskDetail': {
      const taskId = param(ref, 'task_id')
      return taskId ? `${SCREEN_PATHS.tasks}?task_id=${enc(taskId)}` : SCREEN_PATHS.tasks
    }
    case 'jobs':
      return SCREEN_PATHS.jobs
    case 'jobDetail': {
      const jobId = param(ref, 'job_id')
      return jobId ? `${SCREEN_PATHS.jobs}?job_id=${enc(jobId)}` : SCREEN_PATHS.jobs
    }
    case 'files': {
      // 文件浏览页的「默认目录」是会话 workspace，但只有后端知道 workspace 是什么
      // （`listFiles({ path: '.', session_id })` → `Session.workspace`）。所以会话必须
      // 进 URL：丢掉 `session_id` 时 `/files` 只能落到后端进程 cwd（用户看到的
      // 「从聊天页进来不是我的项目目录」就是这么来的）。
      const filesSession = param(ref, 'session_id')
      return filesSession ? `${SCREEN_PATHS.files}?session_id=${enc(filesSession)}` : SCREEN_PATHS.files
    }
    case 'filePreview': {
      // `path` 与 `session_id` 一起进 query：预览弹窗关掉后回到 `/files`，会话仍在，
      // 否则关一次弹窗就把默认目录踢回服务器 cwd。
      const path = param(ref, 'path')
      const session = param(ref, 'session_id')
      const query = new URLSearchParams()
      if (path) query.set('path', path)
      if (session) query.set('session_id', session)
      const search = query.toString()
      return search ? `${SCREEN_PATHS.files}?${search}` : SCREEN_PATHS.files
    }
    case 'auth':
      return SCREEN_PATHS.auth
    default:
      return SCREEN_PATHS.chat
  }
}

/**
 * Inverse mapping for hosts that only know the current URL (Web `routeFor`
 * reads `router.currentRoute`). Detail screens resolve to their list screen so
 * the list stays highlighted while a detail panel is open.
 */
export function screenForPath(path: string): { screen: string; params?: Record<string, string> } {
  const [rawPath = '', rawQuery = ''] = path.split('?')
  const query = new URLSearchParams(rawQuery)
  if (rawPath.startsWith(SCREEN_PATHS.crew)) {
    const sessionId = query.get('session_id')
    return sessionId ? { screen: 'crew', params: { session_id: sessionId } } : { screen: 'crew' }
  }
  if (rawPath.startsWith(SCREEN_PATHS.settings)) return { screen: 'settings' }
  if (rawPath.startsWith(SCREEN_PATHS.tasks)) {
    const taskId = query.get('task_id')
    return taskId ? { screen: 'taskDetail', params: { task_id: taskId } } : { screen: 'tasks' }
  }
  if (rawPath.startsWith(SCREEN_PATHS.jobs)) {
    const jobId = query.get('job_id')
    return jobId ? { screen: 'jobDetail', params: { job_id: jobId } } : { screen: 'jobs' }
  }
  if (rawPath.startsWith(SCREEN_PATHS.files)) {
    const path = query.get('path')
    const sessionId = query.get('session_id')
    if (path) return { screen: 'filePreview', params: sessionId ? { path, session_id: sessionId } : { path } }
    return sessionId ? { screen: 'files', params: { session_id: sessionId } } : { screen: 'files' }
  }
  const executionId = query.get('execution_id')
  const chatSession = query.get('session_id') ?? rawPath.slice(SCREEN_PATHS.chat.length).replace(/^\//, '')
  if (!executionId) return chatSession ? { screen: 'chat', params: { session_id: chatSession } } : { screen: 'chat' }
  return {
    screen: 'chat',
    params: chatSession ? { session_id: chatSession, execution_id: executionId } : { execution_id: executionId },
  }
}
