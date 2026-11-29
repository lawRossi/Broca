// R3.4 coverage backfill — settings slice (0%): config reads/writes + the C14 display-mode bridge.
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import { createSettingsSlice } from './settingsSlice.ts'
import { DISPLAY_MODE_KEY, displayModeLegacyKey } from './preferences.ts'
import { createTestPlatform } from './testPlatform.ts'
import type { TestPlatform } from './testPlatform.ts'

function setup() {
  resetPlatformForTests()
  setActivePinia(createPinia())
  const ctx = createTestPlatform()
  providePlatform(ctx)
  const settings = createSettingsSlice()
  return { ctx, settings }
}

const table: Record<string, unknown> = {
  getGeneralConfig: { language: 'zh-CN' },
  getLLMConfig: { provider: 'openai' },
  getToolPermissionConfig: { mode: 'auto' },
  getMcpConfig: { servers: [] },
}

describe('settings slice', () => {
  let ctx: TestPlatform
  let settings: ReturnType<typeof createSettingsSlice>

  beforeEach(() => {
    ;({ ctx, settings } = setup())
  })

  it('loadDisplayMode reads each per-session key and remembers the last value', () => {
    expect(settings.displayMode.value).toBe('concise')
    ctx.storage.set(displayModeLegacyKey('s-1'), 'detail')
    expect(settings.loadDisplayMode('s-1')).toBe('detail')
    expect(settings.displayMode.value).toBe('detail')
    ctx.storage.set(DISPLAY_MODE_KEY, 'concise')
    expect(settings.loadDisplayMode('s-2')).toBe('concise')
  })

  it('setDisplayMode double-writes the canonical + legacy keys', () => {
    settings.setDisplayMode('s-9', 'detail')
    expect(settings.displayMode.value).toBe('detail')
    expect(ctx.storage.get(DISPLAY_MODE_KEY)).toBe('detail')
    expect(ctx.storage.get(displayModeLegacyKey('s-9'))).toBe('detail')
  })

  it('every config getter hydrates its own ref through one shared loading flag', async () => {
    const call = vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string) => table[op]) as never)

    await settings.fetchGeneralConfig()
    await settings.fetchLLMConfig()
    await settings.fetchToolPermission()
    await settings.fetchMcpConfig()

    expect(call.mock.calls.map(([op]) => op)).toEqual([
      'getGeneralConfig',
      'getLLMConfig',
      'getToolPermissionConfig',
      'getMcpConfig',
    ])
    expect(settings.generalConfig.value).toEqual({ language: 'zh-CN' })
    expect(settings.llmConfig.value).toEqual({ provider: 'openai' })
    expect(settings.toolPermission.value).toEqual({ mode: 'auto' })
    expect(settings.mcpConfig.value).toEqual({ servers: [] })
    expect(settings.loading.value).toBe(false)
  })

  it('a missing config on a fresh install keeps the previous value and stays silent', async () => {
    settings.generalConfig.value = { language: 'en' } as never
    const error = vi.spyOn(ctx.feedback, 'error')
    vi.spyOn(ctx.apiClient, 'call').mockRejectedValueOnce(new Error('ENOENT') as never)

    await settings.fetchGeneralConfig()
    expect(settings.generalConfig.value).toEqual({ language: 'en' })
    expect(error).not.toHaveBeenCalled()
    expect(settings.loading.value).toBe(false)
  })

  it('every saver posts the config envelope under the right op and confirms', async () => {
    const call = vi.spyOn(ctx.apiClient, 'call').mockResolvedValue({} as never)
    const info = vi.spyOn(ctx.feedback, 'info')

    await settings.saveGeneralConfig({ language: 'en' } as never)
    await settings.saveLLMConfig({ provider: 'anthropic' } as never)
    await settings.saveToolPermission({ mode: 'manual' } as never)
    await settings.saveMcpConfig({ servers: [] } as never)

    expect(call.mock.calls).toEqual([
      ['saveGeneralConfig', { config: { language: 'en' } }],
      ['saveLLMConfig', { config: { provider: 'anthropic' } }],
      ['saveToolPermissionConfig', { config: { mode: 'manual' } }],
      ['saveMcpConfig', { config: { servers: [] } }],
    ])
    expect(info).toHaveBeenCalledTimes(4)
    expect(info).toHaveBeenCalledWith('配置已保存')
    expect(settings.saving.value).toBe(false)
  })

  it('a failed save reports an error toast and resets the saving flag', async () => {
    const error = vi.spyOn(ctx.feedback, 'error')
    vi.spyOn(ctx.apiClient, 'call').mockRejectedValueOnce(new Error('readonly') as never)

    await settings.saveMcpConfig({ servers: [] } as never)
    expect(error).toHaveBeenCalledWith('保存配置失败')
    expect(settings.saving.value).toBe(false)
  })
})
