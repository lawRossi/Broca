import { describe, expect, it } from 'vitest'
import {
  HTTP_INVALID_REQUEST_CODE,
  HTTP_TIMEOUT_MIN_MS,
  HTTP_TIMEOUT_MS,
  HttpError,
  httpInvalidRequestError,
  httpStatusMessage,
  httpWireFromEnvelope,
  httpWireFromTransportFailure,
  normalizeHostHttpRequest,
  readHttpWireResult,
} from './http.ts'
import type { HttpWireResult } from './http.ts'
import { ProtocolError } from './envelope.ts'
import { generateHttpContractCases } from '../testing/http.ts'

function wire(overrides: Partial<HttpWireResult> = {}): HttpWireResult {
  return { code: 200, status: 200, message: '', data: null, ...overrides }
}

describe('generateHttpContractCases', () => {
  // 用例表本身是两端的唯一事实源：条数太少等于没锁住语义。
  const cases = generateHttpContractCases(() => {
    throw new Error('generation must not touch the harness')
  })

  it('cases_cover_envelope_and_transport_failures', () => {
    expect(cases.length).toBeGreaterThanOrEqual(10)
    const names = cases.map((testCase) => testCase.name).join('\n')
    // 后端信封：HTTP 200 + code≠200 必须是一条独立用例（专治"成功的失败响应"）。
    expect(names).toMatch(/HTTP 200 \+ code 500/)
    expect(names).toMatch(/no msg/)
    expect(names).toMatch(/404/)
    expect(names).toMatch(/500/)
    expect(names).toMatch(/401/)
    expect(names).toMatch(/network/)
    expect(names).toMatch(/timeout/)
    expect(names).toMatch(/silent/)
    // 四种非法 path 形态各一条，且都断言"没有发出去"。
    expect(cases.filter((testCase) => testCase.name.startsWith('rejects an ')).length).toBe(4)
  })

  it('case names are unique', () => {
    const names = cases.map((testCase) => testCase.name)
    expect(new Set(names).size).toBe(names.length)
  })
})

describe('readHttpWireResult', () => {
  it('http_result_from_wire_matches_table', () => {
    // 商定的三元组：(code, status, message)。
    const table: readonly { wire: HttpWireResult; expected: [number, number, string] | 'ok' }[] = [
      { wire: wire({ code: 500, status: 200, message: 'x' }), expected: [500, 200, 'x'] },
      { wire: wire({ code: 404, status: 404, message: 'nope' }), expected: [404, 404, 'nope'] },
      { wire: wire({ code: 500, status: 500, message: 'kaboom' }), expected: [500, 500, 'kaboom'] },
      { wire: wire({ code: 401, status: 401, message: 'expired' }), expected: [401, 401, 'expired'] },
      { wire: wire({ code: 0, status: 0, message: 'Network Error' }), expected: [0, 0, 'Network Error'] },
      { wire: wire({ code: 200, status: 200, data: { a: 1 } }), expected: 'ok' },
      // 传输层 2xx 但信封缺 code：视为 200（`httpWireFromEnvelope` 负责补）。
      { wire: wire({ code: 200, status: 201, data: 'created' }), expected: 'ok' },
    ]
    for (const row of table) {
      if (row.expected === 'ok') {
        expect(readHttpWireResult(row.wire)).toEqual(row.wire.data)
        continue
      }
      let error: unknown
      try {
        readHttpWireResult(row.wire)
      } catch (thrown) {
        error = thrown
      }
      expect(error, `expected a throw for ${JSON.stringify(row.wire)}`).toBeInstanceOf(HttpError)
      const httpError = error as HttpError
      expect([httpError.code, httpError.status, httpError.message]).toEqual(row.expected)
    }
  })

  it('keeps name=HttpError so both ends are recognizable', () => {
    const error = httpInvalidRequestError(new ProtocolError('VALIDATION_ERROR', 'nope'))
    expect(error.name).toBe('HttpError')
    expect(error).toBeInstanceOf(HttpError)
    expect([error.code, error.status, error.message]).toEqual([HTTP_INVALID_REQUEST_CODE, 0, 'nope'])
  })
})

describe('httpWireFromEnvelope', () => {
  it('honours the backend envelope even on HTTP 200', () => {
    expect(httpWireFromEnvelope(200, { code: 500, msg: 'boom', data: 'IGNORED' })).toEqual({
      code: 500,
      status: 200,
      message: 'boom',
      data: 'IGNORED',
    })
    expect(httpWireFromEnvelope(200, { code: 200, msg: 'ok', data: { a: 1 } })).toEqual({
      code: 200,
      status: 200,
      message: 'ok',
      data: { a: 1 },
    })
  })

  it('synthesises a code when the body is not an envelope', () => {
    // 网关 502 的 HTML：没有信封 → code 退化为传输层状态，body 本身就是载荷。
    expect(httpWireFromEnvelope(502, '<html>bad gateway</html>')).toMatchObject({ code: 502, status: 502 })
    expect(httpWireFromEnvelope(200, { hello: 'world' })).toEqual({
      code: 200,
      status: 200,
      message: httpStatusMessage(200),
      data: { hello: 'world' },
    })
  })

  it('gives a deterministic message when the envelope has no msg', () => {
    expect(httpWireFromEnvelope(200, { code: 500, data: null }).message).toBe('HTTP 500')
    expect(httpWireFromTransportFailure('Network Error')).toEqual({
      code: 0,
      status: 0,
      message: 'Network Error',
      data: undefined,
    })
  })
})

describe('normalizeHostHttpRequest', () => {
  const valid = { method: 'GET', path: '/session/s1/stats' } as const

  it('normalize_accepts_a_relative_path_and_defaults_timeout', () => {
    expect(normalizeHostHttpRequest(valid)).toEqual({
      method: 'GET',
      path: '/session/s1/stats',
      query: {},
      body: undefined,
      timeoutMs: HTTP_TIMEOUT_MS,
      silent: false,
    })
  })

  it('normalize_rejects_absolute_url', () => {
    expect(() => normalizeHostHttpRequest({ ...valid, path: 'https://evil.example/x' })).toThrow(ProtocolError)
    expect(() => normalizeHostHttpRequest({ ...valid, path: 'https://evil.example/x' })).toThrow(/scheme/)
  })

  it('normalize_rejects_protocol_relative_path', () => {
    expect(() => normalizeHostHttpRequest({ ...valid, path: '//evil.example/x' })).toThrow(/must not start with "\/\/"/)
  })

  it('normalize_rejects_dot_dot_segment', () => {
    expect(() => normalizeHostHttpRequest({ ...valid, path: '/a/../b' })).toThrow(/"\.\." segment/)
    // 相邻但合法的路径不能被误伤。
    expect(normalizeHostHttpRequest({ ...valid, path: '/a/..b/c' }).path).toBe('/a/..b/c')
  })

  it('normalize_rejects_fragment', () => {
    expect(() => normalizeHostHttpRequest({ ...valid, path: '/x#y' })).toThrow(/fragment/)
  })

  it('normalize_clamps_timeout_to_the_documented_range', () => {
    expect(normalizeHostHttpRequest({ ...valid, timeoutMs: 99999 }).timeoutMs).toBe(HTTP_TIMEOUT_MS)
    expect(normalizeHostHttpRequest({ ...valid, timeoutMs: 1 }).timeoutMs).toBe(HTTP_TIMEOUT_MIN_MS)
    expect(normalizeHostHttpRequest({ ...valid, timeoutMs: 3000 }).timeoutMs).toBe(3000)
    // 非数字不能被"夹取"，必须直接拒绝 —— 否则两端会各自猜一个默认值。
    expect(() => normalizeHostHttpRequest({ ...valid, timeoutMs: '3000' })).toThrow(ProtocolError)
  })

  it('normalize_coerces_query_and_drops_empty_filters', () => {
    expect(
      normalizeHostHttpRequest({
        ...valid,
        query: { keyword: 'hi', limit: 20, fresh: true, skip: null, gone: undefined },
      }).query,
    ).toEqual({ keyword: 'hi', limit: '20', fresh: 'true' })
  })

  it('normalize_rejects_unsupported_method_and_query_values', () => {
    expect(() => normalizeHostHttpRequest({ ...valid, method: 'TRACE' })).toThrow(/unsupported method/)
    expect(() => normalizeHostHttpRequest({ ...valid, query: { deep: { a: 1 } } })).toThrow(/"deep"/)
  })
})
