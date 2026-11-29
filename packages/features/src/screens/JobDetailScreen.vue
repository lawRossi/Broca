<script setup lang="ts">
/**
 * R3.2 / 前端统一 — 定时任务详情（`ScreenName: 'jobDetail'`）。
 *
 * 对齐 `main` 分支 web 版 `components/JobDetail.vue`：右侧 600px 抽屉，
 * 内含基本信息卡（类型/状态标签、任务 ID、触发规则、执行内容、关联会话、
 * 指定 Agent、创建/下次执行时间）、操作按钮（立即执行 / 暂停 / 恢复 / 删除）
 * 与执行历史（默认 5 条，可展开全部，单条可查看完整输出）。
 *
 * 数据由宿主 `useJobStore()` 提供，本组件只渲染并 emit 意图。
 */
import { computed, ref, watch } from 'vue'
import type { JobDetail, JobExecution } from '@broca/protocol'
import { UiButton, UiDialog, UiDrawer, UiIcon, UiTag } from '@broca/ui'
import type { NavigationPort } from '../navigation'
import { useScreenNavigation } from './navigation'
import { formatLongDate, formatTrigger, jobStatusMeta, jobTypeMeta } from './format.ts'

const props = withDefaults(
  defineProps<{
    detail: JobDetail | null
    loading?: boolean
    visible?: boolean
    executing?: boolean
    navigation?: NavigationPort | null
  }>(),
  { loading: false, visible: true, executing: false, navigation: undefined },
)

const emit = defineEmits<{
  navigate: [ref: { screen: string; params?: Record<string, string | number | boolean | undefined> }]
  close: []
  execute: [jobId: string]
  pause: [jobId: string]
  resume: [jobId: string]
  delete: [jobId: string]
}>()

const nav = useScreenNavigation(emit, props.navigation)

const job = computed(() => props.detail?.job ?? null)
const executions = computed<JobExecution[]>(() => props.detail?.executions ?? [])
const showAllExecutions = ref(false)
const resultVisible = ref(false)
const resultText = ref('')

watch(
  () => props.visible,
  (visible) => {
    if (!visible) {
      showAllExecutions.value = false
      resultVisible.value = false
    }
  },
)

const displayedExecutions = computed(() => (showAllExecutions.value ? executions.value : executions.value.slice(0, 5)))

function close(): void {
  emit('close')
  nav.back()
}

function openResult(execution: JobExecution): void {
  resultText.value = execution.result || '无输出'
  resultVisible.value = true
}
</script>

<template>
  <UiDrawer
    :model-value="visible"
    title="任务详情"
    size="min(600px, 100%)"
    data-testid="job-detail-screen"
    @update:model-value="
      (value: boolean) => {
        if (!value) close()
      }
    "
  >
    <div v-if="loading" class="broca-job-detail__state" role="status" data-testid="job-detail-loading">
      <UiIcon name="Loading" :size="24" spin />
      <span>加载中...</span>
    </div>

    <div v-else-if="!job" class="broca-job-detail__state" data-testid="job-detail-empty">
      <UiIcon name="Bell" :size="44" />
      <p>任务不存在或已被删除</p>
    </div>

    <div v-else class="broca-job-detail">
      <section class="broca-job-detail__info">
        <div class="broca-job-detail__head">
          <span class="broca-job-detail__type-icon" aria-hidden="true">{{ jobTypeMeta(job.job_type).icon }}</span>
          <div class="broca-job-detail__head-text">
            <h2 data-testid="job-detail-name">{{ job.name }}</h2>
            <div class="broca-job-detail__tags">
              <UiTag :type="jobStatusMeta(job.status).tone" size="small">{{ jobStatusMeta(job.status).label }}</UiTag>
              <UiTag type="info" size="small">{{ jobTypeMeta(job.job_type).text }}</UiTag>
            </div>
          </div>
        </div>

        <div class="broca-job-detail__field">
          <span class="broca-job-detail__label">任务ID</span>
          <code class="broca-job-detail__code">{{ job.job_id }}</code>
        </div>

        <div class="broca-job-detail__field">
          <span class="broca-job-detail__label">触发器</span>
          <div class="broca-job-detail__box" data-testid="job-detail-trigger">
            {{ formatTrigger(String(job.trigger_type), job.trigger_config) }}
          </div>
        </div>

        <div class="broca-job-detail__field">
          <span class="broca-job-detail__label">执行内容</span>
          <pre class="broca-job-detail__content" data-testid="job-detail-content">{{ job.content || '无内容' }}</pre>
        </div>

        <dl class="broca-job-detail__grid">
          <div v-if="job.session_id">
            <dt>关联会话</dt>
            <dd>{{ job.session_id }}</dd>
          </div>
          <div v-if="job.agent_id">
            <dt>指定Agent</dt>
            <dd>{{ job.agent_id }}</dd>
          </div>
          <div>
            <dt>创建时间</dt>
            <dd>{{ formatLongDate(job.created_at) }}</dd>
          </div>
          <div>
            <dt>下次执行</dt>
            <dd :class="{ 'is-upcoming': Boolean(job.next_run_time) }" data-testid="job-detail-next-run">
              {{ formatLongDate(job.next_run_time) }}
            </dd>
          </div>
        </dl>
      </section>

      <div class="broca-job-detail__actions">
        <UiButton
          type="primary"
          :loading="executing"
          :disabled="job.status !== 'active'"
          data-testid="job-detail-execute"
          @click="emit('execute', job.job_id)"
          >立即执行</UiButton
        >
        <UiButton
          v-if="job.status === 'active'"
          type="warning"
          data-testid="job-detail-pause"
          @click="emit('pause', job.job_id)"
          >暂停</UiButton
        >
        <UiButton
          v-if="job.status === 'paused'"
          type="success"
          data-testid="job-detail-resume"
          @click="emit('resume', job.job_id)"
          >恢复</UiButton
        >
        <UiButton type="danger" data-testid="job-detail-delete" @click="emit('delete', job.job_id)">删除</UiButton>
        <UiButton size="small" class="broca-job-detail__close" data-testid="job-detail-close" @click="close"
          >关闭</UiButton
        >
      </div>

      <section class="broca-job-detail__executions" data-testid="job-detail-executions">
        <header class="broca-job-detail__section-head">
          <h3>执行历史</h3>
          <UiButton
            v-if="executions.length > 5 && !showAllExecutions"
            link
            type="primary"
            size="small"
            data-testid="job-detail-show-all"
            @click="showAllExecutions = true"
            >查看全部 ({{ executions.length }})</UiButton
          >
        </header>

        <p v-if="displayedExecutions.length === 0" class="broca-job-detail__empty">暂无执行记录</p>

        <div v-else class="broca-job-detail__exec-list">
          <article
            v-for="entry in displayedExecutions"
            :key="entry.execution_id"
            class="broca-job-detail__exec"
            data-testid="job-detail-execution"
          >
            <span class="broca-job-detail__exec-time">{{ formatLongDate(entry.executed_at) }}</span>
            <UiTag :type="entry.success ? 'success' : 'danger'" size="small">{{
              entry.success ? '成功' : '失败'
            }}</UiTag>
            <span class="broca-job-detail__exec-result">{{ entry.result?.substring(0, 100) || '无输出' }}</span>
            <UiButton v-if="entry.result" link type="primary" size="small" @click="openResult(entry)">详情</UiButton>
          </article>
        </div>
      </section>
    </div>

    <UiDialog v-model="resultVisible" title="执行结果" width="600px">
      <pre class="broca-job-detail__result">{{ resultText }}</pre>
      <template #footer>
        <UiButton type="primary" @click="resultVisible = false">关闭</UiButton>
      </template>
    </UiDialog>
  </UiDrawer>
</template>

<style scoped>
.broca-job-detail {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-4);
}
.broca-job-detail__state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--broca-space-2);
  padding: var(--broca-space-10, 2.5rem) 0;
  color: var(--broca-color-fg-muted);
}
.broca-job-detail__state p {
  margin: 0;
}

.broca-job-detail__info {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
  padding: var(--broca-space-4);
  background: var(--broca-color-surface-raised);
  border-radius: var(--broca-radius-lg, 10px);
}
.broca-job-detail__head {
  display: flex;
  gap: var(--broca-space-3);
}
.broca-job-detail__type-icon {
  font-size: 1.25rem;
  line-height: 1.4;
}
.broca-job-detail__head-text {
  min-width: 0;
}
.broca-job-detail__head-text h2 {
  margin: 0 0 var(--broca-space-2);
  font-size: var(--broca-text-base, 1rem);
  font-weight: 700;
  overflow-wrap: anywhere;
}
.broca-job-detail__tags {
  display: flex;
  flex-wrap: wrap;
  gap: var(--broca-space-1);
}

.broca-job-detail__field {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
}
.broca-job-detail__label {
  font-size: var(--broca-text-xs, 0.75rem);
  font-weight: 500;
  color: var(--broca-color-fg-muted);
}
.broca-job-detail__code {
  display: block;
  padding: var(--broca-space-2);
  background: var(--broca-color-surface);
  border-radius: var(--broca-radius-md, 6px);
  font-family: var(--broca-font-mono, ui-monospace, monospace);
  font-size: var(--broca-text-xs, 0.75rem);
  overflow-wrap: anywhere;
}
.broca-job-detail__box {
  padding: var(--broca-space-2);
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md, 6px);
  font-size: var(--broca-text-xs, 0.75rem);
  color: var(--broca-color-fg-muted);
  overflow-wrap: anywhere;
}
.broca-job-detail__content {
  margin: 0;
  max-height: 12rem;
  overflow: auto;
  padding: var(--broca-space-3);
  background: #1f2937;
  color: #e5e7eb;
  border-radius: var(--broca-radius-md, 6px);
  font-size: var(--broca-text-xs, 0.75rem);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.broca-job-detail__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--broca-space-2);
  margin: 0;
  font-size: var(--broca-text-xs, 0.75rem);
}
.broca-job-detail__grid dt {
  color: var(--broca-color-fg-muted);
}
.broca-job-detail__grid dd {
  margin: 2px 0 0;
  color: var(--broca-color-fg);
  overflow-wrap: anywhere;
}
.broca-job-detail__grid dd.is-upcoming {
  color: var(--broca-color-warning, #d97706);
  font-weight: 600;
}

.broca-job-detail__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--broca-space-2);
  align-items: center;
}
.broca-job-detail__close {
  margin-left: auto;
}

.broca-job-detail__executions {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
}
.broca-job-detail__section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-2);
}
.broca-job-detail__section-head h3 {
  margin: 0;
  font-size: var(--broca-text-base, 1rem);
  font-weight: 600;
}
.broca-job-detail__empty {
  margin: 0;
  padding: var(--broca-space-6) 0;
  text-align: center;
  color: var(--broca-color-fg-muted);
}
.broca-job-detail__exec-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg, 10px);
  overflow: hidden;
}
.broca-job-detail__exec {
  display: grid;
  grid-template-columns: 10rem 4.5rem minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--broca-space-2);
  padding: var(--broca-space-2) var(--broca-space-3);
  font-size: var(--broca-text-sm, 0.875rem);
}
.broca-job-detail__exec + .broca-job-detail__exec {
  border-top: 1px solid var(--broca-color-border);
}
.broca-job-detail__exec:nth-child(even) {
  background: var(--broca-color-surface-raised);
}
.broca-job-detail__exec-time {
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-xs, 0.75rem);
}
.broca-job-detail__exec-result {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--broca-color-fg-muted);
}

.broca-job-detail__result {
  margin: 0;
  max-height: 60vh;
  overflow: auto;
  padding: var(--broca-space-4);
  background: #1f2937;
  color: #e5e7eb;
  border-radius: var(--broca-radius-md, 8px);
  font-size: var(--broca-text-sm, 0.875rem);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

@media (max-width: 640px) {
  .broca-job-detail__grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .broca-job-detail__actions :deep(button) {
    flex: 1 1 auto;
  }
  .broca-job-detail__exec {
    grid-template-columns: minmax(0, 1fr) auto;
    row-gap: var(--broca-space-1);
  }
  .broca-job-detail__exec-result {
    grid-column: 1 / -1;
  }
}
</style>
