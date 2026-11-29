import { createBrocaPlugin } from '@broca/features'
import ConfigApp from './ConfigApp.vue'
import { createWebviewApp } from './platform'
import { createWebviewNavigation } from './platform/navigation'
import { applyVSCodeTheme } from './platform/theme'

applyVSCodeTheme()
const { app, platform } = createWebviewApp(ConfigApp)
app.use(
  createBrocaPlugin({
    platform,
    navigation: createWebviewNavigation('settings'),
  }),
)
app.mount('#app')
