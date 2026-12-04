<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { UiButton, UiInput, UiPagination, UiSelect } from '@broca/ui'
import { formatTimeShort, usePlatform, type Message } from '@broca/protocol'

/**
 * Shared 消息搜索弹窗 — 布局/交互与 `main` 分支 Web 版一致：
 * 🔍 消息搜索 + 重置/关闭；关键词/Agent/类型/工具筛选 + 结果计数；服务端分页；
 * 移动端卡片、桌面表格（发送者/类型/内容预览/时间可排序）；点击结果内联查看详情
 * （友好视图 ↔ 原始 JSON）。筛选变化 300ms 防抖自动搜索，打开即搜索。
 *
 * Web 与 VS Code 共用同一实现：给出 `sessionId` 时经 `platform.http` 自取结果
 * （`GET /session/{id}/messages/search`）与筛选项（`…/messages/search/filters`），
 * 不依赖宿主 store，也不再占用共享协议表的 op。
 */
export interface SearchQuery {
  keyword: string
  messageType?: string
  senderId?: string
  toolName?: string
  order: 'asc' | 'desc'
  skip: number
  limit: number
}

export interface SearchAgentOption {
  agent_id: string
  name?: string
}

interface SearchParams {
  session_id: string
  keyword?: string
  message_type?: string
  sender_id?: string
  tool_name?: string
  order?: 'asc' | 'desc'
  skip?: number
  limit?: number
}

const props = withDefaults(
  defineProps<{
    visible: boolean
    /** 会话 ID：提供时组件经 `platform.http` 自取结果（两端统一走此模式）。 */
    sessionId?: string
    /** Agent 过滤下拉项（两端共用 store 的 agents）。 */
    agents?: readonly SearchAgentOption[]
    /** 移动端：底部弹层 + 卡片列表；否则桌面表格。 */
    mobile?: boolean
    /** 宿主受控结果：传入时组件不再自取，只展示并 emit search/pageChange。 */
    results?: readonly Message[]
    total?: number
    loading?: boolean
    pageSize?: number
  }>(),
  {
    sessionId: undefined,
    agents: () => [],
    mobile: false,
    results: undefined,
    total: 0,
    loading: false,
    pageSize: 20,
  },
)

const emit = defineEmits<{
  'update:visible': [value: boolean]
  close: []
  search: [query: SearchQuery]
  pageChange: [page: number]
  resultOpen: [message: Message]
}>()

// ========== Filter states (mirrors main-branch Web dialog) ==========
const keyword = ref('')
const selectedAgentId = ref('')
const selectedMessageType = ref('')
const selectedToolName = ref('')
const sortOrder = ref<'desc' | 'asc'>('desc')

// ========== Pagination / results ==========
const currentPage = ref(1)
const internalResults = ref<readonly Message[]>([])
const internalTotal = ref(0)
const internalLoading = ref(false)
const searchError = ref('')
const toolNameOptions = ref<string[]>([])
const selectedMessage = ref<Message | null>(null)
const showRawJson = ref(false)
const searchInputRef = ref<{ focus: () => void } | null>(null)

let searchTimer: ReturnType<typeof setTimeout> | null = null
let previousFocus: HTMLElement | null = null

const messageTypeOptions: Array<{ label: string; value: string; disabled: boolean }> = [
  { value: 'user_message', label: 'User', disabled: false },
  { value: 'agent_response', label: 'Agent', disabled: false },
  { value: 'tool_call', label: 'Tool', disabled: false },
  { value: 'command_result', label: 'Cmd', disabled: false },
  { value: 'error', label: 'Error', disabled: false },
  { value: 'agent_error', label: 'Agent Error', disabled: false },
  { value: 'system_message', label: 'System', disabled: false },
  { value: 'agent_system_message', label: 'Agent System', disabled: false },
]

const agentOptions = computed<Array<{ label: string; value: string; disabled: boolean }>>(() =>
  props.agents
    .filter((agent) => Boolean(agent.agent_id))
    .map((agent) => ({ value: agent.agent_id, label: agent.name || agent.agent_id, disabled: false }))
    .sort((a, b) => a.label.localeCompare(b.label)),
)

/** Self-fetch unless the host supplies a controlled `results` list. */
const selfFetch = computed(() => props.sessionId !== undefined && props.results === undefined)
const results = computed<readonly Message[]>(() => (selfFetch.value ? internalResults.value : (props.results ?? [])))
const totalResults = computed(() => (selfFetch.value ? internalTotal.value : props.total))
const isLoading = computed(() => (selfFetch.value ? internalLoading.value : props.loading))
const totalPages = computed(() => Math.max(1, Math.ceil(totalResults.value / props.pageSize)))

function platformOrNull(): ReturnType<typeof usePlatform> | null {
  try {
    return usePlatform()
  } catch {
    return null
  }
}

const ctx = platformOrNull()

/**
 * 出网端口：搜索弹窗只认 `platform.http`（宿主拼 baseURL，path 不带 `/api`）。
 *
 * 没有平台上下文时返回 `null` → 组件退化为「宿主受控结果」模式（不发请求），与迁移前
 * `resolveApi()` 返回 null 的语义一致。
 */
function httpPort(): ReturnType<typeof usePlatform>['http'] | null {
  return ctx?.http ?? null
}

function errorText(cause: unknown): string {
  if (cause instanceof Error) return cause.message
  if (typeof cause === 'string') return cause
  return String(cause)
}

// ========== Query / server fetch ==========

function buildQuery(): SearchQuery {
  return {
    keyword: keyword.value.trim(),
    messageType: selectedMessageType.value || undefined,
    senderId: selectedAgentId.value || undefined,
    toolName: selectedToolName.value || undefined,
    order: sortOrder.value,
    skip: (currentPage.value - 1) * props.pageSize,
    limit: props.pageSize,
  }
}

function buildParams(query: SearchQuery): SearchParams {
  const params: SearchParams = {
    session_id: props.sessionId ?? '',
    order: query.order,
    skip: query.skip,
    limit: query.limit,
  }
  if (query.keyword) params.keyword = query.keyword
  if (query.messageType) params.message_type = query.messageType
  if (query.senderId) params.sender_id = query.senderId
  if (query.toolName) params.tool_name = query.toolName
  return params
}

/**
 * `buildParams()` 的 op 参数 → 端口 `query`（**映射本身不变**，只是换个去处）。
 *
 * `session_id` 进路径段（`/session/{id}/messages/search`），不再出现在 query 里；其余字段
 * 一一照搬，值为 `undefined` 的交给端口丢弃（`normalizeHostHttpRequest` 丢 null/undefined）——
 * 于是不会出现 `?keyword=` 这种空串参数，与迁移前的实际请求逐字相同。
 */
function toQuery(params: SearchParams): Record<string, string | number | undefined> {
  return {
    keyword: params.keyword,
    message_type: params.message_type,
    sender_id: params.sender_id,
    tool_name: params.tool_name,
    order: params.order,
    skip: params.skip,
    limit: params.limit,
  }
}

async function doSearch(): Promise<void> {
  if (searchTimer) {
    clearTimeout(searchTimer)
    searchTimer = null
  }
  const query = buildQuery()
  emit('search', query)
  if (!selfFetch.value) return

  const http = httpPort()
  const sessionId = props.sessionId
  if (!http || !sessionId) return

  internalLoading.value = true
  searchError.value = ''
  try {
    // path 不带 `/api`（宿主拼 baseURL）；查询串由端口按 `URLSearchParams` 序列化，
    // 这里传原值、**不要**自己 `encodeURIComponent`。
    const response = await http.get<{ messages?: readonly Message[]; total?: number }>(
      `/session/${sessionId}/messages/search`,
      { query: toQuery(buildParams(query)) },
    )
    internalResults.value = response.messages ?? []
    internalTotal.value = response.total ?? internalResults.value.length
  } catch (cause) {
    searchError.value = errorText(cause)
    internalResults.value = []
    internalTotal.value = 0
  } finally {
    internalLoading.value = false
  }
}

async function loadFilterOptions(): Promise<void> {
  const http = httpPort()
  const sessionId = props.sessionId
  if (!http || !sessionId) return
  try {
    const response = await http.get<{ tool_names?: string[] }>(`/session/${sessionId}/messages/search/filters`)
    toolNameOptions.value = response.tool_names ?? []
  } catch {
    toolNameOptions.value = []
  }
}

// ========== Auto-search (300ms debounce on filter change) ==========

function scheduleSearch(): void {
  currentPage.value = 1
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    searchTimer = null
    void doSearch()
  }, 300)
}

function onFilterChange(): void {
  scheduleSearch()
}

function toggleSort(): void {
  sortOrder.value = sortOrder.value === 'desc' ? 'asc' : 'desc'
  scheduleSearch()
}

function changePage(page: number): void {
  currentPage.value = page
  emit('pageChange', page)
  if (selfFetch.value) {
    if (searchTimer) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
    void doSearch()
  }
}

// ========== Open / close ==========

function close(): void {
  emit('update:visible', false)
  emit('close')
}

function restoreFocus(): void {
  if (previousFocus) {
    previousFocus.focus()
    previousFocus = null
  }
}

function resetFilters(): void {
  selectedMessage.value = null
  keyword.value = ''
  selectedAgentId.value = ''
  selectedMessageType.value = ''
  selectedToolName.value = ''
  sortOrder.value = 'desc'
  currentPage.value = 1
  if (searchTimer) {
    clearTimeout(searchTimer)
    searchTimer = null
  }
  void doSearch()
  void nextTick(() => searchInputRef.value?.focus())
}

function open(): void {
  emit('update:visible', true)
}

defineExpose({ open })

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && props.visible) {
    event.stopPropagation()
    close()
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  if (searchTimer) clearTimeout(searchTimer)
})

watch(
  () => props.visible,
  async (open) => {
    if (open) {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      selectedMessage.value = null
      await nextTick()
      // 移动端不自动聚焦：否则弹出即拉起软键盘，把底部弹层顶上去、列表只剩一条缝
      if (!props.mobile) searchInputRef.value?.focus()
      void loadFilterOptions()
      void doSearch()
    } else {
      if (searchTimer) {
        clearTimeout(searchTimer)
        searchTimer = null
      }
      restoreFocus()
    }
  },
  { immediate: true },
)

watch(
  () => props.sessionId,
  () => {
    currentPage.value = 1
    internalResults.value = []
    internalTotal.value = 0
    selectedMessage.value = null
    if (props.visible && selfFetch.value) {
      void loadFilterOptions()
      void doSearch()
    }
  },
)

// 筛选/删除导致结果变少时把页码收回到最后一页，避免停在超出范围的空页
watch(totalPages, (pages) => {
  if (currentPage.value <= pages) return
  currentPage.value = pages
  if (selfFetch.value) void doSearch()
})

// ========== Detail view ==========

function viewMessage(message: Message): void {
  selectedMessage.value = message
  showRawJson.value = false
  emit('resultOpen', message)
}

function closeDetail(): void {
  selectedMessage.value = null
}

// ========== Display helpers (main-branch parity) ==========

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

function formatJson(data: unknown): string {
  try {
    const text = JSON.stringify(data, null, 2)
    return text === undefined ? String(data) : text
  } catch {
    return String(data)
  }
}

function getSenderLabel(message: Message): string {
  if (message.message_type === 'user_message' || message.role === 'user') return 'You'
  const agentId = message.sender_id || message.agent_id
  if (agentId) {
    const agent = props.agents.find((item) => item.agent_id === agentId)
    return agent?.name || agentId
  }
  if (message.role === 'system' || message.role === 'agent_system') return 'System'
  return 'Unknown'
}

function getTypeLabel(messageType: string): string {
  switch (messageType) {
    case 'user_message':
      return 'User'
    case 'agent_response':
      return 'Agent'
    case 'tool_call':
      return 'Tool'
    case 'command_result':
      return 'Cmd'
    case 'error':
    case 'agent_error':
      return 'Error'
    case 'system_message':
    case 'agent_system_message':
      return 'System'
    default:
      return messageType
  }
}

function getTypeBadgeClass(messageType: string): string {
  switch (messageType) {
    case 'user_message':
      return 'type-user'
    case 'agent_response':
      return 'type-agent'
    case 'tool_call':
      return 'type-tool'
    case 'error':
    case 'agent_error':
      return 'type-error'
    case 'system_message':
    case 'agent_system_message':
      return 'type-system'
    default:
      return 'type-default'
  }
}

function isFileTool(message: Message): boolean {
  if (message.message_type !== 'tool_call') return false
  const tool = message.data?.tool_name
  return tool === 'read_file' || tool === 'write_file' || tool === 'edit_file'
}

function getFilePath(message: Message): string | null {
  if (!isFileTool(message)) return null
  const raw = message.data?.arguments
  const args: unknown = typeof raw === 'string' ? tryParseJson(raw) : raw
  if (!isRecord(args)) return null
  const path = args.path
  return typeof path === 'string' ? path : null
}

function contentPreview(message: Message): string {
  const data = message.data ?? {}

  if (message.message_type === 'tool_call') {
    const toolName = typeof data.tool_name === 'string' ? data.tool_name : 'unknown_tool'
    const hasResult = data.result !== undefined
    let preview = `[${toolName}]`
    preview += hasResult ? (data.status === 'error' ? ' ❌' : ' ✅') : ' ⏳'
    return preview
  }

  if (message.message_type === 'command_result') {
    const result = data.result
    if (isRecord(result)) {
      if (typeof result.message === 'string' && result.message) return result.message
      if (typeof result.value === 'string' && result.value) return result.value
      return formatJson(result).slice(0, 300)
    }
    if (typeof result === 'string' && result) return result
    return typeof data.message === 'string' ? data.message : ''
  }

  const content = data.content ?? data.message ?? ''
  const parsed = tryParseJson(content)
  if (isRecord(parsed)) {
    const inner = parsed.content
    if (Array.isArray(inner)) {
      return inner
        .filter((part): part is Record<string, unknown> => isRecord(part) && part.type === 'text')
        .map((part) => (typeof part.text === 'string' ? part.text : ''))
        .join('')
    }
    if (typeof inner === 'string') return inner
    return formatJson(parsed).slice(0, 200)
  }
  return content.slice(0, 300)
}

function getDataPreview(message: Message): string {
  return contentPreview(message)
    .replace(/<[^>]*>/g, '')
    .slice(0, 200)
}
</script>

<template>
  <Transition name="broca-search-fade">
    <div
      v-if="visible"
      class="broca-search-overlay"
      :class="{ 'broca-search-overlay--mobile': mobile }"
      @click.self="close"
    >
      <div
        class="broca-search-dialog"
        :class="{ 'broca-search-dialog--mobile': mobile }"
        role="dialog"
        aria-modal="true"
        aria-label="消息搜索"
        data-testid="chat-search-dialog"
      >
        <!-- Header -->
        <header class="broca-search__header">
          <h3 class="broca-search__title">
            <span aria-hidden="true">🔍</span>
            <span>消息搜索</span>
          </h3>
          <div class="broca-search__header-actions">
            <UiButton size="small" data-testid="search-reset" @click="resetFilters">重置</UiButton>
            <UiButton size="small" data-testid="search-close" @click="close">关闭</UiButton>
          </div>
        </header>

        <!-- Filter bar -->
        <div class="broca-search__filters">
          <div class="broca-search__keyword">
            <span class="broca-search__keyword-icon" aria-hidden="true">🔎</span>
            <UiInput
              ref="searchInputRef"
              v-model="keyword"
              class="broca-search__keyword-input"
              placeholder="搜索关键词..."
              clearable
              data-testid="search-keyword"
              @update:model-value="onFilterChange"
              @keydown.enter.prevent="doSearch"
            />
          </div>
          <UiSelect
            v-model="selectedAgentId"
            class="broca-search__select"
            :options="agentOptions"
            placeholder="Agent"
            clearable
            data-testid="search-agent"
            @update:model-value="onFilterChange"
          />
          <UiSelect
            v-model="selectedMessageType"
            class="broca-search__select"
            :options="messageTypeOptions"
            placeholder="类型"
            clearable
            data-testid="search-type"
            @update:model-value="onFilterChange"
          />
          <UiSelect
            v-model="selectedToolName"
            class="broca-search__select"
            :options="toolNameOptions"
            placeholder="工具"
            clearable
            data-testid="search-tool"
            @update:model-value="onFilterChange"
          />
          <span class="broca-search__count" data-testid="search-count">
            <template v-if="isLoading">⏳</template>
            <template v-else
              >共 <strong>{{ totalResults }}</strong> 条</template
            >
          </span>
        </div>

        <p v-if="searchError" class="broca-search__error" role="alert">{{ searchError }}</p>

        <!-- Results / Detail -->
        <div class="broca-search__body">
          <!-- ====== Message detail ====== -->
          <div v-if="selectedMessage" class="broca-search__detail">
            <button type="button" class="broca-search__back" data-testid="search-back" @click="closeDetail">
              <span aria-hidden="true">←</span>
              <span>返回搜索结果</span>
            </button>

            <div class="broca-search__detail-meta">
              <span class="broca-search__badge" :class="getTypeBadgeClass(selectedMessage.message_type)">
                {{ getTypeLabel(selectedMessage.message_type) }}
              </span>
              <span class="broca-search__detail-sender">{{ getSenderLabel(selectedMessage) }}</span>
              <span class="broca-search__detail-time">{{ formatTimeShort(selectedMessage.timestamp) }}</span>
            </div>

            <div class="broca-search__detail-card">
              <div class="broca-search__detail-card-head">
                <span class="broca-search__detail-card-title">内容</span>
                <UiButton
                  size="small"
                  text
                  type="primary"
                  data-testid="search-toggle-json"
                  @click="showRawJson = !showRawJson"
                >
                  {{ showRawJson ? '友好视图' : '查看原始 JSON' }}
                </UiButton>
              </div>

              <div v-if="!showRawJson" class="broca-search__kv">
                <template v-if="selectedMessage.data">
                  <div v-for="(value, key) in selectedMessage.data" :key="String(key)" class="broca-search__kv-row">
                    <span class="broca-search__kv-key">{{ key }}</span>
                    <span class="broca-search__kv-value">{{
                      typeof value === 'object' ? formatJson(value) : String(value)
                    }}</span>
                  </div>
                </template>
                <div v-else class="broca-search__kv-empty">无数据</div>
              </div>
              <div v-else class="broca-search__json">
                <pre>{{ formatJson(selectedMessage.data) }}</pre>
              </div>
            </div>
          </div>

          <!-- ====== List view ====== -->
          <template v-else>
            <div v-if="isLoading && results.length === 0" class="broca-search__state">
              <div class="broca-search__state-icon" aria-hidden="true">⏳</div>
              <div>搜索中...</div>
            </div>

            <div v-else-if="results.length === 0" class="broca-search__state" data-testid="search-empty">
              <div class="broca-search__state-icon" aria-hidden="true">📭</div>
              <div>没有匹配的消息</div>
              <div class="broca-search__state-hint">尝试修改筛选条件或关键词</div>
            </div>

            <template v-else>
              <!-- Mobile: card layout -->
              <div v-if="mobile" class="broca-search__cards">
                <button
                  v-for="message in results"
                  :key="message.message_id"
                  type="button"
                  class="broca-search__card"
                  data-testid="search-result"
                  @click="viewMessage(message)"
                >
                  <div class="broca-search__card-top">
                    <span class="broca-search__sender">{{ getSenderLabel(message) }}</span>
                    <span class="broca-search__badge" :class="getTypeBadgeClass(message.message_type)">
                      {{ getTypeLabel(message.message_type) }}
                    </span>
                    <span class="broca-search__time">{{ formatTimeShort(message.timestamp) }}</span>
                  </div>
                  <div class="broca-search__preview">{{ getDataPreview(message) }}</div>
                  <div v-if="isFileTool(message) && getFilePath(message)" class="broca-search__file">
                    📁 {{ getFilePath(message) }}
                  </div>
                </button>
              </div>

              <!-- Desktop: table layout -->
              <div v-else class="broca-search__table-wrap">
                <table class="broca-search__table">
                  <thead>
                    <tr>
                      <th class="broca-search__th-sender">发送者</th>
                      <th class="broca-search__th-type">类型</th>
                      <th class="broca-search__th-content">内容预览</th>
                      <th class="broca-search__th-time">
                        <button type="button" class="broca-search__sort" data-testid="search-sort" @click="toggleSort">
                          <span>时间</span>
                          <span aria-hidden="true">{{ sortOrder === 'desc' ? '↓' : '↑' }}</span>
                        </button>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr
                      v-for="message in results"
                      :key="message.message_id"
                      class="broca-search__row"
                      tabindex="0"
                      data-testid="search-result"
                      @click="viewMessage(message)"
                      @keydown.enter.prevent="viewMessage(message)"
                    >
                      <td>
                        <span class="broca-search__sender">{{ getSenderLabel(message) }}</span>
                      </td>
                      <td>
                        <span class="broca-search__badge" :class="getTypeBadgeClass(message.message_type)">
                          {{ getTypeLabel(message.message_type) }}
                        </span>
                      </td>
                      <td>
                        <div class="broca-search__preview">{{ getDataPreview(message) }}</div>
                        <div v-if="isFileTool(message) && getFilePath(message)" class="broca-search__file">
                          📁 {{ getFilePath(message) }}
                        </div>
                      </td>
                      <td class="broca-search__td-time">
                        <span class="broca-search__time">{{ formatTimeShort(message.timestamp) }}</span>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </template>
          </template>
        </div>

        <!-- Footer: pagination -->
        <div v-if="totalPages > 1" class="broca-search__footer">
          <span v-if="!mobile" class="broca-search__pageinfo">第 {{ currentPage }}/{{ totalPages }} 页</span>
          <UiPagination
            :current-page="currentPage"
            :page-size="pageSize"
            :total="totalResults"
            layout="prev, pager, next"
            :simple="mobile"
            small
            background
            @update:current-page="changePage"
          />
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
/* ========== Overlay / dialog shell ========== */
.broca-search-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  background: var(--broca-color-overlay);
}
.broca-search-overlay--mobile {
  align-items: flex-end;
}
.broca-search-dialog {
  display: flex;
  flex-direction: column;
  width: min(1024px, 90vw);
  max-height: 80vh;
  margin-top: 10vh;
  overflow: hidden;
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg);
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  box-shadow: var(--broca-shadow-lg);
}
.broca-search-dialog--mobile {
  width: 100%;
  max-width: 100vw;
  /* dvh 让 iOS 地址栏收放时不再多留一条空白；vh 作为老浏览器兜底 */
  max-height: 90vh;
  max-height: 90dvh;
  margin-top: 0;
  border-radius: var(--broca-radius-lg) var(--broca-radius-lg) 0 0;
}

/* ========== Transition ========== */
.broca-search-fade-enter-active,
.broca-search-fade-leave-active {
  transition: opacity var(--broca-transition-normal);
}
.broca-search-fade-enter-from,
.broca-search-fade-leave-to {
  opacity: 0;
}

/* ========== Header ========== */
.broca-search__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-2);
  padding: var(--broca-space-2) var(--broca-space-4);
  border-bottom: 1px solid var(--broca-color-border);
  background: var(--broca-color-surface-raised);
  flex-shrink: 0;
}
.broca-search__title {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  margin: 0;
  font-size: var(--broca-text-base);
  font-weight: var(--broca-font-semibold);
}
.broca-search__header-actions {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
}

/* ========== Filter bar ========== */
.broca-search__filters {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
  padding: var(--broca-space-2) var(--broca-space-4);
  border-bottom: 1px solid var(--broca-color-border);
  flex-shrink: 0;
}
.broca-search__keyword {
  display: flex;
  align-items: center;
  gap: var(--broca-space-1);
  flex: 1 1 auto;
  min-width: 0;
}
.broca-search__keyword-icon {
  flex: none;
  color: var(--broca-color-fg-muted);
}
.broca-search__keyword-input {
  flex: 1 1 auto;
  min-width: 0;
}
.broca-search__select {
  flex: 1 1 auto;
}
.broca-search__count {
  flex: none;
  white-space: nowrap;
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
@media (min-width: 640px) {
  .broca-search__filters {
    flex-direction: row;
    align-items: center;
  }
  .broca-search__select {
    flex: 0 0 150px;
  }
}

/* ========== Mobile sheet composition ==========
 * 手机竖屏只有 ~390px 宽，原来的「关键词 + 3 个整行下拉 + 计数」会吃掉
 * 三分之一的弹层高度。这里改成：关键词整行 + 三个筛选并排 + 计数一行。
 */
.broca-search-dialog--mobile .broca-search__header,
.broca-search-dialog--mobile .broca-search__footer {
  padding-inline: var(--broca-space-3);
}
/* 标题栏已经有 🔍，输入框前的图标只是重复占位置，还会把输入框挤偏 */
.broca-search-dialog--mobile .broca-search__keyword-icon {
  display: none;
}
/* 分页条居中，并把 iOS 手势条（safe area）让出来 */
.broca-search-dialog--mobile .broca-search__footer {
  justify-content: center;
  padding-bottom: max(var(--broca-space-2), env(safe-area-inset-bottom));
}
.broca-search-dialog--mobile .broca-search__body {
  overscroll-behavior: contain;
}
.broca-search-dialog--mobile .broca-search__kv-key {
  flex-basis: 72px;
}
/* 只有竖屏窄屏才并排；横屏手机（>=640px）沿用上面的单行布局 */
@media (max-width: 639px) {
  .broca-search-dialog--mobile .broca-search__filters {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--broca-space-2);
    padding: var(--broca-space-2) var(--broca-space-3);
  }
  .broca-search-dialog--mobile .broca-search__keyword,
  .broca-search-dialog--mobile .broca-search__count {
    grid-column: 1 / -1;
  }
  /* 三列并排后每个下拉只剩约 1/3 宽度，去掉固定 flex 尺寸让它跟网格走 */
  .broca-search-dialog--mobile .broca-search__select {
    flex: 1 1 auto;
    min-width: 0;
  }
}

/* ========== Error ========== */
.broca-search__error {
  margin: 0;
  padding: var(--broca-space-2) var(--broca-space-4);
  color: var(--broca-color-danger);
  font-size: var(--broca-text-sm);
}

/* ========== Body scroll region ========== */
.broca-search__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
}

/* ========== States ========== */
.broca-search__state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--broca-space-1);
  padding: var(--broca-space-8) var(--broca-space-4);
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-sm);
  text-align: center;
}
.broca-search__state-icon {
  font-size: 1.875rem;
  line-height: 1;
}
.broca-search__state-hint {
  font-size: var(--broca-text-xs);
}

/* ========== Mobile cards ========== */
.broca-search__cards {
  display: flex;
  flex-direction: column;
}
.broca-search__card {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  width: 100%;
  padding: var(--broca-space-3);
  border: 0;
  border-bottom: 1px solid var(--broca-color-border);
  background: transparent;
  color: inherit;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}
.broca-search__card:active {
  background: var(--broca-color-surface-raised);
}

@media (hover: hover) {
  .broca-search__card:hover {
    background: var(--broca-color-surface-raised);
  }
}
.broca-search__card-top {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  min-width: 0;
}
.broca-search__card-top .broca-search__time {
  margin-left: auto;
}

/* ========== Desktop table ========== */
.broca-search__table-wrap {
  overflow-x: auto;
}
.broca-search__table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
}
.broca-search__table thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  padding: var(--broca-space-2) var(--broca-space-4);
  border-bottom: 1px solid var(--broca-color-border);
  background: var(--broca-color-surface-raised);
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-xs);
  font-weight: var(--broca-font-semibold);
  text-align: left;
  letter-spacing: 0.05em;
  text-transform: uppercase;
}
.broca-search__th-sender {
  width: 120px;
}
.broca-search__th-type {
  width: 100px;
}
.broca-search__th-content {
  min-width: 200px;
}
.broca-search__th-time {
  width: 130px;
  text-align: right;
}
.broca-search__sort {
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-1);
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: var(--broca-text-xs);
  letter-spacing: 0.05em;
  text-transform: uppercase;
  cursor: pointer;
}
@media (hover: hover) {
  .broca-search__sort:hover {
    color: var(--broca-color-fg);
  }
}
.broca-search__row {
  cursor: pointer;
}
.broca-search__row td {
  padding: var(--broca-space-2) var(--broca-space-4);
  border-bottom: 1px solid var(--broca-color-border);
  font-size: var(--broca-text-sm);
  vertical-align: top;
}
@media (hover: hover) {
  .broca-search__row:hover {
    background: var(--broca-color-primary-soft);
  }
}
.broca-search__row:focus-visible {
  outline: var(--broca-focus-ring);
}
.broca-search__td-time {
  text-align: right;
}

/* ========== Shared cell styles ========== */
.broca-search__sender {
  display: block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--broca-text-sm);
  font-weight: var(--broca-font-medium);
}
.broca-search__time {
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
  white-space: nowrap;
}
.broca-search__preview {
  display: -webkit-box;
  overflow: hidden;
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-sm);
  line-height: 1.4;
  word-break: break-word;
  overflow-wrap: anywhere;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.broca-search__row .broca-search__preview {
  display: block;
  max-width: 32rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-search__file {
  margin-top: 2px;
  overflow: hidden;
  color: var(--broca-color-primary);
  font-family: var(--broca-font-mono);
  font-size: var(--broca-text-xs);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ========== Type badges ========== */
.broca-search__badge {
  display: inline-block;
  padding: 1px var(--broca-space-2);
  border-radius: var(--broca-radius-sm);
  font-size: var(--broca-text-xs);
  font-weight: var(--broca-font-medium);
  white-space: nowrap;
}
.broca-search__badge.type-user {
  background: color-mix(in srgb, var(--broca-color-primary) 18%, transparent);
  color: var(--broca-color-primary-strong);
}
.broca-search__badge.type-agent {
  background: color-mix(in srgb, var(--broca-color-success) 18%, transparent);
  color: var(--broca-color-success);
}
.broca-search__badge.type-tool {
  background: color-mix(in srgb, var(--broca-color-primary) 18%, transparent);
  color: var(--broca-color-primary);
}
.broca-search__badge.type-error {
  background: color-mix(in srgb, var(--broca-color-danger) 18%, transparent);
  color: var(--broca-color-danger);
}
.broca-search__badge.type-system {
  background: var(--broca-color-surface-raised);
  color: var(--broca-color-fg-muted);
}
.broca-search__badge.type-default {
  background: var(--broca-color-surface-raised);
  color: var(--broca-color-fg);
}

/* ========== Detail view ========== */
.broca-search__detail {
  padding: var(--broca-space-3) var(--broca-space-4);
}
.broca-search__back {
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-1);
  margin-bottom: var(--broca-space-3);
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--broca-color-fg-muted);
  font: inherit;
  font-size: var(--broca-text-sm);
  cursor: pointer;
}
@media (hover: hover) {
  .broca-search__back:hover {
    color: var(--broca-color-fg);
  }
}
.broca-search__detail-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--broca-space-2);
  margin-bottom: var(--broca-space-3);
}
.broca-search__detail-sender {
  color: var(--broca-color-fg);
  font-size: var(--broca-text-sm);
  font-weight: var(--broca-font-semibold);
}
.broca-search__detail-time {
  margin-left: auto;
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-xs);
}
.broca-search__detail-card {
  overflow: hidden;
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg);
  background: var(--broca-color-surface-raised);
}
.broca-search__detail-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--broca-space-2) var(--broca-space-3);
  border-bottom: 1px solid var(--broca-color-border);
}
.broca-search__detail-card-title {
  font-size: var(--broca-text-sm);
  font-weight: var(--broca-font-medium);
}
.broca-search__kv {
  display: flex;
  flex-direction: column;
}
.broca-search__kv-row {
  display: flex;
  align-items: flex-start;
  gap: var(--broca-space-3);
  padding: var(--broca-space-2) var(--broca-space-3);
  border-bottom: 1px solid var(--broca-color-border);
}
.broca-search__kv-row:last-child {
  border-bottom: 0;
}
.broca-search__kv-key {
  flex: 0 0 96px;
  overflow: hidden;
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-sm);
  font-weight: var(--broca-font-medium);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-search__kv-value {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--broca-color-fg);
  font-family: var(--broca-font-mono);
  font-size: var(--broca-text-xs);
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
}
.broca-search__kv-empty {
  padding: var(--broca-space-3);
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-sm);
  text-align: center;
}
.broca-search__json {
  max-height: 24rem;
  overflow: auto;
  padding: var(--broca-space-3);
}
.broca-search__json pre {
  margin: 0;
  font-family: var(--broca-font-mono);
  font-size: var(--broca-text-xs);
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
}

/* ========== Footer pagination ========== */
.broca-search__footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-2);
  padding: var(--broca-space-2) var(--broca-space-4);
  border-top: 1px solid var(--broca-color-border);
  background: var(--broca-color-surface-raised);
  flex-shrink: 0;
}
.broca-search__pageinfo {
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-xs);
}
@media (max-width: 640px) {
  .broca-search__footer {
    justify-content: center;
  }
  /* 窄屏隐藏「第 x/y 页」文案，把空间留给页码按钮 */
  .broca-search__pageinfo {
    display: none;
  }
}

/* iOS Safari 对 < 16px 的输入框聚焦时会自动放大页面 */
.broca-search-dialog--mobile :deep(.ui-input__native),
.broca-search-dialog--mobile :deep(.ui-select__input) {
  font-size: var(--broca-text-base);
}
</style>
