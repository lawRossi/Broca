/**
 * VS Code webview `platform.http` 适配器的**失败语义**（契约表之外的边界）。
 *
 * 契约表（`http.contract.test.ts`）只覆盖"宿主活着、按 wire 回话"的情形。真实世界里
 * 还有四种"话都传不回来"的形态，全部在这里钉死：
 *
 *   1. 旧宿主没这个通道 → `UNKNOWN_OP`，文案必须点明"宿主版本过旧"（用户唯一动作是升级）；
 *   2. 信封超时 / 取消 → messenger 直接 reject（没有 HTTP 状态可读 → `HttpError(0,0,…)`）；
 *   3. 宿主校验失败 → `VALIDATION_ERROR`，必须和 Web 端**逐字段相同**的 `HttpError(400,0,msg)`；
 *   4. 非法 path → 一个字节都不上行（`transportCalls() === 0`），文案来自同一个纯函数。
 */
import { describe, expect, it } from 'vitest'
import { errorEnvelope, ProtocolError, type ResponseEnvelope } from '@broca/protocol'
import type { Messenger } from './messenger'
import { createHttpPort, HTTP_REQUEST_CHANNEL, STALE_HOST_HTTP_MESSAGE } from './http'

/** 一个只会回固定信封（或直接 reject）的假 messenger。 */
function stubMessenger(answer: () => Promise<ResponseEnvelope>): { messenger: Messenger; calls: () => number } {
  let calls = 0
  return {
    messenger: {
      async call() {
        calls += 1
        return await answer()
      },
      notify() {},
      onDownlink: () => () => {},
      onPush: () => () => {},
    },
    calls: () => calls,
  }
}

describe('VS Code webview HttpPort — 宿主异常形态', () => {
  it('unknown_op_mentions_stale_host: 旧宿主没有该通道时文案点明「宿主版本过旧」', async () => {
    const { messenger } = stubMessenger(async () =>
      errorEnvelope('res-1', 'UNKNOWN_OP', 'unknown channel/op: httpRequest'),
    )
    const http = createHttpPort(messenger)

    const error = await http.get('/session/s1/stats').catch((thrown: unknown) => thrown)
    expect(error).toMatchObject({ name: 'HttpError', code: 0, status: 0 })
    // AC: 文案必须包含「宿主版本过旧」——否则用户会以为是网络问题而反复重试。
    expect((error as Error).message).toContain('宿主版本过旧')
    expect((error as Error).message).toBe(STALE_HOST_HTTP_MESSAGE)
    expect(HTTP_REQUEST_CHANNEL).toBe('httpRequest')
  })

  it('信封超时（messenger reject）→ HttpError(0, 0) 且保留原文超时文案', async () => {
    const { messenger } = stubMessenger(async () => {
      throw new ProtocolError('TIMEOUT', 'request timed out after 15000ms')
    })
    const http = createHttpPort(messenger)

    await expect(http.get('/session/s1/stats')).rejects.toMatchObject({
      name: 'HttpError',
      code: 0,
      status: 0,
      message: 'request timed out after 15000ms',
    })
  })

  it('宿主 VALIDATION_ERROR → 与 Web 端逐字段相同的 HttpError(400, 0, msg)', async () => {
    const detail = 'invalid http request: path must not contain a scheme (path=https://evil/x)'
    const { messenger } = stubMessenger(async () => errorEnvelope('res-1', 'VALIDATION_ERROR', detail))
    const http = createHttpPort(messenger)

    await expect(http.get('/session/s1/stats')).rejects.toMatchObject({
      name: 'HttpError',
      code: 400,
      status: 0,
      message: detail,
    })
  })

  it('其他宿主错误（HOST_ERROR 等）退化成 HttpError(0, 0, msg)', async () => {
    const { messenger } = stubMessenger(async () => errorEnvelope('res-1', 'HOST_ERROR', 'backend exploded'))
    const http = createHttpPort(messenger)

    await expect(http.get('/session/s1/stats')).rejects.toMatchObject({
      code: 0,
      status: 0,
      message: 'backend exploded',
    })
  })

  it('非法 path 在发出前被拒（0 次上行），文案与 Web 端同源', async () => {
    const { messenger, calls } = stubMessenger(async () => errorEnvelope('res-1', 'HOST_ERROR', 'never sent'))
    const http = createHttpPort(messenger)

    for (const path of ['https://evil.example/x', '//evil.example/x', '/a/../b', '/x#y', 'session/s1']) {
      const error = await http.get(path).catch((thrown: unknown) => thrown)
      expect(error).toMatchObject({ name: 'HttpError', code: 400, status: 0 })
      expect((error as Error).message).toContain('invalid http request')
    }
    expect(calls()).toBe(0)
  })

  it('normalizes_before_uplink: 方法大写、query 字符串化、timeout 夹到 12000', async () => {
    const seen: unknown[] = []
    const messenger: Messenger = {
      async call(name, params) {
        seen.push({ name, params })
        return {
          id: 'res-1',
          kind: 'call',
          ok: true,
          data: { code: 200, status: 200, message: 'ok', data: { ok: true } },
        }
      },
      notify() {},
      onDownlink: () => () => {},
      onPush: () => () => {},
    }
    const http = createHttpPort(messenger)

    await expect(
      http.request({ method: 'GET', path: '/session/s1/stats', query: { limit: 20, flag: null }, timeoutMs: 99999 }),
    ).resolves.toEqual({ ok: true })
    // `null` 表示"这个过滤器没选"，必须丢掉而不是发 `?flag=null`；超时夹到协议上限。
    expect(seen).toEqual([
      {
        name: HTTP_REQUEST_CHANNEL,
        params: {
          method: 'GET',
          path: '/session/s1/stats',
          query: { limit: '20' },
          body: undefined,
          timeoutMs: 12000,
          silent: false,
        },
      },
    ])
  })

  it('reads the business code out of the host wire (200 + code 500 不是成功)', async () => {
    const { messenger } = stubMessenger(async () => ({
      id: 'res-1',
      kind: 'call' as const,
      ok: true as const,
      data: { code: 500, status: 200, message: 'boom', data: null },
    }))
    const http = createHttpPort(messenger)

    await expect(http.get('/session/s1/stats')).rejects.toMatchObject({
      name: 'HttpError',
      code: 500,
      status: 200,
      message: 'boom',
    })
  })
})
