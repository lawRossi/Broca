import { describe, expect, it } from 'vitest'
import { CAPABILITIES } from '@broca/ui'
import { EXTENSION_API_VERSION, type ExtensionManifest } from './contract'
import { isExtensionManifest, isSupportedApiVersion, parseExtensionManifest } from './manifest'

const base = {
  id: 'file-preview',
  name: '文件预览',
  version: '1.2.3',
  apiVersion: EXTENSION_API_VERSION,
  loading: 'builtin',
} as const

const external = { ...base, id: 'hello-external', loading: 'external', entry: './index.js' } as const

function withPatch(patch: Record<string, unknown>): Record<string, unknown> {
  return { ...base, ...patch }
}

/** Parse and return the thrown message; fails the test when nothing was thrown. */
function errorOf(value: unknown): string {
  try {
    parseExtensionManifest(value)
  } catch (error) {
    expect(error).toBeInstanceOf(Error)
    return (error as Error).message
  }
  throw new Error(`expected parseExtensionManifest to reject ${JSON.stringify(value)}`)
}

describe('parseExtensionManifest — accepted manifests', () => {
  it('normalises a builtin manifest and drops absent optional fields', () => {
    const manifest = parseExtensionManifest(base)
    expect(manifest).toEqual(base)
    expect('entry' in manifest).toBe(false)
    expect('requires' in manifest).toBe(false)
    expect('backend' in manifest).toBe(false)
  })

  it('keeps every optional field of a fully declared manifest', () => {
    const full = {
      ...external,
      style: './index.css',
      requires: ['clipboard', 'diffEditor'],
      hosts: ['web', 'vscode'],
      description: '外部扩展示例',
      author: 'broca',
      backend: { entry: 'backend/extension.py', prefix: '/session' },
    }
    const manifest = parseExtensionManifest(full)
    expect(manifest).toEqual(full)
    expect(manifest.entry).toBe('./index.js')
    expect(manifest.backend?.prefix).toBe('/session')
  })

  it('accepts every capability declared by @broca/ui (single source of truth)', () => {
    // Adding a capability flag on the UI side must be the only way to make it valid here.
    for (const name of CAPABILITIES) {
      const manifest = parseExtensionManifest(withPatch({ requires: [name] }))
      expect(manifest.requires).toEqual([name])
    }
  })

  it('accepts_backend_prefix', () => {
    const manifest = parseExtensionManifest(
      withPatch({ backend: { entry: 'backend/extension.py', prefix: '/session' } }),
    )
    expect(manifest.backend).toEqual({ entry: 'backend/extension.py', prefix: '/session' })
  })

  it('accepts a single-host extension and a backend without prefix', () => {
    const manifest = parseExtensionManifest(
      withPatch({ hosts: ['vscode'], backend: { entry: 'backend/extension.py' } }),
    )
    expect(manifest.hosts).toEqual(['vscode'])
    expect(manifest.backend).toEqual({ entry: 'backend/extension.py' })
  })

  it('accepts the tui host alongside web and on its own', () => {
    // `tui` is a host axis of its own (broca-tui), declared per extension manifest.
    expect(parseExtensionManifest(withPatch({ hosts: ['web', 'tui'] })).hosts).toEqual(['web', 'tui'])
    expect(parseExtensionManifest(withPatch({ hosts: ['tui'] })).hosts).toEqual(['tui'])
  })
})

describe('parseExtensionManifest — rejected manifests', () => {
  it('rejects non-object values', () => {
    for (const value of [null, undefined, 42, 'extension.json', []]) {
      expect(errorOf(value)).toContain('invalid manifest')
    }
  })

  it('names the missing required field', () => {
    for (const field of ['id', 'name', 'version', 'apiVersion', 'loading']) {
      const broken = withPatch({})
      delete broken[field]
      expect(errorOf(broken)).toContain(`manifest.${field}`)
    }
  })

  it('rejects ids that cannot equal a directory name', () => {
    for (const id of ['File-Preview', 'file_preview', 'file preview', '-file', 'a', 'a'.repeat(33)]) {
      expect(errorOf(withPatch({ id }))).toContain('manifest.id')
    }
  })

  it('rejects a version that is not semver triple', () => {
    for (const version of ['1.2', 'v1.2.3', '1.2.3-beta', '1.2.3.4', '']) {
      expect(errorOf(withPatch({ version }))).toContain('manifest.version')
    }
  })

  it('rejects an apiVersion that is not a positive integer', () => {
    for (const apiVersion of [0, -1, 1.5, '1', null]) {
      expect(errorOf(withPatch({ apiVersion }))).toContain('manifest.apiVersion')
    }
  })

  it('rejects an unknown loading mode', () => {
    for (const loading of ['runtime', 'BUILTIN', '', undefined]) {
      expect(errorOf(withPatch({ loading }))).toContain('manifest.loading')
    }
  })

  it('requires entry for external extensions', () => {
    expect(errorOf({ ...base, loading: 'external' })).toContain('manifest.entry')
    expect(errorOf({ ...base, loading: 'external', entry: '' })).toContain('manifest.entry')
  })

  it('rejects an absolute entry path', () => {
    // A loader must never be able to resolve outside the extension directory.
    expect(errorOf({ ...external, entry: '/extensions/hello/index.js' })).toContain('manifest.entry')
    expect(errorOf({ ...external, entry: '\\extensions\\hello\\index.js' })).toContain('manifest.entry')
  })

  it('rejects an entry that escapes with ..', () => {
    expect(errorOf({ ...external, entry: '../other/index.js' })).toContain('manifest.entry')
    expect(errorOf({ ...external, entry: './nested/../../index.js' })).toContain('manifest.entry')
  })

  it('rejects an entry with a protocol header', () => {
    for (const entry of ['https://cdn.example.com/index.js', 'file:///tmp/index.js', 'data:text/javascript,1']) {
      expect(errorOf({ ...external, entry })).toContain('manifest.entry')
    }
  })

  it('rejects a style that is not a css file', () => {
    expect(errorOf({ ...external, style: './index.js' })).toContain('manifest.style')
    expect(errorOf({ ...external, style: '/abs/index.css' })).toContain('manifest.style')
    expect(errorOf({ ...external, style: '../index.css' })).toContain('manifest.style')
  })

  it('rejects requires entries outside CAPABILITIES', () => {
    const message = errorOf(withPatch({ requires: ['clipboard', 'telepathy'] }))
    expect(message).toContain('manifest.requires[1]')
    expect(message).toContain('telepathy')
    expect(errorOf(withPatch({ requires: 'clipboard' }))).toContain('manifest.requires')
    expect(errorOf(withPatch({ requires: [42] }))).toContain('manifest.requires[0]')
  })

  it('rejects host kinds outside web|vscode|tui', () => {
    // The error still names `manifest.hosts`; only the axis itself grew.
    expect(errorOf(withPatch({ hosts: ['web', 'ios'] }))).toContain('manifest.hosts[1]')
    expect(errorOf(withPatch({ hosts: ['web', 'ios'] }))).toContain('manifest.hosts')
    expect(errorOf(withPatch({ hosts: 'web' }))).toContain('manifest.hosts')
  })

  it('rejects an absolute or escaping backend entry', () => {
    expect(errorOf(withPatch({ backend: { entry: '/srv/extension.py' } }))).toContain('manifest.backend.entry')
    expect(errorOf(withPatch({ backend: { entry: '../extension.py' } }))).toContain('manifest.backend.entry')
    expect(errorOf(withPatch({ backend: { entry: 'backend/extension.js' } }))).toContain('manifest.backend.entry')
    expect(errorOf(withPatch({ backend: {} }))).toContain('manifest.backend.entry')
  })

  it('rejects_backend_prefix_without_slash', () => {
    expect(errorOf(withPatch({ backend: { entry: 'backend/extension.py', prefix: 'session' } }))).toContain(
      'manifest.backend.prefix',
    )
  })

  it('validates the optional backend prefix', () => {
    expect(errorOf(withPatch({ backend: { entry: 'backend/extension.py', prefix: 'session' } }))).toContain(
      'manifest.backend.prefix',
    )
    expect(errorOf(withPatch({ backend: { entry: 'backend/extension.py', prefix: '/../session' } }))).toContain(
      'manifest.backend.prefix',
    )
    expect(errorOf(withPatch({ backend: { entry: 'backend/extension.py', prefix: 7 } }))).toContain(
      'manifest.backend.prefix',
    )
  })

  it('rejects empty optional strings instead of treating them as absent', () => {
    expect(errorOf(withPatch({ description: '   ' }))).toContain('manifest.description')
    expect(errorOf(withPatch({ author: 42 }))).toContain('manifest.author')
  })
})

describe('manifest guards', () => {
  it('isExtensionManifest mirrors the parser', () => {
    expect(isExtensionManifest(base)).toBe(true)
    expect(isExtensionManifest({ ...base, id: 'Bad_Id' })).toBe(false)
    expect(isExtensionManifest(null)).toBe(false)
    const manifest: ExtensionManifest = parseExtensionManifest(base)
    expect(isExtensionManifest(manifest)).toBe(true)
  })

  it('isSupportedApiVersion only accepts the current contract version', () => {
    expect(isSupportedApiVersion(parseExtensionManifest(base))).toBe(true)
    expect(isSupportedApiVersion(parseExtensionManifest(withPatch({ apiVersion: 999 })))).toBe(false)
  })
})
