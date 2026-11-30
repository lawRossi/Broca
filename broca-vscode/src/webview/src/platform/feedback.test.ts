/**
 * VS Code webview 的用户反馈必须完全落在应用内 toast：
 * 旧的 `postLegacy('showMessage')` 在扩展宿主没有 case，提示会静默丢失。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { toastItems } from '@broca/ui'
import { createFeedback } from './feedback'

describe('webview feedback', () => {
  afterEach(() => {
    toastItems.splice(0)
  })

  it('success uses in-app toast and emits no legacy showMessage', () => {
    const feedback = createFeedback()

    feedback.success('配置已保存')

    expect(toastItems).toEqual([expect.objectContaining({ type: 'success', message: '配置已保存' })])
  })

  it('info/warn/error map to in-app toasts (no host round-trip)', () => {
    const feedback = createFeedback()

    feedback.info('已保存')
    feedback.warn('注意')
    feedback.error('失败')

    expect(toastItems.map((item) => [item.type, item.message])).toEqual([
      ['info', '已保存'],
      ['warning', '注意'],
      ['error', '失败'],
    ])
  })
})
