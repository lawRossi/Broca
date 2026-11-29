/**
 * 标签页级会话记录（`broca_tab_session_id`）。
 *
 * 回归背景：只写浏览器级 `localStorage` 时，同一浏览器的多个标签页会互相干扰——
 * A 标签页停在 s-1、B 标签页跳到 s-2 之后，A 标签页再打开 `/chat` 会被拽到 s-2。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearTabSessionId, readTabSessionId, writeTabSessionId } from '@/platform/tabSession'

describe('tab-scoped session record', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('写入后可读回，空 id 不覆盖已有记录', () => {
    expect(readTabSessionId()).toBe('')
    writeTabSessionId('s-1')
    expect(readTabSessionId()).toBe('s-1')
    writeTabSessionId('   ')
    expect(readTabSessionId()).toBe('s-1')
  })

  it('clear 之后回到没有记录', () => {
    writeTabSessionId('s-1')
    clearTabSessionId()
    expect(readTabSessionId()).toBe('')
  })

  it('与浏览器级 localStorage 隔离（不污染跨标签页/重启后的记录）', () => {
    window.localStorage.setItem('broca_last_session_id', 's-browser')
    writeTabSessionId('s-tab')
    expect(readTabSessionId()).toBe('s-tab')
    expect(window.localStorage.getItem('broca_last_session_id')).toBe('s-browser')
    clearTabSessionId()
    expect(window.localStorage.getItem('broca_last_session_id')).toBe('s-browser')
  })

  it('storage 不可用（无痕模式等）时静默降级，不抛错', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('denied')
    })

    expect(() => writeTabSessionId('s-1')).not.toThrow()
    expect(readTabSessionId()).toBe('')
    expect(() => clearTabSessionId()).not.toThrow()
  })
})
