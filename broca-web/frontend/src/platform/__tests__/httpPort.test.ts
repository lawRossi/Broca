/**
 * Web `platform.http` 适配器（Task 1.2）的传输细节。
 *
 * 语义一致性由 `http.contract.test.ts`（同一张跨端用例表）负责；这里锁的是**只有 Web
 * 端才有的**三件事：
 *   1. `path` 相对 `/api` 拼接，并带上 Bearer（token 只在传输层注入，扩展拿不到）；
 *   2. `silent` 时业务失败**不弹** toast（10s 轮询会把静默变成每 10 秒一条错误）；
 *   3. 后端 `msg` 必须逐字成为 `HttpError.message`（走**真实**拦截器，不 mock 它）。
 *
 * 401 的「清 token + 跳登录」也在这里再钉一次：端口只翻译错误形状，不重做语义。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InternalAxiosRequestConfig } from 'axios'

const toastError = vi.fn()
const toastWarning = vi.fn()
// Partial mock (`importOriginal`): only the toast sinks are faked. A wholesale
// replacement would hide the rest of `@broca/ui` from the shared barrels that
// `@/platform` (and therefore `@broca/features`) imports transitively.
vi.mock('@broca/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@broca/ui')>()),
  toast: { error: toastError, info: vi.fn(), warning: toastWarning, success: vi.fn() },
}))
const push = vi.fn(async () => {})
vi.mock('@/router', () => ({
  default: {
    push: (...args: unknown[]) => push(...(args as [])),
    currentRoute: { value: { path: '/chat' } },
  },
}))

const { http } = await import('@/platform/http')
const { createWebHttpPort, webHttpPort } = await import('@/platform/httpPort')
const { clearSessionExpired } = await import('@/platform/authSession')
const { AUTH_ROUTE } = await import('@/platform/constants')
const { authStorageKeys } = await import('@broca/protocol')

const STATS_PATH = '/session/s1/stats'

type AdapterConfig = InternalAxiosRequestConfig & {
  url?: string
  method?: string
  params?: Record<string, unknown>
  data?: unknown
  silent?: boolean
  envelope?: boolean
  timeout?: number
}

/** 假 adapter 收到的配置（每次请求前清空）。 */
let seen: AdapterConfig[] = []

function respond(body: unknown, status = 200): void {
  http.defaults.adapter = (async (config: AdapterConfig) => {
    seen.push(config)
    return { data: body, status, statusText: 'OK', headers: {}, config }
  }) as never
}

function failWith(response: { status: number; data?: unknown } | 'network'): void {
  http.defaults.adapter = (async (config: AdapterConfig) => {
    seen.push(config)
    if (response === 'network') throw Object.assign(new Error('Network Error'), { config, request: {} })
    throw Object.assign(new Error(`Request failed with status code ${response.status}`), {
      config,
      response: { status: response.status, statusText: '', headers: {}, data: response.data, config },
    })
  }) as never
}

describe('Web HttpPort adapter', () => {
  let port: ReturnType<typeof createWebHttpPort>

  beforeEach(() => {
    window.localStorage.clear()
    clearSessionExpired()
    toastError.mockClear()
    toastWarning.mockClear()
    push.mockClear()
    seen = []
    port = createWebHttpPort()
  })

  afterEach(() => {
    window.localStorage.clear()
  })

  it('resolves_relative_to_api_base_with_bearer: /session/s1/stats → GET /api/session/s1/stats + Authorization', async () => {
    window.localStorage.setItem(authStorageKeys.token, 'tok-1')
    respond({ code: 200, msg: 'ok', data: { tool_call_errors: 2 } })

    await expect(port.get<{ tool_call_errors: number }>(STATS_PATH)).resolves.toEqual({ tool_call_errors: 2 })

    expect(seen).toHaveLength(1)
    const config = seen[0]!
    expect(String(config.method).toUpperCase()).toBe('GET')
    expect(config.url).toBe(STATS_PATH)
    // 目的地被钉死为宿主后端：扩展写相对路径，baseURL 由传输层拼。
    expect(`${String(config.baseURL ?? '')}${String(config.url ?? '')}`).toBe('/api/session/s1/stats')
    expect(config.headers?.Authorization).toBe('Bearer tok-1')
    // 端口必须打开"原样信封"开关，否则 `code != 200` 会被 axios 当成成功。
    expect(config.envelope).toBe(true)
    expect(config.timeout).toBe(12000)
  })

  it('silent_skips_toast: silent 的业务失败不弹 toast，但仍抛带业务码的 HttpError', async () => {
    respond({ code: 500, msg: '后台轮询失败' })

    await expect(port.get(STATS_PATH, { silent: true })).rejects.toMatchObject({
      name: 'HttpError',
      code: 500,
      status: 200,
      message: '后台轮询失败',
    })
    expect(toastError).not.toHaveBeenCalled()
    expect(seen[0]!.silent).toBe(true)
  })

  it('message_parity_on_backend_msg: 真实拦截器下 HTTP 200 + code 500 → HttpError.message === "boom"', async () => {
    respond({ code: 500, msg: 'boom' })

    const error = await port.get(STATS_PATH).catch((thrown: unknown) => thrown)
    // 逐字段钉死：VS Code 侧的 `api.test.ts::raw_envelope_skips_unwrap` 是它的对偶。
    expect(error).toMatchObject({ name: 'HttpError', code: 500, status: 200, message: 'boom' })
    expect((error as Error).message).toBe('boom')
    // 非 silent 时端口恰好弹一条（`http.ts` 在 envelope 模式下不弹，避免双份）
    expect(toastError).toHaveBeenCalledTimes(1)
    expect(toastError).toHaveBeenCalledWith('boom')
  })

  it('verbs_and_query_map_onto_the_axios_config (query → params, body → data)', async () => {
    respond({ code: 200, msg: 'ok', data: null })
    await port.put('/files/edit', { workspace: '/ws', content: 'x' }, { query: { path: '/a b.txt' } })
    // axios lowercases `config.method`; the verb is what matters, not the case.
    expect({ ...seen[0], method: String(seen[0]!.method).toUpperCase() }).toMatchObject({
      method: 'PUT',
      url: '/files/edit',
      params: { path: '/a b.txt' },
    })
    // 对象 body 交给 axios 序列化（真实后端收 application/json）
    expect(JSON.parse(String(seen[0]!.data))).toEqual({ workspace: '/ws', content: 'x' })

    await port.delete('/session/s1', { query: { hard: true } })
    expect(String(seen[1]!.method).toUpperCase()).toBe('DELETE')
    expect(seen[1]).toMatchObject({ url: '/session/s1', params: { hard: 'true' } })

    await port.patch('/x', undefined)
    expect(String(seen[2]!.method).toUpperCase()).toBe('PATCH')
    expect(seen[2]).toMatchObject({ url: '/x' })

    await port.request({ method: 'POST', path: '/y', body: { a: 1 }, timeoutMs: 99999 })
    expect(String(seen[3]!.method).toUpperCase()).toBe('POST')
    expect(seen[3]).toMatchObject({ url: '/y', timeout: 12000 })
  })

  it('rejects an absolute url before any transport call (same rule as VS Code)', async () => {
    respond({ code: 200, msg: 'ok', data: null })
    await expect(port.get('https://evil.example/x')).rejects.toMatchObject({
      name: 'HttpError',
      code: 400,
      status: 0,
    })
    expect(seen).toHaveLength(0)
  })

  it('401 keeps the既有链路: 清 token + 跳 /auth，端口只翻译成 HttpError(401,401)', async () => {
    window.localStorage.setItem(authStorageKeys.token, 'tok-1')
    failWith({ status: 401, data: { code: 401, msg: 'expired' } })

    await expect(port.get(STATS_PATH)).rejects.toMatchObject({
      name: 'HttpError',
      code: 401,
      status: 401,
      message: 'expired',
    })
    expect(window.localStorage.getItem(authStorageKeys.token)).toBeNull()
    expect(push).toHaveBeenCalledWith(AUTH_ROUTE)
    // 401 文案是 warning（"登录已过期"），不是 error —— 失败突发只允许一条可操作提示
    expect(toastError).not.toHaveBeenCalled()
  })

  it('a network failure maps onto HttpError(0, 0)', async () => {
    failWith('network')
    await expect(port.get(STATS_PATH, { silent: true })).rejects.toMatchObject({
      name: 'HttpError',
      code: 0,
      status: 0,
      message: 'Network Error',
    })
  })

  it('webHttpPort is a ready-to-use singleton wired into the platform context', async () => {
    const { createWebPlatform } = await import('@/platform')
    expect(webHttpPort.get).toBeTypeOf('function')
    // 装配点：`createWebPlatform()` 暴露的就是这个端口实例
    expect(createWebPlatform().http).toBe(webHttpPort)
  })
})
