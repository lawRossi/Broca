import { BrowserWindow, app, ipcMain, net, protocol } from 'electron'
import { promises as fsp } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { EdgeTTS } from '@andresaya/edge-tts'
import { createConfigIpc } from './configIpc'
import { configFilePath, loadOrInitConfig, saveConfigTo } from './configFile'
import { BALL_SIZE, applyAlwaysOnTop, computeInitialPosition, createBallWindow } from './window'
import { createAppTray, type AppTray } from './tray'
import type { VoiceConfig } from '../shared/config'

// ---------------------------------------------------------------------------
// 自定义协议 app://（spike (b)：打包后 file:// 无法 fetch wasm/onnx/worklet，
// 用特权 scheme 提供 renderer 目录的 http 式加载 —— 支持 fetch + audioWorklet + wasm）
// 必须在 app ready 之前注册特权。
// ---------------------------------------------------------------------------
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
])

// VAD 自检时用 Chromium 合成麦克风 + 自动授权，便于无真实硬件下验证资产/模型/首帧
if (process.env['BROCA_VAD_SELFTEST']) {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream')
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream')
}

// TTS 播报无需用户手势即可自动播放（edge TTS 经主进程合成后由渲染进程 <audio> 播放；轮次结束触发的朗读不是手势，需放开自动播放策略）
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

function contentTypeFor(ext: string): string {
  switch (ext) {
    case '.html':
      return 'text/html; charset=utf-8'
    case '.js':
    case '.mjs':
      return 'text/javascript; charset=utf-8'
    case '.css':
      return 'text/css; charset=utf-8'
    case '.json':
      return 'application/json'
    case '.wasm':
      return 'application/wasm'
    case '.onnx':
      return 'application/octet-stream'
    case '.png':
      return 'image/png'
    case '.svg':
      return 'image/svg+xml'
    default:
      return 'application/octet-stream'
  }
}

/** 用 app://bundle/<path> 提供 out/renderer 下的静态资源。 */
function registerAppProtocol(rendererDir: string): void {
  const base = rendererDir + sep
  protocol.handle('app', async (request) => {
    const url = new URL(request.url)
    const relPath = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html'
    const target = resolve(rendererDir, relPath)
    if (target !== rendererDir && !target.startsWith(base)) {
      return new Response('Forbidden', { status: 403 })
    }
    try {
      const data = await fsp.readFile(target)
      const body = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      return new Response(body, {
        status: 200,
        headers: { 'content-type': contentTypeFor(extname(target)) },
      })
    } catch {
      return new Response('Not Found', { status: 404 })
    }
  })
}

// 单实例锁（F4）：重复启动不出现第二个球
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  let mainWindow: BrowserWindow | null = null
  let appTray: AppTray | null = null
  let currentConfig: VoiceConfig
  let startupWarnings: string[] = []

  // Edge TTS（主进程合成）：按 reqId 记录 AbortController 以支持打断
  const ttsControllers = new Map<string, AbortController>()
  const DEFAULT_TTS_VOICE = 'zh-CN-XiaoxiaoNeural'
  const abortTts = (reqId: string): void => {
    const c = ttsControllers.get(reqId)
    if (c) {
      try {
        c.abort()
      } catch {
        /* ignore */
      }
      ttsControllers.delete(reqId)
    }
  }
  const abortAllTts = (): void => {
    for (const c of ttsControllers.values()) {
      try {
        c.abort()
      } catch {
        /* ignore */
      }
    }
    ttsControllers.clear()
  }

  const broadcastConfig = (config: VoiceConfig): void => {
    for (const w of BrowserWindow.getAllWindows()) {
      w.webContents.send('config:changed', config)
    }
  }

  const registerIpc = (): void => {
    const file = configFilePath()
    const backend = {
      read: () => loadOrInitConfig(file).config,
      save: (raw: unknown) => saveConfigTo(file, raw),
    }
    const configIpc = createConfigIpc(backend, broadcastConfig)

    ipcMain.handle('config:read', () => configIpc.handleRead())
    ipcMain.handle('config:save', (_e, raw: unknown) => {
      const before = currentConfig
      const ack = configIpc.handleSave(raw)
      if (ack.ok) {
        currentConfig = ack.config
        // window.x/y 改了 → 立即移动（无需重启，G6）
        if (
          mainWindow &&
          (before.window.x !== ack.config.window.x || before.window.y !== ack.config.window.y)
        ) {
          mainWindow.setPosition(Math.round(ack.config.window.x), Math.round(ack.config.window.y))
        }
      }
      return ack
    })

    ipcMain.handle('window:init', () => ({
      config: currentConfig,
      warnings: startupWarnings,
      ballSize: BALL_SIZE,
      platform: process.platform,
    }))

    ipcMain.on('window:set-ignore-mouse', (_e, ignore: boolean) => {
      mainWindow?.setIgnoreMouseEvents(Boolean(ignore), { forward: true })
    })

    // 悬浮球拖动：按屏幕像素增量移动窗口（位置由 moved 事件持久化）
    ipcMain.on('window:move-by', (_e, d: unknown) => {
      if (!mainWindow || !d || typeof d !== 'object') return
      const { dx, dy } = d as { dx: number; dy: number }
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return
      const [x, y] = mainWindow.getPosition()
      mainWindow.setPosition(Math.round(x + dx), Math.round(y + dy))
    })

    // Edge TTS 合成（主进程执行 WebSocket 请求，绕开渲染进程无法设置 Origin/Cookie 请求头的限制）
    ipcMain.handle('tts:synthesize', async (_e, payload: unknown) => {
      const { reqId, text, voice } = (payload ?? {}) as {
        reqId?: string
        text?: string
        voice?: string
      }
      if (typeof reqId !== 'string' || !reqId || typeof text !== 'string' || !text.trim()) {
        return { ok: false, error: '空文本' }
      }
      abortTts(reqId) // 同 id 重复请求 → 先中止旧的
      const controller = new AbortController()
      ttsControllers.set(reqId, controller)
      try {
        const tts = new EdgeTTS()
        const result = await tts.generate(text, (voice && voice.trim()) || DEFAULT_TTS_VOICE, {
          signal: controller.signal,
        })
        const audio = Buffer.from(result.audio).toString('base64')
        return { ok: true, audio }
      } catch (e) {
        const aborted = controller.signal.aborted
        return {
          ok: false,
          error: (e as Error)?.message ?? String(e),
          code: (e as { code?: string })?.code,
          status: (e as { status?: number })?.status,
          aborted,
        }
      } finally {
        if (ttsControllers.get(reqId) === controller) ttsControllers.delete(reqId)
      }
    })
    ipcMain.on('tts:abort', (_e, reqId: unknown) => {
      if (typeof reqId === 'string') abortTts(reqId)
    })
    ipcMain.on('tts:abort-all', () => abortAllTts())

    // REST GET 代理：渲染进程 origin 是 app://bundle，向后端发 REST 会被后端 CORS 白名单拦
    // （浏览器 CORS 限制）。主进程 net.fetch 不受该限制，故由主进程代取原始响应回传。
    ipcMain.handle('rest:get', async (_e, url: unknown) => {
      if (typeof url !== 'string' || !url) {
        return { ok: false, status: 0, body: '', error: '非法 URL' }
      }
      try {
        const res = await net.fetch(url)
        const body = await res.text()
        return { ok: res.ok, status: res.status, body }
      } catch (e) {
        return { ok: false, status: 0, body: '', error: (e as Error).message }
      }
    })

    // 通用 REST 代理（POST / DELETE 等）：会话启停、删除需要非 GET 方法。
    ipcMain.handle('rest:request', async (_e, payload: unknown) => {
      const { method, url, body } = (payload ?? {}) as {
        method?: unknown
        url?: unknown
        body?: unknown
      }
      if (typeof url !== 'string' || !url) {
        return { ok: false, status: 0, body: '', error: '非法 URL' }
      }
      const m = typeof method === 'string' && method ? method.toUpperCase() : 'GET'
      try {
        const init: RequestInit = { method: m }
        if (body !== undefined && body !== null && m !== 'GET' && m !== 'HEAD') {
          init.body = typeof body === 'string' ? body : JSON.stringify(body)
          init.headers = { 'content-type': 'application/json' }
        }
        const res = await net.fetch(url, init)
        const text = await res.text()
        return { ok: res.ok, status: res.status, body: text }
      } catch (e) {
        return { ok: false, status: 0, body: '', error: (e as Error).message }
      }
    })

    // multipart 文件上传代理：渲染进程把 File 读成 Uint8Array 传过来，主进程拼 multipart
    // body 后 net.fetch（渲染进程 app:// origin 会被后端 CORS 拦，故统一走主进程）。
    ipcMain.handle('rest:upload', async (_e, payload: unknown) => {
      const { url, name, contentType, bytes } = (payload ?? {}) as {
        url?: unknown
        name?: unknown
        contentType?: unknown
        bytes?: unknown
      }
      if (typeof url !== 'string' || !url) {
        return { ok: false, status: 0, body: '', error: '非法 URL' }
      }
      try {
        const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(0)
        const buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
        // 文件名里的引号/换行会破坏 multipart 头，替换掉
        const filename = (typeof name === 'string' && name ? name : 'upload').replace(/[\r\n"]/g, '_')
        const ctype =
          typeof contentType === 'string' && contentType ? contentType : 'application/octet-stream'
        const boundary =
          '----brocaFormBoundary' + Date.now().toString(16) + Math.random().toString(16).slice(2)
        const head = Buffer.from(
          `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
            `Content-Type: ${ctype}\r\n\r\n`,
        )
        const tail = Buffer.from(`\r\n--${boundary}--\r\n`)
        const bodyBuf = Buffer.concat([head, buf, tail])
        const res = await net.fetch(url, {
          method: 'POST',
          headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
          body: bodyBuf,
        })
        const text = await res.text()
        return { ok: res.ok, status: res.status, body: text }
      } catch (e) {
        return { ok: false, status: 0, body: '', error: (e as Error).message }
      }
    })
  }

  const createWindow = (): void => {
    const preloadPath = join(__dirname, '../preload/index.js')
    const indexHtmlPath = join(__dirname, '../renderer/index.html')
    const rendererDir = join(__dirname, '../renderer')
    // dev：electron-vite 的 http dev server；打包：自定义 app:// 协议（fetch/wasm/worklet 可用）
    let rendererUrl = process.env['ELECTRON_RENDERER_URL'] ?? 'app://bundle/index.html'
    if (process.env['BROCA_VAD_SELFTEST']) {
      rendererUrl += (rendererUrl.includes('?') ? '&' : '?') + 'vadselftest=1'
    }
    const position = computeInitialPosition(currentConfig)
    mainWindow = createBallWindow({ preloadPath, rendererUrl, indexHtmlPath, position })

    // 加载/自检日志（供冒烟测试观察；平时仅打印关键行）
    mainWindow.webContents.on('did-finish-load', () => {
      console.log('[broca-voice] renderer loaded')
    })
    mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
      console.error(`[broca-voice] renderer failed to load: ${code} ${desc} ${url}`)
    })
    mainWindow.webContents.on('console-message', (_e, _level, message) => {
      const msg = String(message)
      if (msg.startsWith('[broca-voice]') || msg.startsWith('[vadselftest]')) {
        console.log(msg)
        if (msg.startsWith('[vadselftest]')) {
          // 自检有了结论就退出，供自动化冒烟
          setTimeout(() => app.quit(), 150)
        }
      }
    })

    // 拖动后保存位置（不广播，避免拖动抖动）
    mainWindow.on('moved', () => {
      if (!mainWindow) return
      const [x, y] = mainWindow.getPosition()
      if (x === currentConfig.window.x && y === currentConfig.window.y) return
      currentConfig = { ...currentConfig, window: { x, y } }
      saveConfigTo(configFilePath(), currentConfig)
    })

    // 顶栏图标菜单文案随窗口可见性同步（show/hide 可能来自托盘、second-instance 或系统）
    // 并通知渲染进程：隐藏 → 自动停止录音，显示 → 按需恢复（逻辑见 shared/vadVisibility.ts）
    mainWindow.on('show', () => {
      appTray?.refresh()
      mainWindow?.webContents.send('window:visibility', true)
    })
    mainWindow.on('hide', () => {
      appTray?.refresh()
      mainWindow?.webContents.send('window:visibility', false)
    })
  }

  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isVisible()) {
      mainWindow.showInactive()
      applyAlwaysOnTop(mainWindow)
    }
  })

  void app.whenReady().then(() => {
    const loaded = loadOrInitConfig(configFilePath())
    currentConfig = loaded.config
    startupWarnings = loaded.warnings
    registerAppProtocol(join(__dirname, '../renderer'))
    registerIpc()
    createWindow()

    // 顶栏图标（菜单栏/系统托盘）：显示/隐藏悬浮球 + 退出应用
    appTray = createAppTray({
      getWindow: () => mainWindow,
      showWindow: (win) => {
        win.showInactive()
        applyAlwaysOnTop(win)
        console.log('[broca-voice] tray: ball shown')
      },
      hideWindow: (win) => {
        win.hide()
        console.log('[broca-voice] tray: ball hidden')
      },
      quit: () => {
        console.log('[broca-voice] tray: quit')
        app.quit()
      },
    })
    console.log('[broca-voice] tray ready')
  })

  app.on('window-all-closed', () => {
    appTray?.destroy()
    appTray = null
    app.quit()
  })
}
