/**
 * 默认落点（上次会话 → 第一个会话 → 提示创建）的单测。
 *
 * 回归背景：`/chat` 之前停在一个「未设置 session_id。请通过 URL 参数传入。」的空聊天页，
 * 用户每次都要自己开会话抽屉挑会话。
 */
import { describe, expect, it, vi } from 'vitest'
import {
  LAST_SESSION_KEY,
  clearLastSessionId,
  decideSessionLanding,
  readLastSessionId,
  resolveSessionLanding,
  writeLastSessionId,
} from './sessionLanding.ts'
import { createTestPlatform } from './testPlatform.ts'

describe('decideSessionLanding', () => {
  it('有可用的上次会话 → 进上次会话（优先于列表第一个）', () => {
    expect(
      decideSessionLanding({ lastSessionId: 's-last', lastSessionValid: true, firstSessionId: 's-first' }),
    ).toEqual({ type: 'session', sessionId: 's-last' })
  })

  it('没有记录 → 进列表第一个（最新）', () => {
    expect(decideSessionLanding({ lastSessionId: '', firstSessionId: 's-first' })).toEqual({
      type: 'session',
      sessionId: 's-first',
    })
  })

  it('记录已失效（会话被删）→ 回退到列表第一个', () => {
    expect(
      decideSessionLanding({ lastSessionId: 's-gone', lastSessionValid: false, firstSessionId: 's-first' }),
    ).toEqual({ type: 'session', sessionId: 's-first' })
  })

  it('未探测可用性时信任记录（纯前端场景不额外发请求）', () => {
    expect(decideSessionLanding({ lastSessionId: 's-last', firstSessionId: 's-first' })).toEqual({
      type: 'session',
      sessionId: 's-last',
    })
  })

  it('记录与列表都为空 → 提示创建会话', () => {
    expect(decideSessionLanding({})).toEqual({ type: 'create' })
    expect(decideSessionLanding({ lastSessionId: '  ', firstSessionId: ' ' })).toEqual({ type: 'create' })
  })
})

describe('resolveSessionLanding（带有效性探测，删除当前会话后复用）', () => {
  it('探测成功 → 进上次会话', async () => {
    const probe = vi.fn(async (_id: string) => true)
    expect(
      await resolveSessionLanding({ lastSessionId: 's-last', firstSessionId: 's-first', probeSession: probe }),
    ).toEqual({ type: 'session', sessionId: 's-last' })
    expect(probe).toHaveBeenCalledWith('s-last')
  })

  it('探测失败 → 清记录并回退第一个', async () => {
    const clear = vi.fn()
    expect(
      await resolveSessionLanding({
        lastSessionId: 's-gone',
        firstSessionId: 's-first',
        probeSession: async () => false,
        clearLastSessionId: clear,
      }),
    ).toEqual({ type: 'session', sessionId: 's-first' })
    expect(clear).toHaveBeenCalledWith('s-gone')
  })

  it('探测抛错按失效处理，不能把页面留在已删会话上', async () => {
    const clear = vi.fn()
    expect(
      await resolveSessionLanding({
        lastSessionId: 's-gone',
        firstSessionId: 's-first',
        probeSession: async () => {
          throw new Error('offline')
        },
        clearLastSessionId: clear,
      }),
    ).toEqual({ type: 'session', sessionId: 's-first' })
    expect(clear).toHaveBeenCalledWith('s-gone')
  })
})

describe('last session storage', () => {
  it('写入后可读回，空 id 不覆盖已有记录', () => {
    const ctx = createTestPlatform()
    expect(readLastSessionId(ctx)).toBe('')
    writeLastSessionId(ctx, 's-1')
    expect(readLastSessionId(ctx)).toBe('s-1')
    expect(ctx.storage.get<string>(LAST_SESSION_KEY)).toBe('s-1')
    writeLastSessionId(ctx, '   ')
    expect(readLastSessionId(ctx)).toBe('s-1')
  })

  it('clear 之后落点回退到列表第一个', () => {
    const ctx = createTestPlatform()
    writeLastSessionId(ctx, 's-1')
    clearLastSessionId(ctx)
    expect(readLastSessionId(ctx)).toBe('')
    expect(decideSessionLanding({ lastSessionId: readLastSessionId(ctx), firstSessionId: 's-2' })).toEqual({
      type: 'session',
      sessionId: 's-2',
    })
  })

  it('非字符串的历史脏数据当作没有记录', () => {
    const ctx = createTestPlatform()
    ctx.storage.set(LAST_SESSION_KEY, 42)
    expect(readLastSessionId(ctx)).toBe('')
  })
})
