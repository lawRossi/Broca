/**
 * 当前会话元数据的兜底（`shell/activeSession.ts`）。
 *
 * 回归背景：`currentSession` 以前只从 `sessions.sessions` 里 find。会话抽屉的
 * 「只看当前项目」把列表换成**服务端筛过**的结果后，别的项目的会话就不在列表里了，
 * 于是当前会话的 workspace 变成空 —— `#` 路径补全和右栏信息一起失灵。这里锁住：
 *   - 列表里有就别多发请求；
 *   - 列表里没有（被筛掉 / 不在第 1 页）就单独取一次；
 *   - 抽屉轮询反复换列表引用不会重复取；
 *   - 慢响应不能覆盖已经切走的新会话。
 */
import { describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import type { Session } from '@broca/protocol'
import { useCurrentSession } from './activeSession'

const session = (id: string, workspace: string): Session => ({
  session_id: id,
  description: id,
  workspace,
  created_at: '2025-01-01',
})

/** 冲干净 watch（scheduler job）+ promise 链。 */
const settle = async (): Promise<void> => {
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

function harness(initial: { sessions: Session[]; sessionId: string; loading?: boolean }) {
  const sessions = ref<readonly Session[]>(initial.sessions)
  const sessionId = ref(initial.sessionId)
  const loading = ref(initial.loading ?? false)
  const fetchSession = vi.fn(async (id: string) => session(id, `/ws/${id}`))

  const current = useCurrentSession({
    sessions: () => sessions.value,
    sessionId: () => sessionId.value,
    loading: () => loading.value,
    fetchSession,
  })

  return { sessions, sessionId, loading, fetchSession, current }
}

describe('useCurrentSession', () => {
  it('列表里有就直接用列表里的那份，不发请求', async () => {
    const mine = session('s-1', '/ws/project')
    const h = harness({ sessions: [mine], sessionId: 's-1' })
    await settle()

    // ref 里取出来的是响应式代理，比较值而不是引用
    expect(h.current.value).toEqual(mine)
    expect(h.fetchSession).not.toHaveBeenCalled()
  })

  it('列表里没有（被「只看当前项目」筛掉）→ 单独 getSession 补元数据', async () => {
    const h = harness({ sessions: [session('s-other', '/ws/other')], sessionId: 's-1' })
    await settle()

    expect(h.fetchSession).toHaveBeenCalledWith('s-1')
    expect(h.current.value?.session_id).toBe('s-1')
    expect(h.current.value?.workspace).toBe('/ws/s-1')
  })

  it('抽屉轮询反复替换列表引用，不会每拍都补发请求', async () => {
    const h = harness({ sessions: [], sessionId: 's-1' })
    await settle()
    expect(h.fetchSession).toHaveBeenCalledTimes(1)

    for (let i = 0; i < 3; i += 1) {
      h.sessions.value = [session(`s-other-${i}`, '/ws/other')]
      await settle()
    }
    expect(h.fetchSession).toHaveBeenCalledTimes(1)
  })

  it('切到另一个会话才重新取一次', async () => {
    const h = harness({ sessions: [], sessionId: 's-1' })
    await settle()

    h.sessionId.value = 's-2'
    await settle()

    expect(h.fetchSession.mock.calls.map(([id]) => id)).toEqual(['s-1', 's-2'])
    expect(h.current.value?.session_id).toBe('s-2')
  })

  it('列表加载中先不判定「没有」，落地后再取', async () => {
    const h = harness({ sessions: [], sessionId: 's-1', loading: true })
    await settle()
    expect(h.fetchSession).not.toHaveBeenCalled()

    h.sessions.value = [session('s-1', '/ws/project')]
    h.loading.value = false
    await settle()
    expect(h.fetchSession).not.toHaveBeenCalled()
    expect(h.current.value?.workspace).toBe('/ws/project')
  })

  it('慢响应不覆盖已经切走的新会话', async () => {
    const sessions = ref<readonly Session[]>([])
    const sessionId = ref('s-slow')
    let resolveSlow: ((value: Session) => void) | undefined
    const fetchSession = vi.fn(
      async (id: string) =>
        await new Promise<Session>((resolve) => {
          if (id === 's-slow') resolveSlow = resolve
          else resolve(session(id, '/ws/fast'))
        }),
    )
    const current = useCurrentSession({
      sessions: () => sessions.value,
      sessionId: () => sessionId.value,
      fetchSession,
    })
    await settle()

    sessionId.value = 's-fast'
    await settle()
    expect(current.value?.session_id).toBe('s-fast')

    resolveSlow?.(session('s-slow', '/ws/slow'))
    await settle()
    expect(current.value?.session_id).toBe('s-fast')
  })

  it('详情请求失败只丢元数据，不抛也不留旧值', async () => {
    const sessions = ref<readonly Session[]>([])
    const sessionId = ref('s-1')
    const current = useCurrentSession({
      sessions: () => sessions.value,
      sessionId: () => sessionId.value,
      fetchSession: async () => {
        throw new Error('404')
      },
    })
    await settle()
    expect(current.value).toBeNull()

    // 切走后旧失败不会把新会话带空
    sessionId.value = 's-2'
    await settle()
    expect(current.value).toBeNull()
  })

  it('没有会话 id 时不请求，值为 null', async () => {
    const h = harness({ sessions: [session('s-1', '/ws/project')], sessionId: '' })
    await settle()
    expect(h.fetchSession).not.toHaveBeenCalled()
    expect(h.current.value).toBeNull()
  })
})
