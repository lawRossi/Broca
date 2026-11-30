/**
 * Task 5.1 — the Web host's runtime extension loader.
 *
 * Why a loader exists at all: Phase 3 made the three built-in features ordinary
 * extensions that the host *statically* imports. A third-party extension cannot be
 * statically imported — it does not exist when the host is built — so the host must be
 * able to discover it at runtime from `public/extensions/index.json`, validate it,
 * inject its bundle, and activate it through the **same** `ExtensionHost.activate()` the
 * built-ins use (a second activation path is how the two halves drift apart).
 *
 * Design rules, each of them a regression waiting to happen:
 * 1. **Never break the page.** A missing index, an nginx SPA fallback answering with
 *    HTML, a 404'd bundle, a manifest with a foreign `apiVersion` — all of them degrade
 *    to "no such extension". `bootstrapWebExtensions()` never rejects, so the host
 *    entry's mount can never be held hostage by an extension.
 * 2. **Failures are per-extension.** One bad extension does not stop the next one, and
 *    it never touches the host's own UI (the built-ins keep working).
 * 3. **The barrel namespaces are fetched lazily.** `completeRuntime()` is awaited right
 *    before the first bundle is injected — binding `ui`/`features`/`protocol` at first
 *    paint costs ~427 kB (`./globals.ts`, `bundle-budget.test.mjs`). No external
 *    extension ⇒ no completion ⇒ no cost.
 * 4. **The double-Vue guard is not duplicated here.** `ExtensionHost.activate()`
 *    compares the runtime's `vue` with its own and fails with `vue instance mismatch`;
 *    re-implementing that check in the loader would give the platform two answers.
 *
 * This file is the only place that touches `fetch`, `<script>`, `<link>` and the
 * `__brocaExtensionHost` handshake. Everything above it (`./state`) is DOM-free.
 */
import type { CapabilityName } from '@broca/ui'
import {
  EXTENSION_API_VERSION,
  isSupportedApiVersion,
  parseExtensionManifest,
  type ExtensionHost,
  type ExtensionManifest,
  type ExtensionModule,
  type ExtensionStateEntry,
} from '@broca/features'
import type { PlatformContext } from '@broca/protocol'
import { attachWebExtensions, setLoadedStates } from './state'

/** Log prefix shared by every extension-related line (host failures use it too). */
export const EXTENSION_LOG_PREFIX = '[broca-extension]'

/** File the build script (`scripts/frontend/build-web-extensions.mjs`) writes. */
const INDEX_FILE = 'index.json'

/** Wait budget for one injected bundle; overridable so tests can fail fast. */
export const DEFAULT_SCRIPT_TIMEOUT_MS = 8_000

const EXTENSION_ID = /^[a-z][a-z0-9-]{1,31}$/u

/** Appends a `<script>`/`<link>` and settles when the browser says so. */
export type ScriptInjector = (request: {
  readonly src: string
  readonly id: string
  readonly timeoutMs: number
}) => Promise<void>

export type StyleInjector = (request: { readonly href: string; readonly id: string }) => Promise<void>

export interface LoadExternalExtensionsOptions {
  /** Host that owns activation, contributions and per-extension state. */
  readonly extensionHost: ExtensionHost
  /**
   * Directory the extension builds are served from. Defaults to
   * `import.meta.env.BASE_URL + 'extensions/'`, i.e. exactly where
   * `pnpm build:extensions` puts them.
   */
  readonly baseUrl?: string
  readonly timeoutMs?: number
  /** Test seams; production never passes them. */
  readonly fetchImpl?: typeof fetch
  readonly doc?: Document
  readonly injectScript?: ScriptInjector
  readonly injectStyle?: StyleInjector
  /**
   * Attach `ui` / `features` / `protocol` to the shared runtime. Passed by the Web entry
   * (`completeSharedRuntime`); the loader never imports the barrels itself.
   */
  readonly completeRuntime?: () => Promise<unknown>
  /** `platform.capabilities` — used by the manifest's `requires` pre-check. */
  readonly capabilities?: Partial<Record<CapabilityName, boolean>>
  /** Extension ids the user has turned off (backend truth, see `./state`). */
  readonly disabled?: readonly string[]
  /** Console sinks, injectable so a test can assert "info only, never error". */
  readonly log?: (message: string) => void
  readonly warn?: (message: string) => void
}

export interface BootstrapWebExtensionsOptions extends LoadExternalExtensionsOptions {
  readonly platform: PlatformContext
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function joinUrl(base: string, path: string): string {
  const left = base.endsWith('/') ? base : `${base}/`
  return `${left}${path.replace(/^\/+/u, '')}`
}

function defaultBaseUrl(): string {
  const base = (import.meta.env?.BASE_URL as string | undefined) ?? '/'
  return joinUrl(base, 'extensions/')
}

/**
 * `fetch` + `JSON.parse`, with "everything else" collapsed into `undefined`.
 *
 * The HTML case is not hypothetical: a production nginx serves `index.html` for any
 * unknown path (SPA fallback), so `/extensions/index.json` on an install with no
 * extensions answers `200 text/html` and `JSON.parse` is the only thing that notices.
 */
async function fetchJson(fetchImpl: typeof fetch, url: string): Promise<unknown | undefined> {
  try {
    const response = await fetchImpl(url, { headers: { accept: 'application/json' } })
    if (!response.ok) return undefined
    return JSON.parse(await response.text()) as unknown
  } catch {
    return undefined
  }
}

/** `{"extensions":["a","b"]}` → `['a','b']`; anything else → `undefined`. */
function parseIndex(value: unknown): readonly string[] | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const extensions = (value as { extensions?: unknown }).extensions
  if (!Array.isArray(extensions)) return undefined
  return extensions.filter((item): item is string => typeof item === 'string')
}

/** Default injector: a real `<script>`; `load`/`error`/timeout only, no retries. */
export function createDomScriptInjector(doc: Document): ScriptInjector {
  return ({ src, id, timeoutMs }) =>
    new Promise<void>((resolve, reject) => {
      const element = doc.createElement('script')
      element.src = src
      // Ordered, not deferred: an extension may rely on having run before the mount.
      element.async = false
      element.dataset.brocaExtensionScript = id
      const finish = (settle: () => void): void => {
        clearTimeout(timer)
        element.removeEventListener('load', onLoad)
        element.removeEventListener('error', onError)
        settle()
      }
      const onLoad = (): void => finish(resolve)
      const onError = (): void => finish(() => reject(new Error('script load failed')))
      const timer = setTimeout(
        () => finish(() => reject(new Error(`script load timed out after ${timeoutMs}ms`))),
        timeoutMs,
      )
      element.addEventListener('load', onLoad)
      element.addEventListener('error', onError)
      doc.head.appendChild(element)
    })
}

/** Default style injector: resolves on `load` **and** on `error` — CSS is never fatal. */
export function createDomStyleInjector(doc: Document): StyleInjector {
  return ({ href, id }) =>
    new Promise<void>((resolve) => {
      const element = doc.createElement('link')
      element.rel = 'stylesheet'
      element.href = href
      element.dataset.brocaExtensionStyle = id
      element.addEventListener('load', () => resolve())
      element.addEventListener('error', () => resolve())
      doc.head.appendChild(element)
    })
}

interface Handshake {
  /** Arm the collector for one injected bundle. */
  begin(extensionId: string): void
  /** Module registered by the injected bundle, `undefined` when it registered nothing. */
  take(): ExtensionModule | undefined
  /** Id the bundle tried to register under, when it did not match the injected manifest. */
  readonly mismatchedId: string | undefined
}

/**
 * Install `window.__brocaExtensionHost` for the duration of one load.
 *
 * Single-shot per extension on purpose: a bundle that registers twice (a re-executed
 * script) or under a foreign id is a broken bundle, not something to guess about. The
 * id check is what makes "index.json lists dir A, A's script registers as B" impossible
 * to activate by accident.
 */
function installHandshake(win: Window): Handshake {
  let expected: string | undefined
  let module: ExtensionModule | undefined
  let mismatchedId: string | undefined
  win.__brocaExtensionHost = {
    register(extensionId: string, registered: ExtensionModule): void {
      if (extensionId !== expected) {
        mismatchedId = extensionId
        return
      }
      module = registered
    },
  }
  return {
    begin(extensionId: string): void {
      expected = extensionId
      module = undefined
      mismatchedId = undefined
    },
    get mismatchedId() {
      return mismatchedId
    },
    take: () => module,
  }
}

/** One entry per directory in `index.json`, in index order. */
export async function loadExternalExtensions(
  options: LoadExternalExtensionsOptions,
): Promise<readonly ExtensionStateEntry[]> {
  const log = options.log ?? ((message: string) => console.info(message))
  const warn = options.warn ?? ((message: string) => console.warn(message))
  const timeoutMs = options.timeoutMs ?? DEFAULT_SCRIPT_TIMEOUT_MS
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init))
  const baseUrl = options.baseUrl ?? defaultBaseUrl()
  const win = globalThis.window as Window | undefined
  const doc = options.doc ?? globalThis.document
  const injectScript = options.injectScript ?? (doc ? createDomScriptInjector(doc) : undefined)
  const injectStyle = options.injectStyle ?? (doc ? createDomStyleInjector(doc) : undefined)
  const capabilities = options.capabilities ?? {}
  const disabled = new Set(options.disabled ?? [])

  const indexUrl = joinUrl(baseUrl, INDEX_FILE)
  const rawIndex = await fetchJson(fetchImpl, indexUrl)
  const directories = parseIndex(rawIndex)
  if (!directories || directories.length === 0) {
    // Info, never error/warn: "no external extensions installed" is the normal state of
    // a shipped install, and it must not look like a problem in the console.
    log(`${EXTENSION_LOG_PREFIX} no external extensions at ${indexUrl} — nothing to load`)
    return []
  }

  const handshake = win ? installHandshake(win) : undefined
  const seen = new Set<string>()
  const entries: ExtensionStateEntry[] = []

  const failed = (id: string, error: string, meta: Partial<ExtensionStateEntry> = {}): void => {
    warn(`${EXTENSION_LOG_PREFIX} ${id} failed: ${error}`)
    entries.push({ id, status: 'failed', error, ...meta })
  }

  for (const directory of directories) {
    if (!EXTENSION_ID.test(directory)) {
      failed(directory, `invalid extension directory name (${directory})`)
      continue
    }
    const manifestUrl = joinUrl(baseUrl, `${directory}/extension.json`)
    const rawManifest = await fetchJson(fetchImpl, manifestUrl)
    if (rawManifest === undefined) {
      failed(directory, `extension.json not found at ${manifestUrl}`)
      continue
    }
    let manifest: ExtensionManifest
    try {
      manifest = parseExtensionManifest(rawManifest)
    } catch (error) {
      failed(directory, errorMessage(error))
      continue
    }
    const meta = { name: manifest.name, version: manifest.version }
    if (manifest.id !== directory) {
      failed(directory, `id mismatch (directory ${directory} declares ${manifest.id})`, meta)
      continue
    }
    if (seen.has(manifest.id)) {
      failed(manifest.id, 'duplicate id', meta)
      continue
    }
    seen.add(manifest.id)
    if (!isSupportedApiVersion(manifest)) {
      // Version negotiation: never inject a bundle built against another contract.
      failed(manifest.id, `host api mismatch (plugin ${manifest.apiVersion}, host ${EXTENSION_API_VERSION})`, meta)
      continue
    }
    if (manifest.loading !== 'external') {
      failed(manifest.id, `loading is not external (${manifest.loading})`, meta)
      continue
    }
    if (manifest.hosts && !manifest.hosts.includes('web')) {
      entries.push({ id: manifest.id, status: 'unsupported', ...meta })
      warn(`${EXTENSION_LOG_PREFIX} ${manifest.id} unsupported: not available on web`)
      continue
    }
    const missing = (manifest.requires ?? []).filter((name) => capabilities[name] !== true)
    if (missing.length > 0) {
      entries.push({ id: manifest.id, status: 'unsupported', ...meta })
      warn(`${EXTENSION_LOG_PREFIX} ${manifest.id} unsupported: missing ${missing.join(', ')}`)
      continue
    }
    if (disabled.has(manifest.id)) {
      entries.push({ id: manifest.id, status: 'disabled', ...meta })
      log(`${EXTENSION_LOG_PREFIX} ${manifest.id} disabled by settings`)
      continue
    }
    if (!injectScript || !handshake) {
      failed(manifest.id, 'no document available to inject the extension bundle', meta)
      continue
    }

    handshake.begin(manifest.id)
    try {
      // Barrels are attached before the first injection only — see rule 3.
      await options.completeRuntime?.()
    } catch (error) {
      failed(manifest.id, `shared runtime unavailable: ${errorMessage(error)}`, meta)
      continue
    }
    if (manifest.style && injectStyle) {
      try {
        await injectStyle({ href: joinUrl(baseUrl, `${directory}/${manifest.style}`), id: manifest.id })
      } catch (error) {
        warn(`${EXTENSION_LOG_PREFIX} ${manifest.id} style failed: ${errorMessage(error)}`)
      }
    }
    try {
      await injectScript({
        src: joinUrl(baseUrl, `${directory}/${manifest.entry}`),
        id: manifest.id,
        timeoutMs,
      })
    } catch (error) {
      failed(manifest.id, errorMessage(error), meta)
      continue
    }
    if (handshake.mismatchedId !== undefined) {
      failed(manifest.id, `id mismatch (bundle registered as ${handshake.mismatchedId})`, meta)
      continue
    }
    const module = handshake.take()
    if (!module) {
      failed(manifest.id, 'bundle did not register an extension module', meta)
      continue
    }
    // Same activation path as the built-ins: state, containment and the double-Vue
    // guard all live in `ExtensionHost.activate()`.
    const activated = await options.extensionHost.activate(module, manifest)
    if (activated) {
      entries.push({ id: manifest.id, status: 'active', ...meta })
      log(`${EXTENSION_LOG_PREFIX} ${manifest.id} activated`)
    } else {
      const hostEntry = options.extensionHost.states.value.find((entry) => entry.id === manifest.id)
      entries.push(hostEntry ?? { id: manifest.id, status: 'failed', error: 'activation failed', ...meta })
    }
  }

  return entries
}

/**
 * Attach the loader to the shared store and load every external extension once.
 *
 * Never rejects (rule 1): the host entry calls this right before `mount()`.
 */
export async function bootstrapWebExtensions(options: BootstrapWebExtensionsOptions): Promise<void> {
  /**
   * The ids **this loader** activated, so `reload()` can release exactly those.
   *
   * Regression (Phase 5 review): `reload()` used to call `registry.clear()`, which drops
   * *every* contribution — including the three built-ins the host activated statically
   * before `mount()`. `bootstrapWebExtensions()` is invoked right after `mount()`, and its
   * first `await` happens *after* the first built-in registered its root, so `clear()`
   * deleted that root and left the extension in state `active` with nothing registered:
   * the screenshot overlay simply never appeared (the smoke gate caught it), and the same
   * window silently drop any future built-in contribution that lands before the first
   * extension bundle. A re-scan must only release what it loaded.
   */
  const loadedIds = new Set<string>()
  const reload = async (): Promise<void> => {
    for (const id of loadedIds) await options.extensionHost.deactivate(id)
    loadedIds.clear()
    setLoadedStates([])
    const entries = await loadExternalExtensions(options)
    for (const entry of entries) if (entry.status === 'active') loadedIds.add(entry.id)
    setLoadedStates(entries)
  }
  attachWebExtensions({ extensionHost: options.extensionHost, platform: options.platform, reload })
  try {
    await reload()
  } catch (error) {
    // Defence in depth: `loadExternalExtensions` already contains per-extension errors.
    ;(options.warn ?? ((message: string) => console.warn(message)))(
      `${EXTENSION_LOG_PREFIX} loader crashed: ${errorMessage(error)}`,
    )
    setLoadedStates([])
  }
}
