/** Regression: one Web context, protocol-driven calls, C07 upload. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { restOperations, usePlatform } from '@broca/protocol'

const get = vi.fn()
const post = vi.fn()
vi.mock('@/platform/http', () => ({
  default: { get, post, put: vi.fn(), delete: vi.fn() },
  http: { get, post, put: vi.fn(), delete: vi.fn() },
}))

// 4.1: platform/upload.ts now calls apiClient directly (no @/api facade).
const uploadResponse = {
  name: 'a.txt',
  url: 'https://example.test/a.txt',
  path: '/uploads/a.txt',
  local_path: '/tmp/a.txt',
  size: 3,
  type: 'text/plain',
  sha256: 'abc123',
}

describe('single Web PlatformContext', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    get.mockResolvedValue({ sessions: [], storage: undefined })
    post.mockResolvedValue(uploadResponse)
  })

  it('installs exactly one context and exposes the tested adapter', async () => {
    const { ensureWebPlatform } = await import('@/platform')
    const { apiClient } = await import('@/platform/apiClient')
    ensureWebPlatform()
    ensureWebPlatform()
    expect(usePlatform().apiClient).toBe(apiClient)
    expect(usePlatform().platform).toBe('web')
  })

  it('resolves a REST passthrough op through the protocol table', async () => {
    const { apiClient } = await import('@/platform/apiClient')
    await expect(apiClient.call('getSessions', {})).resolves.toEqual({ sessions: [] })
    expect(get).toHaveBeenCalledWith(restOperations.getSessions.path, expect.objectContaining({ params: {} }))
  })

  it('uploadFile carries sha256 from the shared hostBridge path (C07)', async () => {
    const { webHostBridge } = await import('@/platform/hostBridge')
    const result = await webHostBridge.uploadFile({ name: 'a.txt', content: 'abc' })
    expect(result.sha256).toBe('abc123')
    expect(result.path).toBe('/uploads/a.txt')
  })

  it('Web session hook is reactive so the shared store re-syncs on navigation', async () => {
    // Regression: the Web platform must expose the active session id through a
    // Vue reactive source, otherwise the shared store's
    // `computed(() => currentRouteSessionId())` never recomputes on a route
    // change and `autoConnectAndSubscribe` (runner start/stop, history, agents)
    // silently no-ops once `sessionId` goes empty — "启动进程 点了没反应".
    const { computed } = await import('vue')
    const { currentRouteSessionId } = await import('@broca/features')
    const { ensureWebPlatform, webRouteSessionId } = await import('@/platform')
    ensureWebPlatform()
    const urlSessionId = computed(() => currentRouteSessionId())
    webRouteSessionId.value = 'session_reactivity_check'
    // synchronous read, before any async router sync can run
    expect(urlSessionId.value).toBe('session_reactivity_check')
    webRouteSessionId.value = ''
  })
})
