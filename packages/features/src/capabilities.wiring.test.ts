/**
 * R3.2 — capability wiring integration tests (Phase 4 review Critical#3, I15/I16).
 *
 * Regression: both apps used to call `createBrocaPlugin({ platform, navigation })`
 * without a capability provider, so `CapabilityGate` always saw
 * `has: () => false` and VS Code hid attach/voice/file-picker even though
 * `createWebviewPlatform()` declares `nativeAudio/nativeFilePicker: true`.
 *
 * These tests mount the *shared screens* the app shells mount, through a real
 * `createBrocaPlugin` install, so a missing derivation fails here.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createApp, h, inject } from 'vue'
import { BrocaCapabilitiesKey, type CapabilityProvider } from '@broca/ui'
import { resetPlatformForTests, type CapabilityFlags, type PlatformContext } from '@broca/protocol'
import { capabilityProviderFrom, createBrocaPlugin, type BrocaPlugin } from './plugin'
import { installGuideExample } from './plugin.example'
import { createNavigation } from './navigation'
import { createTestPlatform } from './stores/testPlatform.ts'
import ChatWorkspace from './screens/ChatWorkspace.vue'

const VSCODE_FLAGS: CapabilityFlags = {
  nativeAudio: true,
  nativeFilePicker: true,
  treeView: true,
  diffEditor: true,
  clipboard: true,
}
const WEB_FLAGS: CapabilityFlags = {
  nativeAudio: false,
  nativeFilePicker: false,
  treeView: false,
  diffEditor: false,
  clipboard: true,
}

function platformWith(capabilities: CapabilityFlags): PlatformContext {
  return { ...createTestPlatform(), capabilities }
}

function pluginFor(capabilities: CapabilityFlags, override?: CapabilityFlags): BrocaPlugin {
  return createBrocaPlugin({
    platform: platformWith(capabilities),
    navigation: createNavigation(),
    ...(override ? { capabilities: override } : {}),
  })
}

afterEach(() => {
  resetPlatformForTests()
})

describe('capabilityProviderFrom', () => {
  it('derives a provider from platform flags (the shape the extension guide documents)', () => {
    const provider = capabilityProviderFrom(VSCODE_FLAGS)
    expect(provider.has('nativeAudio')).toBe(true)
    expect(provider.has('nativeFilePicker')).toBe(true)
    expect(provider.has('treeView')).toBe(true)
    expect(provider.has('clipboard')).toBe(true)
    expect(capabilityProviderFrom(WEB_FLAGS).has('nativeAudio')).toBe(false)
  })

  it('passes an explicit has() provider through unchanged and tolerates undefined', () => {
    const explicit: CapabilityProvider = { has: (name) => name === 'diffEditor' }
    expect(capabilityProviderFrom(explicit)).toBe(explicit)
    expect(capabilityProviderFrom(undefined).has('nativeAudio')).toBe(false)
  })
})

describe('createBrocaPlugin capability wiring (entry level)', () => {
  it('auto-derives capabilities from platform.capabilities when no provider is passed', () => {
    const app = createApp({ render: () => h('div') })
    app.use(pluginFor(VSCODE_FLAGS))
    const seen: Array<CapabilityProvider | undefined> = []
    app.runWithContext(() => {
      seen.push(inject(BrocaCapabilitiesKey, { has: () => false }))
    })
    expect(seen[0]?.has('nativeAudio')).toBe(true)
    expect(seen[0]?.has('nativeFilePicker')).toBe(true)
  })

  it('honours an explicit `capabilities` override (documented shape: platform.capabilities)', () => {
    const app = createApp({ render: () => h('div') })
    app.use(pluginFor(WEB_FLAGS, VSCODE_FLAGS))
    const seen: Array<CapabilityProvider | undefined> = []
    app.runWithContext(() => {
      seen.push(inject(BrocaCapabilitiesKey, { has: () => false }))
    })
    expect(seen[0]?.has('nativeFilePicker')).toBe(true)
  })

  it('accepts the extension-guide snippet verbatim (capabilities: platform.capabilities)', () => {
    resetPlatformForTests()
    const app = createApp({ render: () => h('div') })
    installGuideExample(app, platformWith(VSCODE_FLAGS), createNavigation())
    const seen: Array<CapabilityProvider | undefined> = []
    app.runWithContext(() => {
      seen.push(inject(BrocaCapabilitiesKey, { has: () => false }))
    })
    expect(seen[0]?.has('nativeAudio')).toBe(true)
    expect(seen[0]?.has('nativeFilePicker')).toBe(true)
  })

  // 头部那个重复的「附件」按钮已移除：附件入口只有输入框里的 📎，
  // 能力位现在只门控语音入口（nativeAudio）。
  it('shows the voice entry when the platform declares nativeAudio', () => {
    const wrapper = mount(ChatWorkspace, {
      props: { messages: [], attachmentAdapter: { upload: async () => ({ name: 'a.txt', path: '/a.txt' }) } },
      global: { plugins: [pluginFor(VSCODE_FLAGS)] },
    })
    expect(wrapper.find('[data-testid="voice-button"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="voice-hidden"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="attach-button"]').exists()).toBe(false)
  })

  it('hides the voice entry when the platform declares it false (Web)', () => {
    const wrapper = mount(ChatWorkspace, {
      props: { messages: [] },
      global: { plugins: [pluginFor(WEB_FLAGS)] },
    })
    expect(wrapper.find('[data-testid="voice-button"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="voice-hidden"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="attach-button"]').exists()).toBe(false)
  })

  // 「原生文件选择器能力位门禁」那条用例随文件预览页一起迁到
  // `extensions/file-preview/src/frontend/capabilities.test.ts`（Task 3.5）：
  // 文件页不再由 `packages/features` 提供，能力位门禁的断言跟着实现走。
})
