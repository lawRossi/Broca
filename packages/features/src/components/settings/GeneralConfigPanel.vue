<script setup lang="ts">
/**
 * 基础配置面板（Web / VS Code 共用）。
 *
 * 结构对齐 `main` 分支 web 版 `views/settings/GeneralConfigPanel.vue`：
 * 顶部工具栏（保存状态 + 配置文件路径 + 重置 / 保存）、
 * 基础字段（数据库目录 / 日志文件 / 日志级别 / LLM 配置文件 / SocketIO / API 地址）、
 * 执行引擎配置、Session Runner、语音识别（ASR）、文件上传存储、搜索 API 六个区块。
 */
import { computed, ref, watch } from 'vue'
import type { GeneralConfig } from '@broca/protocol'
import { FETCH_PROVIDERS, LOG_LEVELS, SEARCH_PROVIDERS, usePlatform } from '@broca/protocol'
import { UiButton, UiIcon, UiInput, UiInputNumber, UiSelect } from '@broca/ui'
import { readPath, writePath } from './extendedFields.ts'

const props = withDefaults(defineProps<{ modelValue: GeneralConfig; saving?: boolean }>(), { saving: false })
const emit = defineEmits<{
  'update:modelValue': [value: GeneralConfig]
  save: [value: GeneralConfig]
}>()

const ctx = usePlatform()
const CONFIG_PATH = '~/.broca/configs/configs.json'

const form = ref<GeneralConfig>({})
const baseline = ref('')

function reset(value: GeneralConfig): void {
  form.value = JSON.parse(JSON.stringify(value ?? {})) as GeneralConfig
  baseline.value = JSON.stringify(form.value)
}

reset(props.modelValue)
watch(
  () => props.modelValue,
  (value) => reset(value),
)

const dirty = computed(() => JSON.stringify(form.value) !== baseline.value)

function read(key: string): unknown {
  return readPath(form.value, key)
}

function textOf(key: string): string {
  const value = read(key)
  return value === undefined || value === null ? '' : String(value)
}

function numberOf(key: string): number | null {
  const value = read(key)
  return typeof value === 'number' ? value : null
}

function setValue(key: string, value: unknown): void {
  writePath(form.value as unknown as Record<string, unknown>, key, value)
}

function setText(key: string, value: string): void {
  setValue(key, value)
}

function setNumber(key: string, value: number | null): void {
  if (value === null) {
    const parts = key.split('.')
    const parent = parts.slice(0, -1).reduce<Record<string, unknown> | null>(
      (acc, part) => {
        const next = acc?.[part]
        return next && typeof next === 'object' ? (next as Record<string, unknown>) : null
      },
      form.value as unknown as Record<string, unknown>,
    )
    if (parent) delete parent[parts[parts.length - 1] as string]
    return
  }
  setValue(key, value)
}

/* ------------------------------------------------------------- static data */

const BASE_FIELDS = [
  {
    key: 'database_dir',
    label: '数据库目录',
    placeholder: '如 ~/.broca/data',
    hint: '会话、记忆等数据的存放目录',
    testid: 'general-database-dir',
  },
  {
    key: 'log_file',
    label: '日志文件',
    placeholder: '如 ~/.broca/logs/agent.log',
    hint: 'Broca 运行时日志文件路径',
    testid: 'general-log-file',
  },
  {
    key: 'llm_config_file',
    label: 'LLM 配置文件',
    placeholder: '如 ~/.broca/configs/llm_config.json',
    hint: 'LLM 提供商/模型配置所在文件（设置页「LLM 配置」标签页编辑该文件）',
    testid: 'general-llm-config-file',
  },
  {
    key: 'socket_server_url',
    label: 'SocketIO 服务地址',
    placeholder: 'http://localhost:6666',
    hint: 'TUI 客户端连接的 SocketIO 服务地址',
    testid: 'general-socket-server-url',
  },
  {
    key: 'api_server_url',
    label: 'API 服务地址',
    placeholder: 'http://localhost:9001',
    hint: 'TUI 客户端调用的 REST API 服务地址',
    testid: 'general-api-server-url',
  },
]

const EXEC_NUMBER_FIELDS = [
  {
    key: 'execution.step_max_errors',
    label: 'LLM 最大重试次数',
    unit: '次',
    min: 1,
    step: 1,
    hint: 'LLM 调用失败/限流时的最大重试次数',
  },
  {
    key: 'execution.llm_retry_delay',
    label: 'LLM 重试间隔',
    unit: '秒',
    min: 0,
    step: 1,
    hint: '两次 LLM 重试之间的等待时间',
  },
  {
    key: 'execution.tool_call_timeout',
    label: '工具执行超时',
    unit: '秒',
    min: 1,
    step: 10,
    hint: '普通工具调用超时时间（assign_task 除外）',
  },
  {
    key: 'execution.assign_task_timeout',
    label: '任务分配超时',
    unit: '秒',
    min: 1,
    step: 60,
    hint: 'assign_task 工具调用超时时间',
  },
  {
    key: 'execution.llm_timeout',
    label: 'LLM 请求超时',
    unit: '秒',
    min: 1,
    step: 10,
    hint: 'LLM 流式请求总超时（含外层等待）',
  },
  {
    key: 'execution.llm_first_chunk_timeout',
    label: 'LLM 首块超时',
    unit: '秒',
    min: 5,
    step: 5,
    hint: '等待 LLM 返回首块内容的超时时间',
  },
  {
    key: 'execution.dead_loop_window',
    label: '死循环判定窗口',
    unit: '步',
    min: 2,
    step: 1,
    hint: '最近 N 步工具调用完全相同时判定为死循环',
  },
  {
    key: 'execution.message_queue_size',
    label: '消息队列容量',
    unit: '条',
    min: 1,
    step: 1,
    hint: 'Agent 消息队列最大消息数',
  },
  {
    key: 'execution.permission_request_timeout',
    label: '权限请求超时',
    unit: '秒',
    min: 10,
    step: 10,
    hint: '等待用户授权/拒绝的超时时间，超时后自动拒绝。服务端消息缓存 TTL 会据此自动对齐',
  },
  {
    key: 'execution.agent_query_timeout',
    label: '用户问答超时',
    unit: '秒',
    min: 30,
    step: 30,
    hint: 'ask_user 等待用户回答的超时时间，超时后返回错误。服务端消息缓存 TTL 会据此自动对齐',
  },
  {
    key: 'execution.max_parallel_tools',
    label: '最大并行工具数',
    unit: '个',
    min: 1,
    step: 1,
    hint: '并行模式下同时执行的工具数量上限',
  },
]

const RUNNER_NUMBER_FIELDS = [
  {
    key: 'execution.max_concurrent_runners',
    label: '最大并发 Runner 数',
    unit: '个',
    min: 1,
    step: 1,
    hint: '同时运行的 Session Runner 子进程数量上限',
  },
  {
    key: 'execution.runner_heartbeat_interval',
    label: '心跳上报间隔',
    unit: '秒',
    min: 1,
    step: 1,
    hint: 'Runner 子进程向 Manager 上报心跳的间隔',
  },
  {
    key: 'execution.runner_heartbeat_timeout',
    label: '心跳超时阈值',
    unit: '秒',
    min: 2,
    step: 5,
    hint: '超过此时间未收到心跳则判定 Runner 已崩溃（应 > 心跳间隔）',
  },
  {
    key: 'execution.runner_heartbeat_check_interval',
    label: '心跳巡检间隔',
    unit: '秒',
    min: 1,
    step: 1,
    hint: 'Manager 轮询检查所有 Runner 心跳状态的间隔',
  },
  {
    key: 'execution.runner_status_persist_interval',
    label: '状态落库间隔',
    unit: '秒',
    min: 1,
    step: 5,
    hint: '心跳状态写入数据库的最小时间间隔（避免频繁写库）',
  },
  {
    key: 'execution.runner_ipc_queue_size',
    label: 'IPC 队列上限',
    unit: '条',
    min: 1,
    step: 100,
    hint: '每个 Session 的 IPC 消息队列上限，队列满时按背压策略丢弃',
  },
  {
    key: 'execution.runner_log_gc_days',
    label: '日志保留天数',
    unit: '天',
    min: 1,
    step: 1,
    hint: 'Per-session Runner 日志目录的 GC 保留天数',
  },
  {
    key: 'execution.runner_log_gc_interval',
    label: '日志 GC 间隔',
    unit: '秒',
    min: 60,
    step: 300,
    hint: 'Runner 日志目录 GC 任务的轮询间隔',
  },
]

const ALL_NUMBER_FIELDS = [...EXEC_NUMBER_FIELDS, ...RUNNER_NUMBER_FIELDS]

const TOOL_MODE_OPTIONS = [
  { label: 'Parallel（并行）', value: 'parallel', disabled: false },
  { label: 'Serial（串行）', value: 'serial', disabled: false },
]
const EXECUTION_MODE_OPTIONS = [
  { label: 'Non-blocking（非阻塞，默认）', value: 'non_blocking', disabled: false },
  { label: 'Blocking（阻塞）', value: 'blocking', disabled: false },
]
const DECODING_METHOD_OPTIONS = [
  { label: 'Modified Beam Search（推荐，准确率更高）', value: 'modified_beam_search', disabled: false },
  { label: 'Greedy Search（更快，适合低端设备）', value: 'greedy_search', disabled: false },
]
const STORAGE_BACKEND_OPTIONS = [
  { label: 'Cloudflare R2（推荐，免费额度高，全球加速）', value: 'cloudflare', disabled: false },
  { label: 'Supabase S3', value: 'supabase', disabled: false },
]
const LOG_LEVEL_OPTIONS = LOG_LEVELS.map((value) => ({ label: value, value, disabled: false }))
const SEARCH_PROVIDER_OPTIONS = SEARCH_PROVIDERS.map((value) => ({ label: value, value, disabled: false }))
const FETCH_PROVIDER_OPTIONS = FETCH_PROVIDERS.map((value) => ({ label: value, value, disabled: false }))

/* ---------------------------------------------------------------- validate */

function validate(): string | null {
  const level = String(read('log_level') ?? '')
  if (level && !(LOG_LEVELS as readonly string[]).includes(level)) {
    return `log_level 必须是 ${LOG_LEVELS.join(' / ')} 之一`
  }
  for (const field of ALL_NUMBER_FIELDS) {
    const value = read(field.key)
    if (value === undefined || value === null) continue
    if (typeof value !== 'number' || Number.isNaN(value) || value < field.min) {
      return `${field.label} 必须是不小于 ${field.min} 的数字`
    }
  }
  const backend = String(read('storage.backend') ?? '')
  if (backend === 'cloudflare') {
    for (const key of [
      'storage.cloudflare_account_id',
      'storage.cloudflare_access_key_id',
      'storage.cloudflare_secret_access_key',
    ]) {
      if (!String(read(key) ?? '').trim()) {
        return `选择 Cloudflare R2 后，${
          {
            'storage.cloudflare_account_id': 'Account ID',
            'storage.cloudflare_access_key_id': 'Access Key ID',
            'storage.cloudflare_secret_access_key': 'Secret Access Key',
          }[key]
        } 为必填项`
      }
    }
  }
  if (backend === 'supabase') {
    for (const key of [
      'storage.supabase_url',
      'storage.supabase_s3_access_key_id',
      'storage.supabase_s3_access_key_secret',
    ]) {
      if (!String(read(key) ?? '').trim()) {
        return `选择 Supabase S3 后，${
          {
            'storage.supabase_url': 'Project URL',
            'storage.supabase_s3_access_key_id': 'S3 Access Key ID',
            'storage.supabase_s3_access_key_secret': 'S3 Secret Access Key',
          }[key]
        } 为必填项`
      }
    }
  }
  return null
}

function save(): void {
  const error = validate()
  if (error) {
    ctx.feedback.warn(error)
    return
  }
  const next = JSON.parse(JSON.stringify(form.value)) as GeneralConfig
  baseline.value = JSON.stringify(next)
  emit('save', next)
  emit('update:modelValue', next)
  ctx.feedback.info('基础配置已保存（新配置对新启动的服务生效）')
}

async function resetForm(): Promise<void> {
  if (dirty.value && !(await ctx.feedback.confirm('放弃当前未保存的修改并重新加载配置？'))) return
  reset(props.modelValue)
}

const storageBackend = computed(() => String(read('storage.backend') ?? ''))
</script>

<template>
  <section class="broca-general" data-testid="general-panel">
    <div class="broca-general__toolbar">
      <span v-if="saving" class="broca-general__status broca-general__status--busy">
        <UiIcon name="Loading" :size="12" spin /> 保存中...
      </span>
      <span v-else-if="dirty" class="broca-general__status" data-testid="general-dirty">有未保存的修改</span>
      <span v-else class="broca-general__status">已保存</span>
      <div class="broca-general__toolbar-actions">
        <span class="broca-general__path"
          >文件：<code>{{ CONFIG_PATH }}</code></span
        >
        <UiButton size="small" :disabled="saving" data-testid="general-reset" @click="resetForm">
          <UiIcon name="Refresh" :size="14" /> 重置
        </UiButton>
        <UiButton
          type="primary"
          size="small"
          :loading="saving"
          :disabled="!dirty"
          data-testid="general-save"
          @click="save"
        >
          保存
        </UiButton>
      </div>
    </div>

    <div class="broca-general__card">
      <div class="broca-general__section">
        <template v-for="(field, index) in BASE_FIELDS" :key="field.key">
          <div v-if="index === 2" class="broca-general__row">
            <label class="broca-general__label">日志级别</label>
            <div class="broca-general__control">
              <UiSelect
                size="small"
                :model-value="textOf('log_level')"
                :options="LOG_LEVEL_OPTIONS"
                placeholder="选择日志级别"
                data-testid="general-log-level"
                @update:model-value="setText('log_level', String($event ?? ''))"
              />
              <p class="broca-general__hint">日志输出级别（DEBUG 最详细，CRITICAL 最少）</p>
            </div>
          </div>
          <div class="broca-general__row">
            <label class="broca-general__label">{{ field.label }}</label>
            <div class="broca-general__control">
              <UiInput
                size="small"
                :model-value="textOf(field.key)"
                :placeholder="field.placeholder"
                :data-testid="field.testid"
                @update:model-value="setText(field.key, $event)"
              />
              <p class="broca-general__hint">{{ field.hint }}</p>
            </div>
          </div>
        </template>
      </div>

      <div class="broca-general__section broca-general__section--divided">
        <h3>执行引擎配置</h3>
        <p class="broca-general__section-hint">
          LLM 重试、工具执行超时、死循环检测等运行参数（configs.json 的 execution 分组）
        </p>
        <div v-for="field in EXEC_NUMBER_FIELDS" :key="field.key" class="broca-general__row">
          <label class="broca-general__label">{{ field.label }}</label>
          <div class="broca-general__control">
            <div class="broca-general__number">
              <UiInputNumber
                size="small"
                :min="field.min"
                :step="field.step"
                placeholder="留空使用默认"
                :model-value="numberOf(field.key)"
                :data-testid="`general-${field.key.replace(/[.]/g, '-')}`"
                @update:model-value="setNumber(field.key, $event)"
              />
              <span class="broca-general__unit">{{ field.unit }}</span>
            </div>
            <p class="broca-general__hint">{{ field.hint }}</p>
          </div>
        </div>
        <div class="broca-general__row">
          <label class="broca-general__label">工具执行模式</label>
          <div class="broca-general__control">
            <UiSelect
              size="small"
              :model-value="String(read('execution.tool_execution_mode') ?? 'parallel')"
              :options="TOOL_MODE_OPTIONS"
              data-testid="general-tool-execution-mode"
              @update:model-value="setText('execution.tool_execution_mode', String($event ?? ''))"
            />
            <p class="broca-general__hint">工具调用执行方式：parallel 为并行执行（默认），serial 为逐个串行执行</p>
          </div>
        </div>
        <div class="broca-general__row">
          <label class="broca-general__label">执行模式</label>
          <div class="broca-general__control">
            <UiSelect
              size="small"
              :model-value="String(read('execution.execution_mode') ?? 'non_blocking')"
              :options="EXECUTION_MODE_OPTIONS"
              data-testid="general-execution-mode"
              @update:model-value="setText('execution.execution_mode', String($event ?? ''))"
            />
            <p class="broca-general__hint">
              Agent 执行模式：non_blocking 为非阻塞执行（默认），blocking 为阻塞执行（修改后需重启后端生效）
            </p>
          </div>
        </div>
      </div>

      <div class="broca-general__section broca-general__section--divided">
        <h3>Session Runner</h3>
        <p class="broca-general__section-hint">
          子进程心跳、IPC 背压、日志 GC 等运行参数（configs.json 的 execution 分组，修改后需重启后端生效）
        </p>
        <div v-for="field in RUNNER_NUMBER_FIELDS" :key="field.key" class="broca-general__row">
          <label class="broca-general__label">{{ field.label }}</label>
          <div class="broca-general__control">
            <div class="broca-general__number">
              <UiInputNumber
                size="small"
                :min="field.min"
                :step="field.step"
                placeholder="留空使用默认"
                :model-value="numberOf(field.key)"
                :data-testid="`general-${field.key.replace(/[.]/g, '-')}`"
                @update:model-value="setNumber(field.key, $event)"
              />
              <span class="broca-general__unit">{{ field.unit }}</span>
            </div>
            <p class="broca-general__hint">{{ field.hint }}</p>
          </div>
        </div>
      </div>

      <div class="broca-general__section broca-general__section--divided">
        <h3>语音识别（ASR）</h3>
        <p class="broca-general__section-hint">
          语音输入使用的 ASR 模型与解码参数（configs.json 的 asr 分组，修改后需重启后端生效）
        </p>
        <div class="broca-general__row">
          <label class="broca-general__label">模型名称</label>
          <div class="broca-general__control">
            <UiInput
              size="small"
              :model-value="textOf('asr.model_name')"
              placeholder="如 sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30"
              @update:model-value="setText('asr.model_name', $event)"
            />
            <p class="broca-general__hint">模型目录：~/.broca/models/asr/&lt;模型名称&gt;/。留空使用默认模型。</p>
          </div>
        </div>
        <div class="broca-general__row">
          <label class="broca-general__label">解码方式</label>
          <div class="broca-general__control">
            <UiSelect
              size="small"
              clearable
              :model-value="textOf('asr.decoding_method')"
              :options="DECODING_METHOD_OPTIONS"
              placeholder="默认: modified_beam_search"
              @update:model-value="setText('asr.decoding_method', String($event ?? ''))"
            />
            <p class="broca-general__hint">modified_beam_search 准确率更高但稍慢；greedy_search 速度更快。</p>
          </div>
        </div>
        <div class="broca-general__row">
          <label class="broca-general__label">噪声门控阈值</label>
          <div class="broca-general__control">
            <div class="broca-general__number">
              <UiInputNumber
                size="small"
                :min="0"
                :max="1"
                :step="0.001"
                :precision="4"
                placeholder="默认: 0.005"
                :model-value="numberOf('asr.noise_gate_rms')"
                @update:model-value="setNumber('asr.noise_gate_rms', $event)"
              />
              <span class="broca-general__unit">RMS</span>
            </div>
            <p class="broca-general__hint">
              RMS 低于此值的帧被替换为静音（0 禁用）。默认 0.005 ≈ -46 dB，用于抑制背景噪声导致的多字。
            </p>
          </div>
        </div>
      </div>

      <div class="broca-general__section broca-general__section--divided">
        <h3>文件上传存储</h3>
        <p class="broca-general__section-hint">
          配置文件上传的 S3 兼容存储后端（configs.json 的 storage 分组，修改后即时生效）
        </p>
        <div class="broca-general__row">
          <label class="broca-general__label">存储后端</label>
          <div class="broca-general__control">
            <UiSelect
              size="small"
              clearable
              :model-value="storageBackend"
              :options="STORAGE_BACKEND_OPTIONS"
              placeholder="请选择存储后端"
              data-testid="general-storage-backend"
              @update:model-value="setText('storage.backend', String($event ?? ''))"
            />
            <p v-if="!storageBackend" class="broca-general__hint broca-general__hint--warn">
              请选择存储后端以启用文件上传功能
            </p>
          </div>
        </div>

        <template v-if="storageBackend === 'cloudflare'">
          <div class="broca-general__row">
            <label class="broca-general__label">Account ID</label>
            <div class="broca-general__control">
              <UiInput
                size="small"
                placeholder="Cloudflare Account ID"
                :model-value="textOf('storage.cloudflare_account_id')"
                @update:model-value="setText('storage.cloudflare_account_id', $event)"
              />
              <p class="broca-general__hint">Cloudflare Dashboard → R2 → 概览页面查看</p>
            </div>
          </div>
          <div class="broca-general__row">
            <label class="broca-general__label">Access Key ID</label>
            <div class="broca-general__control">
              <UiInput
                size="small"
                placeholder="API Token Access Key ID"
                :model-value="textOf('storage.cloudflare_access_key_id')"
                @update:model-value="setText('storage.cloudflare_access_key_id', $event)"
              />
              <p class="broca-general__hint">Cloudflare Dashboard → R2 → 管理 API 令牌</p>
            </div>
          </div>
          <div class="broca-general__row">
            <label class="broca-general__label">Secret Access Key</label>
            <div class="broca-general__control">
              <UiInput
                size="small"
                show-password
                placeholder="API Token Secret Access Key"
                :model-value="textOf('storage.cloudflare_secret_access_key')"
                @update:model-value="setText('storage.cloudflare_secret_access_key', $event)"
              />
            </div>
          </div>
          <div class="broca-general__row">
            <label class="broca-general__label">Bucket 名称</label>
            <div class="broca-general__control">
              <UiInput
                size="small"
                placeholder="upload"
                :model-value="textOf('storage.cloudflare_bucket') || 'upload'"
                @update:model-value="setText('storage.cloudflare_bucket', $event)"
              />
              <p class="broca-general__hint">留空默认使用 upload</p>
            </div>
          </div>
          <div class="broca-general__row">
            <label class="broca-general__label">公开访问域名</label>
            <div class="broca-general__control">
              <UiInput
                size="small"
                placeholder="可选，留空自动生成 https://<bucket>.<account>.r2.dev"
                :model-value="textOf('storage.cloudflare_public_url')"
                @update:model-value="setText('storage.cloudflare_public_url', $event)"
              />
              <p class="broca-general__hint">自定义公开访问域名（如使用 Cloudflare 自定义域名时填写）</p>
            </div>
          </div>
        </template>

        <template v-if="storageBackend === 'supabase'">
          <div class="broca-general__row">
            <label class="broca-general__label">Project URL</label>
            <div class="broca-general__control">
              <UiInput
                size="small"
                placeholder="如 https://xxx.supabase.co"
                :model-value="textOf('storage.supabase_url')"
                @update:model-value="setText('storage.supabase_url', $event)"
              />
              <p class="broca-general__hint">Supabase Dashboard → Settings → API → Project URL</p>
            </div>
          </div>
          <div class="broca-general__row">
            <label class="broca-general__label">S3 Access Key ID</label>
            <div class="broca-general__control">
              <UiInput
                size="small"
                placeholder="S3 Access Key ID"
                :model-value="textOf('storage.supabase_s3_access_key_id')"
                @update:model-value="setText('storage.supabase_s3_access_key_id', $event)"
              />
              <p class="broca-general__hint">Supabase Dashboard → Storage → Settings → S3 Credentials</p>
            </div>
          </div>
          <div class="broca-general__row">
            <label class="broca-general__label">S3 Secret Access Key</label>
            <div class="broca-general__control">
              <UiInput
                size="small"
                show-password
                placeholder="S3 Secret Access Key"
                :model-value="textOf('storage.supabase_s3_access_key_secret')"
                @update:model-value="setText('storage.supabase_s3_access_key_secret', $event)"
              />
            </div>
          </div>
          <div class="broca-general__row">
            <label class="broca-general__label">Bucket 名称</label>
            <div class="broca-general__control">
              <UiInput
                size="small"
                placeholder="upload"
                :model-value="textOf('storage.supabase_bucket') || 'upload'"
                @update:model-value="setText('storage.supabase_bucket', $event)"
              />
              <p class="broca-general__hint">留空默认使用 upload</p>
            </div>
          </div>
        </template>
      </div>

      <div class="broca-general__section broca-general__section--divided">
        <h3>搜索 API</h3>
        <p class="broca-general__section-hint">
          web_search / web_fetch 工具使用的搜索服务配置（configs.json 的 search 分组，修改后对新启动的工具调用生效）
        </p>
        <div class="broca-general__row">
          <label class="broca-general__label">默认搜索 Provider</label>
          <div class="broca-general__control">
            <UiSelect
              size="small"
              clearable
              placeholder="默认: tavily"
              :model-value="textOf('search.default_search_provider')"
              :options="SEARCH_PROVIDER_OPTIONS"
              @update:model-value="setText('search.default_search_provider', String($event ?? ''))"
            />
            <p class="broca-general__hint">web_search 工具未指定 provider 时使用</p>
          </div>
        </div>
        <div class="broca-general__row">
          <label class="broca-general__label">默认抓取 Provider</label>
          <div class="broca-general__control">
            <UiSelect
              size="small"
              clearable
              placeholder="默认: anysearch"
              :model-value="textOf('search.default_fetch_provider')"
              :options="FETCH_PROVIDER_OPTIONS"
              @update:model-value="setText('search.default_fetch_provider', String($event ?? ''))"
            />
            <p class="broca-general__hint">web_fetch 工具未指定 provider 时使用</p>
          </div>
        </div>
        <div class="broca-general__row">
          <label class="broca-general__label">Tavily API Key</label>
          <div class="broca-general__control">
            <UiInput
              size="small"
              show-password
              placeholder="tvly-..."
              :model-value="textOf('search.tavily_api_key')"
              @update:model-value="setText('search.tavily_api_key', $event)"
            />
            <p class="broca-general__hint">在 https://tavily.com 获取，用于 web_search (provider=tavily)</p>
          </div>
        </div>
        <div class="broca-general__row">
          <label class="broca-general__label">AnySearch API Key</label>
          <div class="broca-general__control">
            <UiInput
              size="small"
              show-password
              placeholder="as_sk_..."
              :model-value="textOf('search.anysearch_api_key')"
              @update:model-value="setText('search.anysearch_api_key', $event)"
            />
            <p class="broca-general__hint">在 https://anysearch.com 获取（可选，匿名可用但限速更低）</p>
          </div>
        </div>
        <div class="broca-general__row">
          <label class="broca-general__label">AnySearch API 地址</label>
          <div class="broca-general__control">
            <UiInput
              size="small"
              placeholder="https://api.anysearch.com"
              :model-value="textOf('search.anysearch_api_base_url')"
              @update:model-value="setText('search.anysearch_api_base_url', $event)"
            />
            <p class="broca-general__hint">AnySearch API 基础地址，留空使用默认值</p>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.broca-general {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-4);
}
.broca-general__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-3);
}
.broca-general__status {
  font-size: var(--broca-text-xs, 0.75rem);
  color: var(--broca-color-fg-muted);
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-1);
}
.broca-general__status--busy {
  color: var(--broca-color-primary);
}
.broca-general__toolbar-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--broca-space-2);
}
.broca-general__path {
  font-size: var(--broca-text-xs, 0.75rem);
  color: var(--broca-color-fg-muted);
}
.broca-general__path code {
  font-family: var(--broca-font-mono, ui-monospace, monospace);
}

.broca-general__card {
  display: flex;
  flex-direction: column;
  padding: var(--broca-space-5, 1.25rem);
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg, 10px);
  box-shadow: var(--broca-shadow-sm, 0 1px 2px rgba(0, 0, 0, 0.04));
}
.broca-general__section {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-general__section--divided {
  margin-top: var(--broca-space-5, 1.25rem);
  padding-top: var(--broca-space-5, 1.25rem);
  border-top: 1px solid var(--broca-color-border);
}
.broca-general__section h3 {
  margin: 0;
  font-size: var(--broca-text-sm, 0.875rem);
  font-weight: 500;
  color: var(--broca-color-fg);
}
.broca-general__section-hint {
  margin: calc(-1 * var(--broca-space-1)) 0 0;
  font-size: var(--broca-text-xs, 0.75rem);
  color: var(--broca-color-fg-muted);
}
.broca-general__row {
  display: grid;
  grid-template-columns: 9.5rem minmax(0, 1fr);
  gap: var(--broca-space-3);
  align-items: start;
}
.broca-general__label {
  padding-top: 0.35rem;
  font-size: var(--broca-text-sm, 0.875rem);
  color: var(--broca-color-fg);
}
.broca-general__control {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  min-width: 0;
}
.broca-general__number {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
}
.broca-general__number :deep(.ui-input-number) {
  width: 11.25rem;
}
.broca-general__unit {
  font-size: var(--broca-text-xs, 0.75rem);
  color: var(--broca-color-fg-muted);
}
.broca-general__hint {
  margin: 0;
  font-size: var(--broca-text-xs, 0.75rem);
  color: var(--broca-color-fg-muted);
}
.broca-general__hint--warn {
  color: var(--broca-color-warning, #d97706);
}

@media (max-width: 640px) {
  .broca-general__row {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--broca-space-1);
  }
  .broca-general__label {
    padding-top: 0;
  }
  .broca-general__card {
    padding: var(--broca-space-3);
  }
}
</style>
