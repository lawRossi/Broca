<script setup lang="ts">
/**
 * 编排执行详情抽屉（对齐 main 分支 `views/Crews.vue` 的 `el-drawer` 详情面板）。
 * 基本信息 + 阶段进度 DAG + 执行结果 JSON。纯展示，关闭只 emit。
 */
import { computed } from 'vue'
import type { CrewExecution } from '@broca/protocol'
import { UiDrawer, UiIcon } from '@broca/ui'
import { executionDuration, formatDateTime, orchestratorLabel, shortId } from './crewModel.ts'
import CrewProgressDag from './CrewProgressDag.vue'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    execution?: CrewExecution | null
    loading?: boolean
  }>(),
  { execution: null, loading: false },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  close: []
}>()

const title = computed(() => props.execution?.crew_name || '编排详情')
const resultText = computed(() => {
  if (!props.execution?.result) return ''
  return JSON.stringify(props.execution.result, null, 2)
})
</script>

<template>
  <UiDrawer
    :model-value="modelValue"
    :title="title"
    size="520px"
    @update:model-value="emit('update:modelValue', $event)"
    @close="emit('close')"
  >
    <div v-if="execution" class="broca-crew-detail" data-testid="crew-detail-drawer">
      <dl class="broca-crew-detail__grid">
        <div class="broca-crew-detail__field">
          <dt>执行 ID</dt>
          <dd class="broca-crew-detail__mono" data-testid="crew-detail-execution-id">{{ execution.execution_id }}</dd>
        </div>
        <div class="broca-crew-detail__field">
          <dt>Session</dt>
          <dd class="broca-crew-detail__mono">{{ execution.session_id }}</dd>
        </div>
        <div class="broca-crew-detail__field">
          <dt>编排器</dt>
          <dd>{{ orchestratorLabel(execution.orchestrator_type) }}</dd>
        </div>
        <div class="broca-crew-detail__field">
          <dt>Agent 数量</dt>
          <dd>{{ execution.agent_count }}</dd>
        </div>
        <div class="broca-crew-detail__field">
          <dt>创建时间</dt>
          <dd>{{ formatDateTime(execution.created_at) }}</dd>
        </div>
        <div class="broca-crew-detail__field">
          <dt>耗时</dt>
          <dd data-testid="crew-detail-duration">{{ executionDuration(execution) }}</dd>
        </div>
      </dl>

      <section class="broca-crew-detail__panel">
        <h3 class="broca-crew-detail__panel-title">执行进度</h3>
        <div class="broca-crew-detail__panel-body">
          <CrewProgressDag
            :phases="execution.phases ?? []"
            :status="execution.status"
            :orchestrator-type="execution.orchestrator_type"
            :progress="execution.progress"
            :phases-total="execution.phases_total"
            :test-id="`crew-detail-dag-${shortId(execution.execution_id)}`"
          />
        </div>
      </section>

      <section v-if="resultText" class="broca-crew-detail__panel">
        <h3 class="broca-crew-detail__panel-title">执行结果</h3>
        <pre class="broca-crew-detail__result" data-testid="crew-detail-result">{{ resultText }}</pre>
      </section>
    </div>

    <div v-else class="broca-crew-detail__loading" data-testid="crew-detail-loading">
      <UiIcon name="Refresh" :size="28" spin />
      <p>加载中…</p>
    </div>
  </UiDrawer>
</template>

<style scoped>
.broca-crew-detail {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-crew-detail__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--broca-space-3);
  margin: 0;
  padding: var(--broca-space-3);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface-raised);
}
.broca-crew-detail__field {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  min-width: 0;
}
.broca-crew-detail__field dt {
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-xs);
}
.broca-crew-detail__field dd {
  margin: 0;
  font-size: var(--broca-text-sm);
  word-break: break-all;
}
.broca-crew-detail__mono {
  font-family: var(--broca-font-mono);
  font-size: var(--broca-text-xs);
}
.broca-crew-detail__panel {
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
  overflow: hidden;
}
.broca-crew-detail__panel-title {
  margin: 0;
  padding: var(--broca-space-2) var(--broca-space-3);
  font-size: var(--broca-text-sm);
  font-weight: 600;
  background: var(--broca-color-surface-raised);
  border-bottom: 1px solid var(--broca-color-border);
}
.broca-crew-detail__panel-body {
  padding: var(--broca-space-3);
}
.broca-crew-detail__result {
  margin: 0;
  padding: var(--broca-space-3);
  max-height: 16rem;
  overflow: auto;
  font-family: var(--broca-font-mono);
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
.broca-crew-detail__loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--broca-space-2);
  padding: var(--broca-space-8) 0;
  color: var(--broca-color-fg-muted);
}
@media (max-width: 640px) {
  .broca-crew-detail__grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
