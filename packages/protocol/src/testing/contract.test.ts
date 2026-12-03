import { describe, expect, it } from 'vitest'
import { restOperations, restUplinkName } from '../operations/rest.ts'
import type { RestOpName } from '../operations/rest.ts'
import { allChannelDefinitions } from '../operations/events.ts'
import { ERROR_CODES, ProtocolError } from '../ports/envelope.ts'
import { HttpError } from '../ports/http.ts'
import {
  createMockPlatform,
  expectedChannelWire,
  expectedHttpPayload,
  expectedHttpWire,
  generateContractTests,
  sampleParamsFor,
  type ContractAdapter,
  type ContractCase,
} from './index.ts'

/** Run every case, returning the ones that failed (for negative/guardrail assertions). */
async function collectFailures(cases: readonly ContractCase[]): Promise<string[]> {
  const failures: string[] = []
  for (const testCase of cases) {
    try {
      await testCase.run()
    } catch (error) {
      failures.push(`${testCase.name}: ${(error as Error).message}`)
    }
  }
  return failures
}

describe('generated protocol contract tests', () => {
  const protocolCases = generateContractTests({ surface: 'protocol' })
  const bridgeCases = generateContractTests({ surface: 'bridge' })
  const opCount = new Set([...Object.keys(restOperations), ...Object.keys(allChannelDefinitions)]).size

  it('generates success/error/timeout for every op plus every error code and both bindings', () => {
    expect(protocolCases.length).toBeGreaterThanOrEqual(opCount * 3 + ERROR_CODES.length + 2)
    expect(bridgeCases.length).toBeGreaterThanOrEqual(
      Object.keys(allChannelDefinitions).length * 3 + ERROR_CODES.length + 2,
    )
  })

  it('reuses the same generator for the bridge surface', () => {
    expect(bridgeCases.every((testCase) => testCase.surface === 'bridge')).toBe(true)
    expect(protocolCases.some((testCase) => testCase.op in restOperations)).toBe(true)
  })

  it('all generated cases pass against the in-memory mock platform (1.3 baseline)', async () => {
    for (const testCase of protocolCases) await testCase.run()
    for (const testCase of bridgeCases) await testCase.run()
  })

  it('mock platform double-writes legacy keys (C14)', () => {
    const ctx = createMockPlatform()
    ctx.storage.set('broca.theme', 'dark', { legacyKeys: ['broca_display_mode'] })
    expect(ctx.storage.get('broca.theme')).toBe('dark')
    expect(ctx.storage.get('broca_display_mode')).toBe('dark')
  })
})

// ---------------------------------------------------------------------------
// Task R2.1 — adapter-driven mode (review Medium #5: no self-certification)
// ---------------------------------------------------------------------------

/** A *reference* adapter built on the protocol primitives only (no app code). */
function referenceAdapter(calls: Array<{ op: string; params: unknown }>): ContractAdapter {
  return {
    label: 'reference adapter',
    async call(op, params) {
      calls.push({ op, params })
      // Echoes the request, which is exactly what the region under test must forward.
      return { op, params }
    },
    observed: () => [],
  }
}

describe('adapter-driven generator (R2.1)', () => {
  it('drives the injected adapter for every uplink REST op and asserts the wire target', async () => {
    const calls: Array<{ op: string; params: unknown }> = []
    const cases = generateContractTests({
      surface: 'protocol',
      adapter: () => referenceAdapter(calls),
    })
    const successCases = cases.filter((testCase) => testCase.scenario === 'success')

    expect(successCases.length).toBe(Object.keys(restOperations).length)
    // The reference adapter reports no observation, so success cases must fail loudly
    // instead of silently passing — that is the self-certification guard.
    const failures = await collectFailures(successCases)
    expect(failures.length).toBe(successCases.length)
    expect(failures[0]).toMatch(/no transport call was observed/)
    expect(calls.length).toBe(successCases.length)
  })

  it('rejects the constant `() => ({ ok: true })` body that Medium #5 called out', async () => {
    const cases = generateContractTests({
      surface: 'bridge',
      adapter: () => ({
        label: 'constant fake',
        async call() {
          return { ok: true }
        },
        observed: () => [],
      }),
      ops: ['getTasks', 'getSessions'],
    })
    const failures = await collectFailures(cases)
    expect(failures.length).toBeGreaterThanOrEqual(4) // 2 ops × (success + error)
    expect(failures.every((failure) => failure.includes('constant fake'))).toBe(true)
  })

  it('rejects a handler that really issues the request but answers a constant { ok: true }', async () => {
    const cases = generateContractTests({
      surface: 'protocol',
      adapter: () => ({
        label: 'constant-response adapter',
        async call() {
          return { ok: true }
        },
        observed: () => [
          {
            transport: 'http' as const,
            wire: expectedHttpWire('getTasks', sampleParamsFor('getTasks')),
            payload: expectedHttpPayload('getTasks', sampleParamsFor('getTasks')),
          },
        ],
      }),
      ops: ['getTasks'],
    })
    const failures = await collectFailures(cases.filter((testCase) => testCase.scenario === 'success'))
    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain('constant { ok: true }')
  })

  it('detects a dropped/renamed param instead of trusting the resolved value', async () => {
    const leaking = generateContractTests({
      surface: 'protocol',
      adapter: () => ({
        label: 'param-dropping adapter',
        async call(op) {
          return { op }
        },
        observed: () => [
          { transport: 'channel' as const, wire: expectedChannelWire('getTasks'), payload: { drop: true } },
        ],
      }),
      ops: ['getTasks'],
    })
    const failures = await collectFailures(leaking)
    expect(failures.some((failure) => failure.includes('params were not forwarded verbatim'))).toBe(true)
  })

  it('detects a swallowed error (adapter resolves instead of mapping the failure)', async () => {
    const swallowing = generateContractTests({
      surface: 'protocol',
      adapter: () => ({
        label: 'error-swallowing adapter',
        async call(op) {
          return { op }
        },
        observed: () => [{ transport: 'http' as const, wire: 'GET /task/tasks', payload: sampleParamsFor('getTasks') }],
      }),
      ops: ['getTasks'],
    })
    const failures = await collectFailures(swallowing)
    expect(failures.some((failure) => failure.includes('produced no error'))).toBe(true)
  })

  it('expects the declared failure codes per scenario', async () => {
    const cases = generateContractTests({
      surface: 'protocol',
      adapter: () => ({
        label: 'status-mapping adapter',
        failureCodes: { error: 'UNAUTHORIZED', timeout: 'TRANSPORT_ERROR' },
        async call() {
          throw new ProtocolError('UNAUTHORIZED', 'nope')
        },
        observed: () => [{ transport: 'http' as const, wire: 'GET /task/tasks', payload: {} }],
      }),
      ops: ['getTasks'],
    })
    const failures = await collectFailures(cases.filter((testCase) => testCase.scenario === 'error'))
    expect(failures).toEqual([])
    // the timeout case declares TRANSPORT_ERROR but the adapter throws UNAUTHORIZED
    const timeoutFailures = await collectFailures(cases.filter((testCase) => testCase.scenario === 'timeout'))
    expect(timeoutFailures.some((failure) => failure.includes('expected TRANSPORT_ERROR'))).toBe(true)
  })

  it('adapter mode keeps the protocol-level cases (error codes, bindings, cancel)', () => {
    const cases = generateContractTests({ surface: 'protocol', adapter: () => referenceAdapter([]) })
    const scenarios = new Set(cases.map((testCase) => testCase.scenario))
    expect(scenarios.has('error-code')).toBe(true)
    expect(scenarios.has('binding')).toBe(true)
    expect(scenarios.has('cancel')).toBe(true)
    expect(scenarios.has('unknown')).toBe(true)
    const unknownCase = cases.find((testCase) => testCase.scenario === 'unknown')
    expect(unknownCase?.name).toContain('UNKNOWN_OP')
  })

  it('new REST ops are picked up automatically (no per-op list in the generator)', () => {
    const cases = generateContractTests({ surface: 'protocol', adapter: () => referenceAdapter([]) })
    const drivenOps = new Set(cases.filter((testCase) => testCase.scenario === 'success').map((c) => c.op))
    for (const op of Object.keys(restOperations) as RestOpName[]) {
      expect(drivenOps.has(op), `${op} missing from generated cases`).toBe(true)
      expect(expectedChannelWire(op)).toBe(restUplinkName(op) ?? op)
    }
  })
})

describe('mock platform http port', () => {
  it('mock_http_records_calls', async () => {
    const ctx = createMockPlatform()
    await ctx.http.get('/session/s42/stats', { query: { limit: 5 }, silent: true })
    await ctx.http.put('/files/edit', { content: 'x' }, { query: { path: '/a b.txt' } })
    expect(ctx.http.calls).toHaveLength(2)
    expect(ctx.http.calls[0]).toMatchObject({
      method: 'GET',
      path: '/session/s42/stats',
      query: { limit: '5' },
      silent: true,
      timeoutMs: 12000,
    })
    expect(ctx.http.calls[1]).toMatchObject({
      method: 'PUT',
      path: '/files/edit',
      query: { path: '/a b.txt' },
      body: { content: 'x' },
    })
  })

  it('mock http rejects invalid paths instead of pretending success', async () => {
    const ctx = createMockPlatform()
    await expect(ctx.http.get('https://evil.example/x')).rejects.toThrow(/invalid http request/)
    expect(ctx.http.calls).toHaveLength(0)
  })

  it('mock http honours the error/timeout modes with an HttpError', async () => {
    await expect(createMockPlatform({ mode: 'error' }).http.get('/x')).rejects.toBeInstanceOf(HttpError)
    await expect(createMockPlatform({ mode: 'timeout' }).http.get('/x')).rejects.toBeInstanceOf(HttpError)
  })
})
