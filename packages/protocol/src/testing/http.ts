/**
 * `HttpPort` 的跨端契约用例生成器。
 *
 * 为什么需要它：`HttpPort` 接口只约定了签名，没约定语义。Web 适配器（复用 axios 实例）
 * 和 VS Code 适配器（宿主 downlink 隧道 + 宿主 axios）各写一份实现，签名一样、各自的单测
 * 都绿，但两端对**同一组响应**的判定曾经会不一致 —— 而且这种不一致**不会报错**：
 *
 *   - Web 的 axios 响应拦截器只返回 `data.data`，于是 `code !== 200` 的业务失败在 Web 侧
 *     变成"成功但数据为空"；
 *   - VS Code 宿主拦器在 `code !== 200` 时直接 reject，于是拿不到业务码，只能看到
 *     `HOST_ERROR`。
 *
 * 两类 bug 单侧测试都发现不了（它只能证明"这一端和自己一致"）。所以把"两端必须一致的
 * 行为"写成一份用例，两端各自注入 harness 跑同一套断言。
 *
 * 设计约束（与 `./realtime.ts` 的 `generateRealtimeContractCases` 一致）：不 import vitest，
 * 返回 `{ name, run }` 列表，`run()` 抛错即失败，由调用方在自己 project 里执行。
 *
 * 刻意覆盖不到的部分：请求参数怎么落到 URL 上（axios `params` / 宿主 `buildRestRequest`）。
 * 那是各端的传输细节，由两端各自的 roundtrip 用例锁定。
 */
import type { HostHttpRequest, HttpMethod, HttpPort } from '../ports/http.ts'
import { HTTP_TIMEOUT_MS, HttpError } from '../ports/http.ts'

/**
 * 传输层将被要求给出的回答。
 *
 * - `envelope`：拿到了一个真实的 HTTP 响应（`status` + 已解析 body；后端 body 是
 *   `{code, msg, data}`）。
 * - `network-error`：根本没有 HTTP 响应（DNS / 连接失败 / CORS）。
 * - `timeout`：客户端超时。
 */
export type HttpWire =
  | { readonly kind: 'envelope'; readonly status: number; readonly body: unknown }
  | { readonly kind: 'network-error'; readonly message: string }
  | { readonly kind: 'timeout'; readonly message: string }

/**
 * 一端提供的最小测试台：一个**真实**适配器 + 一个"让传输层这样回答"的注入点。
 *
 * `createHarness(wire)` 每次拿到一个全新实例（用量计数据做断言，不能跨用例复用）。
 */
export interface HttpContractHarness {
  readonly http: HttpPort
  /** 这一端有没有"全局错误 toast"。Web 有，VS Code 没有（字段忽略）。 */
  readonly hasToast: boolean
  /** 到达传输层的请求数。非法 path 被拒绝时必须是 0。 */
  transportCalls(): number
  /** 已经弹出的全局错误 toast 数。 */
  toastErrors(): number
}

export type HttpContractHarnessFactory = (wire: HttpWire) => HttpContractHarness | Promise<HttpContractHarness>

export interface HttpContractCase {
  readonly name: string
  readonly run: () => Promise<void>
}

interface ExpectedError {
  readonly code: number
  readonly status: number
  readonly message: string
}

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

/**
 * 逐字段比对三元组 —— G2 的全部含义就是"这三个字段两端相同"。
 *
 * 用鸭子类型而不是 `instanceof HttpError`：两端打包后可能各持一份协议副本，
 * `instanceof` 会因为**两个同名类**而假红；`name`/`code`/`status`/`message` 才是契约。
 */
function assertHttpError(error: unknown, expected: ExpectedError, label: string): void {
  assert(error instanceof Error, `${label}: expected a thrown Error, got ${String(error)}`)
  const shape = error as { name?: string; code?: unknown; status?: unknown; message?: string }
  const actual = `${String(shape.code)}/${String(shape.status)}/${JSON.stringify(shape.message)}`
  assert(shape.name === 'HttpError', `${label}: expected an HttpError, got ${String(shape.name)} (${actual})`)
  assert(shape.code === expected.code, `${label}: code ${String(shape.code)} !== ${expected.code} (${actual})`)
  assert(
    shape.status === expected.status,
    `${label}: status ${String(shape.status)} !== ${expected.status} (${actual})`,
  )
  assert(
    shape.message === expected.message,
    `${label}: message ${JSON.stringify(shape.message)} !== ${JSON.stringify(expected.message)} (${actual})`,
  )
}

async function expectFailure(
  harness: HttpContractHarness,
  request: HostHttpRequest,
  expected: ExpectedError,
): Promise<void> {
  try {
    const data = await harness.http.request(request)
    throw new Error(`expected HttpError(${expected.code}), resolved with ${JSON.stringify(data)}`)
  } catch (error) {
    if (error instanceof Error && error.name === 'HttpError') {
      assertHttpError(error, expected, request.path)
      return
    }
    throw error
  }
}

function request(method: HttpMethod, path: string, extra: Partial<HostHttpRequest> = {}): HostHttpRequest {
  return { method, path, ...extra }
}

const STATS_PATH = '/session/s1/stats'

export function generateHttpContractCases(createHarness: HttpContractHarnessFactory): HttpContractCase[] {
  const cases: HttpContractCase[] = []
  const add = (name: string, run: () => Promise<void>): void => {
    cases.push({ name, run })
  }

  // --- 成功路径 ------------------------------------------------------------
  add('returns the envelope `data` for a 200/200 response', async () => {
    const harness = await createHarness({
      kind: 'envelope',
      status: 200,
      body: { code: 200, msg: 'ok', data: { messages_by_type: { user_message: 3 }, tool_call_errors: 1 } },
    })
    const data = await harness.http.get<{ tool_call_errors: number }>(STATS_PATH)
    assert(data?.tool_call_errors === 1, `data.tool_call_errors is ${String(data?.tool_call_errors)}, expected 1`)
    assert(harness.transportCalls() === 1, `transport called ${harness.transportCalls()} times, expected 1`)
    assert(harness.toastErrors() === 0, 'a successful request must not raise a toast')
  })

  // --- 信封语义（本计划最脆的一环）-------------------------------------------
  add('treats HTTP 200 + code 500 as an error (backend envelope semantics)', async () => {
    const harness = await createHarness({ kind: 'envelope', status: 200, body: { code: 500, msg: 'boom', data: null } })
    await expectFailure(harness, request('GET', STATS_PATH, { silent: true }), {
      code: 500,
      status: 200,
      message: 'boom',
    })
  })

  add('falls back to a deterministic message when the envelope carries no msg', async () => {
    const harness = await createHarness({ kind: 'envelope', status: 200, body: { code: 500, data: null } })
    await expectFailure(harness, request('GET', STATS_PATH, { silent: true }), {
      code: 500,
      status: 200,
      message: 'HTTP 500',
    })
  })

  // --- 传输层失败 ----------------------------------------------------------
  add('maps HTTP 404 onto HttpError(404, 404)', async () => {
    const harness = await createHarness({ kind: 'envelope', status: 404, body: { code: 404, msg: 'not found' } })
    await expectFailure(harness, request('GET', '/session/s1/nope', { silent: true }), {
      code: 404,
      status: 404,
      message: 'not found',
    })
  })

  add('maps HTTP 500 onto HttpError(500, 500)', async () => {
    const harness = await createHarness({ kind: 'envelope', status: 500, body: { code: 500, msg: 'kaboom' } })
    await expectFailure(harness, request('GET', STATS_PATH, { silent: true }), {
      code: 500,
      status: 500,
      message: 'kaboom',
    })
  })

  add('maps HTTP 401 onto HttpError(401, 401) without swallowing the code', async () => {
    const harness = await createHarness({ kind: 'envelope', status: 401, body: { code: 401, msg: 'expired' } })
    await expectFailure(harness, request('GET', STATS_PATH, { silent: true }), {
      code: 401,
      status: 401,
      message: 'expired',
    })
  })

  add('maps an unreachable network onto HttpError(0, 0)', async () => {
    const harness = await createHarness({ kind: 'network-error', message: 'Network Error' })
    await expectFailure(harness, request('GET', STATS_PATH, { silent: true }), {
      code: 0,
      status: 0,
      message: 'Network Error',
    })
  })

  add('maps a client timeout onto HttpError(0, 0)', async () => {
    const timeoutMessage = `timeout of ${HTTP_TIMEOUT_MS}ms exceeded`
    const harness = await createHarness({ kind: 'timeout', message: timeoutMessage })
    await expectFailure(harness, request('GET', STATS_PATH, { silent: true }), {
      code: 0,
      status: 0,
      message: timeoutMessage,
    })
  })

  // --- silent 语义 ---------------------------------------------------------
  add('silent: true never raises a toast', async () => {
    const harness = await createHarness({ kind: 'envelope', status: 200, body: { code: 500, msg: 'boom' } })
    await expectFailure(harness, request('GET', STATS_PATH, { silent: true }), {
      code: 500,
      status: 200,
      message: 'boom',
    })
    assert(
      harness.toastErrors() === 0,
      `silent request raised ${harness.toastErrors()} toast(s) — 10s 轮询会把静默变成每 10 秒一条错误`,
    )
  })

  add('a non-silent failure raises exactly one toast (where the end has toasts)', async () => {
    const harness = await createHarness({ kind: 'envelope', status: 200, body: { code: 500, msg: 'boom' } })
    await expectFailure(harness, request('GET', STATS_PATH), { code: 500, status: 200, message: 'boom' })
    if (!harness.hasToast) return
    assert(harness.toastErrors() === 1, `non-silent failure raised ${harness.toastErrors()} toast(s), expected 1`)
  })

  // --- 非法请求（两端同一条规则，且不许发出去）------------------------------
  const illegal: readonly { name: string; path: string; reason: string }[] = [
    { name: 'absolute url', path: 'https://evil.example/x', reason: 'scheme' },
    { name: 'protocol-relative path', path: '//evil.example/x', reason: 'double slash' },
    { name: 'dot-dot segment', path: '/a/../b', reason: 'traversal' },
    { name: 'fragment', path: '/x#y', reason: 'fragment' },
  ]
  for (const shape of illegal) {
    add(`rejects an ${shape.name} without touching the transport`, async () => {
      const harness = await createHarness({ kind: 'envelope', status: 200, body: { code: 200, msg: 'ok', data: null } })
      let error: unknown
      try {
        await harness.http.get(shape.path)
      } catch (thrown) {
        error = thrown
      }
      assert(error !== undefined, `path ${JSON.stringify(shape.path)} was accepted — ${shape.reason} 必须被拒绝`)
      const httpError = error as HttpError
      assert(httpError.name === 'HttpError', `expected HttpError, got ${String(httpError.name)}`)
      assert(httpError.code === 400, `expected code 400, got ${String(httpError.code)}`)
      assert(httpError.status === 0, `expected status 0 (never sent), got ${String(httpError.status)}`)
      assert(
        typeof httpError.message === 'string' && httpError.message.includes('invalid http request'),
        `unexpected message ${JSON.stringify(httpError.message)}`,
      )
      assert(
        harness.transportCalls() === 0,
        `transport was called ${harness.transportCalls()} time(s) for a rejected path — 非法 path 不许发请求`,
      )
    })
  }

  return cases
}
