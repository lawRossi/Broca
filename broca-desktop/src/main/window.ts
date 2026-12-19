import { screen, BrowserWindow } from 'electron'
import { clampToVisibleArea } from '../shared/windowBounds'
import type { VoiceConfig } from '../shared/config'

/** 悬浮球逻辑尺寸（可见球体）。 */
export const BALL_SIZE = 100

/**
 * 透明窗口尺寸：比球大，容纳可展开的选择面板 / 配置弹窗 / 消息面板。
 * 空白区域透明并按需鼠标穿透（forward + 渲染层 elementFromPoint 切换）。
 */
export const WINDOW_WIDTH = 580
export const WINDOW_HEIGHT = 640

/** 依据保存的位置 + 当前屏幕工作区，算出夹回可见区后的初始位置（G1/F4）。 */
export function computeInitialPosition(cfg: VoiceConfig): { x: number; y: number } {
  const workAreas = screen.getAllDisplays().map((d) => d.workArea)
  return clampToVisibleArea(
    { x: cfg.window.x, y: cfg.window.y },
    { width: BALL_SIZE, height: BALL_SIZE },
    workAreas,
  )
}

export interface CreateWindowOptions {
  preloadPath: string
  /** dev 态由 electron-vite 提供的渲染 URL；打包后为 undefined */
  rendererUrl?: string
  /** 打包后渲染 index.html 路径 */
  indexHtmlPath: string
  position: { x: number; y: number }
}

/**
 * 让悬浮球「浮在所有应用之上」——macOS 加固（Windows/Linux 由 alwaysOnTop 覆盖）：
 * - 已用 `screen-saver`（= 1000）做基础层级，再加相对层级 1（Apple 允许的 screen-saver 上限），
 *   压过其它同为 screen-saver 层的置顶窗口；
 * - `setVisibleOnAllWorkspaces(true, {visibleOnFullScreen:true})` = `canJoinAllSpaces` +
 *   `fullScreenAuxiliary`：切到别的桌面 Space、别的应用全屏时球也照样在；
 * - `setFullScreenable(false)` 防误入全屏。
 * 重复调用无害，可在 show / blur 后重新渲染一次，防止层级被系统/其他应用重置。
 */
export function applyAlwaysOnTop(win: BrowserWindow): void {
  win.setAlwaysOnTop(true, 'screen-saver', 1)
  if (process.platform === 'darwin') {
    try {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    } catch {
      /* ignore */
    }
    try {
      win.setFullScreenable(false)
    } catch {
      /* ignore */
    }
  }
}

/**
 * 创建透明、无边框、置顶、不抢焦点、按需鼠标穿透的悬浮球窗口。
 * 透明区鼠标穿透：默认 setIgnoreMouseEvents(true, { forward: true })，
 * 渲染进程 hover 到可交互区时再通过 IPC 关掉穿透（window:set-ignore-mouse）。
 */
export function createBallWindow(opts: CreateWindowOptions): BrowserWindow {
  const win = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    x: opts.position.x,
    y: opts.position.y,
    transparent: true,
    frame: false,
    resizable: false,
    movable: true,
    hasShadow: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: opts.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  applyAlwaysOnTop(win)
  win.setIgnoreMouseEvents(true, { forward: true })

  // 失焦 / 重新显示后重新断言层级（部分系统事件会重置 NSWindow level）
  win.on('blur', () => applyAlwaysOnTop(win))
  win.on('show', () => applyAlwaysOnTop(win))

  if (opts.rendererUrl) {
    void win.loadURL(opts.rendererUrl)
  } else {
    void win.loadFile(opts.indexHtmlPath)
  }

  win.once('ready-to-show', () => {
    win.showInactive()
    applyAlwaysOnTop(win) // show 之后再断言一次，确保首次显示即置顶
  })

  return win
}
