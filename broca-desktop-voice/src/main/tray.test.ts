import { describe, expect, it, vi } from 'vitest'

// Electron 主进程模块在 node 测试环境不可用 → 用轻量假实现替代（记录调用/状态）。
const { trayInstances } = vi.hoisted(() => ({
  trayInstances: [] as Array<{
    icon: unknown
    tooltip: string
    menu: { template: Array<Record<string, unknown>> } | null
    destroyed: boolean
  }>,
}))

vi.mock('electron', () => {
  class FakeTray {
    icon: unknown
    tooltip = ''
    menu: { template: Array<Record<string, unknown>> } | null = null
    destroyed = false
    constructor(icon: unknown) {
      this.icon = icon
      trayInstances.push(this)
    }
    setToolTip(t: string): void {
      this.tooltip = t
    }
    setContextMenu(m: { template: Array<Record<string, unknown>> }): void {
      this.menu = m
    }
    destroy(): void {
      this.destroyed = true
    }
  }
  const Menu = {
    buildFromTemplate: (template: Array<Record<string, unknown>>) => ({ template }),
  }
  const nativeImage = {
    createFromBuffer: (buffer: Buffer, opts?: { scaleFactor?: number }) => {
      const img = {
        buffer,
        opts,
        reps: [] as Array<{ scaleFactor?: number; buffer?: Buffer }>,
        template: false,
        addRepresentation(rep: { scaleFactor?: number; buffer?: Buffer }) {
          this.reps.push(rep)
        },
        setTemplateImage(v: boolean) {
          this.template = v
        },
      }
      return img
    },
  }
  return { Tray: FakeTray, Menu, nativeImage }
})

import { buildTrayIcon, createAppTray } from './tray'

/** 生成一个可控可见性的假 BrowserWindow。 */
function makeWin(state: { visible: boolean }): {
  isVisible: () => boolean
  isDestroyed: () => boolean
} {
  return { isVisible: () => state.visible, isDestroyed: () => false }
}

describe('buildTrayIcon（菜单栏模板图标）', () => {
  it('内嵌 1x/2x 两个 representation 并标记为模板图（自动适配深浅色菜单栏）', () => {
    const icon = buildTrayIcon() as unknown as {
      reps: Array<{ scaleFactor?: number }>
      template: boolean
    }
    expect(icon.reps).toHaveLength(1)
    expect(icon.reps[0].scaleFactor).toBe(2)
    expect(icon.template).toBe(true)
  })
})

describe('createAppTray（顶栏图标 + 菜单）', () => {
  it('创建托盘并设置 tooltip；窗口隐藏时首项为「显示悬浮球」+ 分隔线 +「退出应用」', () => {
    const state = { visible: false }
    const tray = createAppTray({
      getWindow: () => makeWin(state) as never,
      showWindow: () => {},
      hideWindow: () => {},
      quit: () => {},
    })
    const inst = trayInstances[trayInstances.length - 1]
    expect(inst.tooltip).toBe('Broca 桌面语音助手')
    const labels = inst.menu?.template.map((i) => i.label ?? i.type)
    expect(labels).toEqual(['显示悬浮球', 'separator', '退出应用'])
  })

  it('点「显示悬浮球」→ showWindow 被调、菜单刷新为「隐藏悬浮球」；再点 → hideWindow', () => {
    const state = { visible: false }
    const showWindow = vi.fn(() => {
      state.visible = true
    })
    const hideWindow = vi.fn(() => {
      state.visible = false
    })
    const tray = createAppTray({
      getWindow: () => makeWin(state) as never,
      showWindow,
      hideWindow,
      quit: () => {},
    })
    const toggle = (): Record<string, unknown> => {
      const inst = trayInstances[trayInstances.length - 1]
      return inst.menu!.template[0]
    }
    expect(toggle().label).toBe('显示悬浮球')
    ;(toggle().click as () => void)()
    expect(showWindow).toHaveBeenCalledTimes(1)
    expect(toggle().label).toBe('隐藏悬浮球')

    ;(toggle().click as () => void)()
    expect(hideWindow).toHaveBeenCalledTimes(1)
    expect(toggle().label).toBe('显示悬浮球')
  })

  it('窗口可见时菜单首项为「隐藏悬浮球」（refresh 反映可见性）', () => {
    const state = { visible: true }
    const tray = createAppTray({
      getWindow: () => makeWin(state) as never,
      showWindow: () => {},
      hideWindow: () => {},
      quit: () => {},
    })
    expect(trayInstances[trayInstances.length - 1].menu?.template[0].label).toBe('隐藏悬浮球')
  })

  it('点「退出应用」→ quit 被调', () => {
    const quit = vi.fn()
    const state = { visible: true }
    createAppTray({
      getWindow: () => makeWin(state) as never,
      showWindow: () => {},
      hideWindow: () => {},
      quit,
    })
    const inst = trayInstances[trayInstances.length - 1]
    const quitItem = inst.menu!.template[inst.menu!.template.length - 1]
    expect(quitItem.label).toBe('退出应用')
    ;(quitItem.click as () => void)()
    expect(quit).toHaveBeenCalledTimes(1)
  })

  it('destroy() 销毁托盘', () => {
    const state = { visible: true }
    const tray = createAppTray({
      getWindow: () => makeWin(state) as never,
      showWindow: () => {},
      hideWindow: () => {},
      quit: () => {},
    })
    tray.destroy()
    expect(trayInstances[trayInstances.length - 1].destroyed).toBe(true)
  })
})
