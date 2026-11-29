/**
 * R3.2 — VS Code capability declaration (Phase 4 review Critical#3, I15/I16).
 *
 * The webview declares `nativeAudio/nativeFilePicker/treeView/diffEditor/
 * clipboard = true`, yet `CapabilityGate` used to see `has: () => false` because
 * none of the three entries passed a provider. `createBrocaPlugin` now derives
 * the provider from `platform.capabilities`, so this declaration is the single
 * source of truth for entry visibility.
 *
 * Scope note: the `vscode` vitest project has no Vue plugin (root config is out
 * of this task's write face), so this file asserts the declaration instead of
 * mounting `App.vue`. The behavioural proof (true → attach/voice/file-picker
 * visible, false → hidden) lives in `packages/features/src/capabilities.wiring.test.ts`.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createWebviewCapabilities, VSCODE_CAPABILITIES } from './capabilities'

const NATIVE = ['nativeAudio', 'nativeFilePicker', 'treeView', 'diffEditor', 'clipboard'] as const

describe('webview capability declaration', () => {
  it('declares every native capability as available', () => {
    for (const name of NATIVE) expect(VSCODE_CAPABILITIES[name]).toBe(true)
  })

  it('hands out an independent copy per platform context', () => {
    const a = createWebviewCapabilities()
    const b = createWebviewCapabilities()
    expect(a).toEqual(VSCODE_CAPABILITIES)
    expect(a).not.toBe(b)
    expect(a).not.toBe(VSCODE_CAPABILITIES)
  })
})

describe('platform assembly wiring (source guard)', () => {
  const platformSource = () => readFileSync(resolve(process.cwd(), 'src/webview/src/platform/index.ts'), 'utf8')

  it('PlatformContext gets the declared capabilities', () => {
    expect(platformSource()).toContain('capabilities: createWebviewCapabilities()')
  })

  it('the three entries never pass a capability override that could hide them', () => {
    for (const entry of ['main.ts', 'config.main.ts', 'crew.main.ts']) {
      const source = readFileSync(resolve(process.cwd(), 'src/webview/src', entry), 'utf8')
      expect(source).not.toContain('capabilities:')
    }
  })
})
