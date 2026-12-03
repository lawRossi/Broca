/**
 * VS Code 宿主的三项功能归属（Phase 6 端到端验收第 8 步的自动化守卫）。
 *
 * 为什么需要这个文件：端到端验收里「VS Code 上重复第 4/6 步」只能靠人眼看 webview，
 * 而 Web 端有 `screens.test.ts` 盯住「🔍/📂 不是核心模板的一部分」，VS Code 端却
 * 一条断言都没有 —— 恰好是「两项功能在 VS Code 静默消失」最不容易被发现的地方。
 *
 * 这里用**真实的五个内置扩展**在 `host: 'vscode'` 的 ExtensionHost 上激活，然后断言
 * 贡献点归属（不做 SFC 挂载：本 project 的 SFC 挂载不予支持，见 `app.wiring.test.ts` 头注）：
 *
 * | 断言 | 守的是哪条 |
 * |---|---|
 * | `header-actions` 里唯一贡献来自 `message-search` | 🔍 在 VS Code 由扩展提供，扩展一停就消失 |
 * | `right` 里唯一贡献来自 `message-stats` | 右侧栏的统计卡片由扩展提供，停用后侧栏少一块而不是留空壳 |
 * | `dialogs` 里唯一贡献来自 `message-search`（+ `chatAction('search')` 可派发） | 弹窗与打开动作同生共死 |
 * | 没有任何 `open-files` 贡献 | VS Code 从来就没有文件浏览页（`file-preview` 只服务 web） |
 * | 没有 `screenCapture` 能力时截图扩展被标为 `unsupported`、不产生 root 贡献 | webview 不提供屏幕捕获：设置页说明「不适用」，启动期不再 warn |
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as vue from 'vue'
import { createPinia } from 'pinia'
import * as ui from '@broca/ui'
import * as protocol from '@broca/protocol'
import { providePlatform, resetPlatformForTests, type Message } from '@broca/protocol'
import { createMockPlatform } from '@broca/protocol/testing'
import * as features from '@broca/features'
import {
  createExtensionHost,
  createNavigation,
  type ExtensionHost,
  type ExtensionRuntimeGlobals,
} from '@broca/features'
import { extension as screenshotExtension, manifest as screenshotManifest } from '@broca/ext-screenshot'
import { extension as messageSearchExtension, manifest as messageSearchManifest } from '@broca/ext-message-search'
import { extension as filePreviewExtension, manifest as filePreviewManifest } from '@broca/ext-file-preview'
import { extension as voiceInputExtension, manifest as voiceInputManifest } from '@broca/ext-voice-input'
import { extension as messageStatsExtension, manifest as messageStatsManifest } from '@broca/ext-message-stats'

/** 宿主自己消费的 `@broca/ui` 成员（与 `webview/src/main.ts` 一致，不是整包名字空间）。 */
const uiPort = {
  ComponentRegistry: ui.ComponentRegistry,
  registerTheme: ui.registerTheme,
  unregisterTheme: ui.unregisterTheme,
}

const globals = (): ExtensionRuntimeGlobals => ({ vue, ui, features, protocol })

let host: ExtensionHost

beforeEach(() => {
  providePlatform(createMockPlatform())
  host = createExtensionHost({
    platform: createMockPlatform(),
    navigation: createNavigation(),
    host: 'vscode',
    vue,
    ui: uiPort,
    sharedGlobals: globals,
    // webview 没有页面路由 —— 与 `webview/src/main.ts` 一致
    screenHost: false,
  })
})

afterEach(() => {
  host.disposeAll()
  resetPlatformForTests()
})

/** 与 `webview/src/main.ts::activateBuiltins()` 同序装配。 */
async function activateBuiltins(): Promise<void> {
  await host.activate(screenshotExtension, screenshotManifest)
  await host.activate(messageSearchExtension, messageSearchManifest)
  await host.activate(filePreviewExtension, filePreviewManifest)
  await host.activate(voiceInputExtension, voiceInputManifest)
  await host.activate(messageStatsExtension, messageStatsManifest)
}

describe('VS Code webview: 五项功能的贡献点归属', () => {
  it('the 🔍 entry and the search dialog are message-search contributions', async () => {
    await activateBuiltins()
    const registry = host.registry

    const headerActions = registry.contributionsFor('header-actions')
    expect(headerActions).toHaveLength(1)
    expect(headerActions[0]).toMatchObject({ extensionId: 'message-search', id: 'search-entry' })

    const dialogs = registry.contributionsFor('dialogs')
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0]).toMatchObject({ extensionId: 'message-search', id: 'search-dialog' })

    // 打开弹窗的唯一路径是扩展注册的 chat action（点 🔍 → `chatActionFor('search')`）
    expect(registry.chatActionFor('search')).toBeTypeOf('function')

    // 停用即消失：贡献点与动作一起撤销
    registry.removeExtension('message-search')
    expect(registry.contributionsFor('header-actions')).toHaveLength(0)
    expect(registry.contributionsFor('dialogs')).toHaveLength(0)
    expect(registry.chatActionFor('search')).toBeUndefined()
  })

  it('the chat action really toggles the dialog the slot renders', async () => {
    await activateBuiltins()
    const registry = host.registry
    const Wrapper = vue.defineComponent({
      setup: () => () => vue.h(features.ExtensionSlot, { name: 'dialogs' }),
    })
    const app = vue.createApp(Wrapper)
    // `SearchRoot` 从共享 store 读 sessionId / agents / mobile —— 与生产同一份 store，
    // 这里只装一个独立 pinia 实例（与 `extensions/message-search` 的用例同一手法）。
    app.use(createPinia())
    app.provide(features.BrocaExtensionsKey as symbol, registry)
    const root = document.createElement('div')
    document.body.append(root)
    app.mount(root)

    expect(root.querySelector('[role="dialog"]')).toBeNull()
    registry.chatActionFor('search')!({} as Message)
    await vue.nextTick()
    await vue.nextTick()
    expect(root.querySelector('[role="dialog"]')).not.toBeNull()

    app.unmount()
    root.remove()
  })

  it('the webview never contributes the 📂 file entry (VS Code has no files screen)', async () => {
    await activateBuiltins()
    const registry = host.registry

    // file-preview 在 vscode 宿主上激活成功但不贡献任何东西
    expect(host.states.value.find((entry) => entry.id === 'file-preview')?.status).toBe('active')
    expect(registry.contributionsFor('header-actions').some((entry) => entry.extensionId === 'file-preview')).toBe(
      false,
    )
    expect(registry.contributionsFor('dialogs').some((entry) => entry.extensionId === 'file-preview')).toBe(false)
    expect(registry.roots().some((entry) => entry.extensionId === 'file-preview')).toBe(false)
  })

  it('voice-input owns the microphone as a component token, not a DOM contribution', async () => {
    await activateBuiltins()

    // 麦克风不是布局贡献：它只是 `AudioInput` 组件 token，由共享 `ChatInput` 挂载。
    // 这条断言同时是「webview 没有第二份麦克风实现」的可执行版本：
    // 源码级守卫要求 webview 里不出现麦克风按钮的 testid（`no-feature-residue` 之外
    // 那条 grep 由计划 AC 直接执行，见 Phase 3 Task 3.4）。
    expect(host.componentRegistry.get('AudioInput')).toBeDefined()
    expect(host.states.value.find((entry) => entry.id === 'voice-input')?.status).toBe('active')
    const registry = host.registry
    expect(registry.contributionsFor('header-actions').some((entry) => entry.extensionId === 'voice-input')).toBe(false)
    expect(registry.contributionsFor('dialogs').some((entry) => entry.extensionId === 'voice-input')).toBe(false)

    // 停用扩展 = 撤销 token：输入框回到「干净地没有麦克风」，无需刷新。
    await host.setEnabled('voice-input', false)
    expect(host.componentRegistry.get('AudioInput')).toBeUndefined()
  })

  it('the right-sidebar stats card is a message-stats contribution (both hosts)', async () => {
    await activateBuiltins()
    const registry = host.registry

    const right = registry.contributionsFor('right')
    expect(right).toHaveLength(1)
    expect(right[0]).toMatchObject({ extensionId: 'message-stats', id: 'message-stats-card' })

    // 停用即从侧栏消失（核心不再内建这块面板，所以「停用」在界面上是可观测的）。
    registry.removeExtension('message-stats')
    expect(registry.contributionsFor('right')).toHaveLength(0)
  })

  it('screenshot is reported as unsupported (not activated) when the host cannot capture the screen', async () => {
    // jsdom 与真实 vscode webview 一样没有 `navigator.mediaDevices.getDisplayMedia`
    expect(navigator.mediaDevices?.getDisplayMedia).toBeUndefined()

    await activateBuiltins()
    const registry = host.registry
    // 截图扩展：不产生 root 贡献（不可能出现的 overlay 不进页面树）
    expect(registry.roots().some((entry) => entry.extensionId === 'screenshot')).toBe(false)
    // 也不再是「激活了但什么都不贡献」：`requires: ["screenCapture"]` 在宿主侧被拦住，
    // 设置页据此显示「不适用」，且启动期不再 warn（原来是每次刷新一条 toast）。
    expect(host.states.value.find((entry) => entry.id === 'screenshot')).toMatchObject({
      status: 'unsupported',
      error: 'missing screenCapture',
    })
  })
})

/**
 * 回归：**「禁用消息统计」在 VS Code 端曾经完全不生效**。
 *
 * 症状：设置里关掉后，打开 chat 仍然能看到右侧栏的统计卡片；切会话/重开面板之后依旧。
 * 原因不是开关没写进后端，而是 webview 的启动路径根本不问后端 ——
 * `activateBuiltins()` 无条件激活五个内置扩展，而唯一的撤销入口 `syncFromBackend()`
 * 只挂在「切进设置屏」的 watch 上（`App.vue`）。
 *
 * 这里跑的是修好之后的启动顺序：`resolveBootEnablement(platform)` → 把结果作为
 * `createExtensionHost({ enabled })` → 激活。断言的是**可观测结果**而不是实现细节：
 * 卡片不出现、状态是 `disabled`，并且手动再打开仍然有效（策略不是一把锁）。
 */
describe('启动门控：后端禁用的内置扩展不会被激活（VS Code）', () => {
  function platformWhere(disabledId: string) {
    const base = createMockPlatform()
    return {
      ...base,
      apiClient: {
        ...base.apiClient,
        async call(name: string) {
          if (name !== 'listExtensions') return { ok: true }
          return {
            extensions: [
              {
                id: disabledId,
                name: disabledId,
                version: '1.0.0',
                loading: 'builtin',
                hosts: ['web', 'vscode'],
                description: '',
                enabled: false,
                error: null,
                has_backend: false,
                has_config: false,
              },
            ],
          }
        },
      },
    } as never
  }

  it('a disabled message-stats never contributes the right slot, and can still be re-enabled', async () => {
    const gated = createExtensionHost({
      platform: platformWhere('message-stats'),
      navigation: createNavigation(),
      host: 'vscode',
      vue,
      ui: uiPort,
      sharedGlobals: globals,
      screenHost: false,
      enabled: (await features.resolveBootEnablement(platformWhere('message-stats'))).enabled,
    })
    try {
      await gated.activate(screenshotExtension, screenshotManifest)
      await gated.activate(messageSearchExtension, messageSearchManifest)
      await gated.activate(filePreviewExtension, filePreviewManifest)
      await gated.activate(voiceInputExtension, voiceInputManifest)
      await gated.activate(messageStatsExtension, messageStatsManifest)

      // 卡片从头到尾没出现过（不是「先渲染再撤销」，所以也没有闪烁）。
      expect(gated.registry.contributionsFor('right')).toHaveLength(0)
      expect(gated.states.value.find((entry) => entry.id === 'message-stats')?.status).toBe('disabled')
      // 只有一个扩展被门控，其余照常（禁用消息统计不该连带掉搜索/麦克风）。
      expect(gated.registry.contributionsFor('header-actions')).toHaveLength(1)
      expect(gated.componentRegistry.get('AudioInput')).toBeDefined()

      // 策略不是锁：用户在设置里重新打开必须生效（`setEnabled` 绕过 `enabled` 策略）。
      await gated.setEnabled('message-stats', true)
      expect(gated.registry.contributionsFor('right')).toHaveLength(1)
      expect(gated.states.value.find((entry) => entry.id === 'message-stats')?.status).toBe('active')
    } finally {
      gated.disposeAll()
    }
  })
})
