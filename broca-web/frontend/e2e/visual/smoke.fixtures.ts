/**
 * R3.3 — fixtures for the **real Web app** smoke suite.
 *
 * Everything here exists so that `smoke.spec.ts` can boot the production bundle
 * of `broca-web/frontend` in Chromium with no backend, no socket server and no
 * developer state:
 *
 *  * `startSmokeServer()` builds `.smoke-dist` (see `smoke.vite.config.ts`) and
 *    serves it on 127.0.0.1:4179 — a dedicated port, so the offline harness on
 *    4178 and the real backend ports 9001/6666 stay untouched.
 *  * `installApiRoutes()` intercepts `/api/**` in the browser and answers with
 *    protocol envelopes (`{ code: 200, data }`) that `platform/http.ts` unwraps.
 *  * `installSocketStub()` answers the engine.io polling handshake with
 *    `upgrades: []`, so `socket.io-client` never opens a real WebSocket.
 *
 * No real network, no real `~/.broca/`: the suite follows `.broca/AGENTS.md`.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page, Route } from 'playwright/test'

const frontendRoot = fileURLToPath(new URL('../../', import.meta.url))
const configPath = fileURLToPath(new URL('./smoke.vite.config.ts', import.meta.url))
const distDir = fileURLToPath(new URL('./.smoke-dist/', import.meta.url))
const repoRoot = resolve(frontendRoot, '../..')

// Isolation constants declared once (verify-arch forbids real-backend ports in tests).
const PORT = 4179
const ORIGIN = `http://127.0.0.1:${PORT}`

/** Resolve the local vite binary without relying on `PATH`/pnpm inside a worker. */
export function viteBin(): string {
  const candidates = [
    join(repoRoot, 'node_modules/vite/bin/vite.js'),
    join(frontendRoot, 'node_modules/vite/bin/vite.js'),
  ]
  const found = candidates.find((candidate) => existsSync(candidate))
  if (!found) throw new Error(`vite binary not found (looked in: ${candidates.join(', ')})`)
  return found
}

/** Build the production bundle with the smoke config. Returns the vite log tail. */
export function buildSmokeBundle(): string {
  const result = spawnSync(process.execPath, [viteBin(), 'build', '--config', configPath, '--logLevel', 'warn'], {
    cwd: frontendRoot,
    encoding: 'utf8',
    timeout: 180_000,
  })
  if (result.status !== 0) {
    throw new Error(`vite build failed (${result.status}):\n${result.stdout ?? ''}\n${result.stderr ?? ''}`)
  }
  return `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
}

async function reachable(): Promise<boolean> {
  try {
    const response = await fetch(ORIGIN, { signal: AbortSignal.timeout(1500) })
    return response.ok
  } catch {
    return false
  }
}

export interface SmokeServer {
  /** `true` when an already running preview was reused (local iteration). */
  readonly reused: boolean
  stop(): void
}

/**
 * Serve the built bundle. Reuses an already listening preview so repeated local
 * runs stay fast; otherwise spawns `vite preview` detached and polls readiness.
 */
export async function startSmokeServer(): Promise<SmokeServer> {
  if (await reachable()) return { reused: true, stop: () => undefined }
  if (!existsSync(join(distDir, 'index.html'))) buildSmokeBundle()
  const child = spawn(
    process.execPath,
    [viteBin(), 'preview', '--config', configPath],
    { cwd: frontendRoot, stdio: 'ignore', detached: true },
  )
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    if (await reachable()) {
      return {
        reused: false,
        stop() {
          if (child.pid && !child.killed) {
            try { process.kill(-child.pid, 'SIGTERM') } catch { /* already gone */ }
          }
        },
      }
    }
    await new Promise((done) => setTimeout(done, 250))
  }
  child.kill('SIGTERM')
  throw new Error(`vite preview did not become ready on ${ORIGIN} within 60s`)
}

/** Pages covered by the smoke suite (order = matrix order for readability). */
export interface SmokePage {
  readonly name: string
  readonly path: string
  /** Selector that proves the page finished rendering. */
  readonly ready: string
  /** Matrix rows (I01–I16) this page contributes evidence for. */
  readonly matrix: readonly string[]
}

export const SMOKE_PAGES: readonly SmokePage[] = [
  // 默认落点：`/` 与旧书签 `/sessions` 都落到 /chat，再由 Chat 视图进入上次会话
  // （无记录时进列表第一个），所以就绪标志是聊天工作区而不是会话抽屉。
  { name: 'root-default-session', path: '/', ready: '[data-testid="chat-workspace"]', matrix: ['I01', 'I02', 'I03'] },
  { name: 'legacy-sessions', path: '/sessions', ready: '[data-testid="chat-workspace"]', matrix: ['I02'] },
  { name: 'chat', path: '/chat', ready: '[data-testid="chat-workspace"]', matrix: ['I01', 'I02', 'I09', 'I14', 'I15', 'I16'] },
  { name: 'chat-session', path: '/chat/s-1', ready: '[data-testid="chat-workspace"]', matrix: ['I04', 'I05', 'I06', 'I08', 'I09'] },
  { name: 'home', path: '/home', ready: '[data-testid="home-nav-chat"]', matrix: ['I01'] },
  { name: 'tasks', path: '/tasks', ready: '[data-testid="task-list-screen"]', matrix: ['I11'] },
  { name: 'jobs', path: '/jobs', ready: '[data-testid="job-list-screen"]', matrix: ['I11'] },
  { name: 'files', path: '/files', ready: '[data-testid="files-screen"]', matrix: ['I16'] },
  { name: 'crews', path: '/crews', ready: '[data-testid="crew-workspace"]', matrix: ['I12'] },
  { name: 'settings', path: '/settings', ready: '[data-testid="settings-workspace"]', matrix: ['I13', 'I14'] },
]

/** Records every API call the real app makes, for per-page evidence JSON. */
export interface ApiLog {
  readonly calls: string[]
}

/**
 * The three built-in extensions as `GET /api/extensions` reports them.
 *
 * Needed since Task 5.1: the Web entry reconciles every page load (`syncFromBackend`), and
 * an unknown path falls through to `{}` — which made the settings page's extension panel
 * render an empty list in the smoke suite. `enabled: true` is the shipped default.
 */
const EXTENSIONS = [
  {
    id: 'screenshot',
    name: '截图',
    version: '1.0.0',
    loading: 'builtin',
    hosts: ['web', 'vscode'],
    description: '对话页截图（快捷键）',
    enabled: true,
    error: null,
    has_backend: false,
  },
  {
    id: 'message-search',
    name: '消息搜索',
    version: '1.0.0',
    loading: 'builtin',
    hosts: ['web', 'vscode'],
    description: '会话内消息搜索',
    enabled: true,
    error: null,
    has_backend: true,
  },
  {
    id: 'file-preview',
    name: '文件预览',
    version: '1.0.0',
    loading: 'builtin',
    hosts: ['web'],
    description: '文件浏览与预览页',
    enabled: true,
    error: null,
    has_backend: true,
  },
] as const

const SESSION = {
  session_id: 's-1',
  description: 'Smoke session',
  workspace: '/tmp/broca-smoke',
  created_at: '2025-01-01T00:00:00Z',
  category: 'normal',
} as const
const TASK = {
  task_id: 't-1',
  name: 'Write report',
  description: 'Smoke task',
  status: 'pending',
  priority: 'high',
  created_at: '2025-01-01',
  updated_at: '2025-01-01',
} as const
const JOB = {
  job_id: 'j-1',
  name: 'Nightly',
  job_type: 'command',
  status: 'active',
  trigger_type: 'cron',
  trigger_config: { minute: '0' },
  content: 'echo hi',
  created_at: '2025-01-01',
  updated_at: '2025-01-01',
} as const

/**
 * Per-run override for a REST payload (only the turn list needs it so far: the
 * attachment-thumbnail regression test injects a history turn with `user_files`).
 */
export interface ApiPayloadOverrides {
  readonly turns?: readonly unknown[]
  /** `GET /api/config/llm` 的 wire 结构（提供商 + `__default__`）；缺省 `{}`（面板显示空态）。 */
  readonly llm?: unknown
}

/**
 * Response body for a REST path. Collections are always arrays (an empty object
 * made the real views throw on `.length` — which is exactly what the suite is
 * meant to catch, so the fixtures stay explicit per operation).
 */
export function apiPayload(pathname: string, overrides: ApiPayloadOverrides = {}): unknown {
  if (pathname.endsWith('/auth/local-login')) return { token: 'smoke-token', user_id: 'u-1', username: 'smoke' }
  if (pathname.endsWith('/user/info')) return { user_id: 'u-1', username: 'smoke', avatar: '' }
  if (pathname.endsWith('/session/sessions')) return { sessions: [SESSION], total: 1, skip: 0, limit: 20 }
  if (/\/session\/[^/]+$/u.test(pathname)) return SESSION
  // `getSessionAgents` / `getRunners` / provider+model+config lists are *bare arrays* in the
  // protocol table; returning an object makes the real store throw on `.map` (toast + console).
  if (/\/session\/[^/]+\/agents$/u.test(pathname)) return []
  if (pathname.endsWith('/session/runners')) return []
  if (pathname.endsWith('/config/llm')) return overrides.llm ?? {}
  if (pathname.endsWith('/config/llm/providers')) return []
  if (pathname.includes('/config/llm/models/')) return []
  if (pathname.endsWith('/agent/configs')) return []
  if (/\/session\/[^/]+\/messages$/u.test(pathname)) return { messages: [], total: 0, skip: 0, limit: 50 }
  if (/\/session\/[^/]+\/messages\/search$/u.test(pathname)) return { messages: [], total: 0, skip: 0, limit: 50 }
  if (/\/session\/[^/]+\/turns$/u.test(pathname)) {
    const turns = overrides.turns ?? []
    return { turns, total: turns.length, skip: 0, limit: 50 }
  }
  // `SessionStats` 的真实形状是 `{ total_messages, messages_by_type, tool_call_errors }`
  // （`packages/protocol/src/types/session.ts`）。旧 fixture 给的是 `{ total_tokens, ... }`
  // ——形状错了卡片不崩、只静默全 0，"数字正确"因此永远无法被页面门禁断言。数值给非零，
  // 且 `messages_by_type` 的 key 用后端真实的枚举名（`MessageType.*`）。
  if (/\/session\/[^/]+\/stats$/u.test(pathname)) {
    return {
      total_messages: 12,
      messages_by_type: {
        'MessageType.USER_MESSAGE': 3,
        'MessageType.AGENT_RESPONSE': 4,
        'MessageType.TOOL_CALL': 5,
      },
      tool_call_errors: 1,
    }
  }
  // RunnerInfo 的形状来自协议（`status: 'alive'`），不是 `{alive:true}`：
  // 形状错了 `runnerAlive` 恒为 false，输入框会被判成「进程未运行」而整块禁用。
  if (/\/session\/[^/]+\/runner\/status$/u.test(pathname)) {
    return {
      session_id: 's-1', pid: 4242, status: 'alive', started_at: '2025-01-01T00:00:00Z',
      ipc_address: '/tmp/broca-smoke.sock', resource_usage: {}, last_heartbeat: '2025-01-01T00:00:00Z',
      restart_count: 0, error_message: null, uptime_seconds: 60,
    }
  }
  if (pathname.endsWith('/task/tasks')) return { tasks: [TASK], total: 1, skip: 0, limit: 20 }
  if (/\/task\/[^/]+$/u.test(pathname)) return { task: TASK, comments: [], children: [] }
  if (pathname.endsWith('/job/jobs')) return { jobs: [JOB], total: 1, skip: 0, limit: 20 }
  if (/\/job\/[^/]+$/u.test(pathname)) return { job: JOB, executions: [] }
  if (pathname.endsWith('/files')) return { files: [], current_path: '.' }
  // 上传通道（无云存储时后端落盘）：粘贴/拖拽附件必须真的打到这里。
  if (pathname.endsWith('/files/upload')) {
    return {
      name: 'uploaded.png',
      url: '/api/files/raw?path=uploads/20260101/uploaded.png',
      path: 'uploads/20260101/uploaded.png',
      local_path: '/tmp/broca-smoke/uploaded.png',
      size: 4,
      type: 'image/png',
      sha256: 'sha-smoke',
    }
  }
  if (pathname.endsWith('/crews')) return { executions: [], total: 0 }
  if (pathname.endsWith('/crews/configs')) return { configs: [] }
  // Extension management (Task 5.1): `GET /api/extensions` on every page load, and
  // `PUT /api/extensions/{id}` from the settings panel (routers are rebuilt at startup,
  // hence the constant `restartRequired: true` — same as the real backend).
  if (pathname.endsWith('/extensions')) return { extensions: EXTENSIONS }
  if (/\/extensions\/[^/]+$/u.test(pathname)) {
    return { id: pathname.split('/').pop(), enabled: true, restartRequired: true }
  }
  return {}
}

/** Install API + socket interception and the console collector for one page. */
export async function installSmokeRoutes(page: Page, overrides: ApiPayloadOverrides = {}): Promise<ApiLog> {
  const calls: string[] = []
  await page.route('**/api/**', async (route: Route) => {
    const url = new URL(route.request().url())
    calls.push(`${route.request().method()} ${url.pathname}${url.search}`)
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 200, data: apiPayload(url.pathname, overrides) }),
    })
  })
  await page.route('**/socket.io/**', async (route: Route) => {
    const url = route.request().url()
    const handshake = url.includes('transport=polling') && !url.includes('sid=')
    await route.fulfill({
      status: 200,
      contentType: 'text/plain',
      // `upgrades: []` prevents the WebSocket upgrade attempt entirely.
      body: handshake
        ? '0{"sid":"smoke-sid","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}'
        : 'ok',
    })
  })
  return { calls }
}

/**
 * 最小可用的 engine.io + socket.io 握手（WebSocket 通道）。
 *
 * 只在需要「真的连上」的用例里用：`chat.autoConnectAndSubscribe()` 会先 `await
 * doConnect()` 再拉 turn 历史 / runner 状态，握手不完成（`connecting` 恒 true）时
 * 这些请求根本不会发出，页面会永远停在「正在自动连接…」。
 */
export async function mockSocketConnect(page: Page): Promise<void> {
  await page.routeWebSocket(/socket\.io/u, (socket) => {
    socket.send(`0${JSON.stringify({ sid: 'smoke', upgrades: [], pingInterval: 25000, pingTimeout: 20000, maxPayload: 1_000_000 })}`)
    socket.onMessage((message) => {
      const text = String(message)
      if (text.startsWith('40')) socket.send(`40${JSON.stringify({ sid: 'smoke' })}`)
      else if (text.startsWith('2')) socket.send('3')
    })
  })
}

/** Collect console.error + uncaught page errors for one page load. */
export function watchConsole(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console.error: ${message.text()}`)
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  return errors
}

/** Read the built CSS to know what the dark theme must compute to. */
export function builtCss(): string {
  const indexHtml = readFileSync(join(distDir, 'index.html'), 'utf8')
  const cssHref = /href="(\/assets\/index-[^"]+\.css)"/u.exec(indexHtml)?.[1]
  if (!cssHref) return ''
  return readFileSync(join(distDir, cssHref.replace(/^\//u, '')), 'utf8')
}

/**
 * Smallest valid 1x1 PNG — served for `/api/files/raw` so a test can assert the
 * thumbnail actually decodes (`naturalWidth > 0`) instead of merely having a src.
 */
export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

/**
 * 640×400 纯色 PNG：断言「真的被放大」时，1×1 的 `TINY_PNG` 撑不出可见尺寸
 * （`naturalWidth` 与渲染宽高都是 1px），缩略图与放大图也就一样大。
 */
export const SMALL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAoAAAAGQCAIAAACxkUZyAAAFAElEQVR42u3VMQ0AAAgEsdeJJiQiBhcMpEkV3HKpHgDgWCQAAAMGAAMGAAwYAAwYADBgADBgAMCAAcCAAQADBgADBgADBgAMGAAMGAAwYAAwYADAgAHAgAEAAwYAAwYAAwYADBgADBgAMGAAMGAAwIABwIABAAMGAAMGAAMGAAwYAAwYADBgADBgAMCAAcCAAQADBgADBgADBgAMGAAMGAAwYAAwYADAgAHAgAEAAwYAAwYAAwYADBgADBgAMGAAMGAAwIABwIABAAMGAAMGAAMGAAwYAAwYADBgADBgAMCAAcCAAQADBgADBgADBgAMGAAMGAAwYAAwYADAgAHAgAEAAwYAAwYAAwYADBgADBgAMGAAMGAAwIABwIABAAMGAAMGAANWAQAMGAAMGAAwYAAwYADAgAHAgAEAAwYAAwYADBgADBgADBgAMGAAMGAAwIABwIABAAMGAAMGAAwYAAwYAAwYADBgADBgAMCAAcCAAQADBgADBgAMGAAMGAAMGAAwYAAwYADAgAHAgAEAAwYAAwYADBgADBgADBgAMGAAMGAAwIABwIABAAMGAAMGAAwYAAwYAAwYADBgADBgAMCAAcCAAQADBgADBgAMGAAMGAAMGAAwYAAwYADAgAHAgAEAAwYAAwYADBgADBgADBgAMGAAMGAAwIABwIABAAMGAAMGAAwYAAwYAAwYADBgADBgAMCAAcCAAQADBgADBgAMGAAMGAAMWAUAMGAAMGAAwIABwIABAAMGAAMGAAwYAAwYADBgADBgADBgAMCAAcCAAQADBgADBgAMGAAMGAAwYAAwYAAwYADAgAHAgAEAAwYAAwYADBgADBgAMGAAMGAAMGAAwIABwIABAAMGAAMGAAwYAAwYADBgADBgADBgAMCAAcCAAQADBgADBgAMGAAMGAAwYAAwYAAwYADAgAHAgAEAAwYAAwYADBgADBgAMGAAMGAAMGAAwIABwIABAAMGAAMGAAwYAAwYADBgADBgADBgAMCAAcCAAQADBgADBgAMGAAMGAAwYAAwYAAwYADAgAHAgAEAAwYAAwYADBgADBgAMGAAMGAAMGAAwIABwIABAAMGAAMGAAwYAAwYADBgADBgADBgCQDAgAHAgAEAAwYAAwYADBgADBgAMGAAMGAAwIABwIABwIABAAMGAAMGAAwYAAwYADBgADBgAMCAAcCAAcCAAQADBgADBgAMGAAMGAAwYAAwYADAgAHAgAHAgAEAAwYAAwYADBgADBgAMGAAMGAAwIABwIABwIABAAMGAAMGAAwYAAwYADBgADBgAMCAAcCAAcCAAQADBgADBgAMGAAMGAAwYAAwYADAgAHAgAHAgAEAAwYAAwYADBgADBgAMGAAMGAAwIABwIABwIABAAMGAAMGAAwYAAwYADBgADBgAMCAAcCAAcCAAQADBgADBgAMGAAMGAAwYAAwYADAgAHAgAHAgFUAAAMGAAMGAAwYAAwYADBgADBgAMCAAcCAAQADBgADBgADBgAMGAAMGAAwYAAwYADAgAHAgAEAAwYAAwYAAwYADBgADBgAMGAAMGAAwIABwIABAAMGAAMGAAMGAAwYAAwYADBgADBgAMCAAcCAAQADBgADBgADBgAMGAAMGAAwYAAwYADAgAHAgAEAAwYAAwYAAwYADBgADBgAMGAAMGAAwIABwIABAAMGAAMGAAMGAAwYAP5aZFM3A19NA+EAAAAASUVORK5CYII=',
  'base64',
)

export { ORIGIN, PORT }
