<script setup lang="ts">
/**
 * 单条编排执行记录卡片（对齐 main 分支 `views/Crews.vue` 的执行卡片）。
 * 纯展示：点击卡片 emit `open`，操作按钮 `@click.stop` 避免同时打开详情。
 */
import { computed } from 'vue'
import type { CrewExecution } from '@broca/protocol'
import { UiButton, UiIcon, UiProgress, UiTag } from '@broca/ui'
import {
  crewStatusMeta,
  executionDuration,
  executionProgress,
  formatDateTime,
  orchestratorLabel,
  progressStatus,
  shortId,
} from './crewModel.ts'

const props = withDefaults(
  defineProps<{
    execution: CrewExecution
    selected?: boolean
  }>(),
  { selected: false },
)

const emit = defineEmits<{
  open: [executionId: string]
  openChat: [execution: CrewExecution]
  abort: [executionId: string]
  delete: [executionId: string]
}>()

const statusMeta = computed(() => crewStatusMeta(props.execution.status))
const percent = computed(() => executionProgress(props.execution))
const barStatus = computed(() => progressStatus(props.execution.status))
const duration = computed(() => executionDuration(props.execution))
const phasesReported = computed(() => props.execution.phases?.length ?? 0)
</script>

<template>
  <article
    class="broca-crew-card"
    :class="{ 'broca-crew-card--selected': selected }"
    :data-status="execution.status"
    data-testid="crew-execution-card"
    role="button"
    tabindex="0"
    @click="emit('open', execution.execution_id)"
    @keydown.enter="emit('open', execution.execution_id)"
  >
    <header class="broca-crew-card__head">
      <UiTag :type="statusMeta.tone" size="small" effect="dark" data-testid="crew-execution-status">{{
        statusMeta.label
      }}</UiTag>
      <h3 class="broca-crew-card__name">{{ execution.crew_name }}</h3>
      <UiTag size="small" effect="plain" type="info">{{ orchestratorLabel(execution.orchestrator_type) }}</UiTag>
      <span class="broca-crew-card__id">{{ shortId(execution.execution_id) }}</span>
    </header>

    <p class="broca-crew-card__description">{{ execution.description || '无描述' }}</p>

    <div class="broca-crew-card__meta">
      <span>Agent: {{ execution.agent_count }} 个</span>
      <span v-if="execution.phases_total">阶段: {{ phasesReported }}/{{ execution.phases_total }}</span>
      <span>{{ formatDateTime(execution.created_at) }}</span>
      <span v-if="execution.completed_at">耗时: {{ duration }}</span>
    </div>

    <UiProgress
      v-if="phasesReported"
      class="broca-crew-card__progress"
      :percentage="percent"
      :status="barStatus"
      :stroke-width="4"
      :show-text="false"
      :label="`${execution.crew_name} 进度`"
    />

    <footer class="broca-crew-card__actions">
      <UiButton
        size="small"
        type="primary"
        plain
        data-testid="crew-execution-open-chat"
        @click.stop="emit('openChat', execution)"
        >查看聊天日志</UiButton
      >
      <UiButton
        v-if="execution.status === 'running'"
        size="small"
        type="danger"
        plain
        data-testid="crew-execution-abort"
        @click.stop="emit('abort', execution.execution_id)"
        >中止</UiButton
      >
      <UiButton
        size="small"
        type="danger"
        plain
        data-testid="crew-execution-delete"
        @click.stop="emit('delete', execution.execution_id)"
        >删除</UiButton
      >
      <UiIcon v-if="selected" class="broca-crew-card__selected-mark" name="Check" :size="14" />
    </footer>
  </article>
</template>

<style scoped>
.broca-crew-card {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
  padding: var(--broca-space-3);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg);
  background: var(--broca-color-surface);
  cursor: pointer;
  transition: box-shadow var(--broca-transition-fast);
}
@media (hover: hover) {
  .broca-crew-card:hover {
    box-shadow: var(--broca-shadow-md);
  }
}
.broca-crew-card:focus-visible {
  outline: 2px solid var(--broca-color-focus);
  outline-offset: 2px;
}
.broca-crew-card--selected {
  border-color: var(--broca-color-primary);
  background: var(--broca-color-primary-soft);
}
.broca-crew-card__head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--broca-space-2);
}
.broca-crew-card__name {
  margin: 0;
  font-size: var(--broca-text-base);
  font-weight: 600;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-crew-card__id {
  margin-left: auto;
  font-family: var(--broca-font-mono);
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
.broca-crew-card__description {
  margin: 0;
  font-size: var(--broca-text-sm);
  color: var(--broca-color-fg-muted);
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.broca-crew-card__meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--broca-space-3);
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
.broca-crew-card__progress {
  margin-top: var(--broca-space-1);
}
.broca-crew-card__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--broca-space-2);
  padding-top: var(--broca-space-2);
  border-top: 1px solid var(--broca-color-border);
}
.broca-crew-card__selected-mark {
  margin-left: auto;
  color: var(--broca-color-primary);
}
@media (max-width: 640px) {
  .broca-crew-card__actions :deep(.ui-button) {
    flex: 1 1 auto;
  }
}
</style>
