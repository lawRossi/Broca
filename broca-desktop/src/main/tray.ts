import { Menu, Tray, nativeImage, type BrowserWindow } from 'electron'

/**
 * 菜单栏 / 系统托盘图标（“顶栏图标”）。
 *
 * 为什么图标内嵌为 base64：主进程由 electron-vite 打包到 `out/main/index.js`，仓库里没有
 * 资源拷贝步骤（也没有 `resources/` 目录），把很小的 PNG 直接内嵌成字符串最稳妥，
 * 不依赖运行时相对路径 / 打包后的 extraResources。
 *
 * 图标是单色黑 + alpha 的模板图（16@1x + 32@2x），`setTemplateImage(true)` 后 macOS 会按
 * 菜单栏深浅色自动反色（浅色菜单栏显示黑、深色菜单栏显示白）。
 */
const ICON_16_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAA3UlEQVR4nK2TzQnCQBSEv/yc1A4sIAdB8ZIyUkAgV8uwGcFaBGsIGIiQAiTiIURWZsPG6CHGgcc+Zua9/ffoIwAa5QtgqfwK3D54evA1xsAByIG7IhcXv3k7mK4Ge3Vvv0Qjj1uDW2yNJyAD1opMnNUHTbaOeARChgilWZ+p6WCFs/bniZ8pEOfLYyd6YQ4UIlPHnAAXReI0TeUtVEsEPESuZDRC5Sy3EufJ06omGlzHWPhAqRkMNupeAzsts1BeSzMeVFP+5RAnX2OgcdJDmvSULX76TPaw3JWM+s5PXydjH8gjBa8AAAAASUVORK5CYII='
const ICON_32_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAACSElEQVR4nM2Xv2pUQRTGf3fvKqTQQFQ2TSB9CKSyskyhz5EXiJW1aRbSxPdIkSr4AhZiI6SQFCERRAgIFoqJ7J97ZeA74XOyu1mjeO/AMHNnzvm+mTPnnDsD85cC6ALlDJlSMsWfgM4j0wHGNpZIHgH39P0d+AKMssVUQM1flNL6D4EtYB84AX4IvFb/RHNbkp2EcSvyJaAPnBvhTfVcOku3XURX7VPgzICTiYfAQHU44Xtk8mfCcMy5ybcNaCgfcPBpdSTZoY1tT1tEkX2XUk4Ke+qHTHLEcLg3wDvgo8ZWgcfAE3PM5IBoAQn3OfDKOK6VUu2m7bqyXV8AL4GVGdZbkcyFWaMya2xmXNdCbRH4LKWxalL8AGxMiHevDrohndpwKmEvius365dq+9mZp/4xsKz5OzfkjkIySOfYFhFW6GecBGAKma9m9rFMuWbkruMOlWe/kF0TRjhwJY4IzyKUUQLxUEv9nSnksyyQL2LHrBr+lLiuuEt9HGQOk7y9Z/6RW2sXeK+6m+/KzrknLHfsg/wYSuBUQgO1hwYUwKk+AI4mxP+R5kLOdQ8z7NMg70igZ44W5W22+1LKL4B14Kd2U6m/rrmIe7dCwvKyLE4C/D6wkJnwk/3JCksez0R6V/od9SvNkSWwWliOvSBOYgGNlY7ab8Cl+rVlNd9FmPW19AZ2BAONpTk/LoQR2TPGLsVJ407YijDsNp2IiqZTceM/o1b8jhu7kBRtupI1cilt5bW8FQ+T//Y0K2ZNmkxjj9N8If/8ef4LFIJYhFyuRDgAAAAASUVORK5CYII='

/** 构建菜单栏模板图标（1x 16px + 2x 32px 两个 representation）。 */
export function buildTrayIcon(): Electron.NativeImage {
  const image = nativeImage.createFromBuffer(Buffer.from(ICON_16_B64, 'base64'), {
    scaleFactor: 1,
  })
  image.addRepresentation({
    scaleFactor: 2,
    buffer: Buffer.from(ICON_32_B64, 'base64'),
  })
  image.setTemplateImage(true)
  return image
}

export interface AppTrayOptions {
  /** 取当前悬浮球窗口（可能尚未创建 / 已销毁）。 */
  getWindow: () => BrowserWindow | null
  /** 显示悬浮球（重新断言置顶）。 */
  showWindow: (win: BrowserWindow) => void
  /** 隐藏悬浮球（进程/渲染不销毁，只是不可见）。 */
  hideWindow: (win: BrowserWindow) => void
  /** 退出整个应用。 */
  quit: () => void
}

export interface AppTray {
  tray: Tray
  /** 按当前窗口可见性重建菜单（切换「显示/隐藏悬浮球」文案）。 */
  refresh: () => void
  destroy: () => void
}

/**
 * 创建顶栏图标 + 上下文菜单：显示/隐藏悬浮球（按当前可见性动态切换）、退出应用。
 * 返回的 `refresh()` 需在窗口 show/hide 之后调用以保持菜单文案同步。
 */
export function createAppTray(opts: AppTrayOptions): AppTray {
  const tray = new Tray(buildTrayIcon())
  tray.setToolTip('Broca 桌面语音助手')

  const refresh = (): void => {
    const win = opts.getWindow()
    const visible = !!win && win.isVisible()
    const menu = Menu.buildFromTemplate([
      {
        label: visible ? '隐藏悬浮球' : '显示悬浮球',
        click: () => {
          const w = opts.getWindow()
          if (!w || w.isDestroyed()) return
          if (w.isVisible()) opts.hideWindow(w)
          else opts.showWindow(w)
          refresh()
        },
      },
      { type: 'separator' },
      { label: '退出应用', click: () => opts.quit() },
    ])
    tray.setContextMenu(menu)
  }

  refresh()
  return { tray, refresh, destroy: () => tray.destroy() }
}
