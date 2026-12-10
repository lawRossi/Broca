<script setup lang="ts">
/**
 * 工具权限面板（Web / VS Code 共用）。
 *
 * 对齐 `main` 分支 web 版 `views/settings/ToolPermissionPanel.vue`：
 * 顶部工具栏（保存状态 + 添加工具 / 重置 / 保存）、蓝色只读说明块
 * （配置文件读取顺序 + 权限值含义）、工具权限表格（工具名 / 权限下拉 / 删除）
 * 与「添加工具」弹窗。
 */
import { computed, ref, watch } from 'vue'
import {
  PERMISSION_VALUES,
  toWirePayload,
  usePlatform,
  type PermissionValue,
  type ToolPermissionConfig,
} from '@broca/protocol'
import { UiButton, UiDialog, UiIcon, UiInput, UiSelect, UiTag } from '@broca/ui'
import { useAutoSave } from './useAutoSave.ts'
import { createSaveNotifier, errorText, formatSavedAt } from './saveFeedback.ts'

const props = withDefaults(
  defineProps<{
    modelValue: ToolPermissionConfig
    saving?: boolean
    /** 落盘（返回 Promise：reject = 失败）。 */
    requestSave?: (value: ToolPermissionConfig) => Promise<void>
  }>(),
  { saving: false, requestSave: async () => {} },
)
const emit = defineEmits<{
  'update:modelValue': [value: ToolPermissionConfig]
}>()

const ctx = usePlatform()

const DEFAULT_DESCRIPTION =
  '工具权限配置文件。读取顺序（找到第一个即停）：① workspace/.broca/ → ② ~/.broca/configs/ → ③ 全部默认 allow'
const DEFAULT_PERMISSION_DESC: Record<string, string> = {
  allow: '直接执行，无需询问',
  ask: '每次执行前询问用户',
  forbidden: '禁止执行',
}

const form = ref<ToolPermissionConfig>({ tools: {} })
const baseline = ref('')

function reset(value: ToolPermissionConfig): void {
  form.value = {
    _description: value._description,
    _permission_values: value._permission_values ? { ...value._permission_values } : undefined,
    tools: { ...(value.tools ?? {}) },
  }
  baseline.value = JSON.stringify(form.value)
}

reset(props.modelValue)
watch(
  () => props.modelValue,
  (value) => reset(value),
)

const dirty = computed(() => JSON.stringify(form.value) !== baseline.value)
const descriptionText = computed(() => form.value._description || DEFAULT_DESCRIPTION)
const toolRows = computed(() =>
  Object.entries(form.value.tools ?? {}).map(([name, permission]) => ({ name, permission })),
)

function permissionDesc(key: string): string {
  return form.value._permission_values?.[key] ?? DEFAULT_PERMISSION_DESC[key] ?? ''
}

const permissionOptions = computed(() =>
  PERMISSION_VALUES.map((value) => ({
    label: `${value}（${permissionDesc(value)}）`,
    value,
    disabled: false,
  })),
)

function setPermission(name: string, value: string): void {
  form.value = { ...form.value, tools: { ...(form.value.tools ?? {}), [name]: value as PermissionValue } }
}

function removeTool(name: string): void {
  const tools = { ...(form.value.tools ?? {}) }
  delete tools[name]
  form.value = { ...form.value, tools }
  ctx.feedback.info(`已删除工具 "${name}"（自动保存）`)
}

const addDialog = ref(false)
const newToolName = ref('')
const newToolPermission = ref<PermissionValue>('allow')
const addError = ref('')

function openAddDialog(): void {
  newToolName.value = ''
  newToolPermission.value = 'allow'
  addError.value = ''
  addDialog.value = true
}

function confirmAddTool(): void {
  const name = newToolName.value.trim()
  if (!name) {
    addError.value = '工具名不能为空'
    return
  }
  if ((form.value.tools ?? {})[name] !== undefined) {
    addError.value = `工具 "${name}" 已存在`
    return
  }
  setPermission(name, newToolPermission.value)
  addDialog.value = false
  ctx.feedback.info(`已添加工具 "${name}"（自动保存）`)
}

function validate(): string | null {
  const tools = form.value.tools
  if (!tools || typeof tools !== 'object' || Array.isArray(tools)) return 'tools 必须是对象'
  for (const [name, value] of Object.entries(tools)) {
    if (!name.trim()) return '存在空的工具名'
    if (!(PERMISSION_VALUES as readonly string[]).includes(String(value))) {
      return `工具 "${name}" 的权限值必须是 ${PERMISSION_VALUES.join(' / ')} 之一`
    }
  }
  return null
}

const notifier = createSaveNotifier('工具权限已保存（新 Session 生效）')

/** 落盘；基线在成功之后才推进（失败 → 保持 dirty，下一次编辑自动重试）。 */
async function persist(announce: 'always' | 'throttled'): Promise<void> {
  const next = toWirePayload(form.value) as ToolPermissionConfig
  try {
    await props.requestSave(next)
  } catch (error) {
    notifier.notifyError(errorText(error))
    throw error
  }
  baseline.value = JSON.stringify(next)
  emit('update:modelValue', next)
  if (announce === 'always') notifier.announce()
  else notifier.announceThrottled()
}

const {
  lastSavedAt,
  error: saveError,
  blocked: saveBlocked,
  status: saveStatus,
  saving: autosaving,
  cancel: cancelAutoSave,
} = useAutoSave({
  dirty: () => dirty.value,
  snapshot: () => JSON.stringify(form.value),
  validate,
  persist: () => persist('throttled'),
})

async function save(): Promise<void> {
  const error = validate()
  if (error) {
    ctx.feedback.warn(error)
    return
  }
  await persist('always').catch(() => undefined)
}

async function resetForm(): Promise<void> {
  if (dirty.value && !(await ctx.feedback.confirm('放弃当前未保存的修改并重新加载配置？'))) return
  cancelAutoSave()
  reset(props.modelValue)
}
</script>

<template>
  <section class="broca-tools" data-testid="tool-permission-panel">
    <div class="broca-tools__toolbar">
      <span v-if="autosaving || (saving && dirty)" class="broca-tools__status broca-tools__status--busy">
        <UiIcon name="Loading" :size="12" spin /> 保存中...
      </span>
      <span
        v-else-if="saveStatus === 'error'"
        class="broca-tools__status broca-tools__status--error"
        data-testid="tool-permission-save-error"
        >保存失败：{{ saveError }}</span
      >
      <span v-else-if="dirty" class="broca-tools__status" data-testid="tool-permission-dirty">
        有未保存的修改<template v-if="saveBlocked">（{{ saveBlocked }}）</template>
      </span>
      <span v-else class="broca-tools__status" data-testid="tool-permission-saved">
        已保存<template v-if="formatSavedAt(lastSavedAt)"> {{ formatSavedAt(lastSavedAt) }}</template>
      </span>
      <div class="broca-tools__toolbar-actions">
        <UiButton size="small" type="primary" plain data-testid="tool-permission-add" @click="openAddDialog">
          <UiIcon name="Plus" :size="14" /> 添加工具
        </UiButton>
        <UiButton size="small" :disabled="saving" data-testid="tool-permission-reset" @click="resetForm">
          <UiIcon name="Refresh" :size="14" /> 重置
        </UiButton>
        <UiButton
          type="primary"
          size="small"
          :loading="saving"
          :disabled="!dirty"
          data-testid="tool-permission-save"
          @click="save"
        >
          保存
        </UiButton>
      </div>
    </div>

    <div class="broca-tools__notice">
      <UiIcon name="InfoFilled" :size="14" class="broca-tools__notice-icon" />
      <div>
        <p>{{ descriptionText }}</p>
        <p class="broca-tools__notice-values">
          权限值含义：
          <span v-for="value in PERMISSION_VALUES" :key="value" class="broca-tools__notice-value">
            <code>{{ value }}</code>：{{ permissionDesc(value) }}
          </span>
        </p>
      </div>
    </div>

    <div class="broca-tools__card">
      <div class="broca-tools__table">
        <div class="broca-tools__tr broca-tools__tr--head">
          <span>工具名</span>
          <span>权限</span>
          <span>操作</span>
        </div>
        <div v-for="row in toolRows" :key="row.name" class="broca-tools__tr" data-testid="tool-permission-row">
          <code class="broca-tools__name">{{ row.name }}</code>
          <UiSelect
            size="small"
            :model-value="row.permission"
            :options="permissionOptions"
            data-testid="tool-permission-value"
            @update:model-value="setPermission(row.name, String($event))"
          />
          <UiButton
            size="small"
            type="danger"
            text
            :data-testid="`tool-permission-remove-${row.name}`"
            @click="removeTool(row.name)"
          >
            <UiIcon name="Delete" :size="14" />
          </UiButton>
        </div>
        <div v-if="toolRows.length === 0" class="broca-tools__empty">暂无工具配置，点击「添加工具」创建</div>
      </div>
    </div>

    <UiDialog v-model="addDialog" title="添加工具" width="420px" data-testid="tool-permission-dialog">
      <div class="broca-tools__form">
        <label class="broca-tools__field">
          <span>工具名</span>
          <UiInput
            v-model="newToolName"
            size="small"
            placeholder="如 read_file、bash"
            data-testid="tool-permission-new-name"
            @keydown.enter="confirmAddTool"
          />
        </label>
        <label class="broca-tools__field">
          <span>权限</span>
          <UiSelect
            v-model="newToolPermission"
            size="small"
            :options="permissionOptions"
            data-testid="tool-permission-new-value"
          />
        </label>
        <p v-if="addError" class="broca-tools__error" role="alert">{{ addError }}</p>
        <div class="broca-tools__field-hint">
          <UiTag size="small" type="info" effect="plain">读取顺序：workspace → 全局 → 默认 allow</UiTag>
        </div>
      </div>
      <template #footer>
        <UiButton size="small" @click="addDialog = false">取消</UiButton>
        <UiButton type="primary" size="small" data-testid="tool-permission-confirm" @click="confirmAddTool"
          >添加</UiButton
        >
      </template>
    </UiDialog>
  </section>
</template>

<style scoped>
.broca-tools {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-tools__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-3);
}
.broca-tools__status {
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-1);
}
.broca-tools__status--busy {
  color: var(--broca-color-primary);
}
.broca-tools__status--error {
  color: var(--broca-color-danger);
}
.broca-tools__toolbar-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--broca-space-2);
}

.broca-tools__notice {
  display: flex;
  align-items: flex-start;
  gap: var(--broca-space-2);
  padding: var(--broca-space-3) var(--broca-space-4);
  background: var(--broca-color-info-soft);
  border: 1px solid var(--broca-color-info);
  border-radius: var(--broca-radius-lg);
  font-size: var(--broca-text-xs);
  color: var(--broca-color-info-strong);
}
.broca-tools__notice-icon {
  margin-top: 2px;
  flex: 0 0 auto;
}
.broca-tools__notice p {
  margin: 0;
}
.broca-tools__notice-values {
  margin-top: var(--broca-space-1) !important;
}
.broca-tools__notice-value {
  margin-right: var(--broca-space-3);
}
.broca-tools__notice code {
  font-family: var(--broca-font-mono);
}

.broca-tools__card {
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg);
  overflow: hidden;
}
.broca-tools__table {
  display: flex;
  flex-direction: column;
}
.broca-tools__tr {
  display: grid;
  grid-template-columns: minmax(10rem, 1fr) 16rem 4rem;
  align-items: center;
  gap: var(--broca-space-2);
  padding: var(--broca-space-2) var(--broca-space-3);
}
.broca-tools__tr + .broca-tools__tr {
  border-top: 1px solid var(--broca-color-border);
}
.broca-tools__tr--head {
  font-size: var(--broca-text-xs);
  font-weight: 600;
  color: var(--broca-color-fg-muted);
  background: var(--broca-color-surface-raised);
}
.broca-tools__name {
  font-family: var(--broca-font-mono);
  font-size: var(--broca-text-sm);
}
.broca-tools__empty {
  padding: var(--broca-space-6) 0;
  text-align: center;
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-sm);
}

.broca-tools__form {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-tools__field {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
.broca-tools__field-hint {
  display: flex;
}
.broca-tools__error {
  margin: 0;
  font-size: var(--broca-text-xs);
  color: var(--broca-color-danger);
}

@media (max-width: 640px) {
  .broca-tools__tr {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 3rem;
  }
}
</style>
