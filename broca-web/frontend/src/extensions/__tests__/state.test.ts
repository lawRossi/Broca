/**
 * Task 5.1 — backend reconciliation for the Web extension store.
 *
 * The store's contract is asymmetric on purpose, and these three cases are that contract:
 *
 * 1. the backend's `enabled:false` is applied on load (it is the persisted truth);
 * 2. when the backend is **unreachable**, nothing is re-enabled — a blip must not undo the
 *    user's last click (`backend_unreachable_keeps_local_disabled_state`);
 * 3. when the **write** fails, the switch and the contribution both roll back
 *    (`toggle_failure_rolls_back_switch`), so the panel never shows a state that was not
 *    saved.
 *
 * A real `ExtensionHost` is used (not a stub): "the entry is gone" is asserted through the
 * actual contribution registry, which is what the chat header renders from.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import * as vue from 'vue'
import * as ui from '@broca/ui'
import { createExtensionHost, createNavigation, type ExtensionHost, type ExtensionManifest } from '@broca/features'
import type { ExtensionSummary, PlatformContext } from '@broca/protocol'
import { attachWebExtensions, resetWebExtensions, setLoadedStates, useWebExtensions } from '../state'

const MESSAGE_SEARCH: ExtensionManifest = {
  id: 'message-search',
  name: '消息搜索',
  version: '1.0.0',
  apiVersion: 1,
  loading: 'builtin',
}

function summary(overrides: Partial<ExtensionSummary> = {}): ExtensionSummary {
  return {
    id: 'message-search',
    name: '消息搜索',
    version: '1.0.0',
    loading: 'builtin',
    hosts: ['web'],
    description: '',
    enabled: true,
    error: null,
    has_backend: true,
    has_config: false,
    ...overrides,
  }
}

function platformWith(call: PlatformContext['apiClient']['call']): PlatformContext {
  return {
    platform: 'web',
    apiClient: { call } as unknown as PlatformContext['apiClient'],
    realtime: {} as PlatformContext['realtime'],
    hostBridge: {} as PlatformContext['hostBridge'],
    http: {} as PlatformContext['http'],
    storage: { get: () => null, set: () => {}, remove: () => {} },
    feedback: { success() {}, info() {}, warn() {}, error() {}, confirm: async () => true },
    capabilities: {
      nativeAudio: false,
      nativeFilePicker: false,
      treeView: false,
      diffEditor: false,
      clipboard: false,
      screenCapture: false,
    },
  }
}

/** A host with `message-search` active and one `header-actions` entry (the chat 🔍). */
async function hostWithSearchEntry(): Promise<ExtensionHost> {
  const host = createExtensionHost({
    platform: platformWith(vi.fn()),
    navigation: createNavigation(),
    host: 'web',
    vue,
    ui: {
      ComponentRegistry: ui.ComponentRegistry,
      registerTheme: ui.registerTheme,
      unregisterTheme: ui.unregisterTheme,
    },
    sharedGlobals: () => ({ vue }),
    screenHost: false,
  })
  await host.activate(
    {
      activate: (context) => {
        context.contributions.slot('header-actions', defineComponent({ setup: () => () => h('button', '🔍') }))
      },
    },
    MESSAGE_SEARCH,
  )
  return host
}

function headerEntries(host: ExtensionHost): number {
  return host.registry.contributionsFor('header-actions').length
}

beforeEach(() => {
  resetWebExtensions()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  resetWebExtensions()
})

describe('Web extension store', () => {
  it('sync_from_backend_deactivates_disabled_extension', async () => {
    const host = await hostWithSearchEntry()
    expect(headerEntries(host)).toBe(1)
    const call = vi.fn(async () => ({ extensions: [summary({ enabled: false })] }))
    attachWebExtensions({
      extensionHost: host,
      platform: platformWith(call as unknown as PlatformContext['apiClient']['call']),
      reload: async () => {},
    })

    await useWebExtensions().syncFromBackend()

    // Backend truth applied: the 🔍 entry is gone and the state says why.
    expect(headerEntries(host)).toBe(0)
    expect(useWebExtensions().summaries.value[0]?.enabled).toBe(false)
    expect(useWebExtensions().states.value[0]).toMatchObject({ id: 'message-search', status: 'disabled' })
  })

  /**
   * The boot gate already fetched the list, so the post-mount reconciliation must not ask
   * again (`main.ts` hands `resolveBootEnablement().summaries` over). It must still *apply*
   * it: that pass is what downgrades an external extension the loader just injected.
   */
  it('sync_from_backend_reuses_the_boot_list_without_a_second_request', async () => {
    const host = await hostWithSearchEntry()
    expect(headerEntries(host)).toBe(1)
    const call = vi.fn(async () => {
      throw new Error('must not be called: the boot gate already answered')
    })
    attachWebExtensions({
      extensionHost: host,
      platform: platformWith(call as unknown as PlatformContext['apiClient']['call']),
      reload: async () => {},
    })

    await useWebExtensions().syncFromBackend([summary({ enabled: false })])

    expect(call).not.toHaveBeenCalled()
    // Still downgraded — reusing the answer does not turn the pass into a no-op.
    expect(headerEntries(host)).toBe(0)
    expect(useWebExtensions().summaries.value[0]?.enabled).toBe(false)
  })

  it('backend_unreachable_keeps_local_disabled_state', async () => {
    const host = await hostWithSearchEntry()
    const call = vi.fn(async () => ({ extensions: [summary({ enabled: true })] }))
    const platform = platformWith(call as unknown as PlatformContext['apiClient']['call'])
    attachWebExtensions({ extensionHost: host, platform, reload: async () => {} })

    // The user turns it off locally (write succeeds)…
    await useWebExtensions().setEnabled('message-search', false)
    expect(headerEntries(host)).toBe(0)

    // …then the backend becomes unreachable.
    call.mockRejectedValue(new Error('ECONNREFUSED'))
    await expect(useWebExtensions().syncFromBackend()).resolves.toBeUndefined()

    // The entry stays hidden: a failed reconciliation never re-enables anything.
    expect(headerEntries(host)).toBe(0)
    expect(useWebExtensions().states.value.find((entry) => entry.id === 'message-search')?.status).toBe('disabled')
  })

  it('toggle_failure_rolls_back_switch', async () => {
    const host = await hostWithSearchEntry()
    const call = vi.fn(async () => ({ extensions: [summary()] }))
    const platform = platformWith(call as unknown as PlatformContext['apiClient']['call'])
    attachWebExtensions({ extensionHost: host, platform, reload: async () => {} })
    await useWebExtensions().syncFromBackend()
    expect(useWebExtensions().summaries.value[0]?.enabled).toBe(true)

    // PUT fails: the switch must end up where it started, contributions included.
    call.mockRejectedValue(new Error('PUT 500'))
    await expect(useWebExtensions().setEnabled('message-search', false)).rejects.toThrow('PUT 500')

    expect(headerEntries(host)).toBe(1)
    expect(useWebExtensions().summaries.value[0]?.enabled).toBe(true)
    expect(useWebExtensions().states.value.find((entry) => entry.id === 'message-search')?.status).toBe('active')
  })

  it('loader verdicts show up in states (version mismatch is visible, not silent)', () => {
    const host = createHostWithoutExtensions()
    attachWebExtensions({
      extensionHost: host,
      platform: platformWith(vi.fn()),
      reload: async () => {},
    })
    setLoadedStates([{ id: 'broken', status: 'failed', error: 'host api mismatch (plugin 999, host 1)' }])

    expect(useWebExtensions().states.value).toEqual([
      { id: 'broken', status: 'failed', error: 'host api mismatch (plugin 999, host 1)' },
    ])
  })
})

function createHostWithoutExtensions(): ExtensionHost {
  return createExtensionHost({
    platform: platformWith(vi.fn()),
    navigation: createNavigation(),
    host: 'web',
    vue,
    ui: {
      ComponentRegistry: ui.ComponentRegistry,
      registerTheme: ui.registerTheme,
      unregisterTheme: ui.unregisterTheme,
    },
    sharedGlobals: () => ({ vue }),
    screenHost: false,
  })
}
