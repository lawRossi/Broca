import { createBrocaPlugin } from '@broca/features'
import App from './App.vue'
import { createWebviewApp } from './platform'
import { createWebviewNavigation } from './platform/navigation'
import { applyVSCodeTheme } from './platform/theme'
import { getInitialData } from './platform/vscodeApi'

// Theme first frame is injected by extension/theme.ts; this only subscribes to
// host theme changes. No inline script/eval, CSP unchanged.
applyVSCodeTheme()
const { app, platform } = createWebviewApp(App)
/**
 * Attachment display URLs are API-relative (`/api/files/raw?path=…`). The webview
 * origin is `vscode-webview://`, so they must be resolved against the backend
 * origin from the injected initial data (same `broca.serverUrl` the API client uses).
 */
const serverUrl = (getInitialData()?.serverUrl ?? '').replace(/\/+$/, '')
app.use(
  createBrocaPlugin({
    platform,
    navigation: createWebviewNavigation('chat'),
    mediaBaseUrl: serverUrl ? `${serverUrl}/api` : '/api',
  }),
)
app.mount('#app')
