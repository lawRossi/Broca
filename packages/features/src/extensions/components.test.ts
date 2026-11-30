import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import type { NavigationPort } from '../navigation'
import { BrocaNavigationKey } from '../navigation'
import ExtensionOutlet from './ExtensionOutlet.vue'
import ExtensionScreen from './ExtensionScreen.vue'
import ExtensionSlot from './ExtensionSlot.vue'
import { BrocaExtensionsKey, useExtensionRegistry, useExtensionRegistryOrNull } from './keys'
import { createExtensionRegistry, type ExtensionRegistry } from './registry'

const Probe = defineComponent({
  name: 'Probe',
  props: { label: { type: String, default: '' } },
  setup(props) {
    return () => h('span', { 'data-testid': 'probe' }, props.label)
  },
})

/** Screen contributions receive their input as props (the only channel). */
const FilesPage = defineComponent({
  name: 'FilesPage',
  props: {
    path: { type: String, default: '' },
    mode: { type: String, default: '' },
    depth: { type: Number, default: 0 },
  },
  setup(props) {
    return () => h('div', { 'data-testid': 'files-page' }, `${props.path}|${props.mode}|${props.depth}`)
  },
})

function provide(registry: ExtensionRegistry): { global: { provide: Record<symbol, unknown> } } {
  return { global: { provide: { [BrocaExtensionsKey]: registry } } }
}

function fakeNavigation(): { port: NavigationPort; navigate: ReturnType<typeof vi.fn> } {
  const navigate = vi.fn()
  const port: NavigationPort = {
    current: { screen: 'files' },
    navigate,
    back: vi.fn(),
  }
  return { port, navigate }
}

describe('ExtensionOutlet', () => {
  it('renders nothing at all without root contributions', () => {
    const registry = createExtensionRegistry()
    const wrapper = mount(ExtensionOutlet, provide(registry))

    // No wrapper element: mounting the outlet unconditionally must be a DOM no-op.
    expect(wrapper.html()).toBe('')
    expect(wrapper.find('[data-testid="extension-outlet"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="probe"]').exists()).toBe(false)
  })

  it('renders one keyed mount per root contribution', () => {
    const registry = createExtensionRegistry()
    registry.addRoot('alpha', Probe, { id: 'one' })
    registry.addRoot('beta', Probe, { id: 'two', order: 1 })
    const wrapper = mount(ExtensionOutlet, provide(registry))

    expect(wrapper.find('[data-testid="extension-outlet"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="probe"]')).toHaveLength(2)
    const keys = wrapper.findAllComponents(Probe).map((item) => item.vm.$.vnode.key)
    expect(keys).toEqual(['alpha:one', 'beta:two'])
  })

  it('updates when a contribution is added or removed', async () => {
    const registry = createExtensionRegistry()
    const wrapper = mount(ExtensionOutlet, provide(registry))
    expect(wrapper.html()).toBe('')

    const handle = registry.addRoot('alpha', Probe)
    await nextTick()
    expect(wrapper.findAll('[data-testid="probe"]')).toHaveLength(1)

    registry.removeExtension('alpha')
    await nextTick()
    expect(wrapper.html()).toBe('')
    handle.dispose()
  })
})

describe('ExtensionSlot', () => {
  it('slot_renders_nothing_without_contributions', () => {
    const registry = createExtensionRegistry()
    const wrapper = mount(ExtensionSlot, { props: { name: 'dialogs' }, ...provide(registry) })

    // An empty slot adds no element *and* no wrapper — the host tree is unchanged.
    expect(wrapper.html()).toBe('')
    expect(wrapper.find('[data-testid="probe"]').exists()).toBe(false)
  })

  it('renders contributions directly, without an extra wrapper element', () => {
    const registry = createExtensionRegistry()
    registry.addSlot('alpha', 'header-actions', Probe, { id: 'probe' })
    const wrapper = mount(ExtensionSlot, { props: { name: 'header-actions' }, ...provide(registry) })

    // The contribution *is* the root node — no `<div>` wrapper is interposed.
    expect(wrapper.html({ raw: true })).toBe('<span data-testid="probe"></span>')
  })

  it('ignores contributions registered for other slots', async () => {
    const registry = createExtensionRegistry()
    registry.addSlot('alpha', 'dialogs', Probe)
    const wrapper = mount(ExtensionSlot, { props: { name: 'header-actions' }, ...provide(registry) })
    expect(wrapper.html()).toBe('')

    registry.addSlot('alpha', 'header-actions', Probe)
    await nextTick()
    expect(wrapper.findAll('[data-testid="probe"]')).toHaveLength(1)
  })

  it('forwards scope to every contribution as props', async () => {
    const registry = createExtensionRegistry()
    registry.addSlot('alpha', 'header-actions', Probe)
    const wrapper = mount(ExtensionSlot, {
      props: { name: 'header-actions', scope: { label: 'scoped' } },
      ...provide(registry),
    })
    expect(wrapper.text()).toBe('scoped')

    await wrapper.setProps({ scope: { label: 'changed' } })
    expect(wrapper.text()).toBe('changed')
  })

  it('renders nothing when no host provided a registry', () => {
    const wrapper = mount(ExtensionSlot, { props: { name: 'dialogs' } })
    expect(wrapper.html()).toBe('')
  })
})

describe('ExtensionScreen', () => {
  it('renders the disabled placeholder and navigates back to chat', async () => {
    const registry = createExtensionRegistry()
    const { port, navigate } = fakeNavigation()
    const wrapper = mount(ExtensionScreen, {
      props: { name: 'files' },
      global: { provide: { [BrocaExtensionsKey]: registry, [BrocaNavigationKey]: port } },
    })

    expect(wrapper.find('[data-testid="extension-screen-missing"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('该页面由扩展提供，当前未启用')
    expect(wrapper.find('[data-testid="files-page"]').exists()).toBe(false)

    await wrapper.get('[data-testid="extension-screen-missing-back"]').trigger('click')
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledWith({ screen: 'chat' })
  })

  it('placeholder stays clickable without a navigation port', async () => {
    const registry = createExtensionRegistry()
    const wrapper = mount(ExtensionScreen, { props: { name: 'files' }, ...provide(registry) })
    await wrapper.get('[data-testid="extension-screen-missing-back"]').trigger('click')
    expect(wrapper.find('[data-testid="extension-screen-missing"]').exists()).toBe(true)
  })

  it('scope_flows_into_screen_component_as_props', () => {
    const registry = createExtensionRegistry()
    registry.addScreen('file-preview', 'files', FilesPage)
    const scope = { path: '/tmp/a.md', mode: 'edit', depth: 3 }
    const wrapper = mount(ExtensionScreen, { props: { name: 'files', scope }, ...provide(registry) })

    const page = wrapper.findComponent(FilesPage)
    expect(page.exists()).toBe(true)
    // Every scope key becomes a declared prop of the contribution component …
    expect(page.props()).toEqual(scope)
    // … and is consumed as a prop, not left over as an attribute.
    expect(page.attributes('path')).toBeUndefined()
    expect(page.text()).toBe('/tmp/a.md|edit|3')
    expect(wrapper.find('[data-testid="extension-screen-missing"]').exists()).toBe(false)
  })

  it('swaps the placeholder for the contribution once the extension is active', async () => {
    const registry = createExtensionRegistry()
    const wrapper = mount(ExtensionScreen, { props: { name: 'files' }, ...provide(registry) })
    expect(wrapper.find('[data-testid="extension-screen-missing"]').exists()).toBe(true)

    registry.addScreen('file-preview', 'files', FilesPage)
    await nextTick()
    expect(wrapper.find('[data-testid="files-page"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="extension-screen-missing"]').exists()).toBe(false)

    registry.removeExtension('file-preview')
    await nextTick()
    expect(wrapper.find('[data-testid="extension-screen-missing"]').exists()).toBe(true)
  })

  it('ignores a screen registered under another name', () => {
    const registry = createExtensionRegistry()
    registry.addScreen('file-preview', 'filePreview', FilesPage)
    const wrapper = mount(ExtensionScreen, { props: { name: 'files' }, ...provide(registry) })
    expect(wrapper.find('[data-testid="files-page"]').exists()).toBe(false)
  })
})

describe('registry injection', () => {
  it('useExtensionRegistry resolves the provided registry', () => {
    const registry = createExtensionRegistry()
    let injected: ExtensionRegistry | null = null
    const Consumer = defineComponent({
      setup() {
        injected = useExtensionRegistry()
        return () => h('div')
      },
    })
    mount(Consumer, provide(registry))
    expect(injected).toBe(registry)
  })

  it('useExtensionRegistry fails loudly when the host forgot the plugin', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(() => useExtensionRegistry()).toThrow(/extension registry not provided/)
    warn.mockRestore()
  })

  it('useExtensionRegistryOrNull keeps optional consumers working', () => {
    const registry = createExtensionRegistry()
    let injected: ExtensionRegistry | null = null
    const Consumer = defineComponent({
      setup() {
        injected = useExtensionRegistryOrNull()
        return () => h('div')
      },
    })
    // Without a host plugin the component still mounts and simply reports "no registry".
    mount(Consumer)
    expect(injected).toBeNull()

    mount(Consumer, provide(registry))
    expect(injected).toBe(registry)
  })
})
