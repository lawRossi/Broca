/** Task 3.5b regression tests — request-id correlation (old pendingMap collision). */
import { it as test } from 'vitest'
import assert from 'node:assert/strict'

import { EnvelopeDispatcher, nextRequestId, successEnvelope } from '@broca/protocol'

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
