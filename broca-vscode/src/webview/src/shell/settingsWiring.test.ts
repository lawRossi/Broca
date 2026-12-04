/**
 * 设置屏接线守卫（VS Code 两个 webview 入口）。
 *
 * 回归背景：设置页的面板是共享的（`SettingsWorkspace`），但接线原先在
 * `App.vue`（面板内设置屏）与 `ConfigApp.vue`（独立设置面板）里各写一份：
 * 4 个 config computed、4 次 `fetch*`、`saveSettings` 的 5 分支 switch、
 * 各自一份 `saveClientPreferences`。于是：
 *   - `App.vue` 只在面板启动时拉过一次配置，切进设置屏看到的仍是旧值；
 *   - 「客户端」保存三条不同路径（双写 settings+chat / 只写 chat / 只写全局偏好）。
 *
 * 现在接线只有一份（`useSettingsWorkspace`），宿主只剩平台差异回调。本文件用源码级
 * 契约断言防止某一端再长出第二份（vscode 项目虽已装 vue 插件，但与
 * `navTargets.test.ts` 保持一致：模板契约走源码正则，行为测试在 features 项目）。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// vitest-setup chdirs the `vscode` project into broca-vscode/ (BROCA_TEST_PROJECT_ROOT).
const source = (file: string) => readFileSync(resolve(process.cwd(), `src/webview/src/${file}`), 'utf8')

describe('settings screen wiring', () => {
  it('两个入口都挂共享绑定层并把 props/handlers 摊到共享屏幕', () => {
    for (const file of ['App.vue', 'ConfigApp.vue']) {
      const code = source(file)
      expect(code).toContain('useSettingsWorkspace(')
      expect(code).toContain('v-bind="settingsWorkspace.workspaceProps"')
      expect(code).toContain('v-on="settingsWorkspace.workspaceHandlers"')
      // 断言归一化：模板属性可能被写成多行。
      expect(code.replace(/\s+/g, ' ')).toContain('<SettingsWorkspace')
    }
  })

  it('不再保留本地 saveSettings / saveClientPreferences 分支表', () => {
    for (const file of ['App.vue', 'ConfigApp.vue']) {
      const code = source(file)
      expect(code).not.toContain('function saveSettings(')
      expect(code).not.toContain("panel === 'general'")
      expect(code).not.toContain('settings.saveGeneralConfig(')
      // 提示文案也归绑定层：宿主只抛错/给错误文案。
      expect(code).not.toContain("platform.feedback.info('客户端设置已保存')")
    }
  })

  it('App.vue 不再自己拉 4 份配置（进屏刷新由绑定层负责）', () => {
    const code = source('App.vue')
    expect(code).not.toContain('settings.fetchGeneralConfig')
    expect(code).not.toContain('settings.fetchLLMConfig')
    expect(code).not.toContain('settings.fetchToolPermission')
    expect(code).not.toContain('settings.fetchMcpConfig')
    // 长驻面板：必须传 active，否则切进设置屏不会补拉。
    expect(code).toContain("active: () => screen.value === 'settings'")
  })

  it('显示模式的权威状态在 chat store（设置屏只代理）', () => {
    const app = source('App.vue')
    expect(app).toContain('displayMode: () => chat.displayMode')
    expect(app).toContain('onDisplayModeChange: (mode) => chat.setDisplayMode(mode)')
    // 独立设置面板没有 chat store：不接管显示模式，只落本地偏好。
    expect(source('ConfigApp.vue')).not.toContain('onDisplayModeChange')
  })

  it('扩展 tab 的启停只在「面板内设置屏」接线（Task 5.2）', () => {
    const app = source('App.vue')
    // 列表/状态来自扩展宿主，启停走共享实现 —— 宿主只剩「防御性提示需重启（仅老后端 /
    // 多 worker 走得到，逐进程后端恒 false）/ 失败 toast」。
    expect(app).toContain('useExtensionHostOrNull()')
    expect(app).toContain('createExtensionSettingsState({ host: extensionHost, platform })')
    expect(app).toContain('extensions: () => extensionSettings?.rows.value ?? []')
    expect(app).toContain('onToggleExtension:')
    expect(app).toContain('onReloadExtensions:')
    // 独立设置面板（ConfigApp）没有扩展宿主，不得再长一份接线。
    expect(source('ConfigApp.vue')).not.toContain('onToggleExtension')
  })

  it('连接地址只由两个 VS Code 入口写进 IDE 配置（Web 没有该字段）', () => {
    for (const file of ['App.vue', 'ConfigApp.vue']) {
      const code = source(file)
      expect(code).toContain('onClientPreferences')
      expect(code).toContain('saveConnectionConfig({')
    }
  })
})
