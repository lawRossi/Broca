import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { createBrocaPlugin } from '@broca/features'
import router from './router'
import App from './App.vue'
import { createWebPlatform, ensureWebPlatform, webPlatformNavigation } from '@/platform'
import { applyWebFirstFrameTheme } from '@/platform/theme-firstframe'

// Shared CSS tokens/themes; no Element Plus (removed in Task 4.1).
import './styles/index.css'

// Review R3.1 (Phase 4 Critical #5): persisted theme must be on <html> before the
// first render, otherwise a dark-theme user sees a light flash on every reload.
applyWebFirstFrameTheme()
ensureWebPlatform()

const app = createApp(App)
const platform = createWebPlatform()
const navigation = webPlatformNavigation(router)

app.use(createPinia())
app.use(router)
// Single composition root: UI plugin + platform/navigation/feedback ports.
// `mediaBaseUrl` is the API base used to resolve backend-relative attachment
// display URLs (`/api/files/raw?path=…`) — same-origin proxy on Web.
app.use(
  createBrocaPlugin({
    platform,
    navigation,
    mediaBaseUrl: import.meta.env.VITE_API_BASE_URL || '/api',
  }),
)
app.mount('#app')
