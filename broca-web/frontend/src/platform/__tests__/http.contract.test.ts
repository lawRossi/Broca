/**
 * `platform.http` 跨端契约 — **Web 侧**（Task 1.2）。
 *
 * 这里不做"自己和自己比"的用例：用例表来自 `packages/protocol/src/testing/http.ts`
 * 的 `generateHttpContractCases()`，VS Code 端跑的是**同一张表**（Task 1.4）。两端都绿
 * 才等于"同一组响应 → 同一份数据 / 同一个 `HttpError` 三元组"。
 *
 * 传输层用**真实** `http` 实例 + 假 axios adapter（`http.defaults.adapter = async ...`），
 * 所以 `http.ts` 的两条拦截器（Bearer、`envelope` 开关、401 清凭证）真的会跑 —— 这一点是
 * 本文件的全部价值：如果只 mock `http.get`，`envelope` 分支被删掉也不会有任何用例变红。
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
const { createWebHttpPort } = await import('@/platform/httpPort')
const { clearSessionExpired } = await import('@/platform/authSession')
const { generateHttpContractCases } = await import('@broca/protocol/testing')

type HttpWire = import('@broca/protocol/testing').HttpWire
type HttpContractHarness = import('@broca/protocol/testing').HttpContractHarness

/** 传输层被真正调用的次数（非法 path 必须是 0）。 */
let transportCalls = 0

/**
 * 装一个"后端这样回答"的假 adapter。
 *
 * 注意 axios 的 `settle`（把 4xx/5xx 变成 reject）住在**真 adapter** 里，自定义 adapter
 * 必须自己抛错，否则 404 会被当成成功 —— 这个细节正是"假绿"的常见来源，所以这里显式写出来。
 */
function installAdapter(wire: HttpWire): void {
  http.defaults.adapter = (async (config: InternalAxiosRequestConfig) => {
    transportCalls += 1
    if (wire.kind === 'network-error') {
      throw Object.assign(new Error(wire.message), { config, request: {} })
    }
    if (wire.kind === 'timeout') {
      throw Object.assign(new Error(wire.message), { code: 'ECONNABORTED', config })
    }
    if (wire.status >= 400) {
      throw Object.assign(new Error(`Request failed with status code ${wire.status}`), {
        config,
        response: { status: wire.status, statusText: '', headers: {}, data: wire.body, config },
      })
    }
    return { data: wire.body, status: wire.status, statusText: 'OK', headers: {}, config }
  }) as never
}

/** 每次一条用例拿到全新计数 + 一个**真实** `HttpPort`（重跑拦截器链）。 */
function createHarness(wire: HttpWire): HttpContractHarness {
  transportCalls = 0
  toastError.mockClear()
  toastWarning.mockClear()
  clearSessionExpired()
  installAdapter(wire)
  return {
    http: createWebHttpPort(),
    // Web 端有全局 toast（VS Code webview 没有）；non-silent 失败必须恰好一条。
    hasToast: true,
    transportCalls: () => transportCalls,
    toastErrors: () => toastError.mock.calls.length,
  }
}

describe('HttpPort contract → Web adapter (real http instance + fake adapter)', () => {
  beforeEach(() => {
    window.localStorage.clear()
    clearSessionExpired()
    toastError.mockClear()
    toastWarning.mockClear()
    push.mockClear()
  })

  afterEach(() => {
    window.localStorage.clear()
  })

  for (const contractCase of generateHttpContractCases(createHarness)) {
    it(contractCase.name, async () => {
      await contractCase.run()
    })
  }

  it('401 still clears the stored credential and redirects to /auth (既有链路不变)', async () => {
    const { authStorageKeys } = await import('@broca/protocol')
    const { AUTH_ROUTE } = await import('@/platform/constants')
    window.localStorage.setItem(authStorageKeys.token, 'tok-1')
    const harness = createHarness({ kind: 'envelope', status: 401, body: { code: 401, msg: 'expired' } })

    await expect(harness.http.get('/session/s1/stats')).rejects.toMatchObject({
      name: 'HttpError',
      code: 401,
      status: 401,
      message: 'expired',
    })
    // 401 仍然走 `http.ts` 的既有清理 + 跳转（端口只翻译错误形状，不重做语义）
    expect(window.localStorage.getItem(authStorageKeys.token)).toBeNull()
    expect(push).toHaveBeenCalledWith(AUTH_ROUTE)
  })

  it('port toast 只在业务失败（信封 code≠200）时出现，传输层失败由 http.ts 负责（不重复）', async () => {
    // HTTP 200 + code 500 → axios 认为是成功，`http.ts` 在 envelope 模式下不 toast → 端口弹一次
    const business = createHarness({ kind: 'envelope', status: 200, body: { code: 500, msg: 'boom' } })
    await expect(business.http.get('/session/s1/stats')).rejects.toMatchObject({ code: 500 })
    expect(toastError).toHaveBeenCalledTimes(1)
    expect(toastError).toHaveBeenCalledWith('boom')

    // HTTP 500 → `http.ts` 错误拦截器已经按既有文案弹过，端口不再弹第二条
    const transport = createHarness({ kind: 'envelope', status: 500, body: { code: 500, msg: 'kaboom' } })
    await expect(transport.http.get('/session/s1/stats')).rejects.toMatchObject({ code: 500, status: 500 })
    expect(toastError).toHaveBeenCalledTimes(1)
  })
})
