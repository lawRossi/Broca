/**
 * 独立「创建会话」面板入口（`broca.createSession` 命令 / 「一个会话都没有」时用）。
 *
 * 为什么是独立面板而不是聊天页里的抽屉：此时用户可能**一个会话都没有**，聊天 webview
 * 需要 sessionId 才能打开，所以只能有一个不依赖会话的页面。
 *
 * 页面本身只是共享 `CreateSessionDialog` 的壳：字段、provider/model 联动、目录建议/浏览
 * 全在共享组件里（Web 与 VS Code 同一份实现）。真正的创建仍交给宿主
 * （`chatWebView.openCreateSessionDialog` 的 legacy 上行），这样「提示 + 关面板 + 跳转
 * 新会话」这些宿主副作用只有一处。
 */
import { createBrocaPlugin } from '@broca/features'
import CreateSessionApp from './CreateSessionApp.vue'
import { createWebviewApp } from './platform'
import { createWebviewNavigation } from './platform/navigation'
import { applyVSCodeTheme } from './platform/theme'

applyVSCodeTheme()
const { app, platform } = createWebviewApp(CreateSessionApp)
app.use(
  createBrocaPlugin({
    platform,
    navigation: createWebviewNavigation('chat'),
  }),
)
app.mount('#app')
