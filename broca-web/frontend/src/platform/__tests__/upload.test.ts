/**
 * Tests for the dual-channel upload module (Task 3.4 / 4.1).
 *
 * - No cloud storage → protocol uploadFile op (backend local disk), returns local_path.
 * - Cloud storage configured → S3 direct upload, returns storage_key.
 * - sha256 always computed (crypto.subtle when available, js-sha256 fallback).
 * 4.1: the platform module calls apiClient (http.get/post) directly; no @/api facade.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { sha256 as jsSha256 } from 'js-sha256'
import { restOperations } from '@broca/protocol'

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  putObjectInputs: [] as unknown[],
}))

vi.mock('@/platform/http', () => ({
  default: { get: mocks.get, post: mocks.post, put: vi.fn(), delete: vi.fn() },
  http: { get: mocks.get, post: mocks.post, put: vi.fn(), delete: vi.fn() },
}))

vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: class {
    async send() {
      return {}
    }
  },
  PutObjectCommand: class {
    input: unknown
    constructor(input: unknown) {
      this.input = input
      mocks.putObjectInputs.push(input)
    }
  },
}))

async function loadModule() {
  vi.resetModules()
  return await import('@/platform/upload')
}

beforeEach(() => {
  mocks.get.mockReset()
  mocks.post.mockReset()
  mocks.putObjectInputs.length = 0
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

describe('uploadFile channel selection', () => {
  it('uses backend upload when no cloud storage is configured', async () => {
    mocks.get.mockResolvedValue({ storage: undefined })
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
    expect(res.storage_key).toBeUndefined()
  })

  it('uses S3 direct upload when cloud storage is configured', async () => {
    mocks.get.mockResolvedValue({
      storage: {
        backend: 'cloudflare',
        cloudflare_account_id: 'acc',
        cloudflare_access_key_id: 'key',
        cloudflare_secret_access_key: 'secret',
        cloudflare_bucket: 'bucket',
        cloudflare_public_url: 'https://pub.example.com',
      },
    })

    const { uploadFile } = await loadModule()
    const file = new File([new Uint8Array([1, 2, 3, 4])], 'y.png', { type: 'image/png' })
    const res = await uploadFile(file)

    expect(mocks.post).not.toHaveBeenCalled()
    expect(res.storage_key).toBeDefined()
    expect(res.storage_key).toBe(res.path)
    expect(res.local_path).toBeUndefined()
    expect(res.url?.startsWith('https://pub.example.com/')).toBe(true)
    expect(typeof res.sha256).toBe('string')
    expect(res.sha256).toHaveLength(64)
  })

  it('sets immutable Cache-Control on S3 objects so R2 custom domain caches <img> loads', async () => {
    mocks.get.mockResolvedValue({
      storage: {
        backend: 'cloudflare',
        cloudflare_account_id: 'acc',
        cloudflare_access_key_id: 'key',
        cloudflare_secret_access_key: 'secret',
        cloudflare_bucket: 'bucket',
        cloudflare_public_url: 'https://pub.example.com',
      },
    })

    const { uploadFile } = await loadModule()
    const file = new File([new Uint8Array([1, 2, 3, 4])], 'cache.png', { type: 'image/png' })
    await uploadFile(file)

    expect(mocks.putObjectInputs).toHaveLength(1)
    expect((mocks.putObjectInputs[0] as { CacheControl?: string }).CacheControl).toBe(
      'public, max-age=31536000, immutable',
    )
  })
})
