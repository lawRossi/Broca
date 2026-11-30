import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  EnvelopeDispatcher,
  ProtocolError,
  errorEnvelope,
  nextRequestId,
  pushEnvelope,
  requestEnvelope,
  serializeError,
  successEnvelope,
} from './envelope.ts'
import type { Envelope } from './envelope.ts'

describe('envelope dispatcher', () => {
  it('serializes request/success/error envelopes with matching ids', () => {
    const id = 'req-42'
    expect(requestEnvelope(id, 'getTasks', { page: 1 })).toEqual({
      id,
      kind: 'call',
      name: 'getTasks',
      params: { page: 1 },
    })
    expect(successEnvelope(id, { items: [] })).toEqual({ id, kind: 'call', ok: true, data: { items: [] } })
    expect(errorEnvelope(id, 'TIMEOUT', 'request timed out')).toEqual({
      id,
      kind: 'call',
      ok: false,
      error: { code: 'TIMEOUT', message: 'request timed out' },
    })
  })

  it('serializes host downlinks as push envelopes with a stable name field', () => {
    expect(pushEnvelope('connected', { connected: true }, 'push-1')).toEqual({
      id: 'push-1',
      kind: 'event',
      name: 'connected',
      payload: { connected: true },
    })
  })

  it('settles only the matching request id', async () => {
    const dispatcher = new EnvelopeDispatcher()
    const first = requestEnvelope(nextRequestId(), 'first', {})
    const transport = () => new Promise<never>(() => {})
    const promise = dispatcher.request(first, transport, 1000)
    expect(dispatcher.settle('wrong-id', successEnvelope(first.id, null))).toBe(false)
    expect(dispatcher.settle(first.id, successEnvelope(first.id, 'ok'))).toBe(true)
    await expect(promise).resolves.toMatchObject({ ok: true, data: 'ok' })
    expect(dispatcher.size).toBe(0)
  })

  it('rejects with TIMEOUT and cancels with CANCELLED', async () => {
    const dispatcher = new EnvelopeDispatcher()
    const timeoutPromise = dispatcher.request(
      requestEnvelope('req-timeout', 'slow', {}),
      () => new Promise<never>(() => {}),
      10,
    )
    await expect(timeoutPromise).rejects.toMatchObject({ code: 'TIMEOUT' })

    const cancelPromise = dispatcher.request(
      requestEnvelope('req-cancel', 'slow', {}),
      () => new Promise<never>(() => {}),
      1000,
    )
    expect(dispatcher.cancel('req-cancel')).toBe(true)
    await expect(cancelPromise).rejects.toMatchObject({ code: 'CANCELLED' })
  })

  it('keeps README JSON examples parseable as Envelope shapes', () => {
    const readme = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'README.md'), 'utf8')
    const blocks = [...readme.matchAll(/```json\n([\s\S]*?)\n```/g)].map((match) => match[1])
    const examples = blocks.flatMap((block) => block.split('\n').filter((line) => line.trim().startsWith('{')))
    expect(examples.length).toBeGreaterThanOrEqual(3)
    for (const example of examples) {
      const parsed: Envelope = JSON.parse(example) as Envelope
      expect(parsed).toMatchObject({ id: expect.any(String), kind: 'call' })
    }
  })

  it('serializes host/unknown errors to HOST_ERROR', () => {
    expect(serializeError(new Error('boom'))).toEqual({ code: 'HOST_ERROR', message: 'boom' })
    expect(serializeError(new ProtocolError('UNAUTHORIZED', 'login'))).toEqual({
      code: 'UNAUTHORIZED',
      message: 'login',
    })
    expect(serializeError('oops')).toEqual({ code: 'HOST_ERROR', message: 'oops' })
  })
})
