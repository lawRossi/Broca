<script setup lang="ts">
/**
 * LLM 配置面板（Web / VS Code 共用）。
 *
 * 对齐 `main` 分支 web 版 `views/Settings.vue` 的「LLM 配置」标签页：
 * 工具栏（保存状态 / 提供商·模型统计 / 添加提供商 / 重置 / 保存）、
 * 默认提供商与默认模型卡片、提供商折叠卡（默认全部收起；Base URL / API Key / Files API /
 * 模型表格：别名、实际模型名、Max Tokens、上下文窗口、extra_body、更多参数、
 * 多模态、复制、删除）、以及「添加提供商」「添加模型」「多模态参数」「添加参数」弹窗。
 *
 * 与 main 的差异：本组件是受控组件（props `modelValue` + `save` 事件），
 * 由宿主 `useSettingsStore()` 负责落盘，因此保存为显式点击（不自动保存）。
 */
import { computed, reactive, ref, watch } from 'vue'
import {
  LLM_DEFAULT_KEY,
  buildLLMWireConfig,
  isLLMConfigDirty,
  llmBaselineJson,
  toWirePayload,
  usePlatform,
} from '@broca/protocol'
import type { LLMConfig, LLMDefaultConfig, LLMModelConfig, LLMProviderConfig, LLMWireConfig } from '@broca/protocol'
import { UiButton, UiCheckbox, UiDialog, UiIcon, UiInput, UiInputNumber, UiSelect, UiSwitch, UiTag } from '@broca/ui'
import { useAutoSave } from './useAutoSave.ts'
import { createSaveNotifier, errorText, formatSavedAt } from './saveFeedback.ts'

const props = withDefaults(
  defineProps<{
    modelValue: LLMWireConfig
    saving?: boolean
    /** 落盘（返回 Promise：reject = 失败）。 */
    requestSave?: (value: LLMWireConfig) => Promise<void>
  }>(),
  { saving: false, requestSave: async () => {} },
)
const emit = defineEmits<{
  'update:modelValue': [value: LLMWireConfig]
}>()

const ctx = usePlatform()

const providers = ref<LLMConfig>({})
const defaults = ref<LLMDefaultConfig>({ provider: '', model: '' })
const baseline = ref('')
const openProviders = ref<string[]>([])

function split(value: LLMWireConfig): { providers: LLMConfig; defaults: LLMDefaultConfig } {
  const nextProviders: LLMConfig = {}
  let nextDefaults: LLMDefaultConfig = {}
  for (const [key, entry] of Object.entries(value ?? {})) {
    if (key === LLM_DEFAULT_KEY) nextDefaults = entry as LLMDefaultConfig
    else nextProviders[key] = entry as LLMProviderConfig
  }
  return { providers: nextProviders, defaults: nextDefaults }
}

/** 数据同步：只动「配置内容」与脏基线，不碰展开态 / 草稿这类视图状态。 */
function syncData(value: LLMWireConfig): void {
  const parts = split(value)
  providers.value = parts.providers
  defaults.value = { provider: parts.defaults.provider ?? '', model: parts.defaults.model ?? '' }
  baseline.value = llmBaselineJson(providers.value, defaults.value)
}

/** 视图态初始化：只在首次挂载与用户显式点「重置」时跑。 */
function resetView(): void {
  // 默认全部收起：用户进设置页先看到提供商清单，需要编辑哪一个再点开。
  openProviders.value = []
  for (const key of Object.keys(drafts)) delete drafts[key]
  jsonErrors.value = {}
}

function reset(value: LLMWireConfig): void {
  syncData(value)
  resetView()
}

const drafts = reactive<Record<string, string>>({})
function draftKey(...parts: string[]): string {
  return parts.join('::')
}
function getDraft(key: string, fallback: string): string {
  return drafts[key] ?? fallback
}
function setDraft(key: string, value: string): void {
  drafts[key] = value
}
function clearDraft(key: string): void {
  delete drafts[key]
}

const jsonErrors = ref<Record<string, boolean>>({})

reset(props.modelValue)
/**
 * 自动保存后宿主会回灌同一份配置。旧写法在这里无条件 `reset()`，会把用户展开的
 * 提供商卡片收起、正在输入的 extra_body 草稿清空 —— 自动保存 800ms 一次，等于
 * 每 800ms 打断一次编辑。因此内容与本地基线一致（= 自己的回声）时直接跳过。
 */
watch(
  () => props.modelValue,
  (value) => {
    const parts = split(value)
    if (llmBaselineJson(parts.providers, parts.defaults) === baseline.value) return
    // 首次拿到配置（挂载时 store 还是空的）要初始化视图态：否则之后新增的提供商
    // 卡片与展开态可能对不上（resetView 现在把所有卡片都设为收起）。
    const firstLoad = Object.keys(providers.value).length === 0
    syncData(value)
    if (firstLoad) resetView()
  },
  { deep: false },
)

const dirty = computed(() => isLLMConfigDirty(providers.value, defaults.value, baseline.value))
const providerIds = computed(() => Object.keys(providers.value))
const providerCount = computed(() => providerIds.value.length)
const modelCount = computed(() =>
  Object.values(providers.value).reduce((sum, provider) => sum + Object.keys(provider.models || {}).length, 0),
)
const defaultModelOptions = computed(() => Object.keys(providers.value[defaults.value.provider ?? '']?.models ?? {}))

const providerOptions = computed(() => providerIds.value.map((value) => ({ label: value, value, disabled: false })))
const modelOptions = computed(() =>
  defaultModelOptions.value.map((value) => ({ label: value, value, disabled: false })),
)

/**
 * 把「默认模型」收敛到给定提供商下的合法值（对齐 TUI `_sync_default_model`）。
 *
 * 后端要求 `__default__` 的 provider / model 成对出现（只设其一会 400）。这里保证：
 * - 提供商清空 / 该提供商下没有模型 → 整个默认清空（不能只剩半个键）；
 * - 有模型且当前模型不属于它 → 落到该提供商的第一个模型。
 */
function syncDefaultModel(provider: string): void {
  if (!provider) {
    defaults.value.provider = ''
    defaults.value.model = ''
    return
  }
  const options = Object.keys(providers.value[provider]?.models ?? {})
  const current = defaults.value.model
  if (current && options.includes(current)) return
  if (options.length > 0) {
    defaults.value.model = options[0]
  } else {
    defaults.value.provider = ''
    defaults.value.model = ''
  }
}

watch(
  () => defaults.value.provider,
  (provider) => syncDefaultModel(provider ?? ''),
)

/* ------------------------------------------------------- provider editing */

const providerDialog = ref(false)
const newProviderId = ref('')

function openProviderDialog(): void {
  newProviderId.value = ''
  providerDialog.value = true
}

function confirmAddProvider(): void {
  const id = newProviderId.value.trim()
  if (!id) {
    ctx.feedback.warn('提供商 ID 不能为空')
    return
  }
  if (id in providers.value) {
    ctx.feedback.warn(`提供商 "${id}" 已存在`)
    return
  }
  providers.value = { ...providers.value, [id]: { base_url: '', api_key: '', models: {} } }
  openProviders.value = [...openProviders.value, id]
  providerDialog.value = false
  ctx.feedback.info(`已添加提供商 "${id}"，完善后自动保存`)
}

async function removeProvider(id: string): Promise<void> {
  const models = Object.keys(providers.value[id]?.models ?? {}).length
  const ok = await ctx.feedback.confirm(
    `确定删除提供商 "${id}" 吗？${models > 0 ? `其下 ${models} 个模型配置将一并删除。` : ''}`,
  )
  if (!ok) return
  const next: LLMConfig = {}
  for (const [key, value] of Object.entries(providers.value)) if (key !== id) next[key] = value
  providers.value = next
  openProviders.value = openProviders.value.filter((item) => item !== id)
  if (defaults.value.provider === id) defaults.value = { provider: '', model: '' }
  ctx.feedback.info(`已删除提供商 "${id}"（自动保存）`)
}

function toggleProvider(id: string): void {
  openProviders.value = openProviders.value.includes(id)
    ? openProviders.value.filter((item) => item !== id)
    : [...openProviders.value, id]
}

function setProviderField(id: string, field: 'base_url' | 'api_key', value: string): void {
  const entry = providers.value[id]
  if (!entry) return
  providers.value = { ...providers.value, [id]: { ...entry, [field]: value } }
}

function toggleFilesApi(id: string): void {
  const entry = providers.value[id]
  if (!entry) return
  if (entry.files_api) {
    const { files_api: _removed, ...rest } = entry
    providers.value = { ...providers.value, [id]: rest as LLMProviderConfig }
    ctx.feedback.info('已移除 Files API 配置（自动保存）')
    return
  }
  providers.value = { ...providers.value, [id]: { ...entry, files_api: { type: 'deepseek' } } }
  ctx.feedback.info('已添加 Files API 配置，完善参数后自动保存')
}

function setFilesApiField(id: string, field: string, value: unknown): void {
  const entry = providers.value[id]
  if (!entry?.files_api) return
  const filesApi = { ...entry.files_api } as Record<string, unknown>
  if (value === undefined || value === null || value === '') delete filesApi[field]
  else filesApi[field] = value
  providers.value = { ...providers.value, [id]: { ...entry, files_api: filesApi as never } }
}

/* ---------------------------------------------------------- model editing */

const MODALITY_OPTIONS = [
  { key: 'text', label: '文本' },
  { key: 'image', label: '图片' },
  { key: 'video', label: '视频' },
  { key: 'audio', label: '音频' },
] as const

const modelDialog = ref(false)
const modelDialogProvider = ref('')
const newModelAlias = ref('')
const newModelName = ref('')
const newModelMaxTokens = ref<number | null>(null)
const newModelContextWindow = ref<number | null>(null)
const newModelModalities = ref<string[]>(['text'])
const modelError = ref('')

function openModelDialog(providerId: string): void {
  modelDialogProvider.value = providerId
  newModelAlias.value = ''
  newModelName.value = ''
  newModelMaxTokens.value = null
  newModelContextWindow.value = null
  newModelModalities.value = ['text']
  modelError.value = ''
  modelDialog.value = true
}

function confirmAddModel(): void {
  const alias = newModelAlias.value.trim()
  const modelName = newModelName.value.trim()
  const providerId = modelDialogProvider.value
  if (!alias) {
    modelError.value = '模型别名不能为空'
    return
  }
  if (!modelName) {
    modelError.value = '实际模型名不能为空'
    return
  }
  if (newModelModalities.value.length === 0) {
    modelError.value = '请至少勾选一项多模态能力'
    return
  }
  const models = providers.value[providerId]?.models ?? {}
  if (alias in models) {
    modelError.value = `模型别名 "${alias}" 已存在`
    return
  }
  const modality: Record<string, unknown> = {}
  for (const key of newModelModalities.value) modality[key] = key === 'text' ? '' : {}
  const config: LLMModelConfig = { model: modelName, meta: { modality } }
  if (newModelMaxTokens.value !== null) config.max_tokens = newModelMaxTokens.value
  if (newModelContextWindow.value !== null) {
    config.meta = { ...config.meta, context_window: newModelContextWindow.value }
  }
  const entry = providers.value[providerId]
  if (!entry) return
  providers.value = { ...providers.value, [providerId]: { ...entry, models: { ...models, [alias]: config } } }
  modelDialog.value = false
  ctx.feedback.info(`已添加模型 "${alias}"（保存后生效）`)
}

function modelsOf(providerId: string): Record<string, LLMModelConfig> {
  return providers.value[providerId]?.models ?? {}
}

function replaceModels(providerId: string, models: Record<string, LLMModelConfig>): void {
  const entry = providers.value[providerId]
  if (!entry) return
  providers.value = { ...providers.value, [providerId]: { ...entry, models } }
}

function renameModel(providerId: string, oldAlias: string, raw: string): void {
  const alias = raw.trim()
  clearDraft(draftKey(providerId, oldAlias, 'alias'))
  if (!alias || alias === oldAlias) return
  const models = modelsOf(providerId)
  if (alias in models) {
    ctx.feedback.warn(`模型别名 "${alias}" 已存在`)
    return
  }
  const next: Record<string, LLMModelConfig> = {}
  for (const [key, value] of Object.entries(models)) next[key === oldAlias ? alias : key] = value
  replaceModels(providerId, next)
}

function patchModel(providerId: string, alias: string, patch: Partial<LLMModelConfig>): void {
  const models = modelsOf(providerId)
  const current = models[alias]
  if (!current) return
  replaceModels(providerId, { ...models, [alias]: { ...current, ...patch } })
}

/** 复制模型用的深拷贝（配置里全是 JSON 值，不会有函数/循环引用）。 */
function cloneModelConfig(model: LLMModelConfig): LLMModelConfig {
  return JSON.parse(JSON.stringify(model)) as LLMModelConfig
}

/** 生成不与现有别名冲突的复制别名：`fast` → `fast-copy`，再复制 → `fast-copy2`。 */
function uniqueCopyAlias(providerId: string, alias: string): string {
  const existing = modelsOf(providerId)
  const base = alias.replace(/-copy\d*$/, '')
  let candidate = `${base}-copy`
  let index = 2
  while (candidate in existing) {
    candidate = `${base}-copy${index}`
    index += 1
  }
  return candidate
}

/** 复制一行模型配置：新增一条与源行完全一致的配置（含 meta / extra_body / 额外参数）。 */
function duplicateModel(providerId: string, alias: string): void {
  const models = modelsOf(providerId)
  const model = models[alias]
  if (!model) return
  const copyAlias = uniqueCopyAlias(providerId, alias)
  replaceModels(providerId, { ...models, [copyAlias]: cloneModelConfig(model) })
  ctx.feedback.info(`已复制模型 "${alias}" 为 "${copyAlias}"（保存后生效）`)
}

async function removeModel(providerId: string, alias: string): Promise<void> {
  const ok = await ctx.feedback.confirm(`确定删除模型 "${alias}" 吗？`)
  if (!ok) return
  const next: Record<string, LLMModelConfig> = {}
  for (const [key, value] of Object.entries(modelsOf(providerId))) if (key !== alias) next[key] = value
  replaceModels(providerId, next)
  // 删掉的可能是默认模型 → 收敛到该提供商剩余模型（或清空 __default__），
  // 不能留下 { provider, model: '' } 这种会被后端 400 拒的半截配置。
  if (defaults.value.provider === providerId) syncDefaultModel(providerId)
  ctx.feedback.info(`已删除模型 "${alias}"（保存后生效）`)
}

function hasModality(model: LLMModelConfig, key: string): boolean {
  return Boolean(model.meta?.modality && key in (model.meta.modality as Record<string, unknown>))
}

function toggleModality(providerId: string, alias: string, key: string, checked: boolean): void {
  const model = modelsOf(providerId)[alias]
  if (!model) return
  const meta = { ...(model.meta ?? {}) } as Record<string, unknown>
  const modality = { ...((meta.modality as Record<string, unknown>) ?? {}) }
  if (checked) {
    if (!(key in modality)) modality[key] = key === 'text' ? '' : {}
  } else delete modality[key]
  meta.modality = modality
  patchModel(providerId, alias, { meta: meta as LLMModelConfig['meta'] })
}

function setContextWindow(providerId: string, alias: string, value: number | null): void {
  const model = modelsOf(providerId)[alias]
  if (!model) return
  const meta = { ...(model.meta ?? {}) } as Record<string, unknown>
  if (value === null) delete meta.context_window
  else meta.context_window = value
  patchModel(providerId, alias, { meta: meta as LLMModelConfig['meta'] })
}

function contextWindowOf(model: LLMModelConfig): number | null {
  const value = (model.meta as Record<string, unknown> | undefined)?.context_window
  return typeof value === 'number' ? value : null
}

/* ----------------------------------------------------- modality params UI */

const modalityDialog = ref(false)
const modalityTarget = ref<{ providerId: string; alias: string; model: LLMModelConfig } | null>(null)
const modalityImage = ref('{}')
const modalityVideo = ref('{}')
const modalityAudio = ref('{}')
const modalityError = ref('')

function toggleNewModelModality(key: string, checked: boolean): void {
  newModelModalities.value = checked
    ? [...newModelModalities.value.filter((item) => item !== key), key]
    : newModelModalities.value.filter((item) => item !== key)
}

function openModalityDialog(providerId: string, alias: string): void {
  const model = modelsOf(providerId)[alias]
  if (!model) return
  modalityTarget.value = { providerId, alias, model }
  const modality = (model.meta?.modality ?? {}) as Record<string, unknown>
  modalityImage.value = JSON.stringify(modality.image ?? {}, null, 2)
  modalityVideo.value = JSON.stringify(modality.video ?? {}, null, 2)
  modalityAudio.value = JSON.stringify(modality.audio ?? {}, null, 2)
  modalityError.value = ''
  modalityDialog.value = true
}

function parseObject(raw: string, label: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw || '{}')
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      modalityError.value = `${label}参数必须是 JSON 对象`
      return null
    }
    return parsed as Record<string, unknown>
  } catch {
    modalityError.value = `${label}参数不是合法 JSON`
    return null
  }
}

function confirmModality(): void {
  const target = modalityTarget.value
  if (!target) return
  const image = parseObject(modalityImage.value, '图片')
  if (!image) return
  const video = parseObject(modalityVideo.value, '视频')
  if (!video) return
  const audio = parseObject(modalityAudio.value, '音频')
  if (!audio) return
  const meta = { ...(target.model.meta ?? {}) } as Record<string, unknown>
  const modality = { ...((meta.modality as Record<string, unknown>) ?? {}) }
  if ('image' in modality) modality.image = image
  if ('video' in modality) modality.video = video
  if ('audio' in modality) modality.audio = audio
  meta.modality = modality
  patchModel(target.providerId, target.alias, { meta: meta as LLMModelConfig['meta'] })
  modalityDialog.value = false
  ctx.feedback.info(`已更新模型 "${target.alias}" 的多模态参数（保存后生效）`)
}

/* ------------------------------------------------------- extra params UI */

const EXTRA_PARAM_EXCLUDED = new Set(['model', 'max_tokens', 'extra_body', 'meta'])

function extraParamKeys(model: LLMModelConfig): string[] {
  return Object.keys(model).filter((key) => !EXTRA_PARAM_EXCLUDED.has(key))
}

type ParamType = 'boolean' | 'number' | 'string' | 'json'
function paramType(value: unknown): ParamType {
  if (typeof value === 'boolean') return 'boolean'
  if (typeof value === 'number') return 'number'
  if (typeof value === 'string') return 'string'
  return 'json'
}

/**
 * 「更多参数」弹窗：模型上除保留字段之外的全部键（temperature / top_p / …）。
 *
 * 表格里只留一个入口按钮（列宽有限，内联 4 列表格会把整张模型表撑到 78rem，
 * 移动端还要横向滚很久），编辑面本身与之前完全一致：键名可改、值按类型
 * （布尔/数字/字符串/JSON）分别用开关/数字框/输入框/JSON 文本域，改动即时落到
 * 配置上（自动保存 800ms 后落盘），所以底部只需要「关闭」。
 */
const extraParamsDialog = ref(false)
const extraParamsTarget = ref<{ providerId: string; alias: string } | null>(null)
const paramKeyInput = ref('')
const paramValueInput = ref('')
const paramError = ref('')

function openExtraParamsDialog(providerId: string, alias: string): void {
  extraParamsTarget.value = { providerId, alias }
  paramKeyInput.value = ''
  paramValueInput.value = ''
  paramError.value = ''
  extraParamsDialog.value = true
}

/** 弹窗里正在编辑的模型（弹窗关闭或别名被改掉时为 `undefined`）。 */
const extraParamsModel = computed(() => {
  const target = extraParamsTarget.value
  if (!target) return undefined
  return modelsOf(target.providerId)[target.alias]
})

function extraParamsCount(model: LLMModelConfig): number {
  return extraParamKeys(model).length
}

function addExtraParam(): void {
  const target = extraParamsTarget.value
  if (!target) return
  const key = paramKeyInput.value.trim()
  const model = modelsOf(target.providerId)[target.alias]
  if (!model) return
  if (!key) {
    paramError.value = '参数名不能为空'
    return
  }
  if (EXTRA_PARAM_EXCLUDED.has(key)) {
    paramError.value = `"${key}" 为保留字段，请换一个名称`
    return
  }
  if (key in model) {
    paramError.value = `参数名 "${key}" 已存在`
    return
  }
  const raw = paramValueInput.value.trim()
  let value: unknown = ''
  if (raw) {
    try {
      value = JSON.parse(raw)
    } catch {
      value = raw
    }
  }
  const models = modelsOf(target.providerId)
  replaceModels(target.providerId, { ...models, [target.alias]: { ...model, [key]: value } })
  paramKeyInput.value = ''
  paramValueInput.value = ''
  paramError.value = ''
  ctx.feedback.info(`已添加参数 "${key}"（保存后生效）`)
}

function renameParam(providerId: string, alias: string, oldKey: string, raw: string): void {
  const key = raw.trim()
  clearDraft(draftKey(providerId, alias, `key:${oldKey}`))
  if (!key || key === oldKey) return
  const model = modelsOf(providerId)[alias]
  if (!model) return
  if (EXTRA_PARAM_EXCLUDED.has(key)) {
    ctx.feedback.warn(`参数名 "${key}" 为保留字段，请换一个名称`)
    return
  }
  if (key in model) {
    ctx.feedback.warn(`参数名 "${key}" 已存在`)
    return
  }
  const next: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(model)) next[k === oldKey ? key : k] = v
  replaceModels(providerId, { ...modelsOf(providerId), [alias]: next as LLMModelConfig })
}

function removeParam(providerId: string, alias: string, key: string): void {
  const model = modelsOf(providerId)[alias]
  if (!model) return
  const next = { ...model }
  delete next[key]
  replaceModels(providerId, { ...modelsOf(providerId), [alias]: next })
}

function setParamNumber(providerId: string, alias: string, key: string, value: number | null): void {
  const model = modelsOf(providerId)[alias]
  if (!model) return
  if (value === null) {
    removeParam(providerId, alias, key)
    return
  }
  replaceModels(providerId, { ...modelsOf(providerId), [alias]: { ...model, [key]: value } })
}

function setParamString(providerId: string, alias: string, key: string, raw: string): void {
  const model = modelsOf(providerId)[alias]
  if (!model) return
  clearDraft(draftKey(providerId, alias, `val:${key}`))
  const text = raw.trim()
  if (!text) {
    replaceModels(providerId, { ...modelsOf(providerId), [alias]: { ...model, [key]: '' } })
    return
  }
  let value: unknown = text
  try {
    const parsed = JSON.parse(text)
    if (typeof parsed !== 'string') value = parsed
  } catch {
    /* 非法 JSON 按普通字符串处理 */
  }
  replaceModels(providerId, { ...modelsOf(providerId), [alias]: { ...model, [key]: value } })
}

function applyJsonParam(providerId: string, alias: string, key: string, raw: string): void {
  const model = modelsOf(providerId)[alias]
  if (!model) return
  const errorKey = draftKey(providerId, alias, `json:${key}`)
  const text = raw.trim()
  if (!text) {
    jsonErrors.value = { ...jsonErrors.value, [errorKey]: true }
    ctx.feedback.warn(`参数 "${key}" 的值不能为空`)
    return
  }
  try {
    const parsed = JSON.parse(text)
    const nextErrors = { ...jsonErrors.value }
    delete nextErrors[errorKey]
    jsonErrors.value = nextErrors
    clearDraft(draftKey(providerId, alias, `val:${key}`))
    replaceModels(providerId, { ...modelsOf(providerId), [alias]: { ...model, [key]: parsed } })
  } catch {
    jsonErrors.value = { ...jsonErrors.value, [errorKey]: true }
    ctx.feedback.warn(`参数 "${key}" 的值不是合法 JSON`)
  }
}

/* ----------------------------------------------------------- extra_body UI */

/** `extra_body` 已配置（非空对象）时返回 true —— 表格单元格据此显示「已配置 / 未配置」。 */
function hasExtraBody(model: LLMModelConfig): boolean {
  const body = model.extra_body
  return Boolean(body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length > 0)
}

function extraBodyText(model: LLMModelConfig): string {
  const body = model.extra_body
  if (!hasExtraBody(model)) return ''
  return JSON.stringify(body, null, 2)
}

/**
 * `extra_body` 弹窗：以前是表格里的内联 JSON 文本域（列宽 ~12rem，长 JSON 挤成
 * 一条缝，还会把整张表撑得很宽），现在与「多模态 → 参数」一致：单元格只留入口
 * 按钮，点开弹窗里用大文本域编辑，确定才落到配置上（取消丢弃草稿）。
 */
const extraBodyDialog = ref(false)
const extraBodyTarget = ref<{ providerId: string; alias: string } | null>(null)
const extraBodyDraft = ref('')
const extraBodyError = ref('')

function openExtraBodyDialog(providerId: string, alias: string): void {
  const model = modelsOf(providerId)[alias]
  if (!model) return
  extraBodyTarget.value = { providerId, alias }
  extraBodyDraft.value = extraBodyText(model)
  extraBodyError.value = ''
  extraBodyDialog.value = true
}

function confirmExtraBody(): void {
  const target = extraBodyTarget.value
  if (!target) return
  const model = modelsOf(target.providerId)[target.alias]
  if (!model) return
  const text = extraBodyDraft.value.trim()
  const next = { ...model }
  if (!text) {
    delete next.extra_body
    replaceModels(target.providerId, { ...modelsOf(target.providerId), [target.alias]: next })
    extraBodyDialog.value = false
    ctx.feedback.info(`已清空模型 "${target.alias}" 的 extra_body（保存后生效）`)
    return
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    extraBodyError.value = 'extra_body 不是合法 JSON'
    return
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    extraBodyError.value = 'extra_body 必须是 JSON 对象'
    return
  }
  next.extra_body = parsed as Record<string, unknown>
  replaceModels(target.providerId, { ...modelsOf(target.providerId), [target.alias]: next })
  extraBodyDialog.value = false
  ctx.feedback.info(`已更新模型 "${target.alias}" 的 extra_body（保存后生效）`)
}

/* ----------------------------------------------------------- save / reset */

function validate(): string | null {
  for (const [id, provider] of Object.entries(providers.value)) {
    if (!id.trim()) return '提供商 ID 不能为空'
    if (!provider.base_url || !provider.base_url.trim()) return `提供商 "${id}" 的 base_url 不能为空`
    if (typeof provider.api_key !== 'string') return `提供商 "${id}" 的 api_key 必须为字符串`
    for (const [alias, model] of Object.entries(provider.models ?? {})) {
      if (!alias.trim()) return `提供商 "${id}" 存在空的模型别名`
      if (!model.model || !String(model.model).trim()) return `模型 "${alias}" 的实际模型名（model）不能为空`
      if (!model.meta || typeof model.meta !== 'object' || !(model.meta as Record<string, unknown>).modality) {
        return `模型 "${alias}" 缺少多模态配置（meta.modality），请勾选至少保存一次以补全`
      }
      if (
        model.extra_body !== undefined &&
        (typeof model.extra_body !== 'object' || model.extra_body === null || Array.isArray(model.extra_body))
      ) {
        return `模型 "${alias}" 的 extra_body 必须是 JSON 对象`
      }
    }
  }
  return null
}

const notifier = createSaveNotifier('LLM 配置已保存（新配置对新启动的 Session 生效）')

/**
 * 落盘。
 *
 * `toWirePayload` 是这条链路的关键：`buildLLMWireConfig` 只做浅拷贝，payload 的
 * 下挂提供商/模型对象仍是 Vue reactive **Proxy**。Web 端 axios 的 `JSON.stringify`
 * 对 Proxy 透明所以能存，VS Code 端 `postMessage` 走 structured clone，Proxy 不可
 * 克隆 → `DataCloneError`，请求根本没发出去（「vscode 端保存失败」的真身）。
 * 转成 plain 之后两端发出的字节完全一致。
 *
 * 基线在**成功之后**才推进：失败保持 dirty，下一次编辑自动重试，「已保存」不会在
 * 失败后出现。
 */
async function persist(announce: 'always' | 'throttled'): Promise<void> {
  const wire = toWirePayload(buildLLMWireConfig(providers.value, defaults.value))
  try {
    await props.requestSave(wire)
  } catch (error) {
    notifier.notifyError(errorText(error))
    throw error
  }
  baseline.value = llmBaselineJson(providers.value, defaults.value)
  emit('update:modelValue', wire)
  if (announce === 'always') notifier.announce()
  else notifier.announceThrottled()
}

const {
  status: saveStatus,
  lastSavedAt,
  error: saveError,
  blocked: saveBlocked,
  saving: autosaving,
  cancel: cancelAutoSave,
} = useAutoSave({
  dirty: () => dirty.value,
  snapshot: () => llmBaselineJson(providers.value, defaults.value),
  validate,
  persist: () => persist('throttled'),
})

/** 「保存」按钮：跳过防抖立即落盘。 */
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
  <section class="broca-llm" data-testid="llm-panel">
    <div class="broca-llm__toolbar">
      <div class="broca-llm__status">
        <span v-if="autosaving || (saving && dirty)" class="broca-llm__status-item broca-llm__status-item--busy">
          <UiIcon name="Loading" :size="12" spin /> 保存中...
        </span>
        <span
          v-else-if="saveStatus === 'error'"
          class="broca-llm__status-item broca-llm__status-item--error"
          data-testid="llm-save-error"
          >保存失败：{{ saveError }}</span
        >
        <span v-else-if="dirty" class="broca-llm__status-item" data-testid="llm-dirty">
          有未保存的修改<template v-if="saveBlocked">（{{ saveBlocked }}）</template>
        </span>
        <span v-else class="broca-llm__status-item" data-testid="llm-saved">
          已保存<template v-if="formatSavedAt(lastSavedAt)"> {{ formatSavedAt(lastSavedAt) }}</template>
        </span>
      </div>
      <div class="broca-llm__toolbar-actions">
        <span class="broca-llm__count">{{ providerCount }} 个提供商 · {{ modelCount }} 个模型</span>
        <UiButton size="small" data-testid="llm-add-provider" @click="openProviderDialog">
          <UiIcon name="Plus" :size="14" /> 添加提供商
        </UiButton>
        <UiButton size="small" :disabled="saving" data-testid="llm-reset" @click="resetForm">
          <UiIcon name="Refresh" :size="14" /> 重置
        </UiButton>
        <UiButton type="primary" size="small" :loading="saving" :disabled="!dirty" data-testid="llm-save" @click="save">
          保存
        </UiButton>
      </div>
    </div>

    <div v-if="providerCount === 0" class="broca-llm__empty">
      <UiIcon name="Setting" :size="44" />
      <p>暂无 LLM 提供商配置</p>
      <p class="broca-llm__hint">点击下方按钮添加第一个提供商</p>
      <UiButton type="primary" size="small" class="broca-llm__empty-action" @click="openProviderDialog">
        <UiIcon name="Plus" :size="14" /> 添加提供商
      </UiButton>
    </div>

    <template v-else>
      <div class="broca-llm__defaults">
        <label class="broca-llm__default-field">
          <span>默认提供商</span>
          <UiSelect
            :model-value="defaults.provider"
            size="small"
            clearable
            filterable
            placeholder="选择默认提供商"
            :options="providerOptions"
            data-testid="llm-default-provider"
            @update:model-value="defaults.provider = String($event ?? '')"
          />
        </label>
        <label class="broca-llm__default-field">
          <span>默认模型</span>
          <UiSelect
            :model-value="defaults.model"
            size="small"
            filterable
            :disabled="!defaults.provider"
            :placeholder="defaults.provider ? '选择默认模型' : '先选择默认提供商'"
            :options="modelOptions"
            data-testid="llm-default-model"
            @update:model-value="defaults.model = String($event ?? '')"
          />
        </label>
        <p class="broca-llm__default-hint">
          未指定 provider / model 的 Agent 与选择「默认」的会话将使用此配置（保存后生效）
        </p>
      </div>

      <div class="broca-llm__providers">
        <article
          v-for="(provider, providerId) in providers"
          :key="providerId"
          class="broca-llm__provider"
          :data-testid="`llm-provider-${providerId}`"
        >
          <div class="broca-llm__provider-head">
            <button
              type="button"
              class="broca-llm__provider-toggle"
              :data-testid="`llm-provider-toggle-${providerId}`"
              :aria-expanded="openProviders.includes(String(providerId))"
              @click="toggleProvider(String(providerId))"
            >
              <span aria-hidden="true">{{ openProviders.includes(String(providerId)) ? '−' : '+' }}</span>
              <span class="broca-llm__provider-name">{{ providerId }}</span>
              <UiTag type="info" size="small" effect="plain"
                >{{ Object.keys(provider.models || {}).length }} 个模型</UiTag
              >
            </button>
            <UiButton
              size="small"
              type="danger"
              text
              class="broca-llm__provider-delete"
              :data-testid="`llm-remove-provider-${providerId}`"
              @click.stop="removeProvider(String(providerId))"
            >
              <UiIcon name="Delete" :size="14" /> 删除提供商
            </UiButton>
            <span class="broca-llm__provider-caret" aria-hidden="true">
              {{ openProviders.includes(String(providerId)) ? '▾' : '▸' }}
            </span>
          </div>

          <div
            v-if="openProviders.includes(String(providerId))"
            class="broca-llm__provider-body"
            :data-testid="`llm-provider-body-${providerId}`"
          >
            <div class="broca-llm__grid2">
              <label class="broca-llm__field">
                <span>Base URL</span>
                <UiInput
                  size="small"
                  :model-value="provider.base_url"
                  placeholder="https://api.example.com/v1"
                  @update:model-value="setProviderField(String(providerId), 'base_url', $event)"
                />
              </label>
              <label class="broca-llm__field">
                <span>API Key</span>
                <UiInput
                  size="small"
                  show-password
                  :data-testid="`llm-api-key-${providerId}`"
                  :model-value="provider.api_key"
                  placeholder="sk-..."
                  @update:model-value="setProviderField(String(providerId), 'api_key', $event)"
                />
              </label>
            </div>

            <div class="broca-llm__files">
              <div class="broca-llm__files-head">
                <span class="broca-llm__files-title">
                  Files API（大文件上传）
                  <UiTag v-if="provider.files_api" type="success" size="small" effect="plain">{{
                    provider.files_api.type
                  }}</UiTag>
                </span>
                <UiButton size="small" type="primary" plain @click="toggleFilesApi(String(providerId))">
                  {{ provider.files_api ? '移除 Files API' : '配置 Files API' }}
                </UiButton>
              </div>
              <div v-if="provider.files_api" class="broca-llm__grid4">
                <label class="broca-llm__field">
                  <span>Type（策略类型）</span>
                  <UiInput
                    size="small"
                    placeholder="如 deepseek"
                    :model-value="provider.files_api.type"
                    @update:model-value="setFilesApiField(String(providerId), 'type', $event)"
                  />
                </label>
                <label class="broca-llm__field">
                  <span>Purpose（上传用途）</span>
                  <UiInput
                    size="small"
                    placeholder="如 user_data"
                    :model-value="provider.files_api.purpose ?? ''"
                    @update:model-value="setFilesApiField(String(providerId), 'purpose', $event)"
                  />
                </label>
                <label class="broca-llm__field">
                  <span>Max Size (MB)</span>
                  <UiInputNumber
                    size="small"
                    :min="1"
                    :step="8"
                    placeholder="默认 64"
                    :model-value="provider.files_api.max_size_mb ?? null"
                    @update:model-value="setFilesApiField(String(providerId), 'max_size_mb', $event)"
                  />
                </label>
                <label class="broca-llm__field">
                  <span>Expires (秒，可选)</span>
                  <UiInputNumber
                    size="small"
                    :min="3600"
                    :max="2592000"
                    :step="3600"
                    placeholder="默认不过期"
                    :model-value="provider.files_api.expires_seconds ?? null"
                    @update:model-value="setFilesApiField(String(providerId), 'expires_seconds', $event)"
                  />
                </label>
              </div>
              <p v-if="provider.files_api" class="broca-llm__hint">
                配置后，超过阈值的文件将通过该供应商 Files API 上传而非 base64 内联。
              </p>
            </div>

            <div class="broca-llm__models-head">
              <span class="broca-llm__models-title">模型列表</span>
              <UiButton
                size="small"
                type="primary"
                plain
                :data-testid="`llm-add-model-${providerId}`"
                @click="openModelDialog(String(providerId))"
              >
                <UiIcon name="Plus" :size="14" /> 添加模型
              </UiButton>
            </div>

            <div v-if="Object.keys(provider.models || {}).length === 0" class="broca-llm__models-empty">
              暂无模型，点击「添加模型」创建
            </div>

            <div v-else class="broca-llm__table-wrap">
              <div class="broca-llm__table">
                <div class="broca-llm__tr broca-llm__tr--head">
                  <span>模型别名</span>
                  <span>实际模型名 (model)</span>
                  <span>Max Tokens</span>
                  <span>上下文窗口</span>
                  <span>extra_body</span>
                  <span>更多参数</span>
                  <span>多模态</span>
                  <span>操作</span>
                </div>

                <template v-for="(model, alias) in provider.models" :key="`${providerId}-${alias}`">
                  <div class="broca-llm__tr">
                    <UiInput
                      size="small"
                      :data-testid="`llm-model-alias-${alias}`"
                      :model-value="getDraft(draftKey(String(providerId), String(alias), 'alias'), String(alias))"
                      @update:model-value="setDraft(draftKey(String(providerId), String(alias), 'alias'), $event)"
                      @change="renameModel(String(providerId), String(alias), $event)"
                    />
                    <UiInput
                      size="small"
                      placeholder="openai/model-name"
                      :model-value="model.model"
                      @update:model-value="patchModel(String(providerId), String(alias), { model: $event })"
                    />
                    <UiInputNumber
                      size="small"
                      :min="1"
                      :step="1000"
                      placeholder="默认"
                      :model-value="model.max_tokens ?? null"
                      @update:model-value="
                        patchModel(String(providerId), String(alias), { max_tokens: $event ?? undefined })
                      "
                    />
                    <UiInputNumber
                      size="small"
                      :min="1"
                      :step="10000"
                      placeholder="默认"
                      :model-value="contextWindowOf(model)"
                      @update:model-value="setContextWindow(String(providerId), String(alias), $event)"
                    />
                    <div class="broca-llm__cell-action">
                      <UiButton
                        link
                        type="primary"
                        size="small"
                        :data-testid="`llm-extra-body-${alias}`"
                        @click="openExtraBodyDialog(String(providerId), String(alias))"
                      >
                        {{ hasExtraBody(model) ? '已配置' : '未配置' }}
                      </UiButton>
                    </div>
                    <div class="broca-llm__cell-action">
                      <UiButton
                        link
                        type="primary"
                        size="small"
                        :data-testid="`llm-params-${alias}`"
                        @click="openExtraParamsDialog(String(providerId), String(alias))"
                      >
                        {{ extraParamsCount(model) > 0 ? `配置 (${extraParamsCount(model)})` : '未配置' }}
                      </UiButton>
                    </div>
                    <div class="broca-llm__modality">
                      <UiCheckbox
                        v-for="option in MODALITY_OPTIONS"
                        :key="option.key"
                        size="small"
                        :model-value="hasModality(model, option.key)"
                        @change="
                          (checked: unknown) =>
                            toggleModality(String(providerId), String(alias), option.key, Boolean(checked))
                        "
                        ><span class="broca-llm__modality-label">{{ option.label }}</span></UiCheckbox
                      >
                      <UiButton
                        link
                        type="primary"
                        size="small"
                        @click="openModalityDialog(String(providerId), String(alias))"
                        >参数</UiButton
                      >
                    </div>
                    <div class="broca-llm__row-actions">
                      <UiButton
                        size="small"
                        type="primary"
                        link
                        :data-testid="`llm-copy-model-${alias}`"
                        title="复制该模型配置"
                        @click="duplicateModel(String(providerId), String(alias))"
                        >复制</UiButton
                      >
                      <UiButton
                        size="small"
                        type="danger"
                        text
                        :data-testid="`llm-remove-model-${alias}`"
                        @click="removeModel(String(providerId), String(alias))"
                        ><UiIcon name="Delete" :size="14"
                      /></UiButton>
                    </div>
                  </div>
                </template>
              </div>
            </div>
          </div>
        </article>
      </div>
    </template>

    <UiDialog v-model="providerDialog" title="添加提供商" width="420px" data-testid="llm-provider-dialog">
      <label class="broca-llm__field">
        <span>提供商 ID</span>
        <UiInput
          v-model="newProviderId"
          size="small"
          placeholder="如 deepseek、openrouter"
          data-testid="llm-provider-id"
          @keydown.enter="confirmAddProvider"
        />
      </label>
      <template #footer>
        <UiButton size="small" @click="providerDialog = false">取消</UiButton>
        <UiButton type="primary" size="small" data-testid="llm-provider-confirm" @click="confirmAddProvider"
          >添加</UiButton
        >
      </template>
    </UiDialog>

    <UiDialog
      v-model="modelDialog"
      :title="`添加模型（${modelDialogProvider}）`"
      width="480px"
      data-testid="llm-model-dialog"
    >
      <div class="broca-llm__dialog-form">
        <label class="broca-llm__field">
          <span>模型别名</span>
          <UiInput
            v-model="newModelAlias"
            size="small"
            placeholder="如 deepseek-v4-flash"
            data-testid="llm-model-alias"
          />
        </label>
        <label class="broca-llm__field">
          <span>实际模型名</span>
          <UiInput
            v-model="newModelName"
            size="small"
            placeholder="如 openai/deepseek-v4-flash"
            data-testid="llm-model-name"
          />
        </label>
        <label class="broca-llm__field">
          <span>Max Tokens</span>
          <UiInputNumber v-model="newModelMaxTokens" size="small" :min="1" :step="1000" placeholder="留空使用默认" />
        </label>
        <label class="broca-llm__field">
          <span>上下文窗口</span>
          <UiInputNumber
            v-model="newModelContextWindow"
            size="small"
            :min="1"
            :step="10000"
            placeholder="留空使用默认"
          />
        </label>
        <div class="broca-llm__field">
          <span>多模态</span>
          <div class="broca-llm__modality">
            <UiCheckbox
              v-for="option in MODALITY_OPTIONS"
              :key="option.key"
              size="small"
              :model-value="newModelModalities.includes(option.key)"
              @change="(checked: unknown) => toggleNewModelModality(option.key, Boolean(checked))"
              ><span class="broca-llm__modality-label">{{ option.label }}</span></UiCheckbox
            >
          </div>
        </div>
        <p class="broca-llm__hint">
          默认启用「文本」能力；图片/视频/音频的额外参数可在添加后点击列表中的「参数」配置。 temperature
          等其余请求参数可在添加后通过列表中的「更多参数」配置。
        </p>
        <p v-if="modelError" class="broca-llm__error" role="alert">{{ modelError }}</p>
      </div>
      <template #footer>
        <UiButton size="small" @click="modelDialog = false">取消</UiButton>
        <UiButton type="primary" size="small" data-testid="llm-model-confirm" @click="confirmAddModel">添加</UiButton>
      </template>
    </UiDialog>

    <UiDialog
      v-model="modalityDialog"
      :title="`多模态参数（${modalityTarget?.alias ?? ''}）`"
      width="520px"
      data-testid="llm-modality-dialog"
    >
      <div class="broca-llm__dialog-form">
        <p class="broca-llm__hint">
          勾选能力后可为其配置额外参数（JSON 对象，会合并到对应请求体中，如视频的 {"fp": 2}）。
        </p>
        <label class="broca-llm__field">
          <span>图片参数</span>
          <UiInput
            v-model="modalityImage"
            size="small"
            type="textarea"
            :rows="3"
            :disabled="!modalityTarget || !hasModality(modalityTarget.model, 'image')"
            placeholder="未启用图片能力"
          />
        </label>
        <label class="broca-llm__field">
          <span>视频参数</span>
          <UiInput
            v-model="modalityVideo"
            size="small"
            type="textarea"
            :rows="3"
            :disabled="!modalityTarget || !hasModality(modalityTarget.model, 'video')"
            placeholder="未启用视频能力"
          />
        </label>
        <label class="broca-llm__field">
          <span>音频参数</span>
          <UiInput
            v-model="modalityAudio"
            size="small"
            type="textarea"
            :rows="3"
            :disabled="!modalityTarget || !hasModality(modalityTarget.model, 'audio')"
            placeholder="未启用音频能力"
          />
        </label>
        <p v-if="modalityError" class="broca-llm__error" role="alert">{{ modalityError }}</p>
      </div>
      <template #footer>
        <UiButton size="small" @click="modalityDialog = false">取消</UiButton>
        <UiButton type="primary" size="small" @click="confirmModality">确定</UiButton>
      </template>
    </UiDialog>

    <UiDialog
      v-model="extraBodyDialog"
      :title="`extra_body（${extraBodyTarget?.alias ?? ''}）`"
      width="560px"
      data-testid="llm-extra-body-dialog"
    >
      <div class="broca-llm__dialog-form">
        <p class="broca-llm__hint">
          JSON 对象，会原样合并进该模型的请求体（如 {"thinking": {"type": "enabled"}}）。留空表示不配置。
        </p>
        <label class="broca-llm__field">
          <span>extra_body (JSON)</span>
          <UiInput
            v-model="extraBodyDraft"
            size="small"
            type="textarea"
            :rows="8"
            :autosize="{ minRows: 8, maxRows: 24 }"
            class="broca-llm__json"
            :error="extraBodyError ? 'invalid' : undefined"
            placeholder='如 {"thinking": {"type": "enabled"}}'
            data-testid="llm-extra-body-input"
          />
        </label>
        <p v-if="extraBodyError" class="broca-llm__error" role="alert">{{ extraBodyError }}</p>
      </div>
      <template #footer>
        <UiButton size="small" @click="extraBodyDialog = false">取消</UiButton>
        <UiButton type="primary" size="small" data-testid="llm-extra-body-confirm" @click="confirmExtraBody"
          >确定</UiButton
        >
      </template>
    </UiDialog>

    <UiDialog
      v-model="extraParamsDialog"
      :title="`更多参数（${extraParamsTarget?.alias ?? ''}）`"
      width="620px"
      data-testid="llm-extra-params-dialog"
    >
      <div class="broca-llm__dialog-form">
        <p class="broca-llm__hint">
          除 model / max_tokens / extra_body / meta 之外的键都会作为请求参数透传给 LLM（如 temperature、top_p）。
        </p>
        <div v-if="!extraParamsModel" class="broca-llm__models-empty">该模型已不存在</div>
        <div v-else-if="extraParamKeys(extraParamsModel).length === 0" class="broca-llm__models-empty">
          暂无额外参数，在下方添加
        </div>
        <div v-else class="broca-llm__params">
          <div
            v-for="paramKey in extraParamKeys(extraParamsModel)"
            :key="`${extraParamsTarget?.alias ?? ''}-${paramKey}`"
            class="broca-llm__param"
          >
            <UiInput
              size="small"
              class="broca-llm__param-key"
              :data-testid="`llm-param-key-${paramKey}`"
              :model-value="
                getDraft(
                  draftKey(String(extraParamsTarget?.providerId), String(extraParamsTarget?.alias), `key:${paramKey}`),
                  paramKey,
                )
              "
              @update:model-value="
                setDraft(
                  draftKey(String(extraParamsTarget?.providerId), String(extraParamsTarget?.alias), `key:${paramKey}`),
                  $event,
                )
              "
              @change="
                renameParam(String(extraParamsTarget?.providerId), String(extraParamsTarget?.alias), paramKey, $event)
              "
            />
            <UiSwitch
              v-if="paramType(extraParamsModel[paramKey]) === 'boolean'"
              size="small"
              :model-value="Boolean(extraParamsModel[paramKey])"
              @change="
                patchModel(String(extraParamsTarget?.providerId), String(extraParamsTarget?.alias), {
                  [paramKey]: $event,
                })
              "
            />
            <UiInputNumber
              v-else-if="paramType(extraParamsModel[paramKey]) === 'number'"
              size="small"
              class="broca-llm__param-value"
              :model-value="Number(extraParamsModel[paramKey])"
              @update:model-value="
                setParamNumber(
                  String(extraParamsTarget?.providerId),
                  String(extraParamsTarget?.alias),
                  paramKey,
                  $event,
                )
              "
            />
            <UiInput
              v-else-if="paramType(extraParamsModel[paramKey]) === 'string'"
              size="small"
              class="broca-llm__param-value"
              placeholder="文本（自动识别数字/布尔/JSON）"
              :model-value="
                getDraft(
                  draftKey(String(extraParamsTarget?.providerId), String(extraParamsTarget?.alias), `val:${paramKey}`),
                  String(extraParamsModel[paramKey]),
                )
              "
              @update:model-value="
                setDraft(
                  draftKey(String(extraParamsTarget?.providerId), String(extraParamsTarget?.alias), `val:${paramKey}`),
                  $event,
                )
              "
              @change="
                setParamString(
                  String(extraParamsTarget?.providerId),
                  String(extraParamsTarget?.alias),
                  paramKey,
                  $event,
                )
              "
            />
            <UiInput
              v-else
              size="small"
              type="textarea"
              :rows="2"
              :autosize="{ minRows: 2, maxRows: 8 }"
              class="broca-llm__json"
              :error="
                jsonErrors[
                  draftKey(String(extraParamsTarget?.providerId), String(extraParamsTarget?.alias), `json:${paramKey}`)
                ]
                  ? 'invalid'
                  : undefined
              "
              :model-value="
                getDraft(
                  draftKey(String(extraParamsTarget?.providerId), String(extraParamsTarget?.alias), `val:${paramKey}`),
                  JSON.stringify(extraParamsModel[paramKey] ?? null, null, 2),
                )
              "
              @update:model-value="
                setDraft(
                  draftKey(String(extraParamsTarget?.providerId), String(extraParamsTarget?.alias), `val:${paramKey}`),
                  $event,
                )
              "
              @change="
                applyJsonParam(
                  String(extraParamsTarget?.providerId),
                  String(extraParamsTarget?.alias),
                  paramKey,
                  $event,
                )
              "
            />
            <UiButton
              size="small"
              type="danger"
              text
              :data-testid="`llm-param-remove-${paramKey}`"
              @click="removeParam(String(extraParamsTarget?.providerId), String(extraParamsTarget?.alias), paramKey)"
            >
              <UiIcon name="Delete" :size="14" />
            </UiButton>
          </div>
        </div>
        <div class="broca-llm__param-add">
          <UiInput
            v-model="paramKeyInput"
            size="small"
            class="broca-llm__param-key"
            placeholder="参数名，如 top_p"
            data-testid="llm-param-key"
          />
          <UiInput
            v-model="paramValueInput"
            size="small"
            class="broca-llm__param-value"
            placeholder="初始值（可选），可填 0.7 / true / {...}"
            data-testid="llm-param-value"
          />
          <UiButton size="small" type="primary" plain data-testid="llm-param-confirm" @click="addExtraParam">
            <UiIcon name="Plus" :size="14" /> 添加参数
          </UiButton>
        </div>
        <p v-if="paramError" class="broca-llm__error" role="alert">{{ paramError }}</p>
      </div>
      <template #footer>
        <UiButton size="small" data-testid="llm-extra-params-close" @click="extraParamsDialog = false">关闭</UiButton>
      </template>
    </UiDialog>
  </section>
</template>

<style scoped>
.broca-llm {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-4);
}
.broca-llm__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-3);
}
.broca-llm__status-item {
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-1);
}
.broca-llm__status-item--busy {
  color: var(--broca-color-primary);
}
.broca-llm__status-item--error {
  color: var(--broca-color-danger);
}
.broca-llm__toolbar-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--broca-space-2);
}
.broca-llm__count {
  font-size: var(--broca-text-sm);
  color: var(--broca-color-fg-muted);
}

.broca-llm__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--broca-space-1);
  padding: var(--broca-space-10) 0;
  color: var(--broca-color-fg-muted);
}
.broca-llm__empty p {
  margin: 0;
}
.broca-llm__empty-action {
  margin-top: var(--broca-space-3);
}
.broca-llm__hint {
  margin: 0;
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
.broca-llm__error {
  margin: 0;
  font-size: var(--broca-text-xs);
  color: var(--broca-color-danger);
}

.broca-llm__defaults {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--broca-space-4);
  padding: var(--broca-space-3) var(--broca-space-4);
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg);
}
.broca-llm__default-field {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  width: 12.5rem;
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
.broca-llm__default-hint {
  flex: 1 1 16rem;
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}

.broca-llm__providers {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-llm__provider {
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg);
  overflow: hidden;
}
.broca-llm__provider-head {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  padding: 0 var(--broca-space-3);
}
.broca-llm__provider-toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-2);
  min-height: 3rem;
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  padding: 0;
  color: var(--broca-color-fg);
  font-size: var(--broca-text-sm);
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}
.broca-llm__provider-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-llm__provider-delete {
  flex: 0 0 auto;
}
.broca-llm__provider-body {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-4);
  padding: 0 var(--broca-space-4) var(--broca-space-4);
}

.broca-llm__provider-caret {
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-xs);
}
.broca-llm__grid2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
  gap: var(--broca-space-3);
}
.broca-llm__grid4 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
  gap: var(--broca-space-3);
  margin-top: var(--broca-space-2);
}
.broca-llm__field {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}

.broca-llm__files {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
}
.broca-llm__files-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-2);
}
.broca-llm__files-title {
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-2);
  font-size: var(--broca-text-sm);
  font-weight: 500;
  color: var(--broca-color-fg);
}

.broca-llm__models-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-2);
}
.broca-llm__models-title {
  font-size: var(--broca-text-sm);
  font-weight: 500;
}
.broca-llm__models-empty {
  padding: var(--broca-space-4) 0;
  text-align: center;
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-sm);
}

.broca-llm__table-wrap {
  overflow-x: auto;
}
.broca-llm__table {
  /* 列轨只在这里定义一次（`minmax(7rem, 1fr)` 的 7rem 也算进表宽）：
     `min-width` 必须 ≥ 列轨总和 70.5rem + 7 道 gap + 行的左右 padding（= 9 × space-2）
     + 自身 2px 边框，否则 `.broca-llm__tr` 的网格内容会**溢到表格圆角边框之外**
     （移动端能直接看到「多模态 / 操作」两列悬在框外）。改动列宽时两处要一起改，
     回归由 smoke 的 `mobile-llm-provider-expand-overflow` 与
     `styles.regression.test.ts` 的「表宽与列轨同源」断言守着。

     `extra_body` / `更多参数` 两列现在只是弹窗入口按钮（原来内联 JSON 文本域与
     4 列 key/value 表，把这两列撑到 12rem / 5.5rem，整张表 78.5rem，桌面都要横向滚），
     所以各收到 5.5rem 刚好装下「已配置 / 配置 (n)」链接按钮；腾出来的 4rem 全部
     分摊给「模型别名」与「实际模型名」两列（两列都是 `minmax(…, 1fr)`，桌面端多出
     的宽度也由它们平分，长模型名能多显示几个字符）。列轨总和仍是 70.5rem。 */
  --llm-table-tracks: minmax(12rem, 1fr) minmax(13rem, 1fr) 7rem 8rem 5.5rem 5.5rem 13rem 6.5rem;
  min-width: calc(70.5rem + 9 * var(--broca-space-2) + 2px);
  display: flex;
  flex-direction: column;
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
}
.broca-llm__tr {
  display: grid;
  grid-template-columns: var(--llm-table-tracks);
  align-items: start;
  gap: var(--broca-space-2);
  padding: var(--broca-space-2);
}
.broca-llm__tr--head {
  font-size: var(--broca-text-xs);
  font-weight: 600;
  color: var(--broca-color-fg-muted);
  background: var(--broca-color-surface-raised);
  border-bottom: 1px solid var(--broca-color-border);
}
.broca-llm__cell-action {
  display: flex;
  align-items: center;
  min-height: var(--broca-touch-min);
}
.broca-llm__row-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--broca-space-1);
}
.broca-llm__modality {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--broca-space-1);
}
.broca-llm__modality-label {
  font-size: var(--broca-text-xs);
}
.broca-llm__params {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
}
.broca-llm__param {
  display: flex;
  align-items: flex-start;
  gap: var(--broca-space-1);
}
/* 「更多参数」弹窗底部的新增行：参数名 + 初始值 + 添加按钮。 */
.broca-llm__param-add {
  display: flex;
  align-items: flex-start;
  gap: var(--broca-space-1);
  padding-top: var(--broca-space-2);
  border-top: 1px solid var(--broca-color-border);
}
.broca-llm__param-key {
  width: 8rem;
  flex: 0 0 auto;
}
.broca-llm__param-value {
  flex: 1;
  min-width: 0;
}
.broca-llm__json :deep(textarea) {
  font-family: var(--broca-font-mono);
  font-size: 12px;
  line-height: 1.5;
}

.broca-llm__dialog-form {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}

@media (max-width: 640px) {
  .broca-llm__default-field {
    width: 100%;
  }
  .broca-llm__provider-delete :deep(span) {
    display: none;
  }
  /* 「更多参数」弹窗底部的新增行：窄屏上键名与初始值换行，别把输入框挤成一条缝。 */
  .broca-llm__param-add {
    flex-wrap: wrap;
  }
  .broca-llm__param-add .broca-llm__param-value {
    flex: 1 1 8rem;
  }
}
</style>
