/**
 * Tests for the upload module (Task 3.4 / 4.1).
 *
 * - All uploads go through the protocol uploadFile op (backend local disk),
 *   returning local_path + sha256.
 * - sha256 always computed (crypto.subtle when available, js-sha256 fallback).
 * 4.1: the platform module calls apiClient (http.get/post) directly; no @/api facade.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { sha256 as jsSha256 } from 'js-sha256'
import { restOperations } from '@broca/protocol'

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}))

vi.mock('@/platform/http', () => ({
  default: { get: mocks.get, post: mocks.post, put: vi.fn(), delete: vi.fn() },
  http: { get: mocks.get, post: mocks.post, put: vi.fn(), delete: vi.fn() },
}))

async function loadModule() {
  vi.resetModules()
  return await import('@/platform/upload')
}

beforeEach(() => {
  mocks.get.mockReset()
  mocks.post.mockReset()
})

describe('computeSha256', () => {
  it('matches js-sha256 for known bytes (subtle path)', async () => {
    const bytes = new Uint8Array([0, 1, 2, 3, 255, 254, 128, 42])
    const expected = jsSha256(bytes)
    const { computeSha256FromBuffer } = await loadModule()
    expect(await computeSha256FromBuffer(bytes.buffer)).toBe(expected)
  })

  it('falls back to js-sha256 when crypto.subtle is unavailable', async () => {
    const bytes = new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2, 1])
    const expected = jsSha256(bytes)
    const { computeSha256FromBuffer } = await loadModule()
    const original = crypto.subtle
    Object.defineProperty(crypto, 'subtle', { value: undefined, configurable: true })
    try {
      expect(await computeSha256FromBuffer(bytes.buffer)).toBe(expected)
    } finally {
      Object.defineProperty(crypto, 'subtle', { value: original, configurable: true })
    }
  })
})

describe('uploadFile', () => {
  it('uploads via the backend and returns local_path + sha256', async () => {
    mocks.post.mockResolvedValue({
      name: 'x.png',
      url: `${restOperations.listFiles.path}/raw?path=%2Fabs%2Fx.png`,
      path: '/abs/x.png',
      local_path: '/abs/x.png',
      size: 4,
      type: 'image/png',
      sha256: 'deadbeef',
    })

    const { uploadFile } = await loadModule()
    const file = new File([new Uint8Array([1, 2, 3, 4])], 'x.png', { type: 'image/png' })
    const res = await uploadFile(file)

    expect(mocks.post).toHaveBeenCalledTimes(1)
    expect(res.local_path).toBe('/abs/x.png')
    expect(res.sha256).toBe('deadbeef')
    expect('storage_key' in res).toBe(false)
  })
})
