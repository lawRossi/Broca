/**
 * Follow / manual override / restore must not fight each other.
 *
 * Contract note (theme persistence fix): the host channel now carries the theme
 * **preference** (`vscode-follow` / `light` / `dark`), not a resolved IDE scheme.
 * A manual choice is therefore never overwritten by a "following" update — the
 * host simply stops broadcasting while no preference changes — and every
 * `themeChanged` broadcast (including one triggered by another panel) is adopted.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { providePlatform, resetPlatformForTests, type PlatformContext } from '@broca/protocol'
import { useTheme, VSCODE_FOLLOW, THEME_MODE_KEY } from './useTheme'

function makeContext(
  storage: Map<string, unknown>,
  platform: 'web' | 'vscode',
  onSubscribe: (handler: (theme: string) => void) => () => void,
  onHostWrite?: (theme: string) => void,
): PlatformContext {
  return {
    platform,
    apiClient: {} as PlatformContext['apiClient'],
    realtime: {} as PlatformContext['realtime'],
    hostBridge: {
      openFile: async () => {},
      viewDiff: async () => {},
      selectWorkspace: async () => null,
      uploadFile: async () => ({ path: '' }),
      asr: { start: async () => {}, stop: async () => {}, onEvent: () => () => {}, supported: false },
      theme: {
        get: async () => null,
        subscribe: onSubscribe,
        // Only hosts with volatile per-webview storage (VS Code) expose `set`.
        ...(onHostWrite
          ? {
              set: async (theme: string) => {
                onHostWrite(theme)
              },
            }
          : {}),
      },
    },
    storage: {
      get: <T>(k: string) => (storage.has(k) ? (storage.get(k) as T) : null),
      set: <T>(k: string, v: T, o?: { legacyKeys?: readonly string[] }) => {
        storage.set(k, v)
        for (const lk of o?.legacyKeys ?? []) storage.set(lk, v)
      },
      remove: (k: string) => storage.delete(k),
    },
    http: {} as PlatformContext['http'],
    feedback: {} as PlatformContext['feedback'],
    capabilities: {} as PlatformContext['capabilities'],
  }
}

describe('theme tri-state', () => {
  beforeEach(() => {
    resetPlatformForTests()
    document.documentElement.removeAttribute('data-broca-theme')
  })

  it('persists the preference in the host and adopts broadcasts from other panels', () => {
    let emit: ((theme: string) => void) | undefined
    const storage = new Map<string, unknown>()
    const hostWrites: string[] = []
    providePlatform(
      makeContext(
        storage,
        'vscode',
        (handler) => {
          emit = handler
          return () => {}
        },
        (theme) => {
          hostWrites.push(theme)
        },
      ),
    )
    const api = useTheme()
    // VS Code defaults to following the IDE (no explicit choice stored yet).
    expect(api.mode()).toBe('ide')

    api.setTheme('light')
    expect(api.mode()).toBe('manual')
    expect(api.current.value).toBe('light')
    // Durable copy: this is what the first-frame injection reads after a reload.
    expect(hostWrites).toEqual(['light'])

    // A theme switch in another panel arrives as a preference and is adopted…
    emit?.('dark')
    expect(api.current.value).toBe('dark')
    expect(api.mode()).toBe('manual')
    // …without being echoed back to the host (no broadcast ping-pong).
    expect(hostWrites).toEqual(['light'])
    expect(storage.get(THEME_MODE_KEY)).toBe('manual')

    // 「跟随 IDE」 is also just a preference value.
    emit?.('vscode-follow')
    expect(api.current.value).toBe(VSCODE_FOLLOW)
    expect(api.mode()).toBe('ide')
    expect(hostWrites).toEqual(['light'])
  })

  it('restoreFollow writes the follow preference back to the host', () => {
    const storage = new Map<string, unknown>()
    const hostWrites: string[] = []
    providePlatform(
      makeContext(
        storage,
        'vscode',
        () => () => {},
        (theme) => {
          hostWrites.push(theme)
        },
      ),
    )
    const api = useTheme()
    api.setTheme('dark')
    api.restoreFollow()
    expect(api.mode()).toBe('ide')
    expect(api.current.value).toBe(VSCODE_FOLLOW)
    expect(hostWrites).toEqual(['dark', VSCODE_FOLLOW])
    expect(storage.get(THEME_MODE_KEY)).toBe('ide')
  })

  it('Web restore follows the system instead of IDE', () => {
    const storage = new Map<string, unknown>()
    providePlatform(makeContext(storage, 'web', () => () => {}))
    const api = useTheme()
    api.setTheme('dark')
    api.restoreFollow()
    expect(api.mode()).toBe('system')
    expect(['light', 'dark']).toContain(api.current.value)
  })

  it('Web has no host copy: the local preference is still the only source', () => {
    const storage = new Map<string, unknown>()
    let emit: ((theme: string) => void) | undefined
    providePlatform(
      makeContext(storage, 'web', (handler) => {
        emit = handler
        return () => {}
      }),
    )
    const api = useTheme()
    api.setTheme('dark')
    expect(storage.get('broca_theme')).toBe('dark')
    emit?.('light')
    expect(api.current.value).toBe('light')
  })
})
