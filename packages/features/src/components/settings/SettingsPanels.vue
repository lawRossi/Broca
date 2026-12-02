<script setup lang="ts">
/**
 * 设置页 Tab 容器（Web / VS Code 共用）。
 *
 * 顺序对齐 `main` 分支 web 版设置页：基础配置 → LLM 配置 → 工具权限 → MCP 配置；
 * 末尾追加「客户端」，存放平台本地偏好（主题 / 显示模式 / 字体大小 / 连接地址），
 * 这些配置属于客户端本地，不在服务端 configs.json 中。
 */
import { ref } from 'vue'
import type { GeneralConfig, LLMWireConfig, McpConfig, ToolPermissionConfig } from '@broca/protocol'
import { UiTabPane, UiTabs } from '@broca/ui'
import type { DisplayMode } from '../../stores/preferences.ts'
import type { SettingsPanel } from './panels.ts'
import type { ExtensionSettingsRow } from '../../extensions/state'
import ClientConfigPanel from './ClientConfigPanel.vue'
import GeneralConfigPanel from './GeneralConfigPanel.vue'
import LLMConfigPanel from './LLMConfigPanel.vue'
import ToolPermissionPanel from './ToolPermissionPanel.vue'
import McpConfigPanel from './McpConfigPanel.vue'
import ExtensionsPanel from './ExtensionsPanel.vue'

withDefaults(
  defineProps<{
    general: GeneralConfig
    llm: LLMWireConfig
    toolPermission: ToolPermissionConfig
    mcp: McpConfig
    displayMode?: DisplayMode
    serverUrl?: string
    wsUrl?: string
    saving?: boolean
    /** Task 5.2 — 扩展列表由宿主注入（内置 + 外部，含实时状态）。 */
    extensions?: readonly ExtensionSettingsRow[]
    extensionsBusy?: boolean
  }>(),
  { displayMode: 'detail', serverUrl: '', wsUrl: '', saving: false, extensions: () => [], extensionsBusy: false },
)

const emit = defineEmits<{
  save: [panel: SettingsPanel, value: unknown]
  /** 扩展启停不走 `save`：它写的是 `extensions.json`，不是 `configs.json`。 */
  toggleExtension: [id: string, enabled: boolean]
  reloadExtensions: []
  /** Task 2.4 — 「配置」按钮：打开该扩展的 `configs.json` 编辑器（状态在绑定层）。 */
  openExtensionConfig: [id: string]
}>()

const active = ref('general')
</script>

<template>
  <div class="broca-settings" data-testid="settings-panels">
    <UiTabs v-model="active">
      <UiTabPane name="general" label="基础配置">
        <slot name="general-extra" />
        <GeneralConfigPanel :model-value="general" :saving="saving" @save="emit('save', 'general', $event)">
          <template #general-extra="scope"><slot name="general-extra" v-bind="scope" /></template>
        </GeneralConfigPanel>
      </UiTabPane>
      <UiTabPane name="llm" label="LLM 配置">
        <slot name="llm-extra" />
        <LLMConfigPanel :model-value="llm" :saving="saving" @save="emit('save', 'llm', $event)">
          <template #llm-extra="scope"><slot name="llm-extra" v-bind="scope" /></template>
        </LLMConfigPanel>
      </UiTabPane>
      <UiTabPane name="toolPermission" label="工具权限">
        <slot name="toolPermission-extra" />
        <ToolPermissionPanel
          :model-value="toolPermission"
          :saving="saving"
          @save="emit('save', 'toolPermission', $event)"
        >
          <template #toolPermission-extra="scope"><slot name="toolPermission-extra" v-bind="scope" /></template>
        </ToolPermissionPanel>
      </UiTabPane>
      <UiTabPane name="mcp" label="MCP 配置">
        <slot name="mcp-extra" />
        <McpConfigPanel :model-value="mcp" :saving="saving" @save="emit('save', 'mcp', $event)">
          <template #mcp-extra="scope"><slot name="mcp-extra" v-bind="scope" /></template>
        </McpConfigPanel>
      </UiTabPane>
      <UiTabPane name="client" label="客户端">
        <slot name="client-extra" />
        <ClientConfigPanel
          :display-mode="displayMode"
          :server-url="serverUrl"
          :ws-url="wsUrl"
          :saving="saving"
          @save="emit('save', 'client', $event)"
        >
          <template #client-extra="scope"><slot name="client-extra" v-bind="scope" /></template>
        </ClientConfigPanel>
      </UiTabPane>
      <UiTabPane name="extensions" label="扩展">
        <slot name="extensions-extra" />
        <ExtensionsPanel
          :extensions="extensions"
          :busy="extensionsBusy"
          @toggle="(id, enabled) => emit('toggleExtension', id, enabled)"
          @reload="emit('reloadExtensions')"
          @config="(id) => emit('openExtensionConfig', id)"
        />
      </UiTabPane>
    </UiTabs>
  </div>
</template>

<style scoped>
.broca-settings :deep(.ui-tabs__list) {
  gap: var(--broca-space-1);
  border-bottom: 1px solid var(--broca-color-border);
  margin-bottom: var(--broca-space-4);
}
.broca-settings :deep(.ui-tabs__list button) {
  padding: var(--broca-space-2) var(--broca-space-3);
  font-size: var(--broca-text-sm, 0.875rem);
}
</style>
