<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { UiDialog } from '@broca/ui'
import { isRequestResolvedData, requestResolvedEvent, usePlatform } from '@broca/protocol'
import type { MessageData } from '@broca/protocol'

/**
 * Shared permission dialog — 布局/文案与 `main` 分支 Web 版一致（工具权限四选一 2×2 网格
 * + 通用权限 2 按钮），Web 与 VS Code 共用同一实现。
 *
 * `request_resolved` 是会话级广播：只关闭匹配 requestId 的弹窗，且回调只触发一次（C04）。
 */
const props = withDefaults(
  defineProps<{
    visible: boolean
    message: string
    requestType?: string
    requestId?: string
    senderId?: string
    /** 移动端：宽度改用 92%，避免 480px 固定宽度溢出视口。 */
    mobile?: boolean
  }>(),
  { requestType: 'general', mobile: false },
)

const emit = defineEmits<{
  'update:visible': [value: boolean]
  respond: [granted: boolean, sessionAction?: string]
  resolved: [requestId: string]
}>()

const ctx = usePlatform()
const settled = ref(new Set<string>())
const isToolPermission = computed(() => props.requestType === 'tool')
const width = computed(() => (props.mobile ? '92%' : '480px'))

/** 工具权限四选一：与 `main` 分支 Web 版一致的顺序、图标与说明文案。 */
const toolChoices = [
  {
    testId: 'perm-forbid-session',
    icon: '🔒',
    label: '当前会话都不允许',
    desc: '后续不再询问',
    granted: false,
    sessionAction: 'forbid',
  },
  {
    testId: 'perm-deny-once',
    icon: '❌',
    label: '单次不允许',
    desc: '仅本次拒绝',
    granted: false,
    sessionAction: undefined,
  },
  {
    testId: 'perm-allow-once',
    icon: '✅',
    label: '单次允许',
    desc: '仅本次执行',
    granted: true,
    sessionAction: undefined,
  },
  {
    testId: 'perm-allow-session',
    icon: '🔓',
    label: '当前会话都允许',
    desc: '后续不再询问',
    granted: true,
    sessionAction: 'allow',
  },
] as const

watch(
  () => props.requestId,
  (id) => {
    if (id) settled.value.delete(id)
  },
)

function closeOnce(requestId: string): void {
  if (settled.value.has(requestId)) return
  settled.value.add(requestId)
  emit('update:visible', false)
  emit('resolved', requestId)
}

const unsubscribe = ctx.realtime.on(requestResolvedEvent.name, (payload) => {
  const record = (payload ?? {}) as { data?: MessageData; request_id?: string }
  const data = (record.data ?? record) as MessageData
  if (!isRequestResolvedData(data)) return
  if (!props.requestId || data.request_id === props.requestId) closeOnce(data.request_id)
})
onBeforeUnmount(unsubscribe)

function respond(granted: boolean, sessionAction?: string): void {
  emit('respond', granted, sessionAction)
  emit('update:visible', false)
}
</script>

<template>
  <UiDialog
    :model-value="visible"
    :title="isToolPermission ? '工具权限请求' : '权限请求'"
    :width="width"
    :show-close="false"
    :close-on-click-modal="false"
    :close-on-press-escape="false"
    data-testid="permission-dialog"
    @update:model-value="emit('update:visible', $event)"
  >
    <div class="broca-permission__body">
      <div class="broca-permission__icon" aria-hidden="true">{{ isToolPermission ? '🔧' : '🔐' }}</div>
      <div class="broca-permission__message" role="alert">{{ message }}</div>
    </div>
    <template #footer>
      <!-- 工具权限：2×2 四选一（当前会话拒绝 / 单次拒绝 / 单次允许 / 当前会话允许） -->
      <div v-if="isToolPermission" class="broca-permission__grid">
        <button
          v-for="choice in toolChoices"
          :key="choice.testId"
          type="button"
          class="broca-permission__choice"
          :data-testid="choice.testId"
          @click="respond(choice.granted, choice.sessionAction)"
        >
          <span class="broca-permission__choice-label">{{ choice.icon }} {{ choice.label }}</span>
          <span class="broca-permission__choice-desc">{{ choice.desc }}</span>
        </button>
      </div>
      <!-- 通用权限：拒绝 / 允许 -->
      <div v-else class="broca-permission__actions">
        <button type="button" class="broca-permission__action" data-testid="perm-deny" @click="respond(false)">
          拒绝
        </button>
        <button type="button" class="broca-permission__action" data-testid="perm-allow" @click="respond(true)">
          允许
        </button>
      </div>
    </template>
  </UiDialog>
</template>

<style scoped>
.broca-permission__body {
  display: flex;
  align-items: flex-start;
  gap: var(--broca-space-3);
  padding: var(--broca-space-1) 0;
}
.broca-permission__icon {
  font-size: 1.5rem;
  line-height: 1;
  margin-top: 2px;
}
.broca-permission__message {
  flex: 1;
  min-width: 0;
  white-space: pre-wrap;
  word-break: break-word;
  overflow-wrap: break-word;
  font-size: var(--broca-text-sm);
  line-height: 1.5;
  color: var(--broca-color-fg);
}
.broca-permission__grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--broca-space-2);
  width: 100%;
}
.broca-permission__choice {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-height: 56px;
  padding: 10px 12px;
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg);
  background: var(--broca-color-surface-raised);
  color: var(--broca-color-fg);
  font-family: inherit;
  font-size: inherit;
  text-align: center;
  white-space: normal;
  line-height: 1.3;
  cursor: pointer;
  user-select: none;
  transition:
    background var(--broca-transition-fast),
    border-color var(--broca-transition-fast);
}
@media (hover: hover) {
  .broca-permission__choice:hover {
    background: var(--broca-color-primary-soft);
    border-color: var(--broca-color-primary);
  }
}
.broca-permission__choice:active {
  background: var(--broca-color-primary-soft);
}
.broca-permission__choice:focus-visible {
  outline: var(--broca-focus-ring);
}
.broca-permission__choice-label {
  display: block;
  width: 100%;
  font-size: var(--broca-text-sm);
  font-weight: var(--broca-font-medium);
  line-height: 1.4;
}
.broca-permission__choice-desc {
  display: block;
  width: 100%;
  font-size: var(--broca-text-xs);
  opacity: 0.6;
  line-height: 1.3;
}
@media (hover: hover) {
  .broca-permission__choice:hover .broca-permission__choice-desc {
    opacity: 0.8;
  }
}
.broca-permission__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--broca-space-3);
  width: 100%;
}
.broca-permission__action {
  min-height: var(--broca-touch-min);
  padding: var(--broca-space-1) var(--broca-space-4);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  font-family: inherit;
  font-size: var(--broca-text-sm);
  cursor: pointer;
  transition:
    background var(--broca-transition-fast),
    border-color var(--broca-transition-fast);
}
@media (hover: hover) {
  .broca-permission__action:hover {
    background: var(--broca-color-primary-soft);
    border-color: var(--broca-color-primary);
  }
}
.broca-permission__action:focus-visible {
  outline: var(--broca-focus-ring);
}
</style>
