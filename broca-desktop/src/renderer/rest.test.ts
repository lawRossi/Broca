import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  fetchAgents,
  fetchSessions,
  restartRunner,
  stopRunner,
  deleteSession,
  createSession,
  fetchLLMProviders,
  fetchLLMModels,
  listFiles,
  getHomeDirectory,
  fetchCommands,
  completeFiles,
  uploadFile,
} from './rest'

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

  it('createSession POSTs params to /api/session/sessions and returns result', async () => {
    let seen: [string, string, unknown] | null = null
    ;(globalThis as { window?: unknown }).window = {
      voiceApi: {
        restRequest: async (m: string, u: string, b?: unknown) => {
          seen = [m, u, b]
          return {
            ok: true,
            status: 200,
            body: JSON.stringify({ code: 200, data: { session_id: 'new-1', workspace: '/tmp/ws' } }),
          }
        },
      },
    }
    const result = await createSession('http://localhost:5166', {
      category: 'normal',
      description: 'hi',
      workspace: '/tmp/ws',
      provider: 'deepseek',
      model: 'deepseek-chat',
    })
    expect(seen).toEqual([
      'POST',
      'http://localhost:5166/api/session/sessions',
      {
        category: 'normal',
        description: 'hi',
        workspace: '/tmp/ws',
        provider: 'deepseek',
        model: 'deepseek-chat',
      },
    ])
    expect(result.session_id).toBe('new-1')
    expect(result.workspace).toBe('/tmp/ws')
  })

  it('createSession surfaces business errors (e.g. agent-orchestration without agents)', async () => {
    ;(globalThis as { window?: unknown }).window = {
      voiceApi: {
        restRequest: async () => ({
          ok: true,
          status: 200,
          body: JSON.stringify({ code: 400, msg: 'workspace中未找到Agent配置', data: null }),
        }),
      },
    }
    await expect(
      createSession('http://localhost:5166', { category: 'agent-orchestration' }),
    ).rejects.toThrow(/未找到Agent配置/)
  })

  it('fetchLLMProviders / fetchLLMModels GET the config endpoints and normalize arrays', async () => {
    const urls: string[] = []
    setRestGet(async (url) => {
      urls.push(url)
      if (url.endsWith('/llm/providers')) {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({ code: 200, data: [{ id: 'deepseek', name: 'DeepSeek' }] }),
        }
      }
      return {
        ok: true,
        status: 200,
        body: JSON.stringify({ code: 200, data: [{ id: 'deepseek-chat', name: 'deepseek-chat' }] }),
      }
    })
    const providers = await fetchLLMProviders('http://localhost:5166')
    expect(providers).toEqual([{ id: 'deepseek', name: 'DeepSeek' }])
    const models = await fetchLLMModels('http://localhost:5166', 'deepseek')
    expect(models).toEqual([{ id: 'deepseek-chat', name: 'deepseek-chat' }])
    expect(urls).toEqual([
      'http://localhost:5166/api/config/llm/providers',
      'http://localhost:5166/api/config/llm/models/deepseek',
    ])
  })

  it('fetchLLMModels returns [] when data is not an array', async () => {
    setRestGet(async () => ({ ok: true, status: 200, body: JSON.stringify({ code: 200, data: null }) }))
    expect(await fetchLLMModels('http://localhost:5166', 'x')).toEqual([])
  })

  it('listFiles passes path and normalizes the file listing shape', async () => {
    let seenUrl = ''
    setRestGet(async (url) => {
      seenUrl = url
      return {
        ok: true,
        status: 200,
        body: JSON.stringify({
          code: 200,
          data: {
            current_path: '/tmp',
            parent_path: '/',
            files: [
              { name: 'a', path: '/tmp/a', is_dir: true },
              { name: 'b.txt', path: '/tmp/b.txt', is_dir: false },
            ],
          },
        }),
      }
    })
    const res = await listFiles('http://localhost:5166', '/tmp')
    expect(seenUrl).toBe('http://localhost:5166/api/files?path=%2Ftmp')
    expect(res.current_path).toBe('/tmp')
    expect(res.parent_path).toBe('/')
    expect(res.files).toHaveLength(2)
    expect(res.files[0]).toMatchObject({ name: 'a', is_dir: true })
  })

  it('getHomeDirectory reads home_dir from the response envelope', async () => {
    setRestGet(async (url) => {
      expect(url).toBe('http://localhost:5166/api/files/home')
      return { ok: true, status: 200, body: JSON.stringify({ code: 200, data: { home_dir: '/home/u' } }) }
    })
    expect(await getHomeDirectory('http://localhost:5166')).toBe('/home/u')
  })

  it('fetchCommands returns the commands array from the envelope', async () => {
    setRestGet(async (url) => {
      expect(url).toBe('http://localhost:5166/api/commands')
      return {
        ok: true,
        status: 200,
        body: JSON.stringify({ code: 200, data: { commands: [{ name: 'help', description: 'd', short_description: 's' }] } }),
      }
    })
    const cmds = await fetchCommands('http://localhost:5166')
    expect(cmds).toEqual([{ name: 'help', description: 'd', short_description: 's' }])
  })

  it('completeFiles passes base + prefix and returns completions', async () => {
    let seenUrl = ''
    setRestGet(async (url) => {
      seenUrl = url
      return {
        ok: true,
        status: 200,
        body: JSON.stringify({
          code: 200,
          data: { completions: [{ name: 'index.ts', path: 'src/index.ts', is_dir: false }] },
        }),
      }
    })
    const list = await completeFiles('http://localhost:5166', { base: '/ws', prefix: 'src/' })
    expect(seenUrl).toBe('http://localhost:5166/api/files/complete?base=%2Fws&prefix=src%2F')
    expect(list).toEqual([{ name: 'index.ts', path: 'src/index.ts', is_dir: false }])
  })

  it('uploadFile routes through main-process restUpload (IPC) and returns metadata', async () => {
    let seen: { url: string; name: string; type: string; bytes: Uint8Array } | null = null
    ;(globalThis as { window?: unknown }).window = {
      voiceApi: {
        restUpload: async (url: string, name: string, type: string, bytes: Uint8Array) => {
          seen = { url, name, type, bytes }
          return {
            ok: true,
            status: 200,
            body: JSON.stringify({
              code: 200,
              data: { name: 'a.txt', path: '/up/a.txt', local_path: '/up/a.txt', size: 3, type: 'text/plain', sha256: 'x' },
            }),
          }
        },
      },
    }
    const file = new File(['abc'], 'a.txt', { type: 'text/plain' })
    const data = await uploadFile('http://localhost:5166', file)
    expect(seen).not.toBeNull()
    expect(seen!.url).toBe('http://localhost:5166/api/files/upload')
    expect(seen!.name).toBe('a.txt')
    expect(seen!.type).toBe('text/plain')
    expect(Buffer.from(seen!.bytes).toString()).toBe('abc')
    expect(data).toMatchObject({ name: 'a.txt', local_path: '/up/a.txt', sha256: 'x' })
  })

  it('uploadFile falls back to fetch FormData when IPC is absent', async () => {
    setRestGet(undefined)
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({ code: 200, data: { name: 'b.txt', path: '/up/b.txt' } }),
        { status: 200 },
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const file = new File(['hi'], 'b.txt', { type: 'text/plain' })
    const data = await uploadFile('http://localhost:5166', file)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://localhost:5166/api/files/upload')
    expect(init.method).toBe('POST')
    expect(init.body).toBeInstanceOf(FormData)
    expect(data).toMatchObject({ name: 'b.txt', path: '/up/b.txt' })
  })
})
