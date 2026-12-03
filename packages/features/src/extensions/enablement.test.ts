/**
 * Boot-time enablement gate.
 *
 * This module decides whether a built-in extension is allowed to activate **at all**, and
 * it is the only part of the boot path that talks to the network — so every test here is a
 * failure-mode test. The two properties that must never regress:
 *
 * 1. **An unanswered question is not a "no".** Unreachable / timed out / malformed all
 *    collapse into `enabled: undefined`, which makes the host behave exactly as it did
 *    before the gate existed (everything on). Getting this backwards would empty the UI on
 *    a network blip — the opposite of the bug the gate fixes (a disabled extension that
 *    kept rendering because nothing ever asked).
 * 2. **Absence is not a "no" either.** The backend discovers extensions from a directory, so
 *    an id it does not list must stay enabled. No "allow-list" semantics.
 */
import { describe, expect, it, vi } from 'vitest'
import type { ExtensionSummary, PlatformContext } from '@broca/protocol'
import { BOOT_ENABLEMENT_TIMEOUT_MS, resolveBootEnablement } from './enablement'
import type { ExtensionManifest } from './contract'

function summary(id: string, enabled: boolean): ExtensionSummary {
  return {
    id,
    name: id,
    version: '1.0.0',
    loading: 'builtin',
    hosts: ['web', 'vscode'],
    description: '',
    enabled,
    error: null,
    has_backend: false,
    has_config: false,
  }
}

/** The manifest half only needs an id — the policy never reads anything else. */
function manifest(id: string): ExtensionManifest {
  return { id } as ExtensionManifest
}

function platformWith(call: PlatformContext['apiClient']['call']): Pick<PlatformContext, 'apiClient'> {
  return { apiClient: { call } as PlatformContext['apiClient'] }
}

describe('resolveBootEnablement', () => {
  it('turns off exactly the extensions the backend reports as disabled', async () => {
    const call = vi.fn(async () => ({ extensions: [summary('message-stats', false), summary('screenshot', true)] }))

    const enablement = await resolveBootEnablement(platformWith(call as never))

    expect(call).toHaveBeenCalledWith('listExtensions', undefined)
    // The whole point: the disabled built-in is refused **before** `activate()` runs.
    expect(enablement.enabled?.(manifest('message-stats'))).toBe(false)
    expect(enablement.enabled?.(manifest('screenshot'))).toBe(true)
    // The list comes back too, so the page does not have to fetch it a second time.
    expect(enablement.summaries).toHaveLength(2)
    expect(enablement.reason).toBeUndefined()
  })

  it('keeps an extension the backend never listed enabled (absence is not a "no")', async () => {
    const call = vi.fn(async () => ({ extensions: [summary('screenshot', false)] }))

    const enablement = await resolveBootEnablement(platformWith(call as never))

    // `message-stats` is unknown to this backend (misconfigured discovery dir, say) and must
    // not be swept away with the one that really is off.
    expect(enablement.enabled?.(manifest('message-stats'))).toBe(true)
    expect(enablement.enabled?.(manifest('screenshot'))).toBe(false)
  })

  it('treats a disabled row without the flag as enabled', async () => {
    const call = vi.fn(async () => ({ extensions: [{ id: 'message-stats', name: '消息统计' }] }))

    const enablement = await resolveBootEnablement(platformWith(call as never))

    expect(enablement.enabled?.(manifest('message-stats'))).toBe(true)
  })

  it('returns no policy when the backend is unreachable (fail-open, never throws)', async () => {
    const call = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    })

    const enablement = await resolveBootEnablement(platformWith(call as never))

    expect(enablement.enabled).toBeUndefined()
    expect(enablement.summaries).toBeUndefined()
    expect(enablement.reason).toBe('ECONNREFUSED')
  })

  it('returns no policy when the response is malformed', async () => {
    for (const payload of [undefined, null, {}, { extensions: 'nope' }]) {
      const call = vi.fn(async () => payload)
      const enablement = await resolveBootEnablement(platformWith(call as never))
      expect(enablement.enabled).toBeUndefined()
      expect(enablement.summaries).toBeUndefined()
      expect(enablement.reason).toBe('malformed extension list')
    }
  })

  it('gives up after the timeout instead of holding the first frame hostage', async () => {
    // A request that never settles: the VS Code host's own HTTP timeout is 30s, far beyond
    // what `mount()` may wait.
    const call = vi.fn(() => new Promise<never>(() => {}))

    const started = Date.now()
    const enablement = await resolveBootEnablement(platformWith(call as never), { timeoutMs: 10 })

    expect(enablement.enabled).toBeUndefined()
    expect(Date.now() - started).toBeLessThan(1000)
    expect(enablement.reason).toContain('timed out')
  })

  it('defaults to a bounded wait', async () => {
    // The ceiling is part of the contract (documented in docs/extensions-development.md);
    // asserting the literal stops someone from "fixing" a slow boot by bumping it silently.
    expect(BOOT_ENABLEMENT_TIMEOUT_MS).toBe(1200)
  })
})
