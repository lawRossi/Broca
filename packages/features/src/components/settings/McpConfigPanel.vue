<script setup lang="ts">
/**
 * MCP 配置面板（Web / VS Code 共用）。
 *
 * 对齐 `main` 分支 web 版 `views/settings/McpConfigPanel.vue`：
 * 顶部工具栏（保存状态 + 文件路径 + 添加服务器 / 重置 / 保存）、蓝色只读说明块
 * （读取优先级）、服务器折叠卡（服务器名重命名、stdio / HTTP 传输切换、
 * Command / cwd / args / env 或 URL / headers、tool_timeout、删除服务器）、
 * 空状态与「添加 MCP 服务器」弹窗。
 */
import { computed, reactive, ref, watch } from 'vue'
import {
  MCP_TRANSPORTS,
  toWirePayload,
  usePlatform,
  type McpConfig,
  type McpServerConfig,
  type McpTransport,
} from '@broca/protocol'
import { UiButton, UiDialog, UiIcon, UiInput, UiInputNumber, UiRadio, UiRadioGroup, UiTag } from '@broca/ui'
import { useAutoSave } from './useAutoSave.ts'
import { createSaveNotifier, errorText, formatSavedAt } from './saveFeedback.ts'

const props = withDefaults(
  defineProps<{
    modelValue: McpConfig
    saving?: boolean
    /** 落盘（返回 Promise：reject = 失败）。 */
    requestSave?: (value: McpConfig) => Promise<void>
  }>(),
  { saving: false, requestSave: async () => {} },
)
const emit = defineEmits<{
  'update:modelValue': [value: McpConfig]
}>()

const ctx = usePlatform()
const CONFIG_PATH = '~/.broca/configs/mcp_config.json'

const form = ref<McpConfig>({})
const baseline = ref('')
const expanded = ref<string[]>([])
const drafts = reactive<Record<string, string>>({})
const jsonErrors = ref<Record<string, boolean>>({})

/** 数据同步：只动「配置内容」与脏基线，不碰展开态 / 草稿这类视图状态。 */
function syncData(value: McpConfig): void {
  form.value = JSON.parse(JSON.stringify(value ?? {})) as McpConfig
  baseline.value = JSON.stringify(form.value)
}

/** 视图态初始化：只在首次挂载与用户显式点「重置」时跑。 */
function resetView(): void {
  expanded.value = Object.keys(form.value)
  for (const key of Object.keys(drafts)) delete drafts[key]
  jsonErrors.value = {}
}

function reset(value: McpConfig): void {
  syncData(value)
  resetView()
}

reset(props.modelValue)
/**
 * 自动保存后宿主会回灌同一份配置。旧写法在这里 `reset()`，会把用户展开的服务器
 * 全部收起、正在输入的 args/env 草稿清空 —— 自动保存每 800ms 触发一次等于每
 * 800ms 打断一次编辑。因此：内容与本地基线一致（= 自己的回声）时直接跳过。
 */
watch(
  () => props.modelValue,
  (value) => {
    const incoming = JSON.stringify(toWirePayload(value ?? {}))
    if (incoming === baseline.value) return
    // 首次拿到配置时要初始化视图态（默认全部展开），否则用户进设置页看到的全是收起的卡片。
    const firstLoad = Object.keys(form.value).length === 0
    syncData(value)
    if (firstLoad) resetView()
  },
)

const dirty = computed(() => JSON.stringify(form.value) !== baseline.value)
const serverNames = computed(() => Object.keys(form.value))

/**
 * 传输方式按「字段是否存在」判定，不能用值的 truthiness。
 * 切到 HTTP 时 url 会先被置成空字符串，若按 truthiness 判定就会立刻回落到 stdio，
 * 于是 URL 输入框被卸载、用户再也切不回 HTTP（见 settings.test.ts 回归用例）。
 */
function transportOf(server: McpServerConfig): McpTransport {
  if (server.command !== undefined) return 'stdio'
  return server.url !== undefined ? 'http' : 'stdio'
}

function transportLabel(server: McpServerConfig): string {
  return transportOf(server) === 'stdio' ? 'stdio' : 'HTTP'
}

function toggleServer(name: string): void {
  expanded.value = expanded.value.includes(name)
    ? expanded.value.filter((item) => item !== name)
    : [...expanded.value, name]
}

function isOpen(name: string): boolean {
  return expanded.value.includes(name)
}

function replaceConfig(next: McpConfig): void {
  form.value = next
}

function patchServer(name: string, patch: Partial<McpServerConfig>): void {
  const server = form.value[name]
  if (!server) return
  replaceConfig({ ...form.value, [name]: { ...server, ...patch } })
}

function deleteField(name: string, field: keyof McpServerConfig): void {
  const server = form.value[name]
  if (!server) return
  const next = { ...server }
  delete next[field]
  replaceConfig({ ...form.value, [name]: next })
}

function setTransport(name: string, transport: string): void {
  const server = form.value[name]
  if (!server) return
  const next = { ...server }
  if (transport === 'stdio') {
    delete next.url
    delete next.headers
    if (!next.command) next.command = ''
  } else {
    delete next.command
    delete next.args
    delete next.env
    delete next.cwd
    if (!next.url) next.url = ''
  }
  replaceConfig({ ...form.value, [name]: next })
}

const transportOptions = MCP_TRANSPORTS.map((value) => ({
  label: value === 'stdio' ? 'stdio' : 'HTTP',
  value,
  disabled: false,
}))

function renameServer(oldName: string, raw: string): void {
  const name = raw.trim()
  delete drafts[`${oldName}::name`]
  if (!name || name === oldName) return
  if (name in form.value) {
    ctx.feedback.warn(`服务器 "${name}" 已存在`)
    replaceConfig({ ...form.value })
    return
  }
  const rebuilt: McpConfig = {}
  for (const [key, value] of Object.entries(form.value)) rebuilt[key === oldName ? name : key] = value
  replaceConfig(rebuilt)
  expanded.value = expanded.value.map((item) => (item === oldName ? name : item))
}

function stringMapText(value: unknown): string {
  return JSON.stringify(value ?? {}, null, 2)
}

function applyStringMap(name: string, field: 'env' | 'headers', raw: string): void {
  const label = field === 'env' ? '环境变量' : '请求头'
  const errorKey = `${name}::${field}`
  const text = raw.trim()
  const server = form.value[name]
  if (!server) return
  if (!text) {
    deleteField(name, field)
    const next = { ...jsonErrors.value }
    delete next[errorKey]
    jsonErrors.value = next
    delete drafts[`${name}::${field}`]
    return
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    jsonErrors.value = { ...jsonErrors.value, [errorKey]: true }
    ctx.feedback.warn(`${label}不是合法 JSON`)
    return
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    jsonErrors.value = { ...jsonErrors.value, [errorKey]: true }
    ctx.feedback.warn(`${label}必须是 JSON 对象`)
    return
  }
  for (const value of Object.values(parsed as Record<string, unknown>)) {
    if (typeof value !== 'string') {
      jsonErrors.value = { ...jsonErrors.value, [errorKey]: true }
      ctx.feedback.warn(`${label}的值必须都是字符串`)
      return
    }
  }
  const next = { ...jsonErrors.value }
  delete next[errorKey]
  jsonErrors.value = next
  delete drafts[`${name}::${field}`]
  if (Object.keys(parsed).length === 0) deleteField(name, field)
  else patchServer(name, { [field]: parsed } as Partial<McpServerConfig>)
}

function applyArgs(name: string, raw: string): void {
  delete drafts[`${name}::args`]
  const lines = raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length === 0) deleteField(name, 'args')
  else patchServer(name, { args: lines })
}

async function removeServer(name: string): Promise<void> {
  if (!(await ctx.feedback.confirm(`确定删除 MCP 服务器 "${name}" 吗？`))) return
  const next: McpConfig = {}
  for (const [key, value] of Object.entries(form.value)) if (key !== name) next[key] = value
  replaceConfig(next)
  expanded.value = expanded.value.filter((item) => item !== name)
  ctx.feedback.info(`已删除 MCP 服务器 "${name}"（保存后生效）`)
}

/* ------------------------------------------------------------- add dialog */

const addDialog = ref(false)
const newServerName = ref('')
const newServerTransport = ref<McpTransport>('stdio')
const newServerCommand = ref('')
const newServerUrl = ref('')
const newServerArgs = ref('')
const newServerEnv = ref('')
const newServerHeaders = ref('')
const newServerToolTimeout = ref<number | null>(null)
const addError = ref('')

function openAddDialog(): void {
  newServerName.value = ''
  newServerTransport.value = 'stdio'
  newServerCommand.value = ''
  newServerUrl.value = ''
  newServerArgs.value = ''
  newServerEnv.value = ''
  newServerHeaders.value = ''
  newServerToolTimeout.value = null
  addError.value = ''
  addDialog.value = true
}

function parseStringMapText(text: string, label: string): Record<string, string> | null {
  const trimmed = text.trim()
  if (!trimmed) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    addError.value = `${label}不是合法 JSON`
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    addError.value = `${label}必须是 JSON 对象`
    return null
  }
  for (const value of Object.values(parsed as Record<string, unknown>)) {
    if (typeof value !== 'string') {
      addError.value = `${label}的值必须都是字符串`
      return null
    }
  }
  return parsed as Record<string, string>
}

function confirmAddServer(): void {
  const name = newServerName.value.trim()
  if (!name) {
    addError.value = '服务器名不能为空'
    return
  }
  if (name in form.value) {
    addError.value = `服务器 "${name}" 已存在`
    return
  }

  const server: McpServerConfig = {}
  if (newServerTransport.value === 'stdio') {
    if (!newServerCommand.value.trim()) {
      addError.value = 'stdio 传输需要填写 command'
      return
    }
    const env = parseStringMapText(newServerEnv.value, '环境变量')
    if (!env) return
    server.command = newServerCommand.value.trim()
    const args = newServerArgs.value
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    if (args.length) server.args = args
    if (Object.keys(env).length) server.env = env
  } else {
    if (!newServerUrl.value.trim()) {
      addError.value = 'HTTP 传输需要填写 url'
      return
    }
    const headers = parseStringMapText(newServerHeaders.value, '请求头')
    if (!headers) return
    server.url = newServerUrl.value.trim()
    if (Object.keys(headers).length) server.headers = headers
  }
  if (newServerToolTimeout.value !== null) server.tool_timeout = newServerToolTimeout.value

  replaceConfig({ ...form.value, [name]: server })
  expanded.value = [...expanded.value, name]
  addDialog.value = false
  ctx.feedback.info(`已添加 MCP 服务器 "${name}"（自动保存）`)
}

/* ---------------------------------------------------------------- validate */

function validate(): string | null {
  if (Object.values(jsonErrors.value).some(Boolean)) return '存在未通过校验的 JSON 字段，请修正后再保存'
  for (const [name, server] of Object.entries(form.value)) {
    if (!name.trim()) return 'MCP 服务器名不能为空'
    if (typeof server !== 'object' || server === null) return `服务器 "${name}" 必须是对象`
    const hasCommand = server.command !== undefined
    const hasUrl = server.url !== undefined
    if (!hasCommand && !hasUrl) return `服务器 "${name}" 必须配置 command（stdio）或 url（HTTP）`
    if (hasCommand && (typeof server.command !== 'string' || !server.command.trim())) {
      return `服务器 "${name}" 的 command 不能为空`
    }
    if (
      server.args !== undefined &&
      (!Array.isArray(server.args) || server.args.some((item) => typeof item !== 'string'))
    ) {
      return `服务器 "${name}" 的 args 必须是字符串数组`
    }
    for (const field of ['env', 'headers'] as const) {
      const map = server[field]
      if (map === undefined) continue
      if (
        typeof map !== 'object' ||
        map === null ||
        Array.isArray(map) ||
        Object.values(map).some((value) => typeof value !== 'string')
      ) {
        return field === 'env'
          ? `服务器 "${name}" 的 env 必须是「字符串 → 字符串」对象`
          : `服务器 "${name}" 的 headers 必须是「字符串 → 字符串」对象`
      }
    }
    if (server.cwd !== undefined && typeof server.cwd !== 'string') return `服务器 "${name}" 的 cwd 必须是字符串`
    if (hasUrl && (typeof server.url !== 'string' || !server.url.trim())) return `服务器 "${name}" 的 url 不能为空`
    if (
      server.tool_timeout !== undefined &&
      (typeof server.tool_timeout !== 'number' || Number.isNaN(server.tool_timeout) || server.tool_timeout <= 0)
    ) {
      return `服务器 "${name}" 的 tool_timeout 必须是正数`
    }
  }
  return null
}

const notifier = createSaveNotifier('MCP 配置已保存（新配置对新启动的服务生效）')

/** 落盘；基线在成功之后才推进（失败 → 保持 dirty，下一次编辑自动重试）。 */
async function persist(announce: 'always' | 'throttled'): Promise<void> {
  const next = toWirePayload(form.value) as McpConfig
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
  status: saveStatus,
  lastSavedAt,
  error: saveError,
  blocked: saveBlocked,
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
  <section class="broca-mcp" data-testid="mcp-panel">
    <div class="broca-mcp__toolbar">
      <span v-if="autosaving || (saving && dirty)" class="broca-mcp__status broca-mcp__status--busy">
        <UiIcon name="Loading" :size="12" spin /> 保存中...
      </span>
      <span
        v-else-if="saveStatus === 'error'"
        class="broca-mcp__status broca-mcp__status--error"
        data-testid="mcp-save-error"
        >保存失败：{{ saveError }}</span
      >
      <span v-else-if="dirty" class="broca-mcp__status" data-testid="mcp-dirty">
        有未保存的修改<template v-if="saveBlocked">（{{ saveBlocked }}）</template>
      </span>
      <span v-else class="broca-mcp__status" data-testid="mcp-saved">
        已保存<template v-if="formatSavedAt(lastSavedAt)"> {{ formatSavedAt(lastSavedAt) }}</template>
      </span>
      <div class="broca-mcp__toolbar-actions">
        <span class="broca-mcp__path"
          >文件：<code>{{ CONFIG_PATH }}</code></span
        >
        <UiButton size="small" type="primary" plain data-testid="mcp-add" @click="openAddDialog">
          <UiIcon name="Plus" :size="14" /> 添加服务器
        </UiButton>
        <UiButton size="small" :disabled="saving" data-testid="mcp-reset" @click="resetForm">
          <UiIcon name="Refresh" :size="14" /> 重置
        </UiButton>
        <UiButton type="primary" size="small" :loading="saving" :disabled="!dirty" data-testid="mcp-save" @click="save">
          保存
        </UiButton>
      </div>
    </div>

    <div class="broca-mcp__notice">
      <UiIcon name="InfoFilled" :size="14" class="broca-mcp__notice-icon" />
      <div>
        <p>
          MCP（Model Context Protocol）服务器配置。每个服务器需配置 <code>command</code>（stdio 子进程）或
          <code>url</code>（HTTP/SSE）之一。
        </p>
        <p class="broca-mcp__notice-line">
          读取优先级：<code>{workspace}/.broca/mcp_config.json</code>（工作区，最高） &gt;
          <code>~/.broca/configs/mcp_config.json</code>（全局，本页编辑此文件）。
        </p>
      </div>
    </div>

    <div v-if="serverNames.length === 0" class="broca-mcp__empty">
      <UiIcon name="Setting" :size="44" />
      <p>暂无 MCP 服务器配置</p>
      <p class="broca-mcp__hint">点击下方按钮添加第一个服务器</p>
      <UiButton type="primary" size="small" class="broca-mcp__empty-action" @click="openAddDialog">
        <UiIcon name="Plus" :size="14" /> 添加服务器
      </UiButton>
    </div>

    <div v-else class="broca-mcp__list">
      <article v-for="(server, name) in form" :key="name" class="broca-mcp__server" data-testid="mcp-server">
        <header class="broca-mcp__server-head">
          <button
            type="button"
            class="broca-mcp__server-toggle"
            :aria-expanded="isOpen(String(name))"
            @click="toggleServer(String(name))"
          >
            <span aria-hidden="true">{{ isOpen(String(name)) ? '−' : '+' }}</span>
            <span class="broca-mcp__server-name">{{ name }}</span>
            <UiTag :type="transportOf(server) === 'stdio' ? 'info' : 'success'" size="small" effect="plain">
              {{ transportLabel(server) }}
            </UiTag>
          </button>
          <UiButton
            size="small"
            type="danger"
            text
            class="broca-mcp__server-delete"
            :data-testid="`mcp-remove-${name}`"
            @click.stop="removeServer(String(name))"
          >
            <UiIcon name="Delete" :size="14" /> 删除服务器
          </UiButton>
          <span class="broca-mcp__server-caret" aria-hidden="true">{{ isOpen(String(name)) ? '▾' : '▸' }}</span>
        </header>

        <div v-if="isOpen(String(name))" class="broca-mcp__server-body">
          <div class="broca-mcp__grid2">
            <label class="broca-mcp__field">
              <span>服务器名</span>
              <UiInput
                size="small"
                placeholder="如 stock"
                :model-value="drafts[`${name}::name`] ?? String(name)"
                @update:model-value="drafts[`${name}::name`] = $event"
                @change="renameServer(String(name), $event)"
              />
            </label>
            <div class="broca-mcp__field">
              <span>传输方式</span>
              <UiRadioGroup
                :model-value="transportOf(server)"
                size="small"
                :data-testid="`mcp-transport-${name}`"
                @update:model-value="setTransport(String(name), String($event))"
              >
                <UiRadio v-for="option in transportOptions" :key="option.value" :value="option.value">
                  {{ option.label }}
                </UiRadio>
              </UiRadioGroup>
            </div>
          </div>

          <template v-if="transportOf(server) === 'stdio'">
            <div class="broca-mcp__grid2">
              <label class="broca-mcp__field">
                <span>Command</span>
                <UiInput
                  size="small"
                  placeholder="如 python / npx / uvx"
                  :model-value="server.command ?? ''"
                  @update:model-value="patchServer(String(name), { command: $event })"
                />
              </label>
              <label class="broca-mcp__field">
                <span>工作目录（cwd，可选）</span>
                <UiInput
                  size="small"
                  placeholder="如 /path/to/server"
                  :model-value="server.cwd ?? ''"
                  @update:model-value="patchServer(String(name), { cwd: $event })"
                />
              </label>
            </div>
            <label class="broca-mcp__field">
              <span>参数（args，每行一个）</span>
              <UiInput
                size="small"
                type="textarea"
                :rows="2"
                :autosize="{ minRows: 2, maxRows: 8 }"
                class="broca-mcp__json"
                placeholder="每行一个参数，如&#10;stock_mcp_server.py&#10;--verbose"
                :model-value="drafts[`${name}::args`] ?? (server.args ?? []).join('\n')"
                @update:model-value="drafts[`${name}::args`] = $event"
                @change="applyArgs(String(name), $event)"
              />
            </label>
            <label class="broca-mcp__field">
              <span>环境变量（env，JSON 对象，可选）</span>
              <UiInput
                size="small"
                type="textarea"
                :rows="3"
                :autosize="{ minRows: 3, maxRows: 10 }"
                class="broca-mcp__json"
                :error="jsonErrors[`${name}::env`] ? 'invalid' : undefined"
                placeholder='如 {"API_KEY": "xxx"}'
                :model-value="drafts[`${name}::env`] ?? stringMapText(server.env)"
                @update:model-value="drafts[`${name}::env`] = $event"
                @change="applyStringMap(String(name), 'env', $event)"
              />
            </label>
          </template>

          <template v-else>
            <label class="broca-mcp__field">
              <span>URL</span>
              <UiInput
                size="small"
                placeholder="如 https://api.example.com/mcp"
                :model-value="server.url ?? ''"
                @update:model-value="patchServer(String(name), { url: $event })"
              />
            </label>
            <label class="broca-mcp__field">
              <span>请求头（headers，JSON 对象，可选）</span>
              <UiInput
                size="small"
                type="textarea"
                :rows="3"
                :autosize="{ minRows: 3, maxRows: 10 }"
                class="broca-mcp__json"
                :error="jsonErrors[`${name}::headers`] ? 'invalid' : undefined"
                placeholder='如 {"Authorization": "Bearer xxx"}'
                :model-value="drafts[`${name}::headers`] ?? stringMapText(server.headers)"
                @update:model-value="drafts[`${name}::headers`] = $event"
                @change="applyStringMap(String(name), 'headers', $event)"
              />
            </label>
          </template>

          <label class="broca-mcp__field broca-mcp__field--narrow">
            <span>工具调用超时（tool_timeout，秒，可选）</span>
            <UiInputNumber
              size="small"
              :min="1"
              :step="5"
              placeholder="默认 10"
              :model-value="server.tool_timeout ?? null"
              @update:model-value="patchServer(String(name), { tool_timeout: $event ?? undefined })"
            />
          </label>
        </div>
      </article>
    </div>

    <UiDialog v-model="addDialog" title="添加 MCP 服务器" width="540px" data-testid="mcp-dialog">
      <div class="broca-mcp__form">
        <label class="broca-mcp__field">
          <span>服务器名</span>
          <UiInput
            v-model="newServerName"
            size="small"
            placeholder="如 stock"
            data-testid="mcp-new-name"
            @keydown.enter="confirmAddServer"
          />
        </label>
        <div class="broca-mcp__field">
          <span>传输方式</span>
          <UiRadioGroup v-model="newServerTransport" size="small" data-testid="mcp-new-transport">
            <UiRadio v-for="option in transportOptions" :key="option.value" :value="option.value">
              {{ option.label }}
            </UiRadio>
          </UiRadioGroup>
        </div>

        <template v-if="newServerTransport === 'stdio'">
          <label class="broca-mcp__field">
            <span>Command</span>
            <UiInput
              v-model="newServerCommand"
              size="small"
              placeholder="如 python / npx / uvx"
              data-testid="mcp-new-command"
            />
          </label>
          <label class="broca-mcp__field">
            <span>参数 args（每行一个）</span>
            <UiInput
              v-model="newServerArgs"
              size="small"
              type="textarea"
              :rows="2"
              class="broca-mcp__json"
              placeholder="每行一个参数，如&#10;stock_mcp_server.py&#10;--verbose"
            />
          </label>
          <label class="broca-mcp__field">
            <span>环境变量 env</span>
            <UiInput
              v-model="newServerEnv"
              size="small"
              type="textarea"
              :rows="3"
              class="broca-mcp__json"
              placeholder='JSON 对象，如 {"API_KEY": "xxx"}'
            />
          </label>
        </template>

        <template v-else>
          <label class="broca-mcp__field">
            <span>URL</span>
            <UiInput
              v-model="newServerUrl"
              size="small"
              placeholder="如 https://api.example.com/mcp"
              data-testid="mcp-new-url"
            />
          </label>
          <label class="broca-mcp__field">
            <span>请求头 headers</span>
            <UiInput
              v-model="newServerHeaders"
              size="small"
              type="textarea"
              :rows="3"
              class="broca-mcp__json"
              placeholder='JSON 对象，如 {"Authorization": "Bearer xxx"}'
            />
          </label>
        </template>

        <label class="broca-mcp__field broca-mcp__field--narrow">
          <span>工具调用超时（秒，可选）</span>
          <UiInputNumber v-model="newServerToolTimeout" size="small" :min="1" :step="5" placeholder="默认 10" />
        </label>

        <p v-if="addError" class="broca-mcp__error" role="alert">{{ addError }}</p>
      </div>
      <template #footer>
        <UiButton size="small" @click="addDialog = false">取消</UiButton>
        <UiButton type="primary" size="small" data-testid="mcp-confirm" @click="confirmAddServer">添加</UiButton>
      </template>
    </UiDialog>
  </section>
</template>

<style scoped>
.broca-mcp {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-mcp__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-3);
}
.broca-mcp__status {
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-1);
}
.broca-mcp__status--busy {
  color: var(--broca-color-primary);
}
.broca-mcp__status--error {
  color: var(--broca-color-danger);
}
.broca-mcp__toolbar-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--broca-space-2);
}
.broca-mcp__path {
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
.broca-mcp__path code {
  font-family: var(--broca-font-mono);
}

.broca-mcp__notice {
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
.broca-mcp__notice-icon {
  margin-top: 2px;
  flex: 0 0 auto;
}
.broca-mcp__notice p {
  margin: 0;
}
.broca-mcp__notice-line {
  margin-top: var(--broca-space-1) !important;
}
.broca-mcp__notice code,
.broca-mcp__path code {
  font-family: var(--broca-font-mono);
}

.broca-mcp__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--broca-space-1);
  padding: var(--broca-space-10) 0;
  color: var(--broca-color-fg-muted);
}
.broca-mcp__empty p {
  margin: 0;
}
.broca-mcp__hint {
  font-size: var(--broca-text-xs);
}
.broca-mcp__empty-action {
  margin-top: var(--broca-space-3);
}

.broca-mcp__list {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-mcp__server {
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg);
  overflow: hidden;
}
.broca-mcp__server-head {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  padding: 0 var(--broca-space-3);
}
.broca-mcp__server-toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-2);
  flex: 1;
  min-height: 3rem;
  min-width: 0;
  border: 0;
  background: transparent;
  padding: 0;
  color: var(--broca-color-fg);
  font-size: var(--broca-text-sm);
  cursor: pointer;
  text-align: left;
}
.broca-mcp__server-name {
  font-family: var(--broca-font-mono);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-mcp__server-delete {
  flex: 0 0 auto;
}
.broca-mcp__server-caret {
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-xs);
}
.broca-mcp__server-body {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
  padding: 0 var(--broca-space-4) var(--broca-space-4);
}
.broca-mcp__grid2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr));
  gap: var(--broca-space-3);
}
.broca-mcp__field {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
.broca-mcp__field--narrow {
  max-width: 16rem;
}
.broca-mcp__json :deep(textarea) {
  font-family: var(--broca-font-mono);
  font-size: 12px;
  line-height: 1.5;
}
.broca-mcp__form {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-mcp__error {
  margin: 0;
  font-size: var(--broca-text-xs);
  color: var(--broca-color-danger);
}
</style>
