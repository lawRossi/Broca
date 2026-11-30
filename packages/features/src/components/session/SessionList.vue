<script setup lang="ts">
import type { Session } from '@broca/protocol'
import { UiPagination } from '@broca/ui'
import SessionCard from './SessionCard.vue'

withDefaults(
  defineProps<{
    sessions: readonly Session[]
    selectedIds?: readonly string[]
    loading?: boolean
    total?: number
    page?: number
    pageSize?: number
    /** 透传给卡片：是否区分单击/双击（移动端关掉，单击立即打开）。 */
    doubleClickOpen?: boolean
    /** 空列表时的提示（「只看当前项目」筛选下为空 → 提示可以关掉筛选）。 */
    emptyHint?: string
  }>(),
  { selectedIds: () => [], loading: false, total: 0, page: 1, pageSize: 20, doubleClickOpen: true, emptyHint: '' },
)

const emit = defineEmits<{
  select: [sessionId: string]
  deselect: [sessionId: string]
  open: [sessionId: string]
  /** 双击卡片：在宿主的新 tab/面板打开该会话。 */
  openInNew: [sessionId: string]
  remove: [sessionId: string]
  rename: [session: Session]
  refresh: []
  pageChange: [page: number]
}>()
</script>

<template>
  <div class="broca-session-list" data-testid="session-list">
    <p v-if="loading" role="status">Loading sessions…</p>
    <p v-else-if="!sessions.length" class="broca-session-list__empty" data-testid="session-list-empty">
      {{ emptyHint || 'No sessions found.' }}
    </p>
    <SessionCard
      v-for="session in sessions"
      :key="session.session_id"
      :session="session"
      :double-click-open="doubleClickOpen"
      @open="emit('open', $event)"
      @open-in-new="emit('openInNew', $event)"
      @remove="emit('remove', $event)"
      @refresh="emit('refresh')"
    />
    <UiPagination
      v-if="total > pageSize"
      :total="total"
      :current-page="page"
      :page-size="pageSize"
      @current-change="emit('pageChange', $event)"
    />
  </div>
</template>

<style scoped>
.broca-session-list {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  /* 与上方的搜索/筛选行拉开距离，第一张卡片不贴边 */
  margin-top: var(--broca-space-4);
}
.broca-session-list__empty {
  color: var(--broca-color-fg-muted);
}
</style>
