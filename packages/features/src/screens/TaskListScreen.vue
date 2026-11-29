<script setup lang="ts">
/**
 * R3.2 / 前端统一 — 任务列表（`ScreenName: 'tasks'`）。
 *
 * 对齐 `main` 分支 web 版 `views/Tasks.vue` + `components/TaskList.vue`：
 * 页头（图标 + 标题 + 总数 + 新建任务 + 刷新）、筛选卡（搜索 / 状态 / 优先级 /
 * 分配对象 / 会话与父任务标记）、任务卡片（勾选、星标、状态圆点、状态/优先级标签、
 * 紧急标记、描述预览、分配人/依赖/子任务、相对时间、右侧圆形操作组：
 * 状态切换 / 编辑 / 删除）、底部批量操作条与分页。
 */
import { computed, ref, watch } from 'vue'
import type { Task, TaskPriority, TaskStatus } from '@broca/protocol'
import {
  UiButton,
  UiCheckbox,
  UiDropdown,
  UiDropdownItem,
  UiDropdownMenu,
  UiIcon,
  UiInput,
  UiSelect,
  UiTag,
} from '@broca/ui'
import type { NavigationPort } from '../navigation'
import { useScreenNavigation } from './navigation'
import { descriptionPreview, formatRelativeDate, taskPriorityMeta, taskStatusDot, taskStatusMeta } from './format.ts'
import ListPagination from '../components/common/ListPagination.vue'

const props = withDefaults(
  defineProps<{
    tasks: readonly Task[]
    loading?: boolean
    total?: number
    currentPage?: number
    pageSize?: number
    keyword?: string
    status?: TaskStatus | ''
    priority?: TaskPriority | ''
    assignee?: string
    sessionFilter?: string
    parentFilter?: string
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
    priority: '',
    assignee: '',
    sessionFilter: '',
    parentFilter: '',
    selected: () => [],
    navigation: undefined,
  },
)

const emit = defineEmits<{
  navigate: [ref: { screen: string; params?: Record<string, string | number | boolean | undefined> }]
  'update:keyword': [value: string]
  'update:status': [value: string]
  'update:priority': [value: string]
  'update:assignee': [value: string]
  'update:currentPage': [value: number]
  'update:pageSize': [value: number]
  clearSession: []
  clearParent: []
  refresh: []
  create: []
  select: [taskId: string]
  deselect: [taskId: string]
  selectAll: []
  deselectAll: []
  open: [taskId: string]
  edit: [taskId: string]
  delete: [taskId: string]
  updateStatus: [payload: { taskId: string; status: TaskStatus }]
}>()

const nav = useScreenNavigation(emit, props.navigation)

const keywordInput = ref(props.keyword)
watch(
  () => props.keyword,
  (value) => {
    keywordInput.value = value
  },
)

function applyKeyword(value = keywordInput.value): void {
  if (value !== props.keyword) emit('update:keyword', value)
}

const statusOptions = [
  { label: '全部状态', value: '', disabled: false },
  { label: '待处理', value: 'pending', disabled: false },
  { label: '进行中', value: 'in_progress', disabled: false },
  { label: '已阻塞', value: 'blocked', disabled: false },
  { label: '已完成', value: 'completed', disabled: false },
]
const priorityOptions = [
  { label: '全部优先级', value: '', disabled: false },
  { label: '低', value: 'low', disabled: false },
  { label: '中', value: 'medium', disabled: false },
  { label: '高', value: 'high', disabled: false },
]
const assigneeInput = ref(props.assignee)
watch(
  () => props.assignee,
  (value) => {
    assigneeInput.value = value
  },
)

const allSelected = computed(() => props.tasks.length > 0 && props.selected.length === props.tasks.length)
const indeterminate = computed(() => props.selected.length > 0 && props.selected.length < props.tasks.length)

function toggleAll(): void {
  if (allSelected.value) emit('deselectAll')
  else emit('selectAll')
}

function toggleOne(task: Task): void {
  if (props.selected.includes(task.task_id)) emit('deselect', task.task_id)
  else emit('select', task.task_id)
}

function open(task: Task): void {
  emit('open', task.task_id)
  nav.go('taskDetail', { task_id: task.task_id })
}

function statusCommands(task: Task): TaskStatus[] {
  return (['pending', 'in_progress', 'blocked', 'completed'] as TaskStatus[]).filter((value) => value !== task.status)
}

/** 与 main 一致：高优先级或被阻塞的任务显示星标。 */
function starred(task: Task): boolean {
  return task.priority === 'high' || task.status === 'blocked'
}

function applyAssignee(): void {
  if (assigneeInput.value !== props.assignee) emit('update:assignee', assigneeInput.value)
}
</script>

<template>
  <section class="broca-tasks" data-testid="task-list-screen">
    <header class="broca-tasks__header">
      <div class="broca-tasks__title">
        <UiIcon name="Document" :size="20" class="broca-tasks__title-icon" />
        <h1>任务管理</h1>
      </div>
      <div class="broca-tasks__header-right">
        <span class="broca-tasks__count">共 {{ total }} 个任务</span>
        <UiButton type="primary" size="small" data-testid="task-create" @click="emit('create')">
          <UiIcon name="Plus" :size="14" />
          新建任务
        </UiButton>
        <UiButton size="small" :disabled="loading" data-testid="task-refresh" @click="emit('refresh')">
          <UiIcon name="Refresh" :size="14" :spin="loading" />
          刷新
        </UiButton>
        <!-- 宿主自建入口（VS Code 没有路由，用它放「返回聊天」）。Web 端不传即为空。 -->
        <slot name="header-actions" />
      </div>
    </header>

    <div class="broca-tasks__filters">
      <div class="broca-tasks__search">
        <UiIcon name="Search" :size="14" class="broca-tasks__search-icon" />
        <UiInput
          v-model="keywordInput"
          size="small"
          clearable
          placeholder="搜索任务名称、ID或描述"
          data-testid="task-search"
          @keydown.enter="applyKeyword()"
          @clear="applyKeyword('')"
        />
      </div>
      <div class="broca-tasks__filter">
        <UiSelect
          :model-value="status"
          size="small"
          :options="statusOptions"
          placeholder="任务状态"
          data-testid="task-status-filter"
          @update:model-value="emit('update:status', String($event ?? ''))"
        />
      </div>
      <div class="broca-tasks__filter">
        <UiSelect
          :model-value="priority"
          size="small"
          :options="priorityOptions"
          placeholder="任务优先级"
          data-testid="task-priority-filter"
          @update:model-value="emit('update:priority', String($event ?? ''))"
        />
      </div>
      <div class="broca-tasks__assignee">
        <UiIcon name="User" :size="14" class="broca-tasks__search-icon" />
        <UiInput
          v-model="assigneeInput"
          size="small"
          clearable
          placeholder="分配对象"
          data-testid="task-assignee-filter"
          @blur="applyAssignee"
          @clear="emit('update:assignee', '')"
        />
      </div>
      <UiTag
        v-if="sessionFilter"
        type="info"
        size="small"
        closable
        data-testid="task-session-filter"
        @close="emit('clearSession')"
      >
        会话: {{ sessionFilter.slice(0, 8) }}...
      </UiTag>
      <UiTag
        v-if="parentFilter"
        type="info"
        size="small"
        closable
        data-testid="task-parent-filter"
        @close="emit('clearParent')"
      >
        父任务: {{ parentFilter.slice(0, 8) }}...
      </UiTag>
    </div>

    <div v-if="loading" class="broca-tasks__state" role="status" data-testid="task-list-loading">
      <UiIcon name="Loading" :size="24" spin />
      <span>加载任务中...</span>
      <span class="broca-tasks__state-hint">请稍候</span>
    </div>

    <div v-else-if="tasks.length === 0" class="broca-tasks__state" data-testid="task-list-empty">
      <span class="broca-tasks__empty-icon"><UiIcon name="Document" :size="40" /></span>
      <p class="broca-tasks__empty-title">暂无任务</p>
      <p class="broca-tasks__state-hint">通过Agent的task工具创建任务<br />或点击右上角的「新建任务」按钮</p>
      <UiButton type="primary" size="small" class="broca-tasks__empty-action" @click="emit('create')">
        <UiIcon name="Edit" :size="14" />
        创建任务
      </UiButton>
    </div>

    <div v-else class="broca-tasks__list">
      <article
        v-for="task in tasks"
        :key="task.task_id"
        class="broca-tasks__card"
        :class="{ 'is-selected': selected.includes(task.task_id) }"
        data-testid="task-card"
        @click="open(task)"
      >
        <div class="broca-tasks__side" @click.stop>
          <UiCheckbox
            :model-value="selected.includes(task.task_id)"
            size="small"
            :data-testid="`task-select-${task.task_id}`"
            @change="toggleOne(task)"
          />
          <span v-if="starred(task)" class="broca-tasks__star" aria-label="重要">
            <UiIcon name="StarFilled" :size="14" />
          </span>
        </div>

        <div class="broca-tasks__body">
          <div class="broca-tasks__row">
            <span class="broca-tasks__dot" :style="{ background: taskStatusDot(task.status) }" aria-hidden="true" />
            <button type="button" class="broca-tasks__name" data-testid="task-open">{{ task.name }}</button>
          </div>

          <div class="broca-tasks__badges">
            <UiTag :type="taskStatusMeta(task.status).tone" size="small" effect="plain">
              {{ taskStatusMeta(task.status).label }}
            </UiTag>
            <UiTag :type="taskPriorityMeta(task.priority).tone" size="small" effect="plain">
              {{ taskPriorityMeta(task.priority).label }}
            </UiTag>
            <span v-if="task.priority === 'high'" class="broca-tasks__urgent">
              <UiIcon name="Warning" :size="10" />
              紧急
            </span>
          </div>

          <p v-if="task.description" class="broca-tasks__desc">{{ descriptionPreview(task.description) }}</p>

          <div class="broca-tasks__footer">
            <div class="broca-tasks__info">
              <span v-if="task.assignee" class="broca-tasks__info-item">
                <span class="broca-tasks__avatar"><UiIcon name="User" :size="10" /></span>
                {{ task.assignee }}
              </span>
              <span v-if="task.dependencies?.length" class="broca-tasks__info-item">
                <span class="broca-tasks__avatar broca-tasks__avatar--link"><UiIcon name="Link" :size="10" /></span>
                {{ task.dependencies.length }} 个依赖
              </span>
              <span v-if="task.parent_id" class="broca-tasks__info-item">
                <span class="broca-tasks__avatar broca-tasks__avatar--child">↳</span>
                子任务
              </span>
            </div>
            <span class="broca-tasks__time">{{ formatRelativeDate(task.updated_at || task.created_at) }}</span>
          </div>
        </div>

        <div class="broca-tasks__actions" @click.stop>
          <UiDropdown
            trigger="click"
            @command="
              (command: unknown) =>
                emit('updateStatus', { taskId: task.task_id, status: String(command) as TaskStatus })
            "
          >
            <UiButton
              size="small"
              type="primary"
              circle
              :title="`修改状态（当前：${taskStatusMeta(task.status).label}）`"
            >
              <UiIcon name="Link" :size="14" />
            </UiButton>
            <template #dropdown>
              <UiDropdownMenu>
                <UiDropdownItem v-for="value in statusCommands(task)" :key="value" :command="value">{{
                  taskStatusMeta(value).label
                }}</UiDropdownItem>
              </UiDropdownMenu>
            </template>
          </UiDropdown>
          <UiButton
            size="small"
            circle
            :data-testid="`task-edit-${task.task_id}`"
            title="编辑"
            @click="emit('edit', task.task_id)"
          >
            <UiIcon name="Edit" :size="14" />
          </UiButton>
          <UiButton
            size="small"
            circle
            :data-testid="`task-delete-${task.task_id}`"
            title="删除"
            @click="emit('delete', task.task_id)"
          >
            <UiIcon name="Delete" :size="14" />
          </UiButton>
        </div>
      </article>
    </div>

    <div v-if="!loading && total > 0" class="broca-tasks__pagination">
      <ListPagination
        :current-page="currentPage"
        :page-size="pageSize"
        :total="total"
        @update:current-page="emit('update:currentPage', $event)"
        @update:page-size="emit('update:pageSize', $event)"
      />
    </div>

    <div v-if="selected.length > 0" class="broca-tasks__bulk" data-testid="task-bulk-bar">
      <UiCheckbox :model-value="allSelected" :indeterminate="indeterminate" size="small" @change="toggleAll" />
      <span class="broca-tasks__bulk-count">已选 {{ selected.length }} 项</span>
      <span class="broca-tasks__bulk-hint">批量操作暂未开放</span>
    </div>

    <slot />
  </section>
</template>

<style scoped>
.broca-tasks {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-4);
  max-width: 80rem;
  margin-inline: auto;
  padding-bottom: var(--broca-space-10, 2.5rem);
}
.broca-tasks__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-3);
  flex-wrap: wrap;
}
.broca-tasks__title {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
}
.broca-tasks__title-icon {
  color: var(--broca-color-primary);
}
.broca-tasks__title h1 {
  margin: 0;
  font-size: var(--broca-text-xl, 1.25rem);
  font-weight: 700;
  color: var(--broca-color-fg);
}
.broca-tasks__header-right {
  display: flex;
  align-items: center;
  gap: var(--broca-space-3);
}
.broca-tasks__count {
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-sm, 0.875rem);
}

.broca-tasks__filters {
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
.broca-tasks__search,
.broca-tasks__assignee {
  position: relative;
  width: 17rem;
  max-width: 100%;
}
.broca-tasks__assignee {
  width: 9rem;
}
.broca-tasks__search-icon {
  position: absolute;
  left: var(--broca-space-2);
  top: 50%;
  transform: translateY(-50%);
  z-index: 1;
  color: var(--broca-color-fg-muted);
  pointer-events: none;
}
.broca-tasks__search :deep(.ui-input__control),
.broca-tasks__assignee :deep(.ui-input__control) {
  padding-left: calc(var(--broca-space-2) + 1.25rem);
}
.broca-tasks__filter {
  width: 9rem;
}

.broca-tasks__list {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-tasks__card {
  display: flex;
  gap: var(--broca-space-3);
  padding: var(--broca-space-4) var(--broca-space-4) var(--broca-space-3);
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg, 12px);
  cursor: pointer;
  transition:
    box-shadow 0.2s ease,
    border-color 0.2s ease,
    transform 0.2s ease;
}
.broca-tasks__card:hover {
  transform: translateY(-1px);
  box-shadow: var(--broca-shadow-md, 0 8px 20px rgba(0, 0, 0, 0.08));
}
.broca-tasks__card.is-selected {
  border-color: var(--broca-color-primary);
  background: var(--broca-color-primary-soft, rgba(14, 165, 233, 0.06));
  box-shadow: 0 0 0 2px var(--broca-color-primary-soft, rgba(14, 165, 233, 0.25));
}
.broca-tasks__side {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--broca-space-2);
  padding-top: 2px;
}
.broca-tasks__star {
  color: #f59e0b;
  display: inline-flex;
}
.broca-tasks__body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
}

.broca-tasks__row {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  min-width: 0;
}
.broca-tasks__dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex: 0 0 auto;
}
.broca-tasks__name {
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
  font-size: var(--broca-text-lg, 1.125rem);
  font-weight: 600;
  cursor: pointer;
}
.broca-tasks__name:hover {
  color: var(--broca-color-primary);
}
.broca-tasks__badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--broca-space-2);
}
.broca-tasks__urgent {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 0 var(--broca-space-2);
  border-radius: 999px;
  background: #fee2e2;
  color: #b91c1c;
  font-size: var(--broca-text-xs, 0.75rem);
  font-weight: 500;
}
.broca-tasks__desc {
  margin: 0;
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-sm, 0.875rem);
  line-height: 1.6;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.broca-tasks__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-2);
  padding-top: var(--broca-space-2);
  border-top: 1px solid var(--broca-color-border);
}
.broca-tasks__info {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--broca-space-3);
  font-size: var(--broca-text-xs, 0.75rem);
  color: var(--broca-color-fg-muted);
}
.broca-tasks__info-item {
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-1);
  font-weight: 500;
}
.broca-tasks__avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.5rem;
  height: 1.5rem;
  border-radius: 50%;
  background: var(--broca-color-primary-soft, rgba(14, 165, 233, 0.14));
  color: var(--broca-color-primary);
}
.broca-tasks__avatar--link {
  background: #ede9fe;
  color: #7c3aed;
}
.broca-tasks__avatar--child {
  background: #dcfce7;
  color: #15803d;
  font-size: var(--broca-text-xs, 0.75rem);
}
.broca-tasks__time {
  font-size: var(--broca-text-xs, 0.75rem);
  color: var(--broca-color-fg-muted);
  font-weight: 500;
}

.broca-tasks__actions {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--broca-space-2);
  margin-left: var(--broca-space-2);
}
.broca-tasks__actions :deep(.ui-button) {
  opacity: 0.85;
  transition:
    opacity 0.2s ease,
    transform 0.2s ease;
}
.broca-tasks__card:hover .broca-tasks__actions :deep(.ui-button) {
  opacity: 1;
}
.broca-tasks__actions :deep(.ui-button:hover) {
  transform: translateY(-2px);
}

.broca-tasks__state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--broca-space-1);
  padding: var(--broca-space-10, 2.5rem) 0;
  color: var(--broca-color-fg-muted);
  text-align: center;
}
.broca-tasks__empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 5rem;
  height: 5rem;
  margin-bottom: var(--broca-space-2);
  border-radius: 50%;
  background: var(--broca-color-surface-raised);
  color: var(--broca-color-fg-muted);
}
.broca-tasks__empty-title {
  margin: 0;
  font-size: var(--broca-text-lg, 1.125rem);
  font-weight: 600;
  color: var(--broca-color-fg);
}
.broca-tasks__state-hint {
  margin: 0;
  font-size: var(--broca-text-sm, 0.875rem);
}
.broca-tasks__empty-action {
  margin-top: var(--broca-space-3);
}

.broca-tasks__pagination {
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg, 10px);
}

.broca-tasks__bulk {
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
  border-radius: var(--broca-radius-lg, 12px);
  background: var(--broca-color-primary);
  color: var(--broca-color-primary-contrast, #fff);
  box-shadow: var(--broca-shadow-lg, 0 12px 32px rgba(0, 0, 0, 0.2));
  font-size: var(--broca-text-sm, 0.875rem);
}
.broca-tasks__bulk :deep(.ui-checkbox) {
  color: inherit;
}
.broca-tasks__bulk-count {
  font-weight: 500;
}
.broca-tasks__bulk-hint {
  opacity: 0.75;
  font-size: var(--broca-text-xs, 0.75rem);
}

@media (max-width: 768px) {
  .broca-tasks__actions {
    flex-direction: row;
    margin-left: 0;
  }
  .broca-tasks__card {
    flex-wrap: wrap;
  }
  .broca-tasks__body {
    flex: 1 1 100%;
  }
}
@media (max-width: 640px) {
  .broca-tasks__filters {
    gap: var(--broca-space-2);
  }
  .broca-tasks__search {
    width: 100%;
  }
  .broca-tasks__filter,
  .broca-tasks__assignee {
    flex: 1 1 7rem;
    width: auto;
  }
  .broca-tasks__name {
    font-size: var(--broca-text-base, 1rem);
  }
  .broca-tasks__card {
    padding: var(--broca-space-3);
  }
}
</style>
