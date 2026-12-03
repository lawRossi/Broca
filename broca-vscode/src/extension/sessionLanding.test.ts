/**
 * 「点图标默认进哪个会话」的纯逻辑（`sessionLanding.ts`）。
 *
 * 规则（产品确认）：上次打开的会话（仍存在且属于本 workspace）→ 当前 workspace 下
 * 第一个 → 提示创建；没有打开文件夹时才退回「列表第一个」。这里只测纯函数与 Memento
 * 包装，不碰网络。
 */
import { describe, expect, it, vi } from 'vitest'
import {
  LAST_SESSION_KEY,
  LastSessionStore,
  ORCHESTRATION_CATEGORY,
  decideSessionLanding,
  isSameOrInsideWorkspace,
  lastSessionKey,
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
        scopeToWorkspace: true,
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
        scopeToWorkspace: true,
      }),
    ).toEqual({ type: 'session', sessionId: 'ws-1' })
  })

  it('asks for a new session instead of opening another workspace when the workspace is empty', () => {
    // 回归：点图标打开了其他 workspace 的会话 —— 有 workspace 时绝不退回全局列表第一个
    expect(
      decideSessionLanding({
        lastSessionId: '',
        workspaceSessionId: '',
        firstSessionId: 'other-workspace-1',
        scopeToWorkspace: true,
      }),
    ).toEqual({ type: 'create' })
  })

  it('falls back to the first session when no folder is open', () => {
    expect(
      decideSessionLanding({
        lastSessionId: '',
        workspaceSessionId: '',
        firstSessionId: 'first',
        scopeToWorkspace: false,
      }),
    ).toEqual({ type: 'session', sessionId: 'first' })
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

describe('lastSessionKey', () => {
  it('scopes the key by workspace so windows of other projects cannot collide', () => {
    // `globalState` 是整机共享的：不同 workspace 必须是不同的键
    expect(lastSessionKey('/ws/a')).toBe(`${LAST_SESSION_KEY}:/ws/a`)
    expect(lastSessionKey('/ws/b')).toBe(`${LAST_SESSION_KEY}:/ws/b`)
    expect(lastSessionKey('/ws/a')).not.toBe(lastSessionKey('/ws/b'))
  })

  it('normalizes separators / trailing slashes and falls back to the base key', () => {
    expect(lastSessionKey('/ws/a/')).toBe(lastSessionKey('/ws/a'))
    expect(lastSessionKey('C:\\ws\\a\\')).toBe(lastSessionKey('C:/ws/a'))
    expect(lastSessionKey('')).toBe(LAST_SESSION_KEY)
    expect(lastSessionKey(undefined)).toBe(LAST_SESSION_KEY)
    expect(lastSessionKey(null)).toBe(LAST_SESSION_KEY)
  })

  it('treats a sibling project as a different key', () => {
    // 裸 startsWith 会让 /ws/project2 撞到 /ws/project 的记录
    expect(lastSessionKey('/ws/project2')).not.toBe(lastSessionKey('/ws/project'))
  })
})

describe('LastSessionStore', () => {
  it('reads, writes and clears the scoped key', async () => {
    const state = memento()
    const store = new LastSessionStore(state as never)

    expect(store.read('/ws/a')).toBe('')
    await store.write('s-1', '/ws/a')
    expect(state.update).toHaveBeenCalledWith(lastSessionKey('/ws/a'), 's-1')
    expect(store.read('/ws/a')).toBe('s-1')

    await store.write('  s-2  ', '/ws/a')
    expect(store.read('/ws/a')).toBe('s-2')

    await store.clearIfMatches('s-1', '/ws/a')
    expect(store.read('/ws/a')).toBe('s-2') // 不匹配就不清

    await store.clearIfMatches('s-2', '/ws/a')
    expect(store.read('/ws/a')).toBe('')
    expect(state.update).toHaveBeenLastCalledWith(lastSessionKey('/ws/a'), undefined)
  })

  it('keeps the records of different workspaces independent', async () => {
    // 回归：在项目 A 里打开的会话，不能让项目 B 的窗口点图标时读到
    const state = memento()
    const store = new LastSessionStore(state as never)

    await store.write('session-a', '/ws/a')
    expect(store.read('/ws/b')).toBe('')

    await store.write('session-b', '/ws/b')
    expect(store.read('/ws/a')).toBe('session-a')
    expect(store.read('/ws/b')).toBe('session-b')

    await store.clearIfMatches('session-b', '/ws/b')
    expect(store.read('/ws/b')).toBe('')
    expect(store.read('/ws/a')).toBe('session-a')
  })

  it('keeps the workspace-less record under the base key', async () => {
    const state = memento()
    const store = new LastSessionStore(state as never)

    await store.write('no-folder', undefined)
    expect(state.update).toHaveBeenCalledWith(LAST_SESSION_KEY, 'no-folder')
    expect(store.read()).toBe('no-folder')
    expect(store.read('/ws/a')).toBe('')
  })

  it('skips redundant writes and blank ids', async () => {
    const state = memento({ [lastSessionKey('/ws/a')]: 's-1' })
    const store = new LastSessionStore(state as never)

    await store.write('s-1', '/ws/a')
    await store.write('', '/ws/a')
    await store.write('   ', '/ws/a')
    expect(state.update).not.toHaveBeenCalled()
  })

  it('ignores non-string memento values', () => {
    const state = memento({ [lastSessionKey('/ws/a')]: 42 })
    expect(new LastSessionStore(state as never).read('/ws/a')).toBe('')
  })
})
