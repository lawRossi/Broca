import { describe, expect, it } from 'vitest'
import { applyAsrMessage, collectFinalText, initialAsrAccumulator } from './asrText'

describe('asrText（ASR 下行消息累积）', () => {
  it('collectFinalText accumulates all final frames until done', () => {
    const acc = collectFinalText([
      { type: 'status', state: 'loading' },
      { type: 'status', state: 'ready' },
      { type: 'partial', text: '你' },
      { type: 'final', text: '你好' },
      { type: 'final', text: '世界' }, // stop 触发的尾段 flush
      { type: 'status', state: 'done' },
    ])
    expect(acc.text).toBe('你好世界')
    expect(acc.done).toBe(true)
    expect(acc.error).toBeNull()
  })

  it('status done flips done flag; other statuses are ignored', () => {
    let acc = initialAsrAccumulator()
    acc = applyAsrMessage(acc, { type: 'status', state: 'loading' })
    expect(acc.done).toBe(false)
    acc = applyAsrMessage(acc, { type: 'status', state: 'done' })
    expect(acc.done).toBe(true)
  })

  it('error message is surfaced', () => {
    const acc = collectFinalText([{ type: 'error', message: 'model not loaded' }])
    expect(acc.error).toBe('model not loaded')
  })

  it('partial is ignored (non-streaming engine only final counts)', () => {
    const acc = collectFinalText([{ type: 'partial', text: '临' }])
    expect(acc.text).toBe('')
  })
})
