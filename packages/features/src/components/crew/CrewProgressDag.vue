<script setup lang="ts">
/**
 * 编排执行进度 DAG（对齐 main 分支 `components/CrewProgressDag.vue`）。
 *
 * 纯展示：整体进度卡 + 拓扑类型 + 阶段时间线（状态/agents/错误/步骤序号）。
 * 不读 store、不读路由，也不感知宿主。
 */
import { computed } from 'vue'
import type { ExecutionStatus, PhaseResult } from '@broca/protocol'
import { UiIcon, UiProgress, UiTag } from '@broca/ui'
import {
  crewStatusMeta,
  executionProgress,
  orchestratorLabel,
  phaseStatusMeta,
  phaseStepLabel,
  progressStatus,
} from './crewModel.ts'

const props = withDefaults(
  defineProps<{
    phases?: readonly PhaseResult[]
    status: ExecutionStatus | string
    orchestratorType?: string
    progress?: number
    phasesTotal?: number
    testId?: string
  }>(),
  {
    phases: () => [],
    orchestratorType: '',
    progress: undefined,
    phasesTotal: undefined,
    testId: 'crew-progress-dag',
  },
)

const statusMeta = computed(() => crewStatusMeta(props.status))
const percent = computed(() => executionProgress({ progress: props.progress, phases: [...props.phases] }))
const barStatus = computed(() => progressStatus(props.status))
const statusIcon = computed(() => {
  if (props.status === 'completed') return 'CircleCheck' as const
  if (props.status === 'running') return 'Loading' as const
  if (props.status === 'failed' || props.status === 'aborted') return 'CircleClose' as const
  return 'Clock' as const
})
</script>

<template>
  <section class="broca-crew-dag" :data-testid="testId">
    <div class="broca-crew-dag__overall">
      <div class="broca-crew-dag__overall-head">
        <span class="broca-crew-dag__overall-status">
          <UiIcon :name="statusIcon" :size="18" :spin="status === 'running'" />
          <span>执行状态: {{ statusMeta.label }}</span>
        </span>
        <span class="broca-crew-dag__overall-percent">{{ percent }}%</span>
      </div>
      <UiProgress :percentage="percent" :status="barStatus" :stroke-width="8" :show-text="false" label="编排执行进度" />
    </div>

    <p v-if="orchestratorType" class="broca-crew-dag__topology" data-testid="crew-dag-orchestrator">
      <UiIcon name="Connection" :size="16" />
      <span>拓扑类型: {{ orchestratorLabel(orchestratorType) }}</span>
    </p>

    <ol v-if="phases.length" class="broca-crew-dag__phases">
      <li
        v-for="(phase, index) in phases"
        :key="`${index}-${phase.name}`"
        class="broca-crew-dag__phase"
        :data-status="phase.status"
        data-testid="crew-phase-item"
      >
        <span class="broca-crew-dag__node" aria-hidden="true" />
        <div class="broca-crew-dag__card">
          <div class="broca-crew-dag__card-head">
            <span class="broca-crew-dag__name">{{ phase.name }}</span>
            <UiTag size="small" :type="phaseStatusMeta(phase.status).tone">{{ phase.status }}</UiTag>
          </div>
          <div v-if="phase.agents?.length" class="broca-crew-dag__agents">
            <UiTag
              v-for="agent in phase.agents"
              :key="agent"
              size="small"
              effect="plain"
              :type="phaseStatusMeta(phase.status).tone"
              >{{ agent }}</UiTag
            >
          </div>
          <p v-if="phase.error" class="broca-crew-dag__error" role="alert" data-testid="crew-phase-error">
            {{ phase.error }}
          </p>
          <span class="broca-crew-dag__step">{{ phaseStepLabel(index, phases.length, phasesTotal) }}</span>
        </div>
      </li>
    </ol>

    <p v-else class="broca-crew-dag__empty" data-testid="crew-progress-empty">暂无阶段信息</p>
  </section>
</template>

<style scoped>
.broca-crew-dag {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-crew-dag__overall {
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
  padding: var(--broca-space-3);
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
}
.broca-crew-dag__overall-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-2);
}
.broca-crew-dag__overall-status {
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-2);
  font-weight: 600;
}
.broca-crew-dag__overall-percent {
  font-size: var(--broca-text-sm);
  color: var(--broca-color-fg-muted);
}
.broca-crew-dag__topology {
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-2);
  margin: 0;
  font-size: var(--broca-text-sm);
  color: var(--broca-color-fg-muted);
}
.broca-crew-dag__phases {
  list-style: none;
  margin: 0;
  padding: 0 0 0 var(--broca-space-4);
  border-left: 2px solid var(--broca-color-border);
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-crew-dag__phase {
  position: relative;
}
.broca-crew-dag__node {
  position: absolute;
  left: calc(-1 * var(--broca-space-4) - 6px);
  top: var(--broca-space-3);
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--broca-color-fg-muted);
}
.broca-crew-dag__phase[data-status='completed'] .broca-crew-dag__node {
  background: var(--broca-color-success);
}
.broca-crew-dag__phase[data-status='running'] .broca-crew-dag__node {
  background: var(--broca-color-primary);
}
.broca-crew-dag__phase[data-status='failed'] .broca-crew-dag__node {
  background: var(--broca-color-danger);
}
.broca-crew-dag__card {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  padding: var(--broca-space-2) var(--broca-space-3);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
}
.broca-crew-dag__card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-2);
}
.broca-crew-dag__name {
  font-weight: 600;
}
.broca-crew-dag__agents {
  display: flex;
  flex-wrap: wrap;
  gap: var(--broca-space-1);
}
.broca-crew-dag__error {
  margin: 0;
  padding: var(--broca-space-1) var(--broca-space-2);
  border-radius: var(--broca-radius-sm);
  background: var(--broca-color-surface-raised);
  color: var(--broca-color-danger);
  font-size: var(--broca-text-xs);
  white-space: pre-wrap;
}
.broca-crew-dag__step {
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
.broca-crew-dag__empty {
  margin: 0;
  padding: var(--broca-space-4);
  text-align: center;
  color: var(--broca-color-fg-muted);
}
@media (max-width: 640px) {
  .broca-crew-dag__overall-status {
    font-size: var(--broca-text-sm);
  }
}
</style>
