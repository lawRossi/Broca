/**
 * Task 3.4 — 能力门禁集成用例，从
 * `packages/features/src/capabilities.wiring.test.ts` 的
 * `gates the file picker on nativeFilePicker` 搬入（断言未改）。
 *
 * 为什么值得单独留一条：`CapabilityGate` 依赖 `createBrocaPlugin` 安装时 provide 的
 * 能力提供器；扩展包是**独立 workspace 包**，如果哪天它悄悄不再走宿主的插件安装
 * （比如自己 mock 一个 provider），「VS Code 有 📁 选择目录、Web 没有」这个差异就会
 * 静默失效。所以这里仍然用真实的 `createBrocaPlugin` + `createNavigation()` 装一遍。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { resetPlatformForTests, type CapabilityFlags, type PlatformContext } from '@broca/protocol'
import { createMockPlatform } from '@broca/protocol/testing'
import { createBrocaPlugin, createNavigation, type BrocaPlugin } from '@broca/features'
import FilesScreen from './FilesScreen.vue'

const VSCODE_FLAGS: CapabilityFlags = {
  nativeAudio: true,
  nativeFilePicker: true,
  treeView: true,
  diffEditor: true,
  clipboard: true,
  screenCapture: false,
}
const WEB_FLAGS: CapabilityFlags = {
  nativeAudio: false,
  nativeFilePicker: false,
  treeView: false,
  diffEditor: false,
  clipboard: true,
  screenCapture: false,
}

function platformWith(capabilities: CapabilityFlags): PlatformContext {
  return { ...createMockPlatform(), capabilities }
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

describe('capability wiring (file preview extension)', () => {
  it('gates the file picker on nativeFilePicker', () => {
    const vscode = mount(FilesScreen, {
      props: { files: [] },
      global: { plugins: [pluginFor(VSCODE_FLAGS)] },
    })
    expect(vscode.find('[data-testid="file-picker"]').exists()).toBe(true)
    expect(vscode.find('[data-testid="file-picker-hidden"]').exists()).toBe(false)

    const web = mount(FilesScreen, {
      props: { files: [] },
      global: { plugins: [pluginFor(WEB_FLAGS)] },
    })
    expect(web.find('[data-testid="file-picker"]').exists()).toBe(false)
    expect(web.find('[data-testid="file-picker-hidden"]').exists()).toBe(true)
  })
})
