<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { CreateTaskDialog, TaskDetailScreen, TaskListScreen, useTaskWorkspace, useUserStore } from '@broca/features'

/**
 * Web 宿主只做三件事：登录守卫、把路由当作唯一事实源（`?session_id` / `?task_id`）、
 * 把视图事件交给共享绑定层 `useTaskWorkspace`。
 *
 * 「筛选变化 → 重新请求」和「会话筛选」都在 `useTaskWorkspace` 里，与 VS Code 同一份
 * （此前两处各写一份：VS Code 漏了 watch，Web `views/Tasks.vue` 漏了 route → sessionFilter）。
 */
const route = useRoute()
const router = useRouter()
const userStore = useUserStore()

const taskWorkspace = useTaskWorkspace({
  // 侧栏「Agent Task」入口带 `?session_id=`；从全局导航进来不带 → 看全量。
  params: () => ({
    session_id: typeof route.query.session_id === 'string' ? route.query.session_id : '',
    parent_id: typeof route.query.parent_id === 'string' ? route.query.parent_id : '',
  }),
  commentAuthor: 'web-user',
  onClosed: () => {
    void router.replace({ path: '/tasks' })
  },
  onDeleted: () => {
    void router.replace({ path: '/tasks' })
  },
})

const { store: taskStore, listProps, listHandlers, detailProps, detailHandlers } = taskWorkspace

/**
 * The route query is the single source of truth for "which task is open":
 * deep links, browser back/forward and card clicks all converge here, while the
 * list stays mounted underneath so the drawer overlays it (same as `main`).
 */
const selectedTaskId = computed(() => {
  const value = route.query.task_id
  return typeof value === 'string' && value.length > 0 ? value : undefined
})

const createOpen = ref(false)

onMounted(() => {
  if (!userStore.isLoggedIn) router.push('/auth')
})

// Only the watcher opens the detail, so a card click issues one `getTaskDetail` call.
watch(
  selectedTaskId,
  (taskId) => {
    if (taskId) void taskWorkspace.openTask(taskId)
  },
  { immediate: true },
)

/** 路由跳转（保留 `?session_id` 等筛选参数，深链刷新后仍是「同一会话的任务」）。 */
function openTask(id: string): void {
  void router.push({ path: '/tasks', query: { ...route.query, task_id: id } })
}

/** 详情抽屉里点「子任务」：既换路由也换数据（子组件自己负责屏幕导航）。 */
function openChild(id: string): void {
  openTask(id)
}

function clearSession(): void {
  taskStore.setSessionFilter('')
  void router.replace({ path: '/tasks' })
}

async function createTask(payload: { name: string; description: string }): Promise<void> {
  await taskWorkspace.createTask(payload)
  createOpen.value = false
}
</script>

<template>
  <div class="broca-view">
    <TaskListScreen
      v-bind="listProps"
      v-on="listHandlers"
      @open="openTask"
      @edit="openTask"
      @create="createOpen = true"
      @clear-session="clearSession"
    />

    <TaskDetailScreen
      :visible="Boolean(selectedTaskId)"
      :detail="detailProps.detail"
      :loading="detailProps.loading"
      v-on="detailHandlers"
      @open-child="openChild"
    />

    <CreateTaskDialog v-model:visible="createOpen" @create="createTask" />
  </div>
</template>

<style scoped>
.broca-view {
  padding: var(--broca-space-3);
}
</style>
