<script setup lang="ts">
/**
 * Task 4.2 — thin VS Code settings shell（独立设置面板 `config.html`）。
 *
 * 面板、字段映射与协议调用全在共享 `SettingsWorkspace` + `useSettingsWorkspace`；
 * 这里只剩两处平台差异：连接地址写进扩展的 `broca.*` 设置、返回聊天发导航意图。
 *
 * 与聊天面板内的设置屏（`App.vue`）同构 —— 收口前两处各写一份 `saveSettings`
 * 5 分支 switch 与 4 个 config computed，新增面板时容易只接一边。
 */
import { inject } from 'vue'
import {
  BrocaNavigationKey,
  SettingsWorkspace,
  useSettingsWorkspace,
  type ClientPreferences,
  type NavigationPort,
} from '@broca/features'
import { UiButton, UiConfirmHost, UiToastHost } from '@broca/ui'
import { saveConnectionConfig } from './platform/localConfig'
import { getInitialData } from './platform/vscodeApi'

const navigation = inject<NavigationPort | null>(BrocaNavigationKey, null)
const initial = getInitialData()

const settingsWorkspace = useSettingsWorkspace({
  // 独立设置面板没有 chat store：显示模式只落本地偏好（`settings.displayMode`）。
  serverUrl: () => initial?.serverUrl ?? '',
  wsUrl: () => initial?.wsUrl ?? '',
  onClientPreferences: async (prefs: ClientPreferences) => {
    if (prefs.serverUrl === undefined && prefs.wsUrl === undefined) return
    try {
      await saveConnectionConfig({ serverUrl: prefs.serverUrl ?? '', wsUrl: prefs.wsUrl ?? '' })
    } catch (error) {
      // 文案由宿主给（写 IDE 配置失败 ≠ 显示模式保存失败），本层负责「失败不报成功」。
      throw new Error(`连接地址保存失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },
  onNavigate: () => {
    navigation?.navigate({ screen: 'chat' })
  },
})

function backToChat(): void {
  navigation?.navigate({ screen: 'chat' })
}
</script>

<template>
  <!-- 页面留白与 Web 的 `.broca-view` 对齐（`padding: var(--broca-space-3)`）：
       `shell/documentShell.css` 把 body padding 清零以修「两侧黑边」，留白改由宿主页面负责。 -->
  <div class="broca-vscode-page">
    <SettingsWorkspace v-bind="settingsWorkspace.workspaceProps" v-on="settingsWorkspace.workspaceHandlers">
      <template #settings-header>
        <UiButton size="small" data-testid="vscode-settings-back-to-chat" @click="backToChat">Open chat</UiButton>
      </template>
    </SettingsWorkspace>
  </div>
  <UiToastHost />
  <UiConfirmHost />
</template>

<style>
.broca-vscode-page {
  padding: var(--broca-space-3);
}
</style>
