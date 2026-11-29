/**
 * R3.2 — shared screen→route table (`screens/routes.ts`).
 *
 * Regression: the Web `routeFor` switch dropped `taskDetail`/`jobDetail`/
 * `filePreview` into its `default` branch (fallback + `/chat`), so a detail
 * navigation could never produce a URL. The mapping now lives in the shared
 * package and is asserted against the paths the Web views already push.
 */
import { describe, expect, it } from 'vitest'
import { SCREEN_PATHS, screenForPath, screenRoute } from './routes'

describe('screenRoute', () => {
  it('keeps the list-level routes stable (Web router parity)', () => {
    expect(screenRoute({ screen: 'chat' })).toBe('/chat')
    expect(screenRoute({ screen: 'chat', params: { session_id: 's 1' } })).toBe('/chat/s%201')
    expect(screenRoute({ screen: 'settings' })).toBe('/settings')
    expect(screenRoute({ screen: 'crew', params: { session_id: 's1' } })).toBe('/crews?session_id=s1')
    expect(screenRoute({ screen: 'tasks' })).toBe('/tasks')
    expect(screenRoute({ screen: 'jobs' })).toBe('/jobs')
    expect(screenRoute({ screen: 'files' })).toBe('/files')
    expect(screenRoute({ screen: 'auth' })).toBe('/auth')
    // 回归：抽屉必须保留会话（/chat/<id>?drawer=...），否则关闭后会掉到 /chat
    expect(screenRoute({ screen: 'sessionDrawer', params: { session_id: 's1' } })).toBe('/chat/s1?drawer=sessions')
    expect(screenRoute({ screen: 'sessionDrawer' })).toBe('/chat?drawer=sessions')
  })

  it('routes taskDetail/jobDetail/filePreview instead of falling back to /chat', () => {
    expect(screenRoute({ screen: 'taskDetail', params: { task_id: 't1' } })).toBe('/tasks?task_id=t1')
    expect(screenRoute({ screen: 'jobDetail', params: { job_id: 'j1' } })).toBe('/jobs?job_id=j1')
    expect(screenRoute({ screen: 'filePreview', params: { path: 'a/b.ts' } })).toBe('/files?path=a%2Fb.ts')
    // Without an id the route still points at the owning list, never /chat.
    expect(screenRoute({ screen: 'taskDetail' })).toBe(SCREEN_PATHS.tasks)
    expect(screenRoute({ screen: 'jobDetail' })).toBe(SCREEN_PATHS.jobs)
    expect(screenRoute({ screen: 'filePreview' })).toBe(SCREEN_PATHS.files)
  })

  it('degrades unknown screens to /chat (forward compatibility for hosts)', () => {
    expect(screenRoute({ screen: 'martian' })).toBe('/chat')
  })

  it('round-trips through screenForPath', () => {
    for (const screen of ['tasks', 'jobs', 'files', 'settings', 'crew'] as const) {
      expect(screenForPath(screenRoute({ screen })).screen).toBe(screen)
    }
    expect(screenForPath(screenRoute({ screen: 'taskDetail', params: { task_id: 't1' } }))).toEqual({
      screen: 'taskDetail',
      params: { task_id: 't1' },
    })
    expect(screenForPath(screenRoute({ screen: 'jobDetail', params: { job_id: 'j1' } }))).toEqual({
      screen: 'jobDetail',
      params: { job_id: 'j1' },
    })
    expect(screenForPath(screenRoute({ screen: 'filePreview', params: { path: 'a/b.ts' } }))).toEqual({
      screen: 'filePreview',
      params: { path: 'a/b.ts' },
    })
  })
})
