<script setup lang="ts">
/**
 * 设置页外壳（Web / VS Code 共用）。
 *
 * 对齐 `main` 分支 web 版 `views/Settings.vue`：顶部标题栏（设置图标 + 标题 +
 * 返回聊天）与最大 80rem 居中的内容区，Tab 与面板由 `SettingsPanels` 提供。
 */
import type { GeneralConfig, LLMWireConfig, McpConfig, ToolPermissionConfig } from '@broca/protocol'
import { UiButton, UiIcon } from '@broca/ui'
import SettingsPanels from '../components/settings/SettingsPanels.vue'
import type { SettingsPanel } from '../components/settings/panels.ts'
import type { ExtensionSettingsRow } from '../extensions/state'
import type { DisplayMode } from '../stores/preferences.ts'
import type { NavigationPort } from '../navigation'
import { useScreenNavigation } from './navigation'

const props = withDefaults(
  defineProps<{
    general: GeneralConfig
    llm: LLMWireConfig
    toolPermission: ToolPermissionConfig
    mcp: McpConfig
    displayMode?: DisplayMode
    serverUrl?: string
    wsUrl?: string
    saving?: boolean
    extensions?: readonly ExtensionSettingsRow[]
    extensionsBusy?: boolean
    navigation?: NavigationPort | null
  }>(),
  {
    displayMode: 'detail',
    serverUrl: '',
    wsUrl: '',
    saving: false,
    extensions: () => [],
    extensionsBusy: false,
    navigation: undefined,
  },
)

const emit = defineEmits<{
  navigate: [ref: { screen: string; params?: Record<string, string | number | boolean | undefined> }]
  save: [panel: SettingsPanel, value: unknown]
  toggleExtension: [id: string, enabled: boolean]
  reloadExtensions: []
}>()

const nav = useScreenNavigation(emit, props.navigation)
</script>

<template>
  <div class="broca-settings-workspace" data-testid="settings-workspace">
    <header class="broca-settings-workspace__header">
      <div class="broca-settings-workspace__title">
        <UiIcon name="Setting" :size="20" class="broca-settings-workspace__icon" />
        <h1>设置</h1>
      </div>
      <UiButton size="small" data-testid="settings-back" @click="nav.go('chat')">返回会话</UiButton>
    </header>

    <div class="broca-settings-workspace__container">
      <slot name="settings-header" />
      <SettingsPanels
        :general="general"
        :llm="llm"
        :tool-permission="toolPermission"
        :mcp="mcp"
        :display-mode="displayMode"
        :server-url="serverUrl"
        :ws-url="wsUrl"
        :saving="saving"
        :extensions="extensions"
        :extensions-busy="extensionsBusy"
        @save="(panel, value) => emit('save', panel, value)"
        @toggle-extension="(id, enabled) => emit('toggleExtension', id, enabled)"
        @reload-extensions="emit('reloadExtensions')"
      >
        <template #client-extra="scope"><slot name="client-extra" v-bind="scope" /></template>
        <template #general-extra="scope"><slot name="general-extra" v-bind="scope" /></template>
        <template #llm-extra="scope"><slot name="llm-extra" v-bind="scope" /></template>
        <template #toolPermission-extra="scope"><slot name="toolPermission-extra" v-bind="scope" /></template>
        <template #mcp-extra="scope"><slot name="mcp-extra" v-bind="scope" /></template>
        <template #extensions-extra="scope"><slot name="extensions-extra" v-bind="scope" /></template>
      </SettingsPanels>
    </div>
  </div>
</template>

<style scoped>
.broca-settings-workspace {
  min-height: 100%;
  background: var(--broca-color-bg);
}
.broca-settings-workspace__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-3);
  padding: var(--broca-space-3) var(--broca-space-4);
  background: var(--broca-color-surface);
  border-bottom: 1px solid var(--broca-color-border);
}
.broca-settings-workspace__title {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
}
.broca-settings-workspace__title h1 {
  margin: 0;
  font-size: var(--broca-text-xl, 1.25rem);
  font-weight: 700;
  color: var(--broca-color-fg);
}
.broca-settings-workspace__icon {
  color: var(--broca-color-primary);
}
.broca-settings-workspace__container {
  max-width: 80rem;
  margin-inline: auto;
  padding: var(--broca-space-4) var(--broca-space-4) var(--broca-space-8);
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-4);
}
@media (max-width: 640px) {
  .broca-settings-workspace__header {
    padding: var(--broca-space-2) var(--broca-space-3);
  }
  .broca-settings-workspace__container {
    padding: var(--broca-space-3);
  }
}
</style>
