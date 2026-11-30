/**
 * 设置页绑定层（`useSettingsWorkspace`）回归测试。
 *
 * 回归背景：设置页的「4 份配置 computed + 进屏拉取 + save 的 5 分支 switch」原本由
 * 三处宿主各写一份（Web `views/Settings.vue`、VS Code `App.vue` 面板内设置屏、
 * VS Code `ConfigApp.vue` 独立设置面板），于是出现：
 *   - 面板内设置屏只在面板启动时拉过一次配置，切进去看到旧值；
 *   - 「客户端」保存三条不同路径（双写 settings+chat / 只写 chat / 只写全局偏好）；
 *   - handler 签名是 `(panel: string, …)`，新增面板少接一个分支编译器不报错。
 * 收口后这些约束由本文件钉住。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MockInstance } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import { createTestPlatform } from '../stores/testPlatform.ts'
import type { TestPlatform } from '../stores/testPlatform.ts'
import { DISPLAY_MODE_KEY, displayModeLegacyKey } from '../stores/preferences.ts'
import { useSettingsWorkspace } from './useSettingsWorkspace.ts'
import type { SettingsWorkspaceBinding, UseSettingsWorkspaceOptions } from './useSettingsWorkspace.ts'

const TABLE: Record<string, unknown> = {
  getGeneralConfig: { language: 'zh-CN' },
  getLLMConfig: { provider: 'openai' },
  getToolPermissionConfig: { mode: 'auto' },
  getMcpConfig: { servers: [] },
  saveGeneralConfig: { ok: true },
  saveLLMConfig: { ok: true },
  saveToolPermissionConfig: { ok: true },
  saveMcpConfig: { ok: true },
}

const READS = ['getGeneralConfig', 'getLLMConfig', 'getToolPermissionConfig', 'getMcpConfig']

function api(ctx: TestPlatform) {
  return vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string) => {
    if (!(op in TABLE)) throw new Error(`unexpected op: ${op}`)
    return TABLE[op]
  }) as never)
}

function ops(call: ReturnType<typeof api>): string[] {
  return call.mock.calls.map(([op]) => String(op))
}

let binding: SettingsWorkspaceBinding | undefined

/** 在组件上下文中运行 composable（`onMounted` / `watch` 需要实例）。 */
function mountBinding(options: UseSettingsWorkspaceOptions) {
  binding = undefined
  return mount(
    defineComponent({
      setup() {
        binding = useSettingsWorkspace(options)
        return () => h('div')
      },
    }),
  )
}

function current(): SettingsWorkspaceBinding {
  if (!binding) throw new Error('composable was not mounted')
  return binding
}

function setup() {
  resetPlatformForTests()
  setActivePinia(createPinia())
  const ctx = createTestPlatform()
  providePlatform(ctx)
  return { ctx, info: vi.spyOn(ctx.feedback, 'info'), error: vi.spyOn(ctx.feedback, 'error') }
}

describe('useSettingsWorkspace', () => {
  let ctx: TestPlatform
  let info: MockInstance
  let error: MockInstance

  beforeEach(() => {
    const env = setup()
    ctx = env.ctx
    info = env.info
    error = env.error
  })

  it('进屏拉 4 份服务端配置，并按会话重读显示模式', async () => {
    ctx.storage.set(displayModeLegacyKey('s-1'), 'detail')
    const call = api(ctx)

    mountBinding({ sessionId: () => 's-1' })
    await flushPromises()

    expect(ops(call)).toEqual(READS)
    expect(current().workspaceProps.displayMode).toBe('detail')
  })

  it('把 store 的值摊平进屏幕 props（配置缺失时给空对象兜底）', async () => {
    api(ctx)
    mountBinding({ serverUrl: () => 'http://127.0.0.1:7000', wsUrl: () => 'ws://127.0.0.1:7000' })
    await flushPromises()

    const props = current().workspaceProps
    expect(props.general).toEqual({ language: 'zh-CN' })
    expect(props.llm).toEqual({ provider: 'openai' })
    expect(props.toolPermission).toEqual({ mode: 'auto' })
    expect(props.mcp).toEqual({ servers: [] })
    expect(props.saving).toBe(false)
    expect(props.serverUrl).toBe('http://127.0.0.1:7000')
    expect(props.wsUrl).toBe('ws://127.0.0.1:7000')
  })

  it('没配连接地址时给空串（Web 不展示该字段）', async () => {
    api(ctx)
    mountBinding({})
    await flushPromises()

    expect(current().workspaceProps.serverUrl).toBe('')
    expect(current().workspaceProps.wsUrl).toBe('')
  })

  // 回归：VS Code 面板长驻，屏幕切换不重挂组件 —— 此前只在面板启动时拉过一次，
  // 在别处改过配置后切回设置屏看到的还是旧值。
  it('active 由 false 变 true 时补拉一次（长驻面板进屏刷新）', async () => {
    const call = api(ctx)
    const active = ref(false)

    mountBinding({ active: () => active.value })
    await flushPromises()
    expect(ops(call)).toEqual([])

    active.value = true
    await nextTick()
    await flushPromises()
    expect(ops(call)).toEqual(READS)

    call.mockClear()
    active.value = false
    await nextTick()
    await flushPromises()
    expect(ops(call)).toEqual([])
  })

  // Web 的登录守卫：没登录就别去拉需要鉴权的配置。
  it('canEnter 返回 false 时完全不拉取', async () => {
    const call = api(ctx)
    const canEnter = vi.fn(() => false)

    mountBinding({ canEnter })
    await flushPromises()

    expect(canEnter).toHaveBeenCalledTimes(1)
    expect(ops(call)).toEqual([])
  })

  it('refresh() 可以显式强制重拉（active 常为 false 时也能用）', async () => {
    const call = api(ctx)
    mountBinding({ active: () => false })
    await flushPromises()
    expect(ops(call)).toEqual([])

    await current().refresh()
    expect(ops(call)).toEqual(READS)
  })

  it('4 个服务端面板分别落到各自的 save op（联合类型穷尽）', async () => {
    const call = api(ctx)
    mountBinding({})
    await flushPromises()
    call.mockClear()

    current().savePanel('general', { language: 'en' })
    current().savePanel('llm', { provider: 'x' })
    current().savePanel('toolPermission', { tools: {} })
    current().savePanel('mcp', { servers: [] })
    await flushPromises()

    expect(call.mock.calls).toEqual([
      ['saveGeneralConfig', { config: { language: 'en' } }],
      ['saveLLMConfig', { config: { provider: 'x' } }],
      ['saveToolPermissionConfig', { config: { tools: {} } }],
      ['saveMcpConfig', { config: { servers: [] } }],
    ])
  })

  it('「扩展」面板不落任何 save op（它写 extensions.json，不写 configs.json）', async () => {
    const call = api(ctx)
    mountBinding({})
    await flushPromises()
    call.mockClear()

    current().savePanel('extensions', undefined)
    await flushPromises()

    // 少接这个分支时 `savers[panel]` 会直接编译失败（穷尽性检查），运行期则必须静默。
    expect(call.mock.calls).toEqual([])
  })

  it('workspaceHandlers.save 与 savePanel 等价（宿主只摊 handler 对象）', async () => {
    const call = api(ctx)
    mountBinding({})
    await flushPromises()
    call.mockClear()

    current().workspaceHandlers.save('llm', { provider: 'y' })
    await flushPromises()

    expect(call.mock.calls).toEqual([['saveLLMConfig', { config: { provider: 'y' } }]])
  })

  it('客户端面板默认路径：偏好落盘（canonical + session legacy 键）并提示成功', async () => {
    api(ctx)
    mountBinding({ sessionId: () => 's-1' })
    await flushPromises()

    current().savePanel('client', { displayMode: 'detail' })
    await flushPromises()

    expect(ctx.storage.get(DISPLAY_MODE_KEY)).toBe('detail')
    expect(ctx.storage.get(displayModeLegacyKey('s-1'))).toBe('detail')
    expect(current().workspaceProps.displayMode).toBe('detail')
    expect(info).toHaveBeenCalledWith('客户端设置已保存')
  })

  // 回归：此前 Web 双写 settings + chat 两个 store、App.vue 只写 chat、
  // ConfigApp 只写全局偏好 —— 谁来持久化、谁来重载数据三处各不相同。
  it('有 onDisplayModeChange 的宿主由它接管显示模式（本层不再重复写偏好）', async () => {
    api(ctx)
    const onDisplayModeChange = vi.fn(async () => {})

    mountBinding({ sessionId: () => 's-1', onDisplayModeChange })
    await flushPromises()
    current().savePanel('client', { displayMode: 'detail' })
    await flushPromises()

    expect(onDisplayModeChange).toHaveBeenCalledWith('detail')
    // 单一写入方：宿主（chat store）负责持久化 + 重载数据，这里不能再写一遍。
    expect(ctx.storage.get(DISPLAY_MODE_KEY)).toBeNull()
    expect(info).toHaveBeenCalledWith('客户端设置已保存')
  })

  it('平台侧偏好保存失败时用宿主文案报错，且不顺带报成功', async () => {
    api(ctx)
    const onClientPreferences = vi.fn(async () => {
      throw new Error('连接地址保存失败：EACCES')
    })

    mountBinding({ onClientPreferences })
    await flushPromises()
    current().savePanel('client', { displayMode: 'concise', serverUrl: 'http://x', wsUrl: 'ws://x' })
    await flushPromises()

    expect(onClientPreferences).toHaveBeenCalledWith({
      displayMode: 'concise',
      serverUrl: 'http://x',
      wsUrl: 'ws://x',
    })
    expect(error).toHaveBeenCalledWith('连接地址保存失败：EACCES')
    expect(info).not.toHaveBeenCalled()
  })

  it('非 Error 抛出时给通用文案（不让宿主留一个空提示）', async () => {
    api(ctx)
    mountBinding({
      onClientPreferences: async () => {
        throw 'nope'
      },
    })
    await flushPromises()
    current().savePanel('client', { displayMode: 'concise' })
    await flushPromises()

    expect(error).toHaveBeenCalledWith('客户端设置保存失败')
    expect(info).not.toHaveBeenCalled()
  })

  it('navigate 意图原样转给宿主（路由 vs 面板屏幕）', async () => {
    api(ctx)
    const onNavigate = vi.fn()
    mountBinding({ onNavigate })
    await flushPromises()

    current().workspaceHandlers.navigate({ screen: 'chat' })
    expect(onNavigate).toHaveBeenCalledWith({ screen: 'chat' })
  })
})
