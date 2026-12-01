/**
 * Phase 3 Task 3.4 — the Web host really gets its microphone from the extension.
 *
 * `main.ts` does three things the AC cares about, and this file reproduces exactly those
 * three (a text-only guard would not catch a *silently* broken registry wiring):
 *
 * 1. `createExtensionHost(...)` → the host's own `ComponentRegistry`;
 * 2. `createBrocaPlugin({ extensions })` → that registry is the one provided under
 *    `BrocaRegistryKey` (so `ChatInput` sees extension registrations, **not**
 *    `defaultRegistry`);
 * 3. `extensions.activate(voiceInputExtension, voiceInputManifest)` → the extension
 *    registers the `AudioInput` token.
 *
 * Mounting the shared `ChatWorkspace` afterwards then answers the only question that
 * matters: does the mic button show up in the real Web composition?
 *
 * Note the negative half: a host *without* the extension must produce `voice-hidden`.
 * Without that, "the button appeared" could be a leftover from `defaultRegistry` and
 * prove nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import * as vue from 'vue'
import * as ui from '@broca/ui'
import { ChatWorkspace, createExtensionHost, createBrocaPlugin, createNavigation } from '@broca/features'
import { extension as voiceInputExtension, manifest as voiceInputManifest } from '@broca/ext-voice-input'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import { createWebPlatform } from '@/platform'

function webHost() {
  const platform = createWebPlatform()
  const host = createExtensionHost({
    platform,
    navigation: createNavigation(),
    host: 'web',
    vue,
    ui: {
      ComponentRegistry: ui.ComponentRegistry,
      registerTheme: ui.registerTheme,
      unregisterTheme: ui.unregisterTheme,
    },
    sharedGlobals: () => ({ vue }),
    screenHost: true,
  })
  const plugin = createBrocaPlugin({ platform, navigation: createNavigation(), extensions: host })
  return { platform, host, plugin }
}

function mountChatWorkspace(
  plugin: ReturnType<typeof webHost>['plugin'],
  platform: ReturnType<typeof webHost>['platform'],
) {
  providePlatform(platform)
  return mount(ChatWorkspace, {
    props: { messages: [] },
    global: { plugins: [plugin] },
  })
}

beforeEach(() => {
  // 每个用例都用新平台 + 新 registry；扩展的模块级运行时只影响 title 文案，
  // 不影响「有没有按钮」（那是 registry 的事），所以不需要跨用例重置它。
  resetPlatformForTests()
})

afterEach(() => {
  resetPlatformForTests()
  vi.unstubAllGlobals()
})

describe('Web voice wiring (voice-input extension)', () => {
  it('shows the mic once the extension is activated in the real host composition', async () => {
    const { platform, host, plugin } = webHost()
    await host.activate(voiceInputExtension, voiceInputManifest)

    const wrapper = mountChatWorkspace(plugin, platform)

    // jsdom has no `navigator.mediaDevices`, so the button is rendered **disabled**
    // with the "unsupported environment" reason — exactly the always-rendered contract.
    const button = wrapper.find('[data-testid="voice-button"]')
    expect(button.exists()).toBe(true)
    expect(wrapper.find('[data-testid="voice-hidden"]').exists()).toBe(false)
    expect(button.attributes('title')).toBe('当前环境不支持语音输入')

    wrapper.unmount()
    host.disposeAll()
  })

  it('keeps the input box mic-free when the extension is not activated', () => {
    const { platform, host, plugin } = webHost()

    const wrapper = mountChatWorkspace(plugin, platform)

    expect(wrapper.find('[data-testid="voice-button"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="voice-hidden"]').exists()).toBe(true)

    wrapper.unmount()
    host.disposeAll()
  })

  it('drops the mic when the extension is disabled at runtime (revocable token)', async () => {
    const { platform, host, plugin } = webHost()
    await host.activate(voiceInputExtension, voiceInputManifest)
    const wrapper = mountChatWorkspace(plugin, platform)
    expect(wrapper.find('[data-testid="voice-button"]').exists()).toBe(true)

    // Same path the settings toggle takes: deactivate → token revoked → no remount.
    await host.setEnabled('voice-input', false)
    await vue.nextTick()

    expect(wrapper.find('[data-testid="voice-button"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="voice-hidden"]').exists()).toBe(true)

    wrapper.unmount()
    host.disposeAll()
  })
})
