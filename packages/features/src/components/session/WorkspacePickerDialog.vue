<script setup lang="ts">
/**
 * 共享的「选择工作目录」弹窗（对齐 main 分支 web 的 WorkspacePicker）。
 *
 * 只依赖协议里的 `listFiles` / `getHomeDirectory` 两个 op，因此 Web 与 VS Code
 * webview 走完全相同的实现（不需要任何宿主专属代码）。日志：目录列表只显示目录，
 * 点目录进入下一级，底部「确定选择当前目录」把路径回传给调用方。
 */
import { computed, ref, watch } from 'vue'
import { UiButton, UiDialog } from '@broca/ui'
import { usePlatform, type ApiClient } from '@broca/protocol'

interface DirEntry {
  name: string
  path: string
}

const props = withDefaults(
  defineProps<{
    visible: boolean
    /** 打开时定位到的目录；留空则从 home 目录开始。 */
    initialPath?: string
    /** 移动端：全屏弹窗（与创建会话弹窗一致，列表能多显示几行）。 */
    mobile?: boolean
    /** 可选覆盖；缺省回落到 usePlatform().apiClient（便于测试注入）。 */
    apiClient?: ApiClient
  }>(),
  { initialPath: '', mobile: false, apiClient: undefined },
)

const emit = defineEmits<{
  'update:visible': [value: boolean]
  /** 用户确认选中的目录（绝对路径）。 */
  select: [path: string]
}>()

function resolveApi(): ApiClient | null {
  if (props.apiClient) return props.apiClient
  try {
    return usePlatform().apiClient
  } catch {
    return null
  }
}

const currentPath = ref('')
const parentPath = ref('')
const entries = ref<DirEntry[]>([])
const loading = ref(false)
const error = ref('')

const canGoUp = computed(() => Boolean(parentPath.value))
const pathLabel = computed(() => currentPath.value || '…')

async function load(path?: string): Promise<void> {
  const api = resolveApi()
  error.value = ''
  if (!api) return
  loading.value = true
  try {
    const response = (await api.call('listFiles', path ? { path } : {})) as {
      current_path?: string
      parent_path?: string
      files?: Array<{ name?: string; path?: string; is_dir?: boolean }>
    }
    currentPath.value = response?.current_path ?? path ?? ''
    parentPath.value = response?.parent_path ?? ''
    entries.value = (response?.files ?? [])
      .filter((entry) => entry.is_dir && entry.path)
      .map((entry) => ({ name: entry.name ?? String(entry.path), path: String(entry.path) }))
  } catch (cause) {
    entries.value = []
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

async function resolveStart(): Promise<void> {
  if (props.initialPath) {
    await load(props.initialPath)
    return
  }
  const api = resolveApi()
  let home = ''
  try {
    home = (await api?.call('getHomeDirectory', undefined))?.home_dir ?? ''
  } catch {
    home = ''
  }
  await load(home || undefined)
}

watch(
  () => props.visible,
  (open) => {
    if (open) void resolveStart()
  },
  { immediate: true },
)

function close(): void {
  emit('update:visible', false)
}

function enter(path: string): void {
  void load(path)
}

function goUp(): void {
  if (parentPath.value) void load(parentPath.value)
}

function confirm(): void {
  if (!currentPath.value) return
  emit('select', currentPath.value)
  close()
}
</script>

<template>
  <UiDialog
    :model-value="visible"
    title="选择工作目录"
    width="640px"
    :fullscreen="mobile"
    data-testid="workspace-picker"
    @update:model-value="emit('update:visible', $event)"
  >
    <div class="broca-workspace-picker" :class="{ 'broca-workspace-picker--mobile': mobile }">
      <div class="broca-workspace-picker__bar">
        <UiButton size="small" data-testid="workspace-picker-up" :disabled="!canGoUp" @click="goUp">↑ 上级</UiButton>
        <span class="broca-workspace-picker__path" data-testid="workspace-picker-path">{{ pathLabel }}</span>
      </div>
      <p v-if="error" class="broca-workspace-picker__error" role="alert">{{ error }}</p>
      <div class="broca-workspace-picker__list" data-testid="workspace-picker-list">
        <p v-if="loading" class="broca-workspace-picker__hint">正在加载目录…</p>
        <p v-else-if="!entries.length" class="broca-workspace-picker__hint">该目录下没有子目录</p>
        <button
          v-for="entry in entries"
          :key="entry.path"
          type="button"
          class="broca-workspace-picker__item"
          :data-testid="`workspace-dir-${entry.name}`"
          @click="enter(entry.path)"
        >
          <span class="broca-workspace-picker__icon" aria-hidden="true">📁</span>
          <span class="broca-workspace-picker__name">{{ entry.name }}</span>
        </button>
      </div>
    </div>

    <template #footer>
      <UiButton data-testid="workspace-picker-cancel" @click="close">取消</UiButton>
      <UiButton type="primary" data-testid="workspace-picker-confirm" :disabled="!currentPath" @click="confirm">
        确定选择当前目录
      </UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.broca-workspace-picker {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-workspace-picker__bar {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  min-width: 0;
}
.broca-workspace-picker__path {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--broca-font-mono);
  font-size: var(--broca-text-sm);
  color: var(--broca-color-fg-muted);
}
.broca-workspace-picker__list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 42vh;
  overflow-y: auto;
  padding: var(--broca-space-2);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
}
.broca-workspace-picker__item {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  min-height: 0;
  padding: var(--broca-space-2) var(--broca-space-2);
  border: 0;
  border-radius: var(--broca-radius-sm);
  background: transparent;
  color: var(--broca-color-fg);
  font-size: var(--broca-text-sm);
  text-align: left;
  cursor: pointer;
}
.broca-workspace-picker__item:focus-visible {
  background: var(--broca-color-surface-raised);
  outline: none;
}

@media (hover: hover) {
  .broca-workspace-picker__item:hover {
    background: var(--broca-color-surface-raised);
    outline: none;
  }
}
.broca-workspace-picker__name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-workspace-picker__hint {
  margin: 0;
  padding: var(--broca-space-2);
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-sm);
}
.broca-workspace-picker__error {
  margin: 0;
  color: var(--broca-color-danger);
  font-size: var(--broca-text-sm);
}
/* 窄屏：14px 字 + 8px 内边距只做出 25px 高的行，手指点不中（回归：移动端目录
 * 条目过小）。抬到触摸目标高度 + 16px 字，并放大图标。 */
@media (max-width: 640px) {
  .broca-workspace-picker__item {
    min-height: var(--broca-touch-min);
    gap: var(--broca-space-3);
    padding: var(--broca-space-2) var(--broca-space-3);
    font-size: var(--broca-text-base);
  }
  .broca-workspace-picker__icon {
    font-size: var(--broca-text-lg);
    line-height: 1;
  }
  .broca-workspace-picker__bar :deep(.ui-button) {
    min-height: var(--broca-touch-min);
    padding-inline: var(--broca-space-3);
    font-size: var(--broca-text-sm);
  }
}
/* 全屏形态（`mobile`）让列表吃满剩余高度：父级 `.ui-dialog__body` 是定高 flex 项，
 * 42vh 的上限会在 13 行之后留一大片空白。非全屏弹窗保持原来的自适应高度。 */
.broca-workspace-picker--mobile {
  height: 100%;
}
.broca-workspace-picker--mobile .broca-workspace-picker__list {
  flex: 1 1 auto;
  max-height: none;
}
</style>
