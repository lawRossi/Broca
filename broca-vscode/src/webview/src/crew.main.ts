import { createBrocaPlugin } from '@broca/features'
import CrewApp from './CrewApp.vue'
import { createWebviewApp } from './platform'
import { createWebviewNavigation } from './platform/navigation'
import { applyVSCodeTheme } from './platform/theme'

applyVSCodeTheme()
const { app, platform } = createWebviewApp(CrewApp)
app.use(
  createBrocaPlugin({
    platform,
    navigation: createWebviewNavigation('crew'),
  }),
)
app.mount('#app')
