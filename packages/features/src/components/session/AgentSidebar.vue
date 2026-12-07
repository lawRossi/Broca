<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { Agent } from '@broca/protocol'
import { mobileClass } from './sessionModel.ts'
import type { Agent as ExtendedAgent } from '../../stores/agentSlice.ts'

const props = withDefaults(
  defineProps<{
    agents: readonly Agent[]
    visibleIds?: readonly string[]
    mobile?: boolean
    currentAgentId?: string
  }>(),
  { visibleIds: () => [], mobile: false, currentAgentId: '' },
)

const emit = defineEmits<{
  toggle: [agentId: string, visible: boolean]
  /** Card click: host opens the config dialog. */
  configure: [agent: Agent]
  settings: []
  stop: [agentId: string]
  /** Header ✕ (mobile only): host collapses the sidebar. */
  close: []
}>()

/** Sort: current (main) agent first. */
const sortedAgents = computed(() => {
  const list = [...props.agents]
  const mainId = props.currentAgentId
  if (!mainId) return list
  const idx = list.findIndex((a) => a.agent_id === mainId)
  if (idx > 0) {
    const main = list.splice(idx, 1)[0]
    if (main) list.unshift(main)
  }
  return list
})

const allVisible = computed(
  () => props.agents.length > 0 && props.agents.every((a) => props.visibleIds.includes(a.agent_id)),
)

function isVisible(id: string): boolean {
  return props.visibleIds.length === 0 || props.visibleIds.includes(id)
}

function toggleAll(): void {
  if (allVisible.value) {
    for (const agent of props.agents) {
      if (isVisible(agent.agent_id)) emit('toggle', agent.agent_id, false)
    }
  } else {
    for (const agent of props.agents) {
      if (!isVisible(agent.agent_id)) emit('toggle', agent.agent_id, true)
    }
  }
}

// Filter dropdown visibility (v-show keeps the checkboxes in the DOM).
const showFilter = ref(false)
/** 过滤菜单根节点：判断「点击是否发生在菜单外」用（含触发按钮本身）。 */
const filterRef = ref<HTMLElement | null>(null)

/**
 * 回归：菜单弹出后点页面其他地方不收起，浮层会一直挡在聊天区上方。
 * 用捕获阶段的 `pointerdown`（鼠标/触摸统一）判定落点；触发按钮包含在根节点内，
 * 因此点它仍走正常的 toggle 逻辑，不会被这里提前关掉。
 */
function closeFilterOnOutside(event: Event): void {
  const root = filterRef.value
  const target = event.target as Node | null
  if (!root || !target || root.contains(target)) return
  showFilter.value = false
}

function closeFilterOnEscape(event: KeyboardEvent): void {
  if (event.key === 'Escape') showFilter.value = false
}

function bindFilterDismiss(open: boolean): void {
  if (typeof document === 'undefined') return
  const method = open ? 'addEventListener' : 'removeEventListener'
  document[method]('pointerdown', closeFilterOnOutside as EventListener, true)
  document[method]('keydown', closeFilterOnEscape as EventListener, true)
}

watch(showFilter, bindFilterDismiss)
onBeforeUnmount(() => bindFilterDismiss(false))

// Status pill (colored dot + label), matching the VS Code extension palette.
interface StatusCfg {
  color: string
  bg: string
  label: string
}
const statusConfig: Record<string, StatusCfg> = {
  idle: { color: 'var(--broca-color-success)', bg: 'rgba(34, 197, 94, 0.12)', label: '空闲' },
  running: { color: 'var(--broca-color-primary)', bg: 'rgba(59, 130, 246, 0.12)', label: '运行中' },
  busy: { color: 'var(--broca-color-primary)', bg: 'rgba(59, 130, 246, 0.12)', label: '运行中' },
  connecting: { color: 'var(--broca-color-warning)', bg: 'rgba(234, 179, 8, 0.12)', label: '连接中' },
  // 显式暂停（/pause 或 request_pause）：后端 agent_status 会落成 "paused"，
  // 少了这一项就会落到 disconnected 兜底、把"已暂停"显示成"断开"。
  paused: { color: 'var(--broca-color-warning)', bg: 'rgba(234, 179, 8, 0.12)', label: '已暂停' },
  disconnected: { color: 'var(--broca-color-fg-muted)', bg: 'rgba(156, 163, 175, 0.12)', label: '断开' },
}
function statusCfg(status?: string): StatusCfg {
  return statusConfig[status || 'disconnected'] || statusConfig.disconnected!
}

/** Full, comma-separated counter (parity with the VS Code extension sidebar). */
function formatCount(n?: number): string {
  return (n || 0).toLocaleString()
}
</script>

<template>
  <aside class="broca-agent-sidebar" :class="mobileClass(mobile)" data-testid="agent-sidebar">
    <!-- Header: title + filter + close (mobile) -->
    <header class="broca-agent-sidebar__header">
      <span class="broca-agent-sidebar__title">Agents</span>
      <div class="broca-agent-sidebar__header-actions">
        <div v-if="agents.length" ref="filterRef" class="broca-agent-sidebar__filter">
          <button
            class="broca-agent-sidebar__icon-btn"
            type="button"
            title="过滤Agent消息"
            aria-label="Filter agents"
            :aria-expanded="showFilter ? 'true' : 'false'"
            data-testid="agent-filter-trigger"
            @click="showFilter = !showFilter"
          >
            🎛️
          </button>
          <div v-show="showFilter" class="broca-agent-sidebar__filter-menu" @click.stop>
            <label class="broca-agent-sidebar__filter-item">
              <input type="checkbox" :checked="allVisible" @change="toggleAll" />
              <span>全部</span>
            </label>
            <label
              v-for="agent in sortedAgents"
              :key="`filter-${agent.agent_id}`"
              class="broca-agent-sidebar__filter-item"
            >
              <input
                type="checkbox"
                :checked="isVisible(agent.agent_id)"
                :aria-label="agent.name"
                @change="emit('toggle', agent.agent_id, !isVisible(agent.agent_id))"
              />
              <span class="broca-agent-sidebar__filter-name" :title="agent.name">{{
                agent.name || agent.agent_id
              }}</span>
            </label>
          </div>
        </div>
        <button
          class="broca-agent-sidebar__icon-btn broca-agent-sidebar__close"
          type="button"
          title="关闭"
          @click="emit('close')"
        >
          ✕
        </button>
      </div>
    </header>

    <!-- Agent list -->
    <div class="broca-agent-sidebar__list">
      <div v-if="agents.length === 0" class="broca-agent-sidebar__empty">
        <span class="broca-agent-sidebar__empty-icon">🤖</span>
        <span>暂无Agent</span>
      </div>

      <div
        v-for="agent in sortedAgents"
        :key="agent.agent_id"
        class="broca-agent-sidebar__card"
        :class="{ 'broca-agent-sidebar__card--main': currentAgentId === agent.agent_id }"
        :data-testid="`agent-card-${agent.agent_id}`"
        @click="emit('configure', agent)"
      >
        <div class="broca-agent-sidebar__card-head">
          <div class="broca-agent-sidebar__agent-info">
            <div class="broca-agent-sidebar__name-group">
              <span class="broca-agent-sidebar__name">{{ agent.name || agent.agent_id }}</span>
              <span class="broca-agent-sidebar__role">{{ agent.role || '未指定' }}</span>
            </div>
          </div>
          <div class="broca-agent-sidebar__actions">
            <span
              class="broca-agent-sidebar__status"
              :data-status="agent.status || 'unknown'"
              :style="{ color: statusCfg(agent.status).color, background: statusCfg(agent.status).bg }"
            >
              <span
                class="broca-agent-sidebar__status-dot"
                :class="{ 'is-pulse': agent.status === 'running' }"
                :style="{ background: statusCfg(agent.status).color }"
              />
              {{ statusCfg(agent.status).label }}
            </span>
            <button
              v-if="agent.status === 'running' || agent.status === 'busy'"
              class="broca-agent-sidebar__abort"
              type="button"
              title="中断此 Agent"
              aria-label="中断此 Agent"
              data-testid="agent-stop-btn"
              @click.stop="emit('stop', agent.agent_id)"
            >
              <svg class="broca-agent-sidebar__abort-icon" viewBox="0 0 12 12" aria-hidden="true">
                <rect x="2.6" y="2.6" width="6.8" height="6.8" rx="1.6" fill="currentColor" />
              </svg>
            </button>
          </div>
        </div>

        <p v-if="agent.description" class="broca-agent-sidebar__desc">{{ agent.description }}</p>

        <!-- One shared panel for all four counters (single raised block). -->
        <div class="broca-agent-sidebar__stats" data-testid="agent-stats">
          <div class="broca-agent-sidebar__stat">
            <span class="broca-agent-sidebar__stat-icon" style="background: rgba(59, 130, 246, 0.12)">💬</span>
            <div class="broca-agent-sidebar__stat-text">
              <span class="broca-agent-sidebar__stat-label">调用次数</span>
              <span class="broca-agent-sidebar__stat-value" style="color: var(--broca-color-primary)">{{
                formatCount((agent as ExtendedAgent).total_llm_calls)
              }}</span>
            </div>
          </div>
          <div v-if="(agent as ExtendedAgent).last_context_length !== undefined" class="broca-agent-sidebar__stat">
            <span class="broca-agent-sidebar__stat-icon" style="background: rgba(168, 85, 247, 0.12)">📄</span>
            <div class="broca-agent-sidebar__stat-text">
              <span class="broca-agent-sidebar__stat-label">上下文</span>
              <span class="broca-agent-sidebar__stat-value" style="color: #a855f7">{{
                formatCount((agent as ExtendedAgent).last_context_length)
              }}</span>
            </div>
          </div>
          <div class="broca-agent-sidebar__stat">
            <span class="broca-agent-sidebar__stat-icon" style="background: rgba(34, 197, 94, 0.12)">⬇️</span>
            <div class="broca-agent-sidebar__stat-text">
              <span class="broca-agent-sidebar__stat-label">输入 Token</span>
              <span class="broca-agent-sidebar__stat-value" style="color: var(--broca-color-success)">{{
                formatCount((agent as ExtendedAgent).total_input_tokens)
              }}</span>
            </div>
          </div>
          <div class="broca-agent-sidebar__stat">
            <span class="broca-agent-sidebar__stat-icon" style="background: rgba(234, 179, 8, 0.12)">⬆️</span>
            <div class="broca-agent-sidebar__stat-text">
              <span class="broca-agent-sidebar__stat-label">输出 Token</span>
              <span class="broca-agent-sidebar__stat-value" style="color: var(--broca-color-warning)">{{
                formatCount((agent as ExtendedAgent).total_output_tokens)
              }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <slot />
  </aside>
</template>

<style scoped>
/* Sidebar root — fills the ChatWorkspace left region. */
.broca-agent-sidebar {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 12rem;
  min-height: 100%;
  overflow-y: auto;
}
.broca-agent-sidebar.broca-session--mobile {
  width: 100%;
}

/* ===== Header ===== */
.broca-agent-sidebar__header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 12px;
  margin-bottom: 4px;
  border-bottom: 1px solid var(--broca-color-border);
  flex-shrink: 0;
}
.broca-agent-sidebar__title {
  font-weight: 600;
  font-size: 13px;
  color: var(--broca-color-fg);
}
.broca-agent-sidebar__header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}
.broca-agent-sidebar__filter {
  position: relative;
}
.broca-agent-sidebar__icon-btn {
  background: none;
  border: none;
  color: var(--broca-color-fg-muted);
  cursor: pointer;
  font-size: 13px;
  padding: 2px 4px;
  border-radius: 3px;
  line-height: 1;
}
@media (hover: hover) {
  .broca-agent-sidebar__icon-btn:hover {
    background: var(--broca-color-surface-raised);
    color: var(--broca-color-fg);
  }
}
.broca-agent-sidebar__close {
  display: none;
}

/* Filter dropdown menu */
.broca-agent-sidebar__filter-menu {
  position: absolute;
  top: 100%;
  right: 0;
  margin-top: 4px;
  min-width: 160px;
  max-height: 240px;
  overflow-y: auto;
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: 6px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
  z-index: 200;
  padding: 4px 0;
}
.broca-agent-sidebar__filter-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  font-size: 12px;
  color: var(--broca-color-fg);
  cursor: pointer;
  white-space: nowrap;
}
@media (hover: hover) {
  .broca-agent-sidebar__filter-item:hover {
    background: var(--broca-color-surface-raised);
  }
}
.broca-agent-sidebar__filter-item input[type='checkbox'] {
  flex-shrink: 0;
  margin: 0;
  cursor: pointer;
}
.broca-agent-sidebar__filter-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 120px;
}

/* ===== Agent list ===== */
.broca-agent-sidebar__list {
  flex: 1;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  overflow-y: auto;
}
.broca-agent-sidebar__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 24px;
  color: var(--broca-color-fg-muted);
  font-size: 12px;
}
.broca-agent-sidebar__empty-icon {
  font-size: 26px;
  opacity: 0.5;
}

/* ===== Agent card ===== */
.broca-agent-sidebar__card {
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: 8px;
  padding: 15px 10px;
  cursor: pointer;
  transition: all 0.15s ease;
}
@media (hover: hover) {
  .broca-agent-sidebar__card:hover {
    border-color: var(--broca-color-primary);
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.1);
  }
}
.broca-agent-sidebar__card--main {
  border-color: var(--broca-color-primary);
  border-width: 1.5px;
}

.broca-agent-sidebar__card-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 8px;
}
.broca-agent-sidebar__agent-info {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
  flex: 1;
}
.broca-agent-sidebar__name-group {
  min-width: 0;
  flex: 1;
}
.broca-agent-sidebar__name {
  font-size: 13px;
  font-weight: 600;
  color: var(--broca-color-fg);
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-agent-sidebar__role {
  font-size: 10px;
  color: var(--broca-color-fg-muted);
  display: block;
}
.broca-agent-sidebar__actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

/* Status pill (dot + label) */
.broca-agent-sidebar__status {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  padding: 1px 8px;
  border-radius: 10px;
  font-weight: 500;
  white-space: nowrap;
}
.broca-agent-sidebar__status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}
.broca-agent-sidebar__status-dot.is-pulse {
  animation: broca-agent-pulse 1.2s ease-in-out infinite;
}
@keyframes broca-agent-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.3;
  }
}

/* Abort — compact rounded-rect icon button.
 * `align-self: stretch` makes its height identical to the status pill in the same
 * row (no magic numbers). `min-height: 0` is mandatory: the shared
 * `[data-broca-ui] button` base rule forces `min-height: var(--broca-touch-min)`
 * (32px) on every button, which otherwise overrides the local height. */
.broca-agent-sidebar__abort {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  align-self: stretch;
  flex: 0 0 auto;
  width: 16px;
  min-height: 0;
  min-width: 0;
  padding: 0;
  line-height: 0;
  background: rgba(239, 68, 68, 0.1);
  border: 1px solid rgba(239, 68, 68, 0.22);
  border-radius: 4px;
  color: var(--broca-color-danger);
  cursor: pointer;
  transition:
    background 0.15s ease,
    border-color 0.15s ease,
    transform 0.1s ease;
}
@media (hover: hover) {
  .broca-agent-sidebar__abort:hover {
    background: rgba(239, 68, 68, 0.2);
    border-color: rgba(239, 68, 68, 0.45);
  }
}
.broca-agent-sidebar__abort:active {
  transform: scale(0.92);
}
.broca-agent-sidebar__abort:focus-visible {
  outline: 2px solid rgba(239, 68, 68, 0.45);
  outline-offset: 1px;
}
.broca-agent-sidebar__abort-icon {
  width: 7px;
  height: 7px;
  display: block;
}

/* Description (2-line clamp) */
.broca-agent-sidebar__desc {
  font-size: 11px;
  color: var(--broca-color-fg-muted);
  margin: 6px 0 0;
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* Stats grid — one shared raised panel; the four counters only split the space.
 * Horizontal padding is deliberately tight so 11+ digit counters fit. */
.broca-agent-sidebar__stats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 6px;
  margin-top: 12px;
  padding: 6px 5px;
  border-radius: 6px;
  background: var(--broca-color-surface-raised);
}
.broca-agent-sidebar__stat {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.broca-agent-sidebar__stat-icon {
  width: 18px;
  height: 18px;
  border-radius: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  flex-shrink: 0;
}
.broca-agent-sidebar__stat-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}
.broca-agent-sidebar__stat-label {
  font-size: 9px;
  color: var(--broca-color-fg-muted);
  line-height: 1.1;
}
/* Full counters (parity with the VS Code sidebar) — 10px mono keeps 10+ digits
 * inside the cell; ellipsis is only a last-resort guard. */
.broca-agent-sidebar__stat-value {
  font-size: 10px;
  font-weight: 600;
  font-family: var(--broca-font-mono);
  line-height: 1.2;
  letter-spacing: -0.03em;
  min-width: 0;
  max-width: 100%;
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Mobile: show close button, full width overlay */
.broca-session--mobile .broca-agent-sidebar__close {
  display: inline-flex;
}
</style>
