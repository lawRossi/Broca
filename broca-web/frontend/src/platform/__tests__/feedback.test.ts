/**
 * Web feedback 端口回归（R3.4 覆盖率补测）。
 *
 * `feedback.ts` 只有 5 行，但它是 C14/权限弹窗等所有用户可见反馈的唯一出口，
 * 之前没有任何用例保证 toast 级别与确认框标题不被改坏。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const toast = { info: vi.fn(), warning: vi.fn(), error: vi.fn(), success: vi.fn() }
const confirmFn = vi.fn(async () => true)
vi.mock('@broca/ui', () => ({ toast, confirm: (...args: unknown[]) => confirmFn(...(args as [])) }))

const { webFeedback, default: defaultExport } = await import('@/platform/feedback')

describe('webFeedback', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('maps each level onto the matching @broca/ui toast', () => {
    webFeedback.info('已保存')
    webFeedback.warn('注意')
    webFeedback.error('失败')
    expect(toast.info).toHaveBeenCalledWith('已保存')
    expect(toast.warning).toHaveBeenCalledWith('注意')
    expect(toast.error).toHaveBeenCalledWith('失败')
  })

  it('success maps to toast.success', () => {
    webFeedback.success('配置已保存')
    expect(toast.success).toHaveBeenCalledWith('配置已保存')
  })

  it('confirm uses the shared dialog title and returns the answer', async () => {
    await expect(webFeedback.confirm('删除该会话？')).resolves.toBe(true)
    expect(confirmFn).toHaveBeenCalledWith('删除该会话？', '确认')

    confirmFn.mockResolvedValueOnce(false as never)
    await expect(webFeedback.confirm('删除该会话？')).resolves.toBe(false)
  })

  it('the default export is the same port object', () => {
    expect(defaultExport).toBe(webFeedback)
  })
})
