import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchAgents, fetchSessions, restartRunner, stopRunner, deleteSession } from './rest'

/** 模拟 preload 暴露的 window.voiceApi.restGet（主进程 CORS 代理）。 */
function setRestGet(fn: ((url: string) => Promise<unknown>) | undefined): void {
  if (fn) (globalThis as { window?: unknown }).window = { voiceApi: { restGet: fn } }
  else delete (globalThis as { window?: unknown }).window
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('rest（REST 客户端 + 主进程 CORS 代理）', () => {
  it('routes fetchSessions through main-process restGet when available (CORS bypass)', async () => {
    let seenUrl = ''
    setRestGet(async (url) => {
      seenUrl = url
      return {
        ok: true,
        status: 200,
        body: JSON.stringify({
          code: 200,
          data: { sessions: [{ session_id: 's1', description: 'd' }], total: 1, skip: 0, limit: 20 },
        }),
      }
    })
    const page = await fetchSessions('http://localhost:5166', { skip: 0, limit: 20 })
    // 走的是 IPC 代理，URL 正确拼接
    expect(seenUrl).toBe('http://localhost:5166/api/session/sessions?skip=0&limit=20')
    expect(page.sessions).toHaveLength(1)
    expect(page.sessions[0].session_id).toBe('s1')
    expect(page.total).toBe(1)
  })

  it('falls back to global fetch when restGet is absent (browser / non-electron)', async () => {
    setRestGet(undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: 200, data: { sessions: [{ session_id: 's2' }], total: 1 } }), {
            status: 200,
          }),
      ),
    )
    const page = await fetchSessions('http://localhost:9001')
    expect(page.sessions[0].session_id).toBe('s2')
  })

  it('maps an IPC connection error to HttpError(status 0) with 无法连接后端 message', async () => {
    setRestGet(async () => ({ ok: false, status: 0, body: '', error: 'net::ERR_CONNECTION_REFUSED' }))
    await expect(fetchSessions('http://localhost:5166')).rejects.toMatchObject({ status: 0 })
    await expect(fetchSessions('http://localhost:5166')).rejects.toThrow(/无法连接后端/)
  })

  it('fetchAgents returns [] on 404 (session has no agents)', async () => {
    setRestGet(async () => ({ ok: false, status: 404, body: '' }))
    const agents = await fetchAgents('http://localhost:5166', 'sess')
    expect(agents).toEqual([])
  })

  it('throws HttpError carrying business code on non-200 envelope', async () => {
    setRestGet(async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify({ code: 500, msg: 'biz error', data: null }),
    }))
    await expect(fetchSessions('http://localhost:5166')).rejects.toMatchObject({ status: 500 })
  })

  it('restartRunner POSTs to runner/restart through main-process restRequest', async () => {
    const calls: Array<[string, string, unknown]> = []
    ;(globalThis as { window?: unknown }).window = {
      voiceApi: {
        restRequest: async (m: string, u: string, b?: unknown) => {
          calls.push([m, u, b])
          return { ok: true, status: 200, body: JSON.stringify({ code: 200, data: {} }) }
        },
      },
    }
    await restartRunner('http://localhost:5166', 'sess-1')
    expect(calls).toEqual([
      ['POST', 'http://localhost:5166/api/session/sess-1/runner/restart', undefined],
    ])
  })

  it('stopRunner POSTs to runner/stop', async () => {
    let seen: [string, string] | null = null
    ;(globalThis as { window?: unknown }).window = {
      voiceApi: {
        restRequest: async (m: string, u: string) => {
          seen = [m, u]
          return { ok: true, status: 200, body: JSON.stringify({ code: 200, data: {} }) }
        },
      },
    }
    await stopRunner('http://localhost:5166', 'sess-2')
    expect(seen).toEqual(['POST', 'http://localhost:5166/api/session/sess-2/runner/stop'])
  })

  it('deleteSession DELETEs the session resource and surfaces business errors', async () => {
    let seen: [string, string] | null = null
    ;(globalThis as { window?: unknown }).window = {
      voiceApi: {
        restRequest: async (m: string, u: string) => {
          seen = [m, u]
          return { ok: true, status: 200, body: JSON.stringify({ code: 200, data: {} }) }
        },
      },
    }
    await deleteSession('http://localhost:5166', 'sess-3')
    expect(seen).toEqual(['DELETE', 'http://localhost:5166/api/session/sess-3'])

    ;(globalThis as { window?: unknown }).window = {
      voiceApi: {
        restRequest: async () => ({
          ok: false,
          status: 404,
          body: JSON.stringify({ code: 404, msg: 'Session not found' }),
        }),
      },
    }
    await expect(deleteSession('http://localhost:5166', 'nope')).rejects.toMatchObject({
      status: 404,
    })
  })
})
