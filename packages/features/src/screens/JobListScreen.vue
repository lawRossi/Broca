<script setup lang="ts">
/**
 * R3.2 / 前端统一 — 定时任务列表（`ScreenName: 'jobs'`）。
 *
 * 视觉与交互对齐 `main` 分支 web 版 `views/Jobs.vue` + `components/JobList.vue`：
 * 页头（图标 + 标题 + 总数 + 刷新）、筛选卡（搜索 / 状态 / 类型 / 会话标记）、
 * 任务卡片（类型图标、状态标签、触发规则、下次执行、内容预览、创建时间、
 * 圆形操作按钮）、底部居中的批量操作条与分页卡。
 *
 * 本组件保持「哑视图」：数据与筛选状态全部来自 props，交互只 emit 意图，
 * 由宿主（Web / VS Code）转发给 `useJobStore()`。
 */
import { computed, ref, watch } from 'vue'
import type { Job, JobStatus, JobType } from '@broca/protocol'
import { UiButton, UiCheckbox, UiIcon, UiInput, UiSelect, UiTag } from '@broca/ui'
import type { NavigationPort } from '../navigation'
import { useScreenNavigation } from './navigation'
import { contentPreview, formatJobTrigger, formatShortDate, jobStatusMeta, jobTypeMeta } from './format.ts'
import ListPagination from '../components/common/ListPagination.vue'

const props = withDefaults(
  defineProps<{
    jobs: readonly Job[]
    loading?: boolean
    total?: number
    currentPage?: number
    pageSize?: number
    keyword?: string
    status?: JobStatus | ''
    jobType?: JobType | ''
    sessionFilter?: string
    selected?: readonly string[]
    navigation?: NavigationPort | null
  }>(),
  {
    loading: false,
    total: 0,
    currentPage: 1,
    pageSize: 20,
    keyword: '',
    status: '',
    jobType: '',
    sessionFilter: '',
    selected: () => [],
    navigation: undefined,
  },
)

const emit = defineEmits<{
  navigate: [ref: { screen: string; params?: Record<string, string | number | boolean | undefined> }]
  'update:keyword': [value: string]
  'update:status': [value: string]
  'update:jobType': [value: string]
  'update:currentPage': [value: number]
  'update:pageSize': [value: number]
  clearSession: []
  refresh: []
  open: [jobId: string]
  select: [jobId: string]
  deselect: [jobId: string]
  selectAll: []
  deselectAll: []
  execute: [jobId: string]
  pause: [jobId: string]
  resume: [jobId: string]
  delete: [jobId: string]
  create: []
}>()

const nav = useScreenNavigation(emit, props.navigation)

const keywordInput = ref(props.keyword)
watch(
  () => props.keyword,
  (value) => {
    keywordInput.value = value
  },
)

/** 与 main 一致：回车 / 清空才触发搜索，避免逐字符请求接口。 */
function applyKeyword(value = keywordInput.value): void {
  if (value !== props.keyword) emit('update:keyword', value)
}

const statusOptions = [
  { label: '全部状态', value: '', disabled: false },
  { label: '活跃', value: 'active', disabled: false },
  { label: '暂停', value: 'paused', disabled: false },
  { label: '完成', value: 'completed', disabled: false },
  { label: '取消', value: 'cancelled', disabled: false },
]
const typeOptions = [
  { label: '全部类型', value: '', disabled: false },
  { label: '提醒任务', value: 'reminder', disabled: false },
  { label: '命令任务', value: 'command', disabled: false },
]

const allSelected = computed(() => props.jobs.length > 0 && props.selected.length === props.jobs.length)
const indeterminate = computed(() => props.selected.length > 0 && props.selected.length < props.jobs.length)

function toggleAll(): void {
  if (allSelected.value) emit('deselectAll')
  else emit('selectAll')
}

function toggleOne(job: Job): void {
  if (props.selected.includes(job.job_id)) emit('deselect', job.job_id)
  else emit('select', job.job_id)
}

function open(job: Job): void {
  emit('open', job.job_id)
  nav.go('jobDetail', { job_id: job.job_id })
}

function clearSession(): void {
  emit('clearSession')
}
</script>

<template>
  <section class="broca-jobs" data-testid="job-list-screen">
    <header class="broca-jobs__header">
      <div class="broca-jobs__title">
        <UiIcon name="Bell" :size="20" class="broca-jobs__title-icon" />
        <h1>定时任务管理</h1>
      </div>
      <div class="broca-jobs__header-right">
        <span class="broca-jobs__count">共 {{ total }} 个任务</span>
        <UiButton size="small" :disabled="loading" data-testid="job-refresh" @click="emit('refresh')">
          <UiIcon name="Refresh" :size="14" :spin="loading" />
          刷新
        </UiButton>
        <!-- 宿主自建入口（VS Code 没有路由，用它放「返回聊天」）。Web 端不传即为空。 -->
        <slot name="header-actions" />
      </div>
    </header>

    <div class="broca-jobs__filters">
      <div class="broca-jobs__search">
        <UiIcon name="Search" :size="14" class="broca-jobs__search-icon" />
        <UiInput
          v-model="keywordInput"
          size="small"
          clearable
          placeholder="搜索任务名称、ID或内容"
          data-testid="job-search"
          @keydown.enter="applyKeyword()"
          @clear="applyKeyword('')"
        />
      </div>
      <div class="broca-jobs__filter">
        <UiSelect
          :model-value="status"
          size="small"
          :options="statusOptions"
          placeholder="任务状态"
          data-testid="job-status-filter"
          @update:model-value="emit('update:status', String($event ?? ''))"
        />
      </div>
      <div class="broca-jobs__filter">
        <UiSelect
          :model-value="jobType"
          size="small"
          :options="typeOptions"
          placeholder="任务类型"
          data-testid="job-type-filter"
          @update:model-value="emit('update:jobType', String($event ?? ''))"
        />
      </div>
      <UiTag
        v-if="sessionFilter"
        type="info"
        size="small"
        closable
        data-testid="job-session-filter"
        @close="clearSession"
      >
        会话: {{ sessionFilter.slice(0, 8) }}...
      </UiTag>
    </div>

    <div v-if="loading" class="broca-jobs__state" role="status" data-testid="job-list-loading">
      <UiIcon name="Loading" :size="24" spin />
      <span>加载中...</span>
    </div>

    <div v-else-if="jobs.length === 0" class="broca-jobs__state broca-jobs__state--empty" data-testid="job-list-empty">
      <UiIcon name="Bell" :size="44" />
      <p>暂无定时任务</p>
      <p class="broca-jobs__state-hint">可通过Agent的cron工具创建</p>
    </div>

    <div v-else class="broca-jobs__list">
      <article
        v-for="job in jobs"
        :key="job.job_id"
        class="broca-jobs__card"
        :class="{ 'is-selected': selected.includes(job.job_id) }"
        data-testid="job-card"
        @click="open(job)"
      >
        <div class="broca-jobs__checkbox" @click.stop>
          <UiCheckbox
            :model-value="selected.includes(job.job_id)"
            size="small"
            :data-testid="`job-select-${job.job_id}`"
            @change="toggleOne(job)"
          />
        </div>

        <div class="broca-jobs__body">
          <div class="broca-jobs__row">
            <span class="broca-jobs__type-icon" aria-hidden="true">{{ jobTypeMeta(job.job_type).icon }}</span>
            <button type="button" class="broca-jobs__name" data-testid="job-open">{{ job.name }}</button>
            <UiTag :type="jobStatusMeta(job.status).tone" size="small">{{ jobStatusMeta(job.status).label }}</UiTag>
          </div>

          <dl class="broca-jobs__meta">
            <div>
              <dt>触发:</dt>
              <dd>{{ formatJobTrigger(job) }}</dd>
            </div>
            <div>
              <dt>下次:</dt>
              <dd :class="{ 'is-upcoming': Boolean(job.next_run_time) }">{{ formatShortDate(job.next_run_time) }}</dd>
            </div>
          </dl>

          <p class="broca-jobs__content">{{ contentPreview(job.content) }}</p>

          <div class="broca-jobs__footer">
            <span class="broca-jobs__created">{{ formatShortDate(job.created_at) }}</span>
            <div class="broca-jobs__actions" @click.stop>
              <UiButton
                size="small"
                type="primary"
                circle
                :disabled="job.status !== 'active'"
                :data-testid="`job-execute-${job.job_id}`"
                aria-label="立即执行"
                @click="emit('execute', job.job_id)"
                ><UiIcon name="VideoPlay" :size="12"
              /></UiButton>
              <UiButton
                v-if="job.status === 'active'"
                size="small"
                type="warning"
                circle
                :data-testid="`job-pause-${job.job_id}`"
                aria-label="暂停"
                @click="emit('pause', job.job_id)"
                ><UiIcon name="VideoPause" :size="12"
              /></UiButton>
              <UiButton
                v-if="job.status === 'paused'"
                size="small"
                type="success"
                circle
                :data-testid="`job-resume-${job.job_id}`"
                aria-label="恢复"
                @click="emit('resume', job.job_id)"
                ><UiIcon name="VideoPlay" :size="12"
              /></UiButton>
              <UiButton
                size="small"
                type="danger"
                circle
                :data-testid="`job-delete-${job.job_id}`"
                aria-label="删除"
                @click="emit('delete', job.job_id)"
                ><UiIcon name="Delete" :size="12"
              /></UiButton>
            </div>
          </div>
        </div>
      </article>
    </div>

    <div v-if="!loading && total > 0" class="broca-jobs__pagination">
      <ListPagination
        :current-page="currentPage"
        :page-size="pageSize"
        :total="total"
        @update:current-page="emit('update:currentPage', $event)"
        @update:page-size="emit('update:pageSize', $event)"
      />
    </div>

    <div v-if="selected.length > 0" class="broca-jobs__bulk" data-testid="job-bulk-bar">
      <UiCheckbox :model-value="allSelected" :indeterminate="indeterminate" size="small" @change="toggleAll" />
      <span class="broca-jobs__bulk-count">已选 {{ selected.length }}</span>
      <span class="broca-jobs__bulk-hint">批量操作暂未开放</span>
    </div>

    <slot />
  </section>
</template>

<style scoped>
.broca-jobs {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-4);
  max-width: 80rem;
  margin-inline: auto;
  padding-bottom: var(--broca-space-10, 2.5rem);
}
.broca-jobs__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-3);
  flex-wrap: wrap;
}
.broca-jobs__title {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
}
.broca-jobs__title-icon {
  color: var(--broca-color-primary);
}
.broca-jobs__title h1 {
  margin: 0;
  font-size: var(--broca-text-xl, 1.25rem);
  font-weight: 700;
  color: var(--broca-color-fg);
}
.broca-jobs__header-right {
  display: flex;
  align-items: center;
  gap: var(--broca-space-3);
}
.broca-jobs__count {
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-sm, 0.875rem);
}

.broca-jobs__filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--broca-space-3);
  padding: var(--broca-space-3) var(--broca-space-4);
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg, 10px);
  box-shadow: var(--broca-shadow-sm, 0 1px 2px rgba(0, 0, 0, 0.04));
}
.broca-jobs__search {
  position: relative;
  width: 18rem;
  max-width: 100%;
}
.broca-jobs__search-icon {
  position: absolute;
  left: var(--broca-space-2);
  top: 50%;
  transform: translateY(-50%);
  z-index: 1;
  color: var(--broca-color-fg-muted);
  pointer-events: none;
}
.broca-jobs__search :deep(.ui-input__control) {
  padding-left: calc(var(--broca-space-2) + 1.25rem);
}
.broca-jobs__filter {
  width: 9rem;
}

.broca-jobs__list {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
}
.broca-jobs__card {
  display: flex;
  gap: var(--broca-space-3);
  padding: var(--broca-space-3) var(--broca-space-4);
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg, 10px);
  cursor: pointer;
  transition:
    box-shadow 0.15s ease,
    border-color 0.15s ease;
}
.broca-jobs__card:hover {
  box-shadow: var(--broca-shadow-md, 0 6px 16px rgba(0, 0, 0, 0.08));
}
.broca-jobs__card.is-selected {
  border-color: var(--broca-color-primary);
  box-shadow: 0 0 0 2px var(--broca-color-primary-soft, rgba(14, 165, 233, 0.25));
}
.broca-jobs__checkbox {
  padding-top: 2px;
}
.broca-jobs__body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
}

.broca-jobs__row {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  min-width: 0;
}
.broca-jobs__type-icon {
  font-size: 1.05rem;
  line-height: 1;
}
.broca-jobs__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 0;
  background: none;
  padding: 0;
  text-align: left;
  color: var(--broca-color-fg);
  font-size: var(--broca-text-base, 1rem);
  font-weight: 600;
  cursor: pointer;
}
.broca-jobs__name:hover {
  color: var(--broca-color-primary);
}

.broca-jobs__meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  font-size: var(--broca-text-xs, 0.75rem);
  color: var(--broca-color-fg-muted);
}
.broca-jobs__meta > div {
  display: flex;
  gap: var(--broca-space-1);
  min-width: 0;
}
.broca-jobs__meta dt {
  font-weight: 600;
}
.broca-jobs__meta dd {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-jobs__meta dd.is-upcoming {
  color: var(--broca-color-warning, #d97706);
}

.broca-jobs__content {
  margin: 0;
  font-size: var(--broca-text-xs, 0.75rem);
  color: var(--broca-color-fg-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.broca-jobs__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-2);
}
.broca-jobs__created {
  font-size: var(--broca-text-xs, 0.75rem);
  color: var(--broca-color-fg-muted);
}
.broca-jobs__actions {
  display: flex;
  align-items: center;
  gap: var(--broca-space-1);
}

.broca-jobs__state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--broca-space-1);
  padding: var(--broca-space-10, 2.5rem) 0;
  color: var(--broca-color-fg-muted);
}
.broca-jobs__state--empty p {
  margin: 0;
}
.broca-jobs__state-hint {
  font-size: var(--broca-text-sm, 0.875rem);
}

.broca-jobs__pagination {
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg, 10px);
}

.broca-jobs__bulk {
  position: fixed;
  bottom: var(--broca-space-4);
  left: 50%;
  transform: translateX(-50%);
  z-index: 50;
  display: flex;
  align-items: center;
  gap: var(--broca-space-3);
  max-width: 90vw;
  padding: var(--broca-space-2) var(--broca-space-4);
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-primary);
  border-radius: 999px;
  box-shadow: var(--broca-shadow-lg, 0 12px 32px rgba(0, 0, 0, 0.16));
  font-size: var(--broca-text-sm, 0.875rem);
}
.broca-jobs__bulk-hint {
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-xs, 0.75rem);
}

@media (max-width: 640px) {
  .broca-jobs__filters {
    gap: var(--broca-space-2);
  }
  .broca-jobs__search {
    width: 100%;
  }
  .broca-jobs__filter {
    flex: 1 1 8rem;
  }
  .broca-jobs__card {
    padding: var(--broca-space-2) var(--broca-space-3);
  }
}
</style>
