/**
 * Task 3.5b assembly + Task 4.2 plugin wiring.
 *
 * `createWebviewApp` is the single place that builds the PlatformContext,
 * Pinia and the Vue app. Each of the three entries installs `createBrocaPlugin`
 * with its own page-level NavigationPort, then mounts (see *main.ts).
 * The first-frame `[data-broca-theme]` attribute is injected by 3.5a in the
 * extension host; no inline script/eval and no second theme injection here.
 */
import type { App, Component } from 'vue'
import { createApp } from 'vue'
import { createPinia } from 'pinia'
// 文档层重置（html/body/#app 的 margin/padding/底色）：三个 webview 入口都经过
// `createWebviewApp`，所以在这里 import 一次即可覆盖 chat / config / crew。
// 少了它，VS Code 注入的 `body { padding: 0 20px }` 会露出宿主底色 → 两侧黑边。
import '../shell/documentShell.css'
// KaTeX 排版样式 + 字体资源（webview 侧兜底规则见 shell/math.css）。
// 消息正文的公式由 `renderMarkdown()` 生成 KaTeX DOM，样式由宿主负责引入。
import 'katex/dist/katex.min.css'
import '../shell/math.css'
import { providePlatform, type PlatformContext } from '@broca/protocol'
import { createBrocaPlugin } from '@broca/features'
import type { NavigationPort } from '@broca/features'
import { createApiClient } from './apiClient'
import { createWebviewCapabilities } from './capabilities'
import { createRealtime } from './realtime'
import { createHostBridge } from './hostBridge'
import { createStorage } from './storage'
import { createFeedback } from './feedback'
import { createHttpPort } from './http'
import { getMessenger } from './messenger'
import { createWebviewNavigation, type WebviewScreen } from './navigation'

export function createWebviewPlatform(): PlatformContext {
  const messenger = getMessenger()
  return {
    platform: 'vscode',
    apiClient: createApiClient(messenger),
    realtime: createRealtime(messenger),
    // 扩展出网唯一端口（Task 1.4）：webview 没有网络身份，全部上行给宿主的
    // `httpRequest` 通道（`extension/bridge.ts::handleHttpRequest`）。
    http: createHttpPort(messenger),
    hostBridge: createHostBridge(messenger),
    storage: createStorage(),
    feedback: createFeedback(),
    // Capability declaration lives in ./capabilities (asserted by the vscode tests).
    capabilities: createWebviewCapabilities(),
  }
}

export function createWebviewApp(rootComponent: Component): { app: App; platform: PlatformContext } {
  const platform = createWebviewPlatform()
  // Global provide is required by slices that resolve the port outside a component setup.
  providePlatform(platform)
  const app = createApp(rootComponent)
  app.use(createPinia())
  return { app, platform }
}

/** Compatibility helper used by tooling/tests that only need a mounted entry. */
export function bootstrap(
  rootComponent: Component,
  selector = '#app',
  screen: WebviewScreen = 'chat',
  navigation?: NavigationPort,
): App {
  const { app, platform } = createWebviewApp(rootComponent)
  app.use(
    createBrocaPlugin({
      platform,
      navigation: navigation ?? createWebviewNavigation(screen),
    }),
  )
  app.mount(selector)
  return app
}
