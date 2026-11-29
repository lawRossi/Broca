/**
 * Task 3.6 — shared theme state composable (Vue reactivity only).
 *
 * C14: `broca_display_mode` / legacy `getState` preferences survive upgrade via
 * double-write + legacy-key read compatibility. The same attribute name
 * (`data-broca-theme`) is consumed from the first frame injected by 3.5a (VS Code)
 * and will be injected by 4.1 (Web).
 *
 * R1.4: follow/manual/restore are real modes. Activating a manual theme detaches
 * the host/system subscription so IDE theme changes can no longer overwrite it.
 */
import { ref, type Ref } from 'vue'
import { THEME_ATTRIBUTE } from './firstFrame'
export { THEME_ATTRIBUTE }
import { usePlatform } from '@broca/protocol'
import { applyTheme, listThemes, registerTheme, type ThemeDefinition } from '@broca/ui'

export const THEME_STORAGE_KEY = 'broca_theme'
export const THEME_MODE_KEY = 'broca_theme_mode'
export const DISPLAY_MODE_KEY = 'broca_display_mode'
export const LEGACY_THEME_KEYS = ['theme', 'displayMode', 'broca_display_mode'] as const
export const VSCODE_FOLLOW = 'vscode-follow'

export type ThemeMode = 'manual' | 'system' | 'ide'

export interface ThemeOption {
  readonly id: string
  readonly label: string
  readonly colorScheme: 'light' | 'dark'
}

export interface UseThemeReturn {
  readonly current: Ref<string>
  readonly options: Ref<readonly ThemeOption[]>
  readonly mode: () => ThemeMode
  readonly setTheme: (id: string) => void
  readonly followSystem: () => void
  readonly followIDE: () => void
  readonly restoreFollow: () => void
  readonly register: (definition: ThemeDefinition) => void
  /** Drop the host/media subscriptions (page teardown / tests). */
  dispose: () => void
}

/** Read the first-frame attribute from the document root (may be absent in unit tests). */
function firstFrameTheme(): string | null {
  if (typeof document === 'undefined') return null
  return document.documentElement?.getAttribute(THEME_ATTRIBUTE) ?? null
}

function detectSystemTheme(): 'light' | 'dark' {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function readStored(): string | null {
  const { storage } = usePlatform()
  return (
    storage.get<string>(THEME_STORAGE_KEY) ??
    storage.get<string>(DISPLAY_MODE_KEY) ??
    LEGACY_THEME_KEYS.map((key) => storage.get<string>(key)).find((v) => v !== null) ??
    null
  )
}

function toOptions(): readonly ThemeOption[] {
  return listThemes().map((theme) => ({
    id: theme.id,
    label: theme.label,
    colorScheme: theme.colorScheme,
  }))
}

export function useTheme(): UseThemeReturn {
  const { storage, hostBridge, platform } = usePlatform()
  const storedMode = storage.get<string>(THEME_MODE_KEY)
  const initial = readStored() ?? firstFrameTheme() ?? (platform === 'web' ? detectSystemTheme() : VSCODE_FOLLOW)
  const current = ref(initial)
  // `mode` is reactive (a ref read through `mode()`), so the theme selector can show
  // 「跟随系统 / 跟随 IDE」as the selected option instead of a derived light/dark id.
  const mode = ref<ThemeMode>(
    storedMode === 'manual' || storedMode === 'system' || storedMode === 'ide'
      ? storedMode
      : initial === VSCODE_FOLLOW && platform !== 'web'
        ? 'ide'
        : initial === null
          ? 'system'
          : 'manual',
  )
  let unsubscribe: (() => void) | undefined

  function detach(): void {
    unsubscribe?.()
    unsubscribe = undefined
  }

  /** Apply a theme id to the document (unknown ids keep the attribute only). */
  function paint(id: string): void {
    try {
      applyTheme(id)
    } catch {
      // A theme registered at runtime is gone after a reload; the attribute still
      // selects whatever CSS `:root[data-broca-theme=...]` blocks exist.
    }
    if (typeof document !== 'undefined') {
      document.documentElement?.setAttribute(THEME_ATTRIBUTE, id)
    }
  }

  function persist(id: string): void {
    current.value = id
    // C14: double-write new + legacy keys; legacy copies remain readable for rollback.
    storage.set(THEME_STORAGE_KEY, id, { legacyKeys: LEGACY_THEME_KEYS })
    paint(id)
  }

  function setMode(next: ThemeMode): void {
    mode.value = next
    storage.set(THEME_MODE_KEY, next)
  }

  /**
   * Mirror the preference into host storage when the host has one.
   *
   * Why this exists: the VS Code webview `setState` snapshot is **per panel** and
   * is discarded on Reload Window (no `WebviewPanelSerializer`), so a theme picked
   * in the settings page reverted on every reload. `ThemeBridge.set` writes
   * `broca.theme` instead, which also feeds the extension host's first-frame
   * `[data-broca-theme]` injection. Web's `localStorage` needs no host write, so
   * there `set` is absent and this is a no-op.
   */
  function syncHostPreference(id: string): void {
    const bridge = hostBridge?.theme
    if (!bridge?.set) return
    void Promise.resolve(bridge.set(id)).catch(() => {
      /* best effort: the in-memory choice still applies for this session */
    })
  }

  function setTheme(id: string): void {
    detach()
    setMode('manual')
    persist(id)
    syncHostPreference(id)
  }

  function followSystem(): void {
    detach()
    setMode('system')
    const resolved = detectSystemTheme()
    persist(resolved)
    syncHostPreference(resolved)
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const listener = (): void => {
      if (mode.value === 'system') persist(detectSystemTheme())
    }
    media.addEventListener?.('change', listener)
    unsubscribe = () => media.removeEventListener?.('change', listener)
  }

  function followIDE(): void {
    detach()
    setMode('ide')
    persist(VSCODE_FOLLOW)
    syncHostPreference(VSCODE_FOLLOW)
  }

  /**
   * Adopt a host-side preference change.
   *
   * Payloads are **preferences** (`vscode-follow` / `light` / `dark`), broadcast by
   * the extension host whenever `broca.theme` changes — including changes made in
   * another panel, which is what keeps a settings window and a chat panel in sync.
   * Deliberately never writes back to the host, so the broadcast cannot ping-pong.
   */
  function adoptHostPreference(value: string): void {
    const id = typeof value === 'string' ? value.trim() : ''
    if (!id) return
    setMode(id === VSCODE_FOLLOW ? 'ide' : 'manual')
    persist(id)
  }

  // `hostBridge` is a required port, but tests and the plain-browser fallback may
  // provide a partial one; without a theme bridge nothing can broadcast.
  const offHost = hostBridge?.theme?.subscribe?.(adoptHostPreference) ?? (() => {})

  function restoreFollow(): void {
    if (platform === 'vscode') followIDE()
    else followSystem()
  }

  return {
    current,
    options: ref<readonly ThemeOption[]>(toOptions()),
    mode: () => mode.value,
    setTheme,
    followSystem,
    followIDE,
    restoreFollow,
    register: (definition) => registerTheme(definition),
    dispose: () => {
      detach()
      offHost()
    },
  }
}

export function currentThemeId(): string {
  if (typeof document === 'undefined') return VSCODE_FOLLOW
  return document.documentElement?.getAttribute(THEME_ATTRIBUTE) ?? VSCODE_FOLLOW
}

/** C14 regression helper: legacy preference is still readable after double-write. */
export function legacyPreferenceReadable(): boolean {
  const { storage } = usePlatform()
  const value = storage.get<string>(THEME_STORAGE_KEY)
  if (!value) return false
  return LEGACY_THEME_KEYS.some((key) => storage.get<string>(key) === value)
}
