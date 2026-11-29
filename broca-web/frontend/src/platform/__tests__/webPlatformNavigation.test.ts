/** R3.2 follow-up: Web NavigationPort must use the shared screen→path table so
 * taskDetail/jobDetail/filePreview are reachable (Phase 4 review Critical #4). */
import { describe, expect, it, vi } from 'vitest'
import { webPlatformNavigation } from '@/platform'

function harness(startPath = '/chat', fullPath = startPath) {
  const pushed: string[] = []
  const route = { value: { path: startPath, fullPath } }
  const port = webPlatformNavigation({
    push: (path: string) => {
      pushed.push(path)
    },
    back: vi.fn(),
    currentRoute: route,
  } as unknown as Parameters<typeof webPlatformNavigation>[0])
  return { port, pushed, route }
}

describe('R3.2 Web navigation uses shared screen routes', () => {
  it.each([
    [{ screen: 'taskDetail', params: { task_id: 't-1' } }, '/tasks?task_id=t-1'],
    [{ screen: 'jobDetail', params: { job_id: 'j-2' } }, '/jobs?job_id=j-2'],
    [{ screen: 'filePreview', params: { path: '/a/b.txt' } }, '/files?path=%2Fa%2Fb.txt'],
    [{ screen: 'tasks' }, '/tasks'],
    [{ screen: 'chat', params: { session_id: 's-9' } }, '/chat/s-9'],
  ])('navigate %j → %s', (ref, expected) => {
    const { port, pushed } = harness()
    port.navigate(ref as never)
    expect(pushed).toEqual([expected])
  })

  it('current resolves detail query params back to detail screens', () => {
    const { port } = harness('/tasks', '/tasks?task_id=t-7')
    expect(port.current).toEqual({ screen: 'taskDetail', params: { task_id: 't-7' } })
  })

  it('unknown screen still notifies fallback and lands on /chat', () => {
    const fallback = { navigate: vi.fn(), back: vi.fn(), current: { screen: 'chat' } }
    const pushed: string[] = []
    const route = { value: { path: '/chat', fullPath: '/chat' } }
    const port = webPlatformNavigation(
      {
        push: (path: string) => {
          pushed.push(path)
        },
        back: vi.fn(),
        currentRoute: route,
      } as unknown as Parameters<typeof webPlatformNavigation>[0],
      fallback,
    )
    port.navigate({ screen: 'futureScreen' } as never)
    expect(fallback.navigate).toHaveBeenCalled()
    expect(pushed).toEqual(['/chat'])
  })
})
