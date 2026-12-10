/** Regression tests — request-id correlation + single envelope wire format. */
import { afterEach, beforeEach, expect, it as test, vi } from 'vitest'
import assert from 'node:assert/strict'

import { EnvelopeDispatcher, nextRequestId, pushEnvelope, successEnvelope } from '@broca/protocol'
import { createMessenger } from './messenger'
import { resetVSCodeApiForTests } from './vscodeApi'

let posted: unknown[] = []

beforeEach(() => {
  posted = []
  resetVSCodeApiForTests()
  vi.stubGlobal('acquireVsCodeApi', () => ({
    postMessage: (message: unknown) => posted.push(message),
    getState: () => null,
    setState: () => {},
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  resetVSCodeApiForTests()
})

test('concurrent same-type requests keep distinct ids and settle independently', async () => {
  const dispatcher = new EnvelopeDispatcher()
  const sent: string[] = []
  const a = dispatcher.request({ id: nextRequestId(), kind: 'call', name: 'fetchTasks', params: {} }, async (r) => {
    sent.push(r.id)
    return await new Promise(() => undefined)
  })
  const b = dispatcher.request({ id: nextRequestId(), kind: 'call', name: 'fetchTasks', params: {} }, async (r) => {
    sent.push(r.id)
    return await new Promise(() => undefined)
  })
  assert.notEqual(sent[0], sent[1])
  assert.equal(dispatcher.size, 2)
  dispatcher.settle(sent[1], successEnvelope(sent[1], 'B'))
  dispatcher.settle(sent[0], successEnvelope(sent[0], 'A'))
  assert.equal((await a).ok, true)
  assert.equal((await b).ok, true)
  assert.equal(dispatcher.size, 0)
})

test('request-id unsubscribe is idempotent (no double settle)', () => {
  const dispatcher = new EnvelopeDispatcher()
  const id = nextRequestId()
  void dispatcher
    .request({ id, kind: 'call', name: 'getSession', params: {} }, async () => await new Promise(() => undefined))
    .catch(() => undefined)
  assert.equal(dispatcher.settle(id, successEnvelope(id, null)), true)
  assert.equal(dispatcher.settle(id, successEnvelope(id, null)), false)
})

test('downlinks are accepted only as protocol envelopes (no legacy { type, payload })', () => {
  const messenger = createMessenger()
  const received: unknown[] = []
  messenger.onDownlink('connected', (payload) => received.push(payload))

  window.dispatchEvent(new MessageEvent('message', { data: { type: 'connected', payload: { connected: true } } }))
  expect(received).toHaveLength(0)

  window.dispatchEvent(new MessageEvent('message', { data: pushEnvelope('connected', { connected: true }, 'push-1') }))
  expect(received).toEqual([{ connected: true }])
})

test('notify sends the same call envelope without waiting for a response', () => {
  const messenger = createMessenger()
  messenger.notify('ready', {})

  expect(posted).toHaveLength(1)
  expect(posted[0]).toMatchObject({ kind: 'call', name: 'ready', params: {} })
  expect(typeof (posted[0] as { id: string }).id).toBe('string')
})

/**
 * 回归：payload 里混进 Vue reactive Proxy 时，`postMessage` 会抛 DataCloneError。
 *
 * 真实故障：设置页 LLM 面板把 `buildLLMWireConfig()` 的浅拷贝直接上送，下挂对象仍是
 * Proxy。同样的 payload 在 Web 端走 axios（`JSON.stringify` 对 Proxy 透明）能存，
 * 在 VS Code 端 structured clone 直接抛错 → 请求没发出去 → 「保存配置失败」。
 * 修复在面板侧（`toWirePayload`），这里兜住**传输层**：即使将来又有谁泄漏 Proxy，
 * 归一化后重发一次也不能把一个保存动作打死。
 */
test('retries-with-json-normalized-payload when structured clone rejects a Proxy', async () => {
  const sent: unknown[] = []
  resetVSCodeApiForTests()
  vi.stubGlobal('acquireVsCodeApi', () => ({
    postMessage: (message: unknown) => {
      // 真算法：structured clone 会拒绝 Proxy 这类 exotic object。
      structuredClone(message)
      sent.push(message)
    },
    getState: () => null,
    setState: () => {},
  }))

  const messenger = createMessenger()
  const reactiveLike = new Proxy({ provider: 'openai', models: { fast: { model: 'gpt-4o-mini' } } }, {})

  const pending = messenger.call('saveLLMConfig', { config: reactiveLike })
  // 首帧 post 抛错 → 归一化重发（同一 id），宿主回包后即可 settle。
  expect(sent).toHaveLength(1)
  const { id, params } = sent[0] as { id: string; params: { config: unknown } }
  expect(() => structuredClone(params)).not.toThrow()
  expect(params.config).toEqual({ provider: 'openai', models: { fast: { model: 'gpt-4o-mini' } } })

  window.dispatchEvent(new MessageEvent('message', { data: successEnvelope(id, null) }))
  expect((await pending).ok).toBe(true)
})

test('does not double-post when the payload is already cloneable', async () => {
  const sent: unknown[] = []
  resetVSCodeApiForTests()
  vi.stubGlobal('acquireVsCodeApi', () => ({
    postMessage: (message: unknown) => {
      structuredClone(message)
      sent.push(message)
    },
    getState: () => null,
    setState: () => {},
  }))

  const messenger = createMessenger()
  const pending = messenger.call('fetchTasks', { skip: 0, limit: 10 })
  expect(sent).toHaveLength(1)
  window.dispatchEvent(new MessageEvent('message', { data: successEnvelope((sent[0] as { id: string }).id, {}) }))
  await pending
  expect(sent).toHaveLength(1)
})
