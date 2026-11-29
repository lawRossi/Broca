<script setup lang="ts">
/**
 * 编排管理页（`/crews`）。
 *
 * 页面本体是 `@broca/features` 的 `CrewWorkspace`（与 VS Code 编排面板同一实现），
 * 宿主只负责：登录守卫、把路由 query 的 `session_id` 交给 `useCrewWorkspace()`、
 * 以及「查看聊天日志」的 Web 落地方式（带 `execution_id` 跳聊天页）。
 */
import { computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { CrewWorkspace, screenRoute, useCrewWorkspace, useUserStore } from '@broca/features'
import type { CrewExecution } from '@broca/protocol'

const route = useRoute()
const router = useRouter()
const userStore = useUserStore()

const sessionId = computed(() => String(route.query.session_id ?? ''))

const crew = useCrewWorkspace({
  sessionId,
  onOpenChat: (execution: CrewExecution) => {
    void router.push(
      screenRoute({
        screen: 'chat',
        params: { session_id: execution.session_id, execution_id: execution.execution_id },
      }),
    )
  },
})

onMounted(() => {
  if (!userStore.isLoggedIn) void router.push('/auth')
})
</script>

<template>
  <div class="broca-view">
    <CrewWorkspace v-bind="crew.props" v-on="crew.handlers" show-back-to-chat />
  </div>
</template>

<style scoped>
.broca-view {
  padding: var(--broca-space-3);
}
</style>
