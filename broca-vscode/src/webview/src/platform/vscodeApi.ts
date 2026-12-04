/**
 * The single `acquireVsCodeApi()` owner for the VS Code webview.
 *
 * Task 4.2 removed the `api/vscode.ts` re-export: all webview callers import
 * this module directly. Only this file may touch the VS Code-injected
 * `acquireVsCodeApi` global, which keeps the platform boundary in `platform/`
 * and lets tests install a fake host transport.
 */

export interface VSCodeAPI {
  postMessage(message: any): void
  getState(): any
  setState(state: any): void
}

// The acquireVsCodeApi function is injected by VS Code at runtime.
declare function acquireVsCodeApi(): VSCodeAPI

let vscodeApi: VSCodeAPI | null = null

export function getVSCodeAPI(): VSCodeAPI {
  if (!vscodeApi) {
    try {
      vscodeApi = acquireVsCodeApi()
    } catch {
      // Fallback for development outside VS Code (plain browser / node tests).
      vscodeApi = {
        postMessage: (msg: any) => {
          console.log('[VSCode API] postMessage:', msg)
        },
        getState: () => null,
        setState: () => {},
      }
    }
  }
  return vscodeApi
}

export function postMessage(message: any): void {
  getVSCodeAPI().postMessage(message)
}

export function onMessage(handler: (message: any) => void): () => void {
  const listener = (event: MessageEvent) => {
    handler(event.data)
  }
  window.addEventListener('message', listener)
  return () => window.removeEventListener('message', listener)
}

export interface InitialData {
  sessionId: string
  serverUrl: string
  wsUrl: string
  category?: string
  executionId?: string
  /**
   * 当前打开的项目路径（`vscode.workspace.workspaceFolders[0]`）。
   * 创建会话弹窗拿它当工作目录默认值 —— 不注入时（老版本宿主 / 浏览器开发）为空。
   */
  workspacePath?: string
  /**
   * 点「刷新页面」时宿主带回来的输入框草稿。
   *
   * 刷新 = 面板重建（`refreshChat`），webview 的本地状态会一起消失；宿主在重建前
   * 收下草稿、重建时注入这里，首屏就能把它回填到输入框，用户不会因为点了一下 🔄
   * 丢掉没发出去的话。老版本宿主不注入 → 空。
   */
  draft?: string
  /**
   * 点「刷新页面」时宿主带回来的**显示模式**（`detail` / `concise`）。
   *
   * 显示模式只存在 webview 的 `getState()` 快照里，而快照 per-panel：宿主重建面板
   * 后它是空的，`readDisplayMode()` 只能退回默认的「简洁」（回归：详细模式点一下 🔄
   * 就变成简洁）。宿主在重建前收下当前模式，重建时注入这里，`createStorage()`
   * 用它给 per-session 键做读取兜底。老版本宿主不注入 → 不兜底。
   */
  displayMode?: 'detail' | 'concise'
}

/**
 * Read initial data injected by the extension host as a JSON script tag.
 * CSP-safe: uses <script type="application/json" id="init-data">...</script>
 */
export function getInitialData(): InitialData | null {
  try {
    const el = document.getElementById('init-data')
    if (!el) {
      // Fallback: try window.__INITIAL_DATA__ (for compatibility)
      const fallback = (window as any).__INITIAL_DATA__
      if (fallback) return fallback
      return null
    }
    return JSON.parse(el.textContent || '{}')
  } catch {
    return null
  }
}

/** Reset the cached API handle so a test can install a different host transport. */
export function resetVSCodeApiForTests(): void {
  vscodeApi = null
}
