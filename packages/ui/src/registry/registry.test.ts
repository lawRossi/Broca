import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { ComponentRegistry } from './registry.ts'
import { useComponent, BrocaRegistryKey, BrocaThemeKey, BrocaCapabilitiesKey } from './keys.ts'
import { createUIPlugin } from './plugin.ts'
import { CapabilityGate } from './CapabilityGate.ts'
import { SlotHost } from './SlotHost.ts'
import { COMPONENT_TOKENS, type ComponentToken, type SlotName } from './tokens.ts'

const Override = defineComponent({ name: 'Override', setup: () => () => h('span', 'override') })

describe('component registry', () => {
  it('exposes exactly the six allowed extension tokens', () => {
    expect(COMPONENT_TOKENS).toEqual([
      'DiffViewer',
      'AudioInput',
      'FilePicker',
      'Feedback',
      'SessionPanel',
      'HostActions',
    ])
    expectTypeOf<ComponentToken>().toEqualTypeOf<
      'DiffViewer' | 'AudioInput' | 'FilePicker' | 'Feedback' | 'SessionPanel' | 'HostActions'
    >()
    expectTypeOf<SlotName>().toMatchTypeOf<string>()
  })

  it('returns an override after registration and the default before that', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const registry = new ComponentRegistry()
    expect(registry.resolve('DiffViewer')).toBeDefined()
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('DiffViewer has no registered implementation'))
    registry.register('DiffViewer', Override)
    expect(registry.resolve('DiffViewer')).toBe(Override)
    expect(registry.has('DiffViewer')).toBe(true)
    registry.unregister('DiffViewer')
    expect(registry.resolve('DiffViewer')).not.toBe(Override)
    spy.mockRestore()
  })

  it('useComponent reads the registry provided by createUIPlugin', () => {
    const Probe = defineComponent({
      setup() {
        const Component = useComponent('DiffViewer')
        return () => h(Component)
      },
    })
    const wrapper = mount(Probe, {
      global: { plugins: [createUIPlugin({ components: { DiffViewer: Override } })] },
    })
    expect(wrapper.text()).toBe('override')
  })
})

describe('createUIPlugin', () => {
  it('provides the documented subset keys and sets the root theme attribute', () => {
    let hasRegistry = false
    let themeAttribute = ''
    let themeCount = 0
    const Probe = defineComponent({
      setup() {
        const registry = injectRegistry()
        hasRegistry = Boolean(registry)
        themeAttribute = injectThemeAttribute()
        themeCount = injectThemes().length
        return () => h('div')
      },
    })
    const wrapper = mount(Probe, { global: { plugins: [createUIPlugin()] } })
    expect(hasRegistry).toBe(true)
    expect(themeAttribute).toBe('data-broca-theme')
    expect(themeCount).toBeGreaterThanOrEqual(3)
    expect(document.documentElement.hasAttribute('data-broca-theme')).toBe(true)
    // Regression: the Web-only base layer (web-base.css) is gated on this attribute,
    // so it must be present at install (the webview sets it too, for the same plugin).
    expect(document.documentElement.hasAttribute('data-broca-ui')).toBe(true)
    wrapper.unmount()
  })

  it('adopts a host-injected first-frame theme instead of forcing the default', () => {
    // VS Code injects `[data-broca-theme]` into <html> before any script runs; the
    // plugin must treat it as the current theme (otherwise a persisted theme is lost
    // on every Reload Window).
    document.documentElement.setAttribute('data-broca-theme', 'dark')
    const wrapper = mount(defineComponent({ setup: () => () => h('div') }), {
      global: { plugins: [createUIPlugin()] },
    })
    expect(document.documentElement.getAttribute('data-broca-theme')).toBe('dark')
    wrapper.unmount()
    document.documentElement.removeAttribute('data-broca-theme')
  })

  it('gates rendering on injected capabilities', () => {
    const wrapper = mount(CapabilityGate, {
      props: { name: 'nativeAudio' },
      slots: { default: '<span>allowed</span>', fallback: '<span>blocked</span>' },
      global: { provide: { [BrocaCapabilitiesKey as symbol]: { has: () => true } } },
    })
    expect(wrapper.text()).toBe('allowed')
    const blocked = mount(CapabilityGate, {
      props: { name: 'treeView' },
      slots: { default: '<span>allowed</span>', fallback: '<span>blocked</span>' },
    })
    expect(blocked.text()).toBe('blocked')
  })

  it('forwards only declared slot names, including dynamic tool slots', () => {
    const host = mount(SlotHost, {
      props: { name: 'tool-search' },
      slots: { 'tool-search': '<span>tool</span>', default: '<span>fallback</span>' },
    })
    expect(host.text()).toBe('tool')
    const fallback = mount(SlotHost, { props: { name: 'banner' }, slots: { default: '<span>fallback</span>' } })
    expect(fallback.text()).toBe('fallback')
  })
})

// Local inject helpers keep the test's provider assertions explicit.
import { inject } from 'vue'
import { listThemes } from '../tokens/index.ts'
function injectRegistry() {
  return inject(BrocaRegistryKey, null)
}
function injectThemeAttribute() {
  return inject(BrocaThemeKey, null)?.attribute ?? ''
}
function injectThemes() {
  void listThemes
  return inject(BrocaThemeKey, null)?.list() ?? []
}
