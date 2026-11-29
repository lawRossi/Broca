<script setup lang="ts">
/**
 * R3.2 / 前端统一 — 任务详情（`ScreenName: 'taskDetail'`）。
 *
 * 对齐 `main` 分支 web 版 `components/TaskDetail.vue`：桌面 50% / 移动全宽的右侧抽屉。
 * 顶部基本信息卡支持就地编辑（名称 / 描述 / 详细描述），状态与优先级用下拉标签切换，
 * 分配对象可在输入框失焦时更新；下方按区块渲染详细描述、验收标准、关联文件、关联链接、
 * 上下文笔记、任务报告、依赖任务、子任务（默认 5 条）与评论（默认 5 条 + 发表评论）。
 */
import { computed, ref, watch } from 'vue'
import type { TaskDetail, TaskPriority, TaskStatus, TaskUpdateRequest } from '@broca/protocol'
import { UiButton, UiDrawer, UiDropdown, UiDropdownItem, UiDropdownMenu, UiIcon, UiInput, UiTag } from '@broca/ui'
import type { NavigationPort } from '../navigation'
import { useScreenNavigation } from './navigation'
import { formatLongDate, taskPriorityMeta, taskStatusMeta } from './format.ts'

const props = withDefaults(
  defineProps<{
    detail: TaskDetail | null
    loading?: boolean
    visible?: boolean
    navigation?: NavigationPort | null
  }>(),
  { loading: false, visible: true, navigation: undefined },
)

const emit = defineEmits<{
  navigate: [ref: { screen: string; params?: Record<string, string | number | boolean | undefined> }]
  close: []
  update: [taskId: string, patch: TaskUpdateRequest]
  comment: [taskId: string, content: string]
  delete: [taskId: string]
  openChild: [taskId: string]
}>()

const nav = useScreenNavigation(emit, props.navigation)

const task = computed(() => props.detail?.task ?? null)
const comments = computed(() => props.detail?.comments ?? [])
const children = computed(() => props.detail?.children ?? [])

const showAllChildren = ref(false)
const showAllComments = ref(false)
const editing = ref(false)
const newComment = ref('')
const submitting = ref(false)

const editForm = ref({
  name: '',
  description: '',
  details: '',
  acceptance_criteria: [] as string[],
  context_files: [] as string[],
  context_links: [] as string[],
  context_notes: '',
})

const assigneeInput = ref('')
watch(
  () => task.value?.assignee,
  (value) => {
    assigneeInput.value = value ?? ''
  },
  { immediate: true },
)

watch(
  () => props.visible,
  (visible) => {
    if (!visible) {
      editing.value = false
      showAllChildren.value = false
      showAllComments.value = false
      newComment.value = ''
    }
  },
)

const displayedChildren = computed(() => (showAllChildren.value ? children.value : children.value.slice(0, 5)))
const displayedComments = computed(() => (showAllComments.value ? comments.value : comments.value.slice(0, 5)))

const statusOptions: TaskStatus[] = ['pending', 'in_progress', 'blocked', 'completed']
const priorityOptions: TaskPriority[] = ['low', 'medium', 'high']

function close(): void {
  emit('close')
  nav.back()
}

function updateStatus(status: string): void {
  if (!task.value || status === task.value.status) return
  emit('update', task.value.task_id, { status: status as TaskStatus })
}

function updatePriority(priority: string): void {
  if (!task.value || priority === task.value.priority) return
  emit('update', task.value.task_id, { priority: priority as TaskPriority })
}

function commitAssignee(): void {
  if (!task.value) return
  const next = assigneeInput.value.trim()
  if (next === (task.value.assignee ?? '')) return
  emit('update', task.value.task_id, { assignee: next })
}

function startEdit(): void {
  if (!task.value) return
  editing.value = true
  editForm.value = {
    name: task.value.name,
    description: task.value.description,
    details: task.value.details || '',
    acceptance_criteria: task.value.acceptance_criteria || [],
    context_files: task.value.context_files || [],
    context_links: task.value.context_links || [],
    context_notes: task.value.context_notes || '',
  }
}

function saveEdit(): void {
  if (!task.value) return
  emit('update', task.value.task_id, { ...editForm.value })
  editing.value = false
}

function submitComment(): void {
  const content = newComment.value.trim()
  if (!content || !task.value || submitting.value) return
  submitting.value = true
  emit('comment', task.value.task_id, content)
  newComment.value = ''
  submitting.value = false
}

function openChild(taskId: string): void {
  emit('openChild', taskId)
  nav.go('taskDetail', { task_id: taskId })
}
</script>

<template>
  <UiDrawer
    :model-value="visible"
    title="任务详情"
    size="min(50%, 720px)"
    data-testid="task-detail-screen"
    @update:model-value="
      (value: boolean) => {
        if (!value) close()
      }
    "
  >
    <div v-if="loading" class="broca-task-detail__state" role="status" data-testid="task-detail-loading">
      <UiIcon name="Loading" :size="24" spin />
      <span>加载中...</span>
    </div>

    <div v-else-if="!task" class="broca-task-detail__state" data-testid="task-detail-empty">
      <UiIcon name="Document" :size="44" />
      <p>任务不存在</p>
    </div>

    <div v-else class="broca-task-detail">
      <section class="broca-task-detail__info">
        <template v-if="editing">
          <UiInput v-model="editForm.name" size="small" placeholder="任务名称" data-testid="task-detail-edit-name" />
          <UiInput v-model="editForm.description" size="small" type="textarea" :rows="2" placeholder="任务描述" />
          <UiInput v-model="editForm.details" size="small" type="textarea" :rows="4" placeholder="详细描述" />
          <div class="broca-task-detail__edit-actions">
            <UiButton type="primary" size="small" data-testid="task-detail-save" @click="saveEdit">保存</UiButton>
            <UiButton size="small" data-testid="task-detail-cancel" @click="editing = false">取消</UiButton>
          </div>
        </template>

        <template v-else>
          <div class="broca-task-detail__head">
            <div class="broca-task-detail__head-text">
              <h2 data-testid="task-detail-name">{{ task.name }}</h2>
              <p class="broca-task-detail__desc">{{ task.description }}</p>
            </div>
            <UiButton type="warning" circle size="small" title="编辑" data-testid="task-detail-edit" @click="startEdit">
              <UiIcon name="Edit" :size="14" />
            </UiButton>
          </div>

          <div class="broca-task-detail__controls">
            <UiDropdown trigger="click" @command="(command: unknown) => updateStatus(String(command))">
              <button type="button" class="broca-task-detail__pill" data-testid="task-detail-status">
                <UiTag :type="taskStatusMeta(task.status).tone" size="small">{{
                  taskStatusMeta(task.status).label
                }}</UiTag>
              </button>
              <template #dropdown>
                <UiDropdownMenu>
                  <UiDropdownItem
                    v-for="value in statusOptions"
                    :key="value"
                    :command="value"
                    :disabled="value === task.status"
                    >{{ taskStatusMeta(value).label }}</UiDropdownItem
                  >
                </UiDropdownMenu>
              </template>
            </UiDropdown>

            <UiDropdown trigger="click" @command="(command: unknown) => updatePriority(String(command))">
              <button type="button" class="broca-task-detail__pill" data-testid="task-detail-priority">
                <UiTag :type="taskPriorityMeta(task.priority).tone" size="small">{{
                  taskPriorityMeta(task.priority).label
                }}</UiTag>
              </button>
              <template #dropdown>
                <UiDropdownMenu>
                  <UiDropdownItem
                    v-for="value in priorityOptions"
                    :key="value"
                    :command="value"
                    :disabled="value === task.priority"
                    >{{ taskPriorityMeta(value).label }}</UiDropdownItem
                  >
                </UiDropdownMenu>
              </template>
            </UiDropdown>

            <div class="broca-task-detail__assignee">
              <UiIcon name="User" :size="12" />
              <UiInput
                v-model="assigneeInput"
                size="small"
                placeholder="未分配"
                data-testid="task-detail-assignee-input"
                @blur="commitAssignee"
                @keydown.enter="commitAssignee"
              />
            </div>
          </div>

          <dl class="broca-task-detail__meta">
            <div>
              <dt>创建时间</dt>
              <dd>{{ formatLongDate(task.created_at) }}</dd>
            </div>
            <div>
              <dt>更新时间</dt>
              <dd>{{ formatLongDate(task.updated_at) }}</dd>
            </div>
            <div v-if="task.assignee">
              <dt>分配对象</dt>
              <dd data-testid="task-detail-assignee">{{ task.assignee }}</dd>
            </div>
            <div v-if="task.session_id">
              <dt>会话ID</dt>
              <dd>{{ task.session_id }}</dd>
            </div>
            <div v-if="task.parent_id">
              <dt>父任务ID</dt>
              <dd>{{ task.parent_id }}</dd>
            </div>
          </dl>
        </template>
      </section>

      <div class="broca-task-detail__actions">
        <UiButton type="danger" size="small" data-testid="task-detail-delete" @click="emit('delete', task.task_id)"
          >删除任务</UiButton
        >
        <UiButton size="small" data-testid="task-detail-close" @click="close">关闭</UiButton>
      </div>

      <section v-if="task.details" class="broca-task-detail__section">
        <h3><UiIcon name="Document" :size="14" /> 详细描述</h3>
        <div class="broca-task-detail__text" data-testid="task-detail-details">{{ task.details }}</div>
      </section>

      <section v-if="task.acceptance_criteria?.length" class="broca-task-detail__section">
        <h3>验收标准</h3>
        <ul class="broca-task-detail__criteria" data-testid="task-detail-criteria">
          <li v-for="(criterion, index) in task.acceptance_criteria" :key="index">
            <UiIcon name="Check" :size="12" />
            <span>{{ criterion }}</span>
          </li>
        </ul>
      </section>

      <section v-if="task.context_files?.length" class="broca-task-detail__section">
        <h3><UiIcon name="Paperclip" :size="14" /> 关联文件</h3>
        <div v-for="(file, index) in task.context_files" :key="index" class="broca-task-detail__link" :title="file">
          {{ file }}
        </div>
      </section>

      <section v-if="task.context_links?.length" class="broca-task-detail__section">
        <h3><UiIcon name="Link" :size="14" /> 关联链接</h3>
        <a
          v-for="(link, index) in task.context_links"
          :key="index"
          :href="link"
          target="_blank"
          rel="noreferrer noopener"
          class="broca-task-detail__link"
          :title="link"
          >{{ link }}</a
        >
      </section>

      <section v-if="task.context_notes" class="broca-task-detail__section">
        <h3>上下文笔记</h3>
        <div class="broca-task-detail__text">{{ task.context_notes }}</div>
      </section>

      <section v-if="task.report" class="broca-task-detail__section">
        <h3>任务报告</h3>
        <div class="broca-task-detail__text">{{ task.report }}</div>
      </section>

      <section v-if="task.dependencies?.length" class="broca-task-detail__section">
        <h3>依赖任务</h3>
        <div v-for="(dependency, index) in task.dependencies" :key="index" class="broca-task-detail__dep">
          {{ dependency }}
        </div>
      </section>

      <section v-if="children.length" class="broca-task-detail__section">
        <header class="broca-task-detail__section-head">
          <h3>子任务 ({{ children.length }})</h3>
          <UiButton
            v-if="children.length > 5 && !showAllChildren"
            link
            type="primary"
            size="small"
            @click="showAllChildren = true"
            >查看全部</UiButton
          >
        </header>
        <div
          v-for="child in displayedChildren"
          :key="child.task_id"
          class="broca-task-detail__child"
          data-testid="task-detail-child"
          @click="openChild(child.task_id)"
        >
          <div class="broca-task-detail__child-text">
            <div class="broca-task-detail__child-name">{{ child.name }}</div>
            <div class="broca-task-detail__child-desc">{{ child.description }}</div>
          </div>
          <div class="broca-task-detail__child-tags">
            <UiTag :type="taskStatusMeta(child.status).tone" size="small">{{
              taskStatusMeta(child.status).label
            }}</UiTag>
            <UiTag :type="taskPriorityMeta(child.priority).tone" size="small">{{
              taskPriorityMeta(child.priority).label
            }}</UiTag>
          </div>
        </div>
      </section>

      <section class="broca-task-detail__section">
        <header class="broca-task-detail__section-head">
          <h3><UiIcon name="Message" :size="14" /> 评论 ({{ comments.length }})</h3>
          <UiButton
            v-if="comments.length > 5 && !showAllComments"
            link
            type="primary"
            size="small"
            @click="showAllComments = true"
            >查看全部</UiButton
          >
        </header>

        <div v-if="displayedComments.length" class="broca-task-detail__comments">
          <article
            v-for="comment in displayedComments"
            :key="comment.comment_id"
            class="broca-task-detail__comment"
            data-testid="task-detail-comment"
          >
            <header>
              <span class="broca-task-detail__comment-author">{{ comment.author }}</span>
              <span class="broca-task-detail__comment-time">{{ formatLongDate(comment.created_at) }}</span>
            </header>
            <p>{{ comment.content }}</p>
          </article>
        </div>
        <p v-else class="broca-task-detail__empty">暂无评论</p>

        <div class="broca-task-detail__comment-form">
          <UiInput
            v-model="newComment"
            type="textarea"
            :rows="3"
            placeholder="添加评论..."
            data-testid="task-detail-comment-input"
            @keydown.ctrl.enter="submitComment"
          />
          <div class="broca-task-detail__comment-actions">
            <UiButton
              type="primary"
              size="small"
              :disabled="!newComment.trim()"
              data-testid="task-detail-comment-submit"
              @click="submitComment"
              >发表评论</UiButton
            >
          </div>
        </div>
      </section>
    </div>
  </UiDrawer>
</template>

<style scoped>
.broca-task-detail {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-4);
}
.broca-task-detail__state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--broca-space-2);
  padding: var(--broca-space-10, 2.5rem) 0;
  color: var(--broca-color-fg-muted);
}
.broca-task-detail__state p {
  margin: 0;
}

.broca-task-detail__info {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
  padding: var(--broca-space-4);
  background: var(--broca-color-surface-raised);
  border-radius: var(--broca-radius-lg, 10px);
}
.broca-task-detail__head {
  display: flex;
  align-items: flex-start;
  gap: var(--broca-space-2);
}
.broca-task-detail__head-text {
  flex: 1;
  min-width: 0;
}
.broca-task-detail__head-text h2 {
  margin: 0;
  font-size: var(--broca-text-base, 1rem);
  font-weight: 700;
  overflow-wrap: anywhere;
}
.broca-task-detail__desc {
  margin: var(--broca-space-1) 0 0;
  font-size: var(--broca-text-xs, 0.75rem);
  color: var(--broca-color-fg-muted);
  overflow-wrap: anywhere;
}

.broca-task-detail__controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--broca-space-2);
}
.broca-task-detail__pill {
  border: 0;
  background: none;
  padding: 0;
  cursor: pointer;
  display: inline-flex;
}
.broca-task-detail__assignee {
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-1);
  width: 9rem;
  color: var(--broca-color-fg-muted);
}

.broca-task-detail__meta {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--broca-space-2);
  margin: 0;
  font-size: var(--broca-text-xs, 0.75rem);
}
.broca-task-detail__meta dt {
  color: var(--broca-color-fg-muted);
}
.broca-task-detail__meta dd {
  margin: 2px 0 0;
  overflow-wrap: anywhere;
}

.broca-task-detail__edit-actions {
  display: flex;
  gap: var(--broca-space-2);
}
.broca-task-detail__actions {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
}
.broca-task-detail__actions :deep(button:last-child) {
  margin-left: auto;
}

.broca-task-detail__section {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
  padding: var(--broca-space-3);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg, 10px);
}
.broca-task-detail__section h3 {
  display: flex;
  align-items: center;
  gap: var(--broca-space-1);
  margin: 0;
  font-size: var(--broca-text-sm, 0.875rem);
  font-weight: 600;
}
.broca-task-detail__section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-2);
}
.broca-task-detail__text {
  font-size: var(--broca-text-sm, 0.875rem);
  color: var(--broca-color-fg);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.broca-task-detail__empty {
  margin: 0;
  padding: var(--broca-space-4) 0;
  text-align: center;
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-sm, 0.875rem);
}

.broca-task-detail__criteria {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
.broca-task-detail__criteria li {
  display: flex;
  align-items: flex-start;
  gap: var(--broca-space-2);
  font-size: var(--broca-text-sm, 0.875rem);
  color: var(--broca-color-success, #16a34a);
}
.broca-task-detail__criteria li span {
  color: var(--broca-color-fg);
  overflow-wrap: anywhere;
}

.broca-task-detail__link {
  display: block;
  font-size: var(--broca-text-sm, 0.875rem);
  color: var(--broca-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-decoration: none;
}
.broca-task-detail__link:hover {
  text-decoration: underline;
}
.broca-task-detail__dep {
  font-size: var(--broca-text-sm, 0.875rem);
  overflow-wrap: anywhere;
}

.broca-task-detail__child {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--broca-space-2);
  padding: var(--broca-space-2) var(--broca-space-3);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md, 8px);
  cursor: pointer;
}
.broca-task-detail__child:hover {
  background: var(--broca-color-surface-raised);
}
.broca-task-detail__child-text {
  min-width: 0;
}
.broca-task-detail__child-name {
  font-size: var(--broca-text-sm, 0.875rem);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-task-detail__child-desc {
  font-size: var(--broca-text-xs, 0.75rem);
  color: var(--broca-color-fg-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-task-detail__child-tags {
  display: flex;
  gap: var(--broca-space-1);
  flex: 0 0 auto;
}

.broca-task-detail__comments {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-task-detail__comment {
  padding-bottom: var(--broca-space-3);
  border-bottom: 1px solid var(--broca-color-border);
}
.broca-task-detail__comment:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}
.broca-task-detail__comment header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-2);
  margin-bottom: var(--broca-space-1);
}
.broca-task-detail__comment-author {
  font-size: var(--broca-text-sm, 0.875rem);
  font-weight: 500;
}
.broca-task-detail__comment-time {
  font-size: var(--broca-text-xs, 0.75rem);
  color: var(--broca-color-fg-muted);
}
.broca-task-detail__comment p {
  margin: 0;
  font-size: var(--broca-text-sm, 0.875rem);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.broca-task-detail__comment-form {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
  margin-top: var(--broca-space-2);
}
.broca-task-detail__comment-actions {
  display: flex;
  justify-content: flex-end;
}

@media (max-width: 640px) {
  .broca-task-detail__meta {
    grid-template-columns: minmax(0, 1fr);
  }
  .broca-task-detail__assignee {
    width: 100%;
  }
}
</style>
