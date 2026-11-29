<script setup lang="ts">
/**
 * 已有编排 Tab（对齐 main 分支 `views/Crews.vue` 的「已有编排」页签）：
 * 当前会话 / 工作空间信息栏 + 配置卡片（编辑 / 执行 / 可选在宿主中打开）+ 加载中 / 空态。
 *
 * VS Code 传 `openFileEnabled` 后，卡片额外提供「打开文件」，由宿主经
 * `HostBridge.openFile` 在编辑器中打开（Web 不传，行为与 main 一致）。
 */
import type { CrewConfigFile } from '@broca/protocol'
import { UiButton, UiIcon, UiTag } from '@broca/ui'
import { formatDateTime, orchestratorLabel, shortId } from './crewModel.ts'

const props = withDefaults(
  defineProps<{
    configs: readonly CrewConfigFile[]
    loading?: boolean
    workspace?: string
    sessionId?: string
    executingFile?: string
    sessionExecuting?: boolean
    openFileEnabled?: boolean
  }>(),
  {
    loading: false,
    workspace: '',
    sessionId: '',
    executingFile: '',
    sessionExecuting: false,
    openFileEnabled: false,
  },
)

const emit = defineEmits<{
  edit: [config: CrewConfigFile]
  execute: [config: CrewConfigFile]
  openFile: [path: string]
}>()

function executeDisabled(config: CrewConfigFile): boolean {
  return props.sessionExecuting && props.executingFile !== config.filename
}
</script>

<template>
  <section class="broca-crew-configs" data-testid="crew-config-list">
    <div class="broca-crew-configs__workspace" data-testid="crew-config-workspace">
      <span class="broca-crew-configs__workspace-label">
        <UiIcon name="FolderOpened" :size="16" />
        当前会话：
      </span>
      <template v-if="sessionId">
        <UiTag type="primary" size="small" effect="plain">{{ shortId(sessionId) }}</UiTag>
        <span v-if="workspace" class="broca-crew-configs__path">
          工作空间: <code>{{ workspace }}</code>
        </span>
        <span v-else class="broca-crew-configs__warn">该会话没有关联的工作空间</span>
      </template>
      <span v-else class="broca-crew-configs__warn">请先选择一个会话（从会话列表或聊天页面进入）</span>
      <span v-if="workspace" class="broca-crew-configs__count">{{ configs.length }} 个配置文件</span>
    </div>

    <p v-if="loading" class="broca-crew-configs__state" role="status" data-testid="crew-config-loading">加载中…</p>

    <div v-else-if="!workspace" class="broca-crew-configs__state" data-testid="crew-config-no-workspace">
      <UiIcon name="FolderOpened" :size="36" />
      <p class="broca-crew-configs__state-title">无法读取编排配置</p>
      <p class="broca-crew-configs__state-hint">当前会话没有关联的工作空间，请选择一个有 workspace 的会话</p>
    </div>

    <div v-else-if="!configs.length" class="broca-crew-configs__state" data-testid="crew-config-empty">
      <UiIcon name="Document" :size="36" />
      <p class="broca-crew-configs__state-title">该工作空间下没有编排配置文件</p>
      <p class="broca-crew-configs__state-hint">
        请在 <code>{{ workspace }}/crew_configs/</code> 目录下创建 .yaml 文件
      </p>
    </div>

    <div v-else class="broca-crew-configs__list">
      <article
        v-for="config in configs"
        :key="config.filename"
        class="broca-crew-configs__card"
        data-testid="crew-config-card"
      >
        <div class="broca-crew-configs__card-main">
          <div class="broca-crew-configs__card-head">
            <h3 class="broca-crew-configs__name">{{ config.name || config.filename }}</h3>
            <UiTag v-if="config.orchestrator_type" size="small" type="info" effect="plain">
              {{ orchestratorLabel(config.orchestrator_type) }}
            </UiTag>
            <UiTag v-if="config.parse_error" size="small" type="danger" data-testid="crew-config-parse-error">
              解析失败
            </UiTag>
          </div>
          <p class="broca-crew-configs__description">{{ config.description || '无描述' }}</p>
          <div class="broca-crew-configs__meta">
            <span class="broca-crew-configs__filename">
              <UiIcon name="Document" :size="12" />
              {{ config.filename }}
            </span>
            <span v-if="config.agent_count > 0">
              Agent: {{ config.agent_count }} 个<template v-if="config.agent_names?.length"
                >（{{ config.agent_names.join(', ') }}）</template
              >
            </span>
            <span>修改: {{ formatDateTime(config.modified_time) }}</span>
          </div>
        </div>

        <div class="broca-crew-configs__actions">
          <UiButton size="small" type="primary" plain data-testid="crew-config-edit" @click="emit('edit', config)">
            编辑
          </UiButton>
          <UiButton
            size="small"
            type="success"
            plain
            :loading="executingFile === config.filename"
            :disabled="executeDisabled(config)"
            data-testid="crew-config-execute"
            @click="emit('execute', config)"
            >执行</UiButton
          >
          <UiButton
            v-if="openFileEnabled"
            size="small"
            data-testid="crew-config-open-file"
            @click="emit('openFile', config.path)"
            >打开文件</UiButton
          >
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.broca-crew-configs {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-crew-configs__workspace {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--broca-space-2);
  padding: var(--broca-space-3);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
  font-size: var(--broca-text-sm);
}
.broca-crew-configs__workspace-label {
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-1);
  color: var(--broca-color-fg-muted);
}
.broca-crew-configs__path {
  color: var(--broca-color-fg-muted);
  word-break: break-all;
}
.broca-crew-configs__path code,
.broca-crew-configs__state code {
  padding: 0 var(--broca-space-1);
  border-radius: var(--broca-radius-sm);
  background: var(--broca-color-code-bg);
  font-family: var(--broca-font-mono);
  font-size: var(--broca-text-xs);
}
.broca-crew-configs__warn {
  color: var(--broca-color-warning);
}
.broca-crew-configs__count {
  margin-left: auto;
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
.broca-crew-configs__list {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
}
.broca-crew-configs__card {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--broca-space-3);
  padding: var(--broca-space-3);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg);
  background: var(--broca-color-surface);
}
.broca-crew-configs__card-main {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  min-width: 0;
  flex: 1 1 16rem;
}
.broca-crew-configs__card-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--broca-space-2);
}
.broca-crew-configs__name {
  margin: 0;
  font-size: var(--broca-text-base);
  font-weight: 600;
}
.broca-crew-configs__description {
  margin: 0;
  font-size: var(--broca-text-sm);
  color: var(--broca-color-fg-muted);
}
.broca-crew-configs__meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--broca-space-3);
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
.broca-crew-configs__filename {
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-1);
}
.broca-crew-configs__actions {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  flex-shrink: 0;
}
.broca-crew-configs__state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--broca-space-2);
  padding: var(--broca-space-8) var(--broca-space-4);
  text-align: center;
  color: var(--broca-color-fg-muted);
}
.broca-crew-configs__state-title {
  margin: 0;
  font-size: var(--broca-text-base);
}
.broca-crew-configs__state-hint {
  margin: 0;
  font-size: var(--broca-text-sm);
}
@media (max-width: 640px) {
  .broca-crew-configs__count {
    width: 100%;
    margin-left: 0;
    text-align: right;
  }
  .broca-crew-configs__actions {
    width: 100%;
  }
  .broca-crew-configs__actions :deep(.ui-button) {
    flex: 1 1 auto;
  }
}
</style>
