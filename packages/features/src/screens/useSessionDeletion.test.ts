/**
 * 删除当前会话后的落点流程（Web / VS Code 共用）。
 *
 * 回归背景：Web 删掉当前会话后 URL 仍指向已删 id，页面停在旧消息；VS Code 面板同样
 * 挂在已删会话上。两端此前各修各的，这里把流程做成共享实现并锁定行为。
 */
import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type { Session } from '@broca/protocol'
import { useSessionDeletion } from './useSessionDeletion.ts'

function session(id: string): Session {
  return { session_id: id, description: id, created_at: '2025-01-01' }
}

function createHarness(
  options: {
    currentId?: string
    lastId?: string
    /** 删除前的本地缓存；默认三条。 */
    initialRows?: string[]
    /** fetchSessions 返回的「服务端真源」；不传时沿用删除后的本地列表。 */
    serverRows?: string[]
    fetchFails?: boolean
    probeResult?: boolean
    deleted?: boolean
  } = {},
) {
  const rows = ref<Session[]>((options.initialRows ?? ['s-1', 's-2', 's-3']).map(session))
  const deleted = vi.fn(async (id: string) => {
    rows.value = rows.value.filter((row) => row.session_id !== id)
    return options.deleted ?? true
  })
  const fetchSessions = vi.fn(async () => {
    if (options.fetchFails) throw new Error('offline')
    if (options.serverRows) rows.value = options.serverRows.map(session)
  })
  const clearLastSessionId = vi.fn()
  const leaveCurrent = vi.fn(async () => {})
  const landOnSession = vi.fn(async (_id: string) => {})
  const onNoLanding = vi.fn(async (_input: { sessionsLoaded: boolean }) => {})
  const setSearchKeyword = vi.fn()
  const probeSession = vi.fn(async (_id: string) => options.probeResult ?? true)

  const { removeSession } = useSessionDeletion({
    sessions: { sessions: rows, deleteSession: deleted, fetchSessions, setSearchKeyword },
    currentSessionId: () => options.currentId ?? 's-1',
    lastSessionId: () => options.lastId ?? '',
    clearLastSessionId,
    probeSession,
    leaveCurrent,
    landOnSession,
    onNoLanding,
  })
  return {
    rows,
    removeSession,
    deleted,
    fetchSessions,
    clearLastSessionId,
    leaveCurrent,
    landOnSession,
    onNoLanding,
    setSearchKeyword,
    probeSession,
  }
}

describe('useSessionDeletion', () => {
  it('删的不是当前会话：只删列表，不跳会话、不清记录', async () => {
    const h = createHarness({ currentId: 's-1' })
    await h.removeSession('s-2')
    expect(h.deleted).toHaveBeenCalledWith('s-2')
    expect(h.clearLastSessionId).toHaveBeenCalledWith('s-2')
    expect(h.leaveCurrent).not.toHaveBeenCalled()
    expect(h.landOnSession).not.toHaveBeenCalled()
    expect(h.onNoLanding).not.toHaveBeenCalled()
  })

  it('确认框取消（deleteSession 返回 false）：不跳会话、不清记录', async () => {
    const h = createHarness({ deleted: false })
    await h.removeSession('s-1')
    expect(h.clearLastSessionId).not.toHaveBeenCalled()
    expect(h.leaveCurrent).not.toHaveBeenCalled()
    expect(h.landOnSession).not.toHaveBeenCalled()
    expect(h.onNoLanding).not.toHaveBeenCalled()
  })

  it('删当前会话且「上次会话」有效 → 离开旧位置并落到上次会话', async () => {
    const h = createHarness({ lastId: 's-3', probeResult: true })
    await h.removeSession('s-1')
    expect(h.clearLastSessionId).toHaveBeenCalledWith('s-1')
    expect(h.leaveCurrent).toHaveBeenCalledTimes(1)
    expect(h.setSearchKeyword).toHaveBeenCalledWith('')
    expect(h.fetchSessions).toHaveBeenCalledTimes(1)
    expect(h.probeSession).toHaveBeenCalledWith('s-3')
    expect(h.landOnSession).toHaveBeenCalledWith('s-3')
    expect(h.onNoLanding).not.toHaveBeenCalled()
  })

  it('「上次会话」已失效 → 清掉失效记录，回退到列表第一个', async () => {
    const h = createHarness({ lastId: 's-gone', probeResult: false })
    await h.removeSession('s-1')
    expect(h.clearLastSessionId).toHaveBeenCalledWith('s-gone')
    expect(h.landOnSession).toHaveBeenCalledWith('s-2')
  })

  it('删空会话 → 清旧会话状态并走创建分支', async () => {
    const h = createHarness({ serverRows: [] })
    await h.removeSession('s-1')
    expect(h.landOnSession).not.toHaveBeenCalled()
    expect(h.onNoLanding).toHaveBeenCalledWith({ sessionsLoaded: true })
  })

  it('列表拉取失败且无缓存 → 仍离开旧会话，但不误报「一个都没有」', async () => {
    const h = createHarness({ initialRows: ['s-1'], fetchFails: true })
    await h.removeSession('s-1')
    expect(h.leaveCurrent).toHaveBeenCalledTimes(1)
    expect(h.onNoLanding).toHaveBeenCalledWith({ sessionsLoaded: false })
  })

  it('拉取失败但缓存里还有会话 → 用缓存选落点', async () => {
    const h = createHarness({ fetchFails: true })
    await h.removeSession('s-1')
    expect(h.landOnSession).toHaveBeenCalledWith('s-2')
    expect(h.onNoLanding).not.toHaveBeenCalled()
  })
})
