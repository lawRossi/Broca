<script setup lang="ts">
/**
 * 编排管理屏幕（`ScreenName: 'crew'`）。
 *
 * 结构与交互对齐 `main` 分支 web 版 `views/Crews.vue`：页头（图标 + 标题 + 副标题 +
 * 会话摘要 + 新建编排 / 刷新）→ 两个页签（执行记录 / 已有编排）→ 详情抽屉 → 配置编辑器。
 *
 * 哑视图约定：数据来自 props，交互只 emit 意图；状态与副作用由宿主经
 * `useCrewWorkspace()` 注入（`v-bind="props" v-on="handlers"`）。
 */
import { computed, ref } from 'vue'
import { UiButton, UiIcon, UiTag, UiTabs, UiTabPane } from '@broca/ui'
import type { CrewConfigFile, CrewExecution } from '@broca/protocol'
import type { NavigationPort } from '../navigation'
import { useScreenNavigation } from './navigation'
import { shortId } from '../components/crew/crewModel.ts'
import type { CrewSessionOption, CrewYamlSavePayload, CrewYamlSubmitPayload } from '../components/crew/crewModel.ts'
import { CREW_TEMPLATES, type CrewTemplate } from '../components/crew/crewTemplates.ts'
import CrewConfigList from '../components/crew/CrewConfigList.vue'
import CrewDetailDrawer from '../components/crew/CrewDetailDrawer.vue'
import CrewExecutionList from '../components/crew/CrewExecutionList.vue'
import CrewYamlEditor from '../components/crew/CrewYamlEditor.vue'

const props = withDefaults(
  defineProps<{
    sessionId?: string
    workspace?: string
    executions?: readonly CrewExecution[]
    executionsLoading?: boolean
    executionsTotal?: number
    statusFilter?: string
    selectedExecutionId?: string
    configFiles?: readonly CrewConfigFile[]
    configFilesLoading?: boolean
    executingFile?: string
    sessionExecuting?: boolean
    detail?: CrewExecution | null
    detailVisible?: boolean
    detailLoading?: boolean
    yamlVisible?: boolean
    yamlContent?: string
    yamlErrors?: readonly string[]
    yamlValidating?: boolean
    yamlSaving?: boolean
    yamlSubmitting?: boolean
    yamlFilename?: string
    sessionOptions?: readonly CrewSessionOption[]
    templates?: readonly CrewTemplate[]
    openFileEnabled?: boolean
    /** 宿主是否有可返回的聊天页（Web 为 true；VS Code 编排面板为独立面板，默认 false）。 */
    showBackToChat?: boolean
    mobile?: boolean
    navigation?: NavigationPort | null
  }>(),
  {
    sessionId: '',
    workspace: '',
    executions: () => [],
    executionsLoading: false,
    executionsTotal: 0,
    statusFilter: '',
    selectedExecutionId: '',
    configFiles: () => [],
    configFilesLoading: false,
    executingFile: '',
    sessionExecuting: false,
    detail: null,
    detailVisible: false,
    detailLoading: false,
    yamlVisible: false,
    yamlContent: '',
    yamlErrors: () => [],
    yamlValidating: false,
    yamlSaving: false,
    yamlSubmitting: false,
    yamlFilename: '',
    sessionOptions: () => [],
    templates: () => CREW_TEMPLATES,
    openFileEnabled: false,
    showBackToChat: false,
    mobile: false,
    navigation: undefined,
  },
)

const emit = defineEmits<{
  navigate: [ref: { screen: string; params?: Record<string, string | number | boolean | undefined> }]
  'update:statusFilter': [value: string]
  clearSession: []
  refresh: [tab: 'executions' | 'configs']
  open: [executionId: string]
  openChat: [execution: CrewExecution]
  abort: [executionId: string]
  delete: [executionId: string]
  closeDetail: []
  editConfig: [config: CrewConfigFile]
  executeConfig: [config: CrewConfigFile]
  openConfigFile: [path: string]
  openEditor: []
  closeEditor: []
  'update:yaml': [value: string]
  validate: []
  save: [payload: CrewYamlSavePayload]
  submit: [payload: CrewYamlSubmitPayload]
  loadConfig: [filename: string]
  'update:sessionId': [value: string]
}>()

const nav = useScreenNavigation(emit, props.navigation)

const activeTab = ref<'executions' | 'configs'>('executions')

const refreshing = computed(() =>
  activeTab.value === 'executions' ? props.executionsLoading : props.configFilesLoading,
)

function refresh(): void {
  emit('refresh', activeTab.value)
}

function backToChat(): void {
  nav.go('chat', props.sessionId ? { session_id: props.sessionId } : undefined)
}
</script>

<template>
  <section class="broca-crew" :class="{ 'broca-crew--mobile': mobile }" data-testid="crew-workspace">
    <header class="broca-crew__header">
      <div class="broca-crew__title">
        <UiIcon class="broca-crew__icon" name="Connection" :size="20" />
        <h1>编排管理</h1>
        <UiTag type="info" size="small" effect="plain" class="broca-crew__subtitle"> Multi-Agent Orchestration </UiTag>
        <span v-if="sessionId" class="broca-crew__session" data-testid="crew-session-id">{{ shortId(sessionId) }}</span>
      </div>
      <div class="broca-crew__actions">
        <UiButton
          v-if="activeTab === 'configs'"
          size="small"
          type="primary"
          data-testid="crew-open-editor"
          @click="emit('openEditor')"
          >新建编排</UiButton
        >
        <UiButton size="small" :loading="refreshing" data-testid="crew-refresh" @click="refresh">刷新</UiButton>
        <UiButton v-if="showBackToChat" size="small" data-testid="crew-back-to-chat" @click="backToChat">
          返回聊天
        </UiButton>
      </div>
    </header>

    <UiTabs
      class="broca-crew__tabs"
      :model-value="activeTab"
      @update:model-value="activeTab = $event === 'configs' ? 'configs' : 'executions'"
    >
      <UiTabPane name="executions" label="执行记录" />
      <UiTabPane name="configs" label="已有编排" />
    </UiTabs>

    <div class="broca-crew__toolbar" data-testid="crew-toolbar"><slot name="crew-toolbar" /></div>

    <CrewExecutionList
      v-if="activeTab === 'executions'"
      :executions="executions"
      :loading="executionsLoading"
      :total="executionsTotal"
      :status-filter="statusFilter"
      :session-filter="sessionId"
      :selected-id="selectedExecutionId"
      @update:status-filter="emit('update:statusFilter', $event)"
      @clear-session="emit('clearSession')"
      @open="emit('open', $event)"
      @open-chat="emit('openChat', $event)"
      @abort="emit('abort', $event)"
      @delete="emit('delete', $event)"
    />

    <CrewConfigList
      v-else
      :configs="configFiles"
      :loading="configFilesLoading"
      :workspace="workspace"
      :session-id="sessionId"
      :executing-file="executingFile"
      :session-executing="sessionExecuting"
      :open-file-enabled="openFileEnabled"
      @edit="emit('editConfig', $event)"
      @execute="emit('executeConfig', $event)"
      @open-file="emit('openConfigFile', $event)"
    />

    <CrewDetailDrawer
      :model-value="detailVisible"
      :execution="detail"
      :loading="detailLoading"
      @update:model-value="emit('closeDetail')"
      @close="emit('closeDetail')"
    />

    <CrewYamlEditor
      v-if="yamlVisible"
      :model-value="yamlVisible"
      :yaml="yamlContent"
      :errors="yamlErrors"
      :validating="yamlValidating"
      :saving="yamlSaving"
      :submitting="yamlSubmitting"
      :templates="templates"
      :config-files="configFiles"
      :session-id="sessionId"
      :session-options="sessionOptions"
      :filename="yamlFilename"
      :mobile="mobile"
      @update:model-value="emit('closeEditor')"
      @update:yaml="emit('update:yaml', $event)"
      @update:session-id="emit('update:sessionId', $event)"
      @validate="emit('validate')"
      @save="emit('save', $event)"
      @submit="emit('submit', $event)"
      @load-config="emit('loadConfig', $event)"
      @close="emit('closeEditor')"
    />
  </section>
</template>

<style scoped>
.broca-crew {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-crew__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--broca-space-2);
  padding-bottom: var(--broca-space-2);
  border-bottom: 1px solid var(--broca-color-border);
}
.broca-crew__title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--broca-space-2);
  min-width: 0;
}
.broca-crew__title h1 {
  margin: 0;
  font-size: var(--broca-text-xl);
  font-weight: 600;
}
.broca-crew__icon {
  color: var(--broca-color-primary);
}
.broca-crew__session {
  font-family: var(--broca-font-mono);
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
  padding: 0 var(--broca-space-2);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-full);
}
.broca-crew__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--broca-space-2);
}
.broca-crew__toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: var(--broca-space-2);
}
.broca-crew__toolbar:empty {
  display: none;
}
@media (max-width: 640px) {
  .broca-crew__subtitle {
    display: none;
  }
  .broca-crew__actions :deep(.ui-button) {
    flex: 1 1 auto;
  }
}
</style>
