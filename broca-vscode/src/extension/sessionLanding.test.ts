/**
 * 「点图标默认进哪个会话」的纯逻辑（`sessionLanding.ts`）。
 *
 * 规则（产品确认）：上次打开的会话（仍存在）→ 当前 workspace 下第一个 →
 * 列表第一个 → 提示创建。这里只测纯函数与 Memento 包装，不碰网络。
 */
import { describe, expect, it, vi } from 'vitest'
import {
  LAST_SESSION_KEY,
  LastSessionStore,
  ORCHESTRATION_CATEGORY,
  decideSessionLanding,
  isSameOrInsideWorkspace,
  normalizeFsPath,
  pickFirstSessionId,
  pickWorkspaceSessionId,
} from './sessionLanding'
import type { Session } from './types'

function session(overrides: Partial<Session> = {}): Session {
  return {
    session_id: 's-1',
    description: 'a session',
    workspace: '/ws/project',
    category: 'normal',
    created_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function memento(initial: Record<string, unknown> = {}) {
  const store = { ...initial }
  return {
    store,
    get: vi.fn(<T>(key: string): T | undefined => store[key] as T | undefined),
    update: vi.fn(async (key: string, value: unknown) => {
      if (value === undefined) delete store[key]
      else store[key] = value
    }),
  }
}

describe('decideSessionLanding', () => {
  it('prefers the last opened session while it still exists', () => {
    expect(
      decideSessionLanding({
        lastSessionId: 'last',
        lastSessionValid: true,
        workspaceSessionId: 'ws-1',
        firstSessionId: 'first',
      }),
    ).toEqual({ type: 'session', sessionId: 'last' })
  })

  it('falls back to the current workspace session when the record is gone', () => {
    expect(
      decideSessionLanding({
        lastSessionId: 'last',
        lastSessionValid: false,
        workspaceSessionId: 'ws-1',
        firstSessionId: 'first',
      }),
    ).toEqual({ type: 'session', sessionId: 'ws-1' })
  })

  it('falls back to the first session when the workspace has none', () => {
    expect(decideSessionLanding({ lastSessionId: '', workspaceSessionId: '', firstSessionId: 'first' })).toEqual({
      type: 'session',
      sessionId: 'first',
    })
  })

  it('asks for a new session when there is nothing to open', () => {
    expect(decideSessionLanding({})).toEqual({ type: 'create' })
  })

  it('treats blank ids as missing', () => {
    expect(decideSessionLanding({ lastSessionId: '   ', firstSessionId: '  ' })).toEqual({
      type: 'create',
    })
  })
})

describe('normalizeFsPath / isSameOrInsideWorkspace', () => {
  it('unifies separators and drops trailing slashes', () => {
    expect(normalizeFsPath('/ws/project/')).toBe('/ws/project')
    expect(normalizeFsPath('C:\\ws\\project\\')).toBe('C:/ws/project')
    expect(normalizeFsPath('')).toBe('')
    expect(normalizeFsPath(undefined)).toBe('')
    expect(normalizeFsPath(null)).toBe('')
  })

  it('matches the workspace itself and its descendants', () => {
    expect(isSameOrInsideWorkspace('/ws/project', '/ws/project')).toBe(true)
    expect(isSameOrInsideWorkspace('/ws/project/sub', '/ws/project')).toBe(true)
    expect(isSameOrInsideWorkspace('C:\\ws\\project\\sub', 'C:/ws/project')).toBe(true)
  })

  it('does not treat a sibling with the same prefix as inside the workspace', () => {
    // 裸 startsWith 会把 /ws/project2 当成 /ws/project 的子目录
    expect(isSameOrInsideWorkspace('/ws/project2', '/ws/project')).toBe(false)
    expect(isSameOrInsideWorkspace('/other', '/ws')).toBe(false)
    expect(isSameOrInsideWorkspace(undefined, '/ws')).toBe(false)
    expect(isSameOrInsideWorkspace('/ws', undefined)).toBe(false)
  })
})

describe('pickWorkspaceSessionId / pickFirstSessionId', () => {
  it('returns the first session under the current workspace', () => {
    const sessions = [
      session({ session_id: 'other', workspace: '/elsewhere' }),
      session({ session_id: 'ws-newest', workspace: '/ws/project' }),
      session({ session_id: 'ws-older', workspace: '/ws/project/sub' }),
    ]
    expect(pickWorkspaceSessionId(sessions, '/ws/project')).toBe('ws-newest')
    expect(pickWorkspaceSessionId(sessions, '/nope')).toBe('')
    expect(pickWorkspaceSessionId(undefined, '/ws/project')).toBe('')
  })

  it('skips orchestration sessions when a chat session is available', () => {
    const sessions = [
      session({ session_id: 'crew', category: ORCHESTRATION_CATEGORY }),
      session({ session_id: 'chat', category: 'normal' }),
    ]
    expect(pickFirstSessionId(sessions)).toBe('chat')
    expect(pickWorkspaceSessionId(sessions, '/ws/project')).toBe('chat')
  })

  it('still returns an orchestration session when it is the only one', () => {
    const sessions = [session({ session_id: 'crew', category: ORCHESTRATION_CATEGORY })]
    expect(pickFirstSessionId(sessions)).toBe('crew')
  })

  it('returns an empty id for an empty list', () => {
    expect(pickFirstSessionId([])).toBe('')
    expect(pickFirstSessionId(undefined)).toBe('')
  })
})

describe('LastSessionStore', () => {
  it('reads, writes and clears the shared key', async () => {
    const state = memento()
    const store = new LastSessionStore(state as never)

    expect(store.read()).toBe('')
    await store.write('s-1')
    expect(state.update).toHaveBeenCalledWith(LAST_SESSION_KEY, 's-1')
    expect(store.read()).toBe('s-1')

    await store.write('  s-2  ')
    expect(store.read()).toBe('s-2')

    await store.clearIfMatches('s-1')
    expect(store.read()).toBe('s-2') // 不匹配就不清

    await store.clearIfMatches('s-2')
    expect(store.read()).toBe('')
    expect(state.update).toHaveBeenLastCalledWith(LAST_SESSION_KEY, undefined)
  })

  it('skips redundant writes and blank ids', async () => {
    const state = memento({ [LAST_SESSION_KEY]: 's-1' })
    const store = new LastSessionStore(state as never)

    await store.write('s-1')
    await store.write('')
    await store.write('   ')
    expect(state.update).not.toHaveBeenCalled()
  })

  it('ignores non-string memento values', () => {
    const state = memento({ [LAST_SESSION_KEY]: 42 })
    expect(new LastSessionStore(state as never).read()).toBe('')
  })
})
