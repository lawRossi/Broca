<script setup lang="ts">
/**
 * 执行记录 Tab（对齐 main 分支 `views/Crews.vue` 的「执行记录」页签）：
 * 筛选卡（状态 / 会话标记 / 总数）+ 卡片列表 + 加载中 / 空态。
 */
import { computed } from 'vue'
import type { CrewExecution } from '@broca/protocol'
import { UiIcon, UiSelect, UiTag } from '@broca/ui'
import { shortId } from './crewModel.ts'
import CrewExecutionCard from './CrewExecutionCard.vue'

const props = withDefaults(
  defineProps<{
    executions: readonly CrewExecution[]
    loading?: boolean
    total?: number
    statusFilter?: string
    sessionFilter?: string
    selectedId?: string
  }>(),
  {
    loading: false,
    total: 0,
    statusFilter: '',
    sessionFilter: '',
    selectedId: '',
  },
)

const emit = defineEmits<{
  'update:statusFilter': [value: string]
  clearSession: []
  open: [executionId: string]
  openChat: [execution: CrewExecution]
  abort: [executionId: string]
  delete: [executionId: string]
}>()

const statusOptions = [
  { label: '全部状态', value: '', disabled: false },
  { label: '待执行', value: 'pending', disabled: false },
  { label: '运行中', value: 'running', disabled: false },
  { label: '已完成', value: 'completed', disabled: false },
  { label: '已失败', value: 'failed', disabled: false },
  { label: '已中止', value: 'aborted', disabled: false },
]

function onStatus(value: unknown): void {
  emit('update:statusFilter', typeof value === 'string' ? value : '')
}

const totalCount = computed(() => props.total || props.executions.length)
</script>

<template>
  <section class="broca-crew-executions" data-testid="crew-execution-list">
    <div class="broca-crew-executions__filters">
      <UiSelect
        class="broca-crew-executions__status"
        :model-value="statusFilter"
        :options="statusOptions"
        placeholder="执行状态"
        clearable
        data-testid="crew-status-filter"
        @update:model-value="onStatus"
      />
      <UiTag
        v-if="sessionFilter"
        type="info"
        size="small"
        effect="plain"
        closable
        data-testid="crew-session-tag"
        @close="emit('clearSession')"
        >会话: {{ shortId(sessionFilter, 8) }}</UiTag
      >
      <span class="broca-crew-executions__total" data-testid="crew-execution-total">共 {{ totalCount }} 条记录</span>
    </div>

    <p v-if="loading" class="broca-crew-executions__state" role="status" data-testid="crew-execution-loading">
      加载中…
    </p>

    <div v-else-if="executions.length" class="broca-crew-executions__list">
      <CrewExecutionCard
        v-for="execution in executions"
        :key="execution.execution_id"
        :execution="execution"
        :selected="execution.execution_id === selectedId"
        @open="emit('open', $event)"
        @open-chat="emit('openChat', $event)"
        @abort="emit('abort', $event)"
        @delete="emit('delete', $event)"
      />
    </div>

    <div v-else class="broca-crew-executions__state" data-testid="crew-execution-empty">
      <UiIcon name="Connection" :size="36" />
      <p class="broca-crew-executions__empty-title">暂无编排执行记录</p>
      <p class="broca-crew-executions__empty-hint">切换到「已有编排」Tab 查看已有配置，或点击「新建编排」创建新任务</p>
    </div>
  </section>
</template>

<style scoped>
.broca-crew-executions {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-crew-executions__filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--broca-space-3);
  padding: var(--broca-space-3);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
}
.broca-crew-executions__status {
  min-width: 9rem;
}
.broca-crew-executions__total {
  margin-left: auto;
  font-size: var(--broca-text-sm);
  color: var(--broca-color-fg-muted);
}
.broca-crew-executions__list {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
}
.broca-crew-executions__state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--broca-space-2);
  padding: var(--broca-space-8) var(--broca-space-4);
  text-align: center;
  color: var(--broca-color-fg-muted);
}
.broca-crew-executions__empty-title {
  margin: 0;
  font-size: var(--broca-text-base);
}
.broca-crew-executions__empty-hint {
  margin: 0;
  font-size: var(--broca-text-sm);
}
@media (max-width: 640px) {
  .broca-crew-executions__status {
    width: 100%;
  }
  .broca-crew-executions__total {
    width: 100%;
    margin-left: 0;
    text-align: right;
  }
}
</style>
