<script setup lang="ts">
/**
 * Task 3.3 — 消息搜索的**挂载点**（扩展自己的根组件；宿主不再渲染 `ChatSearchDialog`）。
 *
 * 两件事：
 * 1. **开关状态由扩展持有**（`activate.ts` 的 `opened`），这里镜像成本地 `visible` ref 供
 *    `v-model:visible` 使用，并在用户 Esc / 点关闭时同步回去 —— 否则 `opened` 会永远停在
 *    `true`，第二次点 🔍 不会再打开（值没变化 → 没有 watch 回调）。
 * 2. **`sessionId` / `agents` / `mobile` 从共享 store 读**（下面注释里的唯一耦合点）。
 *
 * 为什么没有 `notify`（计划 step 3 的 `notify: ctx.notify` 未接线）：`ChatSearchDialog`
 * 只有 `update:visible / close / search / pageChange / resultOpen` 五个 emit，没有 error
 * 事件；唯一能挂的位置 `search` 在成功与失败**之前**都会触发，接上去会凭空多一条 toast，
 * 既改变可见行为，也会撞 `pnpm verify:visual:web` 里「搜索流程不得出现
 * `.ui-toast--error`」的断言。迁移期的原则是**行为零变化**；需要宿主级提示时由 3.6 再定。
 */
import { computed, ref, watch } from 'vue'
import { useAgentStore, useChatStore } from '@broca/features'
import ChatSearchDialog from './ChatSearchDialog.vue'

const props = withDefaults(
  defineProps<{
    /** 扩展持有的打开状态（`activate.ts` 里的 `opened`）。 */
    opened?: boolean
    /** 显式覆盖（仅测试用）；缺省从 store 读。 */
    sessionId?: string
    agents?: readonly { agent_id: string; name?: string }[]
    mobile?: boolean
  }>(),
  {
    opened: false,
    sessionId: undefined,
    agents: undefined,
    mobile: undefined,
  },
)

const emit = defineEmits<{ 'update:opened': [value: boolean] }>()

/**
 * **唯一允许的 store 耦合点**（见 README）：宿主不再向这个组件传 props，会话与 Agent 只能
 * 从共享 store 读。读的是同一个 pinia 实例（宿主与扩展共用一份运行时），所以「当前会话
 * 切换了就搜新会话」与改造前完全一致。
 */
const chat = useChatStore()
const agentStore = useAgentStore()

const sessionId = computed(() => props.sessionId ?? chat.sessionId)
const agents = computed<readonly { agent_id: string; name?: string }[]>(() => props.agents ?? agentStore.agents)
const mobile = computed(() => props.mobile ?? chat.isMobile)

const visible = ref(props.opened)
watch(
  () => props.opened,
  (value) => {
    if (value !== visible.value) visible.value = value
  },
)
watch(visible, (value) => {
  if (value !== props.opened) emit('update:opened', value)
})
</script>

<template>
  <ChatSearchDialog v-model:visible="visible" :session-id="sessionId" :agents="agents" :mobile="mobile" />
</template>
