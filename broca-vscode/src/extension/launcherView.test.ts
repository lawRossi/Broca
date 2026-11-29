/**
 * 图标视图（`launcherView.ts`）。
 *
 * VS Code 的 activity bar 图标只能 reveal 视图，所以这个视图的契约是：
 * 「恒为空 + 每次被显示就回调宿主」。这两条都是产品行为，必须锁住。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as vscode from 'vscode'

const { createLauncherView, LAUNCHER_VIEW_ID } = await import('./launcherView.ts')

const host = vscode as unknown as {
  __reset(): void
  __calls: Array<[string, ...unknown[]]>
  __state: { treeVisibilityListeners: Array<(e: { visible: boolean }) => void> }
  window: { __showTreeView(): void }
}

describe('createLauncherView', () => {
  afterEach(() => {
    host.__reset()
    vi.restoreAllMocks()
  })

  it('registers the historical view id with an always-empty provider', async () => {
    host.__reset()
    const onActivate = vi.fn()
    const launcher = createLauncherView(onActivate)

    const createCall = host.__calls.find(([name]) => name === 'createTreeView')
    expect(createCall?.[1]).toBe(LAUNCHER_VIEW_ID)
    const options = createCall?.[2] as { treeDataProvider: { getChildren(): Promise<unknown[]> } }
    expect(await options.treeDataProvider.getChildren()).toEqual([])

    // 视图创建时不可见 → 不触发（扩展可能因其它命令被激活）
    expect(onActivate).not.toHaveBeenCalled()
    launcher.dispose()
  })

  it('activates the host every time the icon shows the view', () => {
    host.__reset()
    const onActivate = vi.fn()
    const launcher = createLauncherView(onActivate)

    host.window.__showTreeView()
    host.window.__showTreeView()
    expect(onActivate).toHaveBeenCalledTimes(2)

    launcher.dispose()
  })

  it('ignores the view being hidden', () => {
    host.__reset()
    const onActivate = vi.fn()
    const launcher = createLauncherView(onActivate)

    for (const listener of host.__state.treeVisibilityListeners) listener({ visible: false })
    expect(onActivate).not.toHaveBeenCalled()
    launcher.dispose()
  })
})
