import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { ComponentRegistry, useComponentToken } from './registry.ts'
import { useComponent, BrocaRegistryKey, BrocaThemeKey, BrocaCapabilitiesKey } from './keys.ts'
import { createUIPlugin } from './plugin.ts'
import { CapabilityGate } from './CapabilityGate.ts'
import { SlotHost } from './SlotHost.ts'
import { COMPONENT_TOKENS, SLOT_NAMES, type ComponentToken, type SlotName } from './tokens.ts'
import { DEFAULT_COMPONENTS } from './defaults.ts'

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

  /**
   * Extension hosts snapshot token overrides before activating an extension and must
   * be able to tell "overridden" from "platform default": `get` therefore reports
   * overrides only, while `resolve` keeps falling back to `DEFAULT_COMPONENTS`.
   */
  it('get_returns_override_only_then_undefined_after_unregister', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const registry = new ComponentRegistry()

    expect(registry.get('DiffViewer')).toBeUndefined()
    expect(registry.resolve('DiffViewer')).toBe(DEFAULT_COMPONENTS.DiffViewer)

    registry.register('DiffViewer', Override)
    expect(registry.get('DiffViewer')).toBe(Override)
    expect(registry.has('DiffViewer')).toBe(true)

    registry.unregister('DiffViewer')
    expect(registry.get('DiffViewer')).toBeUndefined()
    expect(registry.has('DiffViewer')).toBe(false)
    // Revoking an override must restore the built-in implementation, not empty out.
    expect(registry.resolve('DiffViewer')).toBe(DEFAULT_COMPONENTS.DiffViewer)
    spy.mockRestore()
  })

  it('get never returns a default component for untouched tokens', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const registry = new ComponentRegistry()
    for (const token of COMPONENT_TOKENS) {
      expect(registry.get(token)).toBeUndefined()
      expect(registry.resolve(token)).toBe(DEFAULT_COMPONENTS[token])
    }
    spy.mockRestore()
  })

  it('declares header-actions as the last slot name and forwards it', () => {
    // Appended (not inserted) so existing consumers see a stable prefix order.
    expect(SLOT_NAMES).toContain('header-actions')
    expect(SLOT_NAMES[SLOT_NAMES.length - 1]).toBe('header-actions')
    const host = mount(SlotHost, {
      props: { name: 'header-actions' },
      slots: { 'header-actions': '<span>actions</span>', default: '<span>fallback</span>' },
    })
    expect(host.text()).toBe('actions')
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

  /**
   * Phase 3 (voice input): the `AudioInput` mount point asks "is anything registered
   * **now**?" — an extension disabled at runtime must drop its UI without a reload.
   * `useComponentToken` tracks the registry revision, so a plain `computed` read is
   * already fresh on the next evaluation (no `nextTick` / double read needed).
   */
  it('useComponentToken turns null on register and back on unregister, synchronously', () => {
    const registry = new ComponentRegistry()
    const token = useComponentToken(registry, 'AudioInput')

    expect(token.value).toBeNull()

    registry.register('AudioInput', Override)
    // Same microtask — no `await nextTick()`, no double read: the `computed` is already
    // up to date because `register` bumped the revision it tracks.
    expect(token.value).toBe(Override)

    registry.unregister('AudioInput')
    expect(token.value).toBeNull()
    // `useComponentToken` must never be fooled by the built-in placeholder: `resolve`
    // still falls back (someone has to render *something*), the token stays empty.
    expect(registry.resolve('AudioInput')).toBe(DEFAULT_COMPONENTS.AudioInput)
  })

  it('useComponentToken ignores a revoke of some other token', () => {
    const registry = new ComponentRegistry()
    registry.register('AudioInput', Override)
    const token = useComponentToken(registry, 'AudioInput')
    const before = registry.version.value

    registry.unregister('FilePicker')
    // No effective change → no revision bump → no needless re-render anywhere.
    expect(registry.version.value).toBe(before)
    expect(token.value).toBe(Override)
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
