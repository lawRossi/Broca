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

  // 回归：保存失败必须**抛出**。旧实现吞掉异常只弹一句通用 toast，调用方（设置面板）
  // 拿不到「没存成」这个事实，于是照样推进脏基线、显示「已保存」——关闭弹窗重开才发现丢了。
  it('a failed save rejects (so panels can show the failure), reports lastError and resets saving', async () => {
    const error = vi.spyOn(ctx.feedback, 'error')
    vi.spyOn(ctx.apiClient, 'call').mockRejectedValueOnce(new Error('readonly') as never)

    await expect(settings.saveMcpConfig({ servers: [] } as never)).rejects.toThrow('readonly')
    expect(error).toHaveBeenCalledWith('保存配置失败')
    expect(settings.lastError.value).toBe('readonly')
    expect(settings.saving.value).toBe(false)
  })

  it('quiet saves never toast, but still surface lastError (面板自己弹提示)', async () => {
    const info = vi.spyOn(ctx.feedback, 'info')
    const error = vi.spyOn(ctx.feedback, 'error')
    const call = vi.spyOn(ctx.apiClient, 'call').mockResolvedValue({} as never)

    await settings.saveLLMConfig({ provider: 'openai' } as never, { quiet: true })
    expect(info).not.toHaveBeenCalled()
    expect(settings.lastError.value).toBeNull()

    call.mockRejectedValueOnce(new Error('500 internal') as never)
    await expect(settings.saveLLMConfig({ provider: 'openai' } as never, { quiet: true })).rejects.toThrow(
      '500 internal',
    )
    expect(error).not.toHaveBeenCalled()
    expect(settings.lastError.value).toBe('500 internal')
  })
})
