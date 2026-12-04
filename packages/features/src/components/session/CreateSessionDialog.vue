<script setup lang="ts">
/**
 * 共享「创建会话」弹窗（对齐 main 分支 web 的 CreateSessionDialog）。
 *
 * 字段与提示文案与 main 一致：会话类型（普通 / Agent 编排）、描述、LLM 提供商、
 * LLM 模型、工作目录（可输入 + 建议 + 浏览）。组件自身只做表单与 provider/model
 * 拉取（走协议 op 表，Web / VS Code 同一份实现），真正的创建交给宿主：
 * 提交时 `emit('create', params)` 并关闭弹窗，宿主持有 store 与跳转逻辑。
 */
import { computed, reactive, ref, watch } from 'vue'
import { UiAutocomplete, UiButton, UiDialog, UiInput, UiRadio, UiRadioGroup, UiSelect } from '@broca/ui'
import { usePlatform, type ApiClient, type CreateSessionParams, type Session } from '@broca/protocol'
import WorkspacePickerDialog from './WorkspacePickerDialog.vue'

const props = withDefaults(
  defineProps<{
    visible: boolean
    /** 会话列表（用于收集工作目录建议，对齐 main 的 workspaceSuggestions）。 */
    sessions?: readonly Session[]
    /** 额外的目录建议（例如宿主已缓存的历史 workspace）。 */
    workspaceSuggestions?: readonly string[]
    /** 宿主正在创建时禁用按钮并显示「正在启动进程...」。 */
    creating?: boolean
    /**
     * 工作目录默认值（VS Code 端由宿主注入当前打开的项目路径）。
     * 只在弹窗打开时（`reset()`）填入输入框，用户改动/清空后不再覆盖。
     */
    defaultWorkspace?: string
    /** 打开时定位的目录（工作目录选择器的起点）。 */
    homeDirectory?: string
    /** 移动端：全屏弹窗（对齐 main 分支 web 的移动端表现）。 */
    mobile?: boolean
    /** 可选覆盖；缺省回落到 usePlatform().apiClient（便于测试注入）。 */
    apiClient?: ApiClient
    /**
     * 宿主提交失败时的错误文案。
     *
     * `submit()` 只 emit `create`，真正的创建在宿主：Web 由 store 弹提示，VS Code 的独立
     * 「创建会话」面板则把宿主回传的错误放回弹窗里（弹窗已被关闭 → 重新打开并标红）。
     */
    errorMessage?: string
  }>(),
  {
    sessions: () => [],
    workspaceSuggestions: () => [],
    creating: false,
    defaultWorkspace: '',
    homeDirectory: '',
    mobile: false,
    apiClient: undefined,
    errorMessage: '',
  },
)

const emit = defineEmits<{
  'update:visible': [value: boolean]
  create: [params: CreateSessionParams]
}>()

const RECENT_WORKSPACES = 'recent_workspaces'

const CATEGORY_OPTIONS = [
  { value: 'normal', label: '普通会话', hint: '创建内置 Agent，适合日常对话和任务' },
  {
    value: 'agent-orchestration',
    label: 'Agent 编排会话',
    hint: '从工作空间加载自定义 Agent，适合多 Agent 编排工作流',
  },
] as const

function resolveApi(): ApiClient | null {
  if (props.apiClient) return props.apiClient
  try {
    return usePlatform().apiClient
  } catch {
    return null
  }
}

function emptyForm(): CreateSessionParams {
  return { category: 'normal', description: '', provider: undefined, model: undefined, workspace: '' }
}

const form = reactive<CreateSessionParams>(emptyForm())
const providers = ref<Array<{ id: string; name: string }>>([])
const models = ref<Array<{ id: string; name: string }>>([])
const loadingProviders = ref(false)
const loadingModels = ref(false)
const error = ref('')
const pickerOpen = ref(false)
const recentWorkspaces = ref<string[]>([])

const providerOptions = computed(() => providers.value.map((p) => ({ label: p.name, value: p.id, disabled: false })))
const modelOptions = computed(() => models.value.map((m) => ({ label: m.name, value: m.id, disabled: false })))
const workspaceSuggestions = computed(() => {
  const seen = new Set<string>()
  for (const item of [
    ...props.workspaceSuggestions,
    props.defaultWorkspace ?? '',
    ...recentWorkspaces.value,
    ...props.sessions.map((session) => session.workspace ?? ''),
  ]) {
    const value = item.trim()
    if (value) seen.add(value)
  }
  return [...seen]
})

function readRecentWorkspaces(): void {
  try {
    const raw: unknown = JSON.parse(usePlatform().storage.get<string>(RECENT_WORKSPACES) || '[]')
    recentWorkspaces.value = Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : []
  } catch {
    recentWorkspaces.value = []
  }
}

async function loadModels(provider: string): Promise<void> {
  const api = resolveApi()
  if (!api || !provider) {
    models.value = []
    return
  }
  const requested = provider
  loadingModels.value = true
  try {
    const result = await api.call('getLLMModels', { provider })
    // 慢响应：用户已经切到别的提供商（或清空）时丢弃，否则会覆盖新的模型列表。
    if (form.provider !== requested) return
    models.value = Array.isArray(result) ? result : []
    // 只有一个可选模型时直接回填：用户不用再多点一次下拉（回归：VS Code 端点了
    // 提供商后模型框还是空的，得自己再选唯一的那个模型）。
    const [only] = models.value
    if (models.value.length === 1 && only) form.model = String(only.id)
  } catch {
    models.value = []
  } finally {
    loadingModels.value = false
  }
}

async function loadProviders(): Promise<void> {
  const api = resolveApi()
  if (!api) return
  loadingProviders.value = true
  try {
    const result = await api.call('getLLMProviders', undefined)
    providers.value = Array.isArray(result) ? result : []
  } catch {
    providers.value = []
  } finally {
    loadingProviders.value = false
  }
}

function reset(): void {
  Object.assign(form, emptyForm())
  // 工作目录默认值：VS Code 端由宿主注入「当前打开的项目路径」，用户打开弹窗就能直接创建，
  // 不必手动输入/浏览（Web 端不传则为空，行为不变）。
  form.workspace = (props.defaultWorkspace ?? '').trim()
  models.value = []
  error.value = ''
  pickerOpen.value = false
  void loadProviders()
  try {
    readRecentWorkspaces()
  } catch {
    recentWorkspaces.value = []
  }
}

watch(
  () => props.visible,
  (open) => {
    if (open) reset()
  },
  { immediate: true },
)

/** 宿主回传的提交错误：直接显示在弹窗内（重置/重新提交时由上面两处清空）。 */
watch(
  () => props.errorMessage,
  (message) => {
    error.value = message ?? ''
  },
)

function onProviderChange(value: unknown): void {
  form.provider = value === undefined || value === null ? undefined : String(value)
  form.model = undefined
  void loadModels(form.provider ?? '')
}

function close(): void {
  emit('update:visible', false)
}

function onWorkspacePicked(path: string): void {
  form.workspace = path
  pickerOpen.value = false
}

function submit(): void {
  if (props.creating) return
  error.value = ''
  const params: CreateSessionParams = {
    category: form.category || 'normal',
    description: (form.description ?? '').trim() || undefined,
    workspace: (form.workspace ?? '').trim() || undefined,
    provider: form.provider || undefined,
    model: form.model || undefined,
  }
  emit('create', params)
  emit('update:visible', false)
}
</script>

<template>
  <UiDialog
    :model-value="visible"
    title="创建新会话"
    width="560px"
    :fullscreen="mobile"
    data-testid="create-session-dialog"
    @update:model-value="emit('update:visible', $event)"
  >
    <div class="broca-create-session">
      <section class="broca-create-session__field">
        <span class="broca-create-session__label">会话类型</span>
        <UiRadioGroup
          :model-value="form.category || 'normal'"
          class="broca-create-session__categories"
          data-testid="create-session-category"
          @update:model-value="(value) => (form.category = String(value))"
        >
          <UiRadio
            v-for="option in CATEGORY_OPTIONS"
            :key="option.value"
            :value="option.value"
            class="broca-create-session__category"
          >
            <span class="broca-create-session__category-title">{{ option.label }}</span>
            <span class="broca-create-session__category-hint">{{ option.hint }}</span>
          </UiRadio>
        </UiRadioGroup>
      </section>

      <label class="broca-create-session__field">
        <span class="broca-create-session__label">描述（可选）</span>
        <UiInput
          :model-value="form.description ?? ''"
          placeholder="输入会话描述..."
          clearable
          size="small"
          data-testid="create-session-description"
          @update:model-value="(value) => (form.description = String(value))"
        />
      </label>

      <div class="broca-create-session__field">
        <span class="broca-create-session__label">LLM 提供商（可选）</span>
        <UiSelect
          :model-value="form.provider ?? ''"
          :options="providerOptions"
          :loading="loadingProviders"
          clearable
          filterable
          size="small"
          placeholder="选择 LLM 提供商"
          data-testid="create-session-provider"
          @update:model-value="onProviderChange"
        />
        <span class="broca-create-session__hint">选择用于此会话的 LLM 提供商。留空则使用默认配置。</span>
      </div>

      <div class="broca-create-session__field">
        <span class="broca-create-session__label">LLM 模型（可选）</span>
        <UiSelect
          :model-value="form.model ?? ''"
          :options="modelOptions"
          :loading="loadingModels"
          :disabled="!form.provider"
          clearable
          filterable
          size="small"
          :placeholder="form.provider ? '选择 LLM 模型' : '请先选择提供商'"
          data-testid="create-session-model"
          @update:model-value="
            (value) => (form.model = value === undefined || value === null ? undefined : String(value))
          "
        />
        <span class="broca-create-session__hint">选择用于此会话的具体模型。留空则使用提供商默认模型。</span>
      </div>

      <div class="broca-create-session__field">
        <span class="broca-create-session__label">工作目录（可选）</span>
        <div class="broca-create-session__workspace">
          <UiAutocomplete
            :model-value="form.workspace ?? ''"
            :suggestions="workspaceSuggestions"
            :trigger-on-focus="false"
            clearable
            size="small"
            placeholder="输入或选择工作目录路径"
            data-testid="create-session-workspace"
            @update:model-value="(value) => (form.workspace = value)"
            @select="
              (suggestion) => (form.workspace = typeof suggestion === 'string' ? suggestion : String(suggestion.value))
            "
          />
          <UiButton size="small" data-testid="create-session-browse" @click="pickerOpen = true">
            <span class="broca-create-session__browse-icon" aria-hidden="true">📁</span>
            <span>浏览</span>
          </UiButton>
        </div>
        <span class="broca-create-session__hint">如果不指定，系统将自动创建临时目录作为工作空间</span>
      </div>

      <p v-if="error" class="broca-create-session__error" role="alert">{{ error }}</p>
    </div>

    <template #footer>
      <UiButton data-testid="create-session-cancel" @click="close">取消</UiButton>
      <UiButton type="primary" :loading="creating" data-testid="create-session-submit" @click="submit">
        {{ creating ? '正在启动进程...' : '创建' }}
      </UiButton>
    </template>

    <WorkspacePickerDialog
      v-model:visible="pickerOpen"
      :initial-path="form.workspace || homeDirectory"
      :api-client="apiClient"
      :mobile="mobile"
      @select="onWorkspacePicked"
    />
  </UiDialog>
</template>

<style scoped>
.broca-create-session {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-create-session__field {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  min-width: 0;
}
.broca-create-session__label {
  font-size: var(--broca-text-sm);
  font-weight: var(--broca-font-medium);
  color: var(--broca-color-fg);
}
.broca-create-session__hint {
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
.broca-create-session__error {
  margin: 0;
  font-size: var(--broca-text-sm);
  color: var(--broca-color-danger);
}
.broca-create-session__categories {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
  width: 100%;
}
/* 分类卡片：对齐 main 的 el-radio 卡片样式（边框 + 选中高亮 + 主副标题） */
.broca-create-session__categories :deep(.ui-radio) {
  display: flex;
  align-items: flex-start;
  gap: var(--broca-space-2);
  width: 100%;
  min-height: 0;
  padding: var(--broca-space-3);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  transition:
    border-color var(--broca-transition-fast),
    background-color var(--broca-transition-fast);
}
.broca-create-session__categories :deep(.ui-radio__dot) {
  margin-top: 2px;
}
.broca-create-session__categories :deep(.ui-radio--hover) {
  border-color: var(--broca-color-primary-strong);
}
.broca-create-session__categories :deep(.ui-radio--checked) {
  border-color: var(--broca-color-primary);
  background: rgba(59, 130, 246, 0.08);
}
.broca-create-session__categories :deep(.ui-radio__label) {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.broca-create-session__category-title {
  font-size: var(--broca-text-sm);
  font-weight: var(--broca-font-semibold);
}
.broca-create-session__category-hint {
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
.broca-create-session__workspace {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  min-width: 0;
}
.broca-create-session__workspace :deep(.ui-autocomplete) {
  flex: 1 1 auto;
  min-width: 0;
}
.broca-create-session__workspace :deep(.ui-button) {
  flex: 0 0 auto;
}
.broca-create-session__browse-icon {
  font-size: var(--broca-text-base);
  line-height: 1;
}
/* 窄屏（= Web 端 `mobile` 全屏弹窗 / 手机 webview）：small 尺寸是为鼠标设计的
 * 28px 高、12px 字，「浏览」按钮和工作目录输入框都点不中（回归）。统一抬到
 * 触摸目标高度，图标也跟着放大，否则按钮和右侧输入框高度不齐、看着像坏掉。 */
@media (max-width: 640px) {
  .broca-create-session :deep(.ui-input__control),
  .broca-create-session :deep(.ui-select__control),
  .broca-create-session :deep(.ui-autocomplete__control),
  .broca-create-session :deep(.ui-button) {
    min-height: var(--broca-touch-min);
  }
  .broca-create-session :deep(.ui-select__control),
  .broca-create-session :deep(.ui-autocomplete__control) {
    font-size: var(--broca-text-base);
  }
  .broca-create-session :deep(.ui-button) {
    padding-inline: var(--broca-space-3);
    font-size: var(--broca-text-sm);
  }
  .broca-create-session__browse-icon {
    font-size: var(--broca-text-lg);
  }
}
</style>
