import { describe, expect, it } from 'vitest'
import { createApp, defineComponent, h, inject, type App } from 'vue'
import { createUIPlugin } from './plugin.ts'
import { BrocaRegistryKey } from './keys.ts'
import { ComponentRegistry, defaultRegistry } from './registry.ts'

const Override = defineComponent({ name: 'Override', setup: () => () => h('span', 'override') })

/** An app that is never mounted: `runWithContext` is enough to read what install provided. */
function createProbeApp(): App {
  return createApp(defineComponent({ setup: () => () => h('div') }))
}

function injectedRegistry(app: App): ComponentRegistry | undefined {
  return app.runWithContext(() => inject(BrocaRegistryKey))
}

describe('createUIPlugin registry injection', () => {
  it('provides the injected registry instance itself (reference equality)', () => {
    const registry = new ComponentRegistry()
    const app = createProbeApp()
    app.use(createUIPlugin({ registry, components: { DiffViewer: Override } }))

    // Extensions register/unregister tokens on that very instance, so host and
    // extension runtime must observe the same object — not a structural clone.
    expect(injectedRegistry(app)).toBe(registry)
    expect(registry.get('DiffViewer')).toBe(Override)
    expect(defaultRegistry.get('DiffViewer')).toBeUndefined()
  })

  it('creates a fresh registry per install when none is injected', () => {
    const first = createProbeApp()
    first.use(createUIPlugin())
    const second = createProbeApp()
    second.use(createUIPlugin())

    const firstRegistry = injectedRegistry(first)
    const secondRegistry = injectedRegistry(second)

    expect(firstRegistry).toBeInstanceOf(ComponentRegistry)
    expect(secondRegistry).toBeInstanceOf(ComponentRegistry)
    expect(firstRegistry).not.toBe(secondRegistry)
    expect(firstRegistry).not.toBe(defaultRegistry)
    expect(secondRegistry).not.toBe(defaultRegistry)

    // Independent instances: an override on one app stays invisible to the other.
    firstRegistry?.register('DiffViewer', Override)
    expect(secondRegistry?.get('DiffViewer')).toBeUndefined()
  })
})
