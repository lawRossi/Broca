/**
 * Task 1.2 — `extension.json` validation.
 *
 * `parseExtensionManifest` is a **pure function**: no filesystem, no DOM, no
 * network. It returns a normalised manifest or throws an `Error` naming the
 * offending field (`manifest.<field>`), so a broken manifest is reported once and
 * precisely instead of failing later during activation.
 *
 * The capability whitelist is imported from `@broca/ui` on purpose: adding a
 * capability flag there must be the only way to make `requires` accept it (a
 * copied array would silently drift).
 */
import { CAPABILITIES, type CapabilityName } from '@broca/ui'
import {
  EXTENSION_API_VERSION,
  type ExtensionBackendContribution,
  type ExtensionHostKind,
  type ExtensionManifest,
} from './contract'

/** `id` must equal the extension directory name, hence lowercase ascii + dashes only. */
const ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/
const HOST_KINDS: readonly ExtensionHostKind[] = ['web', 'vscode', 'tui']
const CAPABILITY_SET: ReadonlySet<string> = new Set<string>(CAPABILITIES)
const HOST_KIND_SET: ReadonlySet<string> = new Set<string>(HOST_KINDS)
/** `https://`, `file://`, `data:` … anything with a scheme is rejected. */
const SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/

function fail(field: string, message: string): never {
  throw new Error(`[broca/extensions] invalid manifest.${field}: ${message}`)
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('[broca/extensions] invalid manifest: expected an object')
  }
  return value as Record<string, unknown>
}

function requireString(raw: Record<string, unknown>, field: string): string {
  const value = raw[field]
  if (typeof value !== 'string' || value.trim() === '') fail(field, 'expected a non-empty string')
  return value
}

function optionalString(raw: Record<string, unknown>, field: string): string | undefined {
  const value = raw[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim() === '') fail(field, 'expected a non-empty string')
  return value
}

/** Relative, scheme-free path without `..` — the loader refuses to leave the extension dir. */
function relativePathValue(value: unknown, field: string, suffix?: string): string {
  if (typeof value !== 'string' || value.trim() === '') fail(field, 'expected a non-empty string')
  if (value.startsWith('/') || value.startsWith('\\')) fail(field, `must be a relative path, got "${value}"`)
  if (SCHEME_PATTERN.test(value)) fail(field, `must not carry a scheme/protocol, got "${value}"`)
  if (value.includes('..')) fail(field, `must not contain "..", got "${value}"`)
  if (suffix && !value.endsWith(suffix)) fail(field, `must end with "${suffix}", got "${value}"`)
  return value
}

function requireRelativePath(raw: Record<string, unknown>, field: string, suffix?: string): string {
  return relativePathValue(raw[field], field, suffix)
}

function parseRequires(raw: Record<string, unknown>): readonly CapabilityName[] | undefined {
  const value = raw.requires
  if (value === undefined) return undefined
  if (!Array.isArray(value)) fail('requires', 'expected an array of capability names')
  const items: unknown[] = value
  const names = items.map((item, index) => {
    if (typeof item !== 'string') fail(`requires[${index}]`, 'expected a capability name string')
    if (!CAPABILITY_SET.has(item)) {
      fail(`requires[${index}]`, `unknown capability "${item}" (allowed: ${[...CAPABILITIES].join(', ')})`)
    }
    return item as CapabilityName
  })
  return names
}

function parseHosts(raw: Record<string, unknown>): readonly ExtensionHostKind[] | undefined {
  const value = raw.hosts
  if (value === undefined) return undefined
  if (!Array.isArray(value)) fail('hosts', `expected an array of host kinds (${HOST_KINDS.join(', ')})`)
  const items: unknown[] = value
  const hosts = items.map((item, index) => {
    if (typeof item !== 'string') fail(`hosts[${index}]`, 'expected a host kind string')
    if (!HOST_KIND_SET.has(item)) {
      fail(`hosts[${index}]`, `unknown host "${item}" (allowed: ${HOST_KINDS.join(', ')})`)
    }
    return item as ExtensionHostKind
  })
  return hosts
}

function parseBackend(raw: Record<string, unknown>): ExtensionBackendContribution | undefined {
  const value = raw.backend
  if (value === undefined) return undefined
  const backend = asRecord(value)
  const entry = relativePathValue(backend.entry, 'backend.entry', '.py')
  const prefix = backend.prefix
  if (prefix !== undefined) {
    if (typeof prefix !== 'string') fail('backend.prefix', 'expected a string')
    if (!prefix.startsWith('/')) fail('backend.prefix', `must start with "/", got "${String(prefix)}"`)
    if (prefix.includes('..')) fail('backend.prefix', `must not contain "..", got "${String(prefix)}"`)
    return { entry, prefix }
  }
  return { entry }
}

/**
 * Validate `value` (the parsed JSON of `extension.json`) and return a normalised
 * manifest. Throws `Error` naming the offending field; never mutates the input.
 *
 * `apiVersion` is only checked to be a positive integer here — whether it matches
 * {@link EXTENSION_API_VERSION} is the host's decision (it reports `api mismatch`
 * as an extension state instead of refusing the whole directory scan).
 */
export function parseExtensionManifest(value: unknown): ExtensionManifest {
  const raw = asRecord(value)

  const id = requireString(raw, 'id')
  if (!ID_PATTERN.test(id)) {
    fail('id', `must match ${ID_PATTERN.source} (lowercase, equals the directory name), got "${id}"`)
  }
  const name = requireString(raw, 'name')

  const version = requireString(raw, 'version')
  if (!VERSION_PATTERN.test(version)) {
    fail('version', `must match ${VERSION_PATTERN.source}, got "${version}"`)
  }

  const apiVersion = raw.apiVersion
  if (typeof apiVersion !== 'number' || !Number.isInteger(apiVersion) || apiVersion <= 0) {
    fail('apiVersion', `expected a positive integer, got ${String(apiVersion)}`)
  }

  const loading = raw.loading
  if (loading !== 'builtin' && loading !== 'external') {
    fail('loading', `expected "builtin" or "external", got ${String(loading)}`)
  }

  const entry = loading === 'external' ? requireRelativePath(raw, 'entry', '.js') : undefined
  const style = raw.style === undefined ? undefined : requireRelativePath(raw, 'style', '.css')
  const requires = parseRequires(raw)
  const hosts = parseHosts(raw)
  const description = optionalString(raw, 'description')
  const author = optionalString(raw, 'author')
  const backend = parseBackend(raw)

  return {
    id,
    name,
    version,
    apiVersion,
    loading,
    ...(entry === undefined ? {} : { entry }),
    ...(style === undefined ? {} : { style }),
    ...(requires === undefined ? {} : { requires }),
    ...(hosts === undefined ? {} : { hosts }),
    ...(description === undefined ? {} : { description }),
    ...(author === undefined ? {} : { author }),
    ...(backend === undefined ? {} : { backend }),
  }
}

/**
 * Whether the host can activate this manifest's contract version.
 *
 * Kept out of {@link parseExtensionManifest} on purpose: a version mismatch is an
 * extension *state* (`failed: host api mismatch`) reported per extension, not a
 * reason to reject the whole directory scan.
 */
export function isSupportedApiVersion(manifest: ExtensionManifest): boolean {
  return manifest.apiVersion === EXTENSION_API_VERSION
}

/** Type guard built on top of {@link parseExtensionManifest} (same rules, no throw). */
export function isExtensionManifest(value: unknown): value is ExtensionManifest {
  try {
    parseExtensionManifest(value)
    return true
  } catch {
    return false
  }
}
