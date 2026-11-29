<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { JobDetailScreen, JobListScreen, useJobWorkspace, useUserStore } from '@broca/features'

/**
 * Web 宿主只做登录守卫 + 路由（`?session_id` / `?job_id`）+ 屏幕事件转发；
 * 筛选重拉与会话筛选都在共享 `useJobWorkspace` 里（与 VS Code 同一份实现）。
 */
const route = useRoute()
const router = useRouter()
const userStore = useUserStore()

const jobWorkspace = useJobWorkspace({
  params: () => ({
    session_id: typeof route.query.session_id === 'string' ? route.query.session_id : '',
  }),
  onClosed: () => {
    void router.replace({ path: '/jobs' })
  },
  onDeleted: () => {
    void router.replace({ path: '/jobs' })
  },
})

const { store: jobStore, listProps, listHandlers, detailProps, detailHandlers } = jobWorkspace

/**
 * `/jobs?job_id=…` is the single source of truth for "detail drawer is open"
 * (deep links, browser back/forward and card clicks all converge here).
 * The list stays mounted underneath so the drawer overlays it, same as `main`.
 */
const selectedJobId = computed(() => {
  const value = route.query.job_id
  return typeof value === 'string' && value.length > 0 ? value : undefined
})

const executing = computed(() => (jobStore.selectedJobId ? jobStore.isExecuting(jobStore.selectedJobId) : false))

onMounted(() => {
  if (!userStore.isLoggedIn) router.push('/auth')
})

// Only the watcher opens the detail, so a card click issues one `getJobDetail` call.
watch(
  selectedJobId,
  (jobId) => {
    if (jobId) void jobWorkspace.openJob(jobId)
  },
  { immediate: true },
)

/** 路由跳转（保留 `?session_id`，深链刷新后仍是「同一会话的 Job」）。 */
function openJob(id: string): void {
  void router.push({ path: '/jobs', query: { ...route.query, job_id: id } })
}

function clearSession(): void {
  jobStore.setSessionFilter('')
  void router.replace({ path: '/jobs' })
}
</script>

<template>
  <div class="broca-view">
    <JobListScreen v-bind="listProps" v-on="listHandlers" @open="openJob" @clear-session="clearSession" />

    <JobDetailScreen
      :visible="Boolean(selectedJobId)"
      :detail="detailProps.detail"
      :loading="detailProps.loading"
      :executing="executing"
      v-on="detailHandlers"
    />
  </div>
</template>

<style scoped>
.broca-view {
  padding: var(--broca-space-3);
}
</style>
