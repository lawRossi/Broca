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
