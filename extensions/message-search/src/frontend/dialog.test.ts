// Task 3.3 — `packages/features/src/components/dialog/dialog.test.ts` 里那 2 条
// `ChatSearchDialog` 用例的**逐条搬入**（其余用例属于同文件里的
// `PermissionDialog` / `AgentQueryDialog`，留在共享包，不在本扩展范围内）。
//
// 与原件相比只有两处机械改动，用例名与断言完全一致：
// 1. `createTestPlatform()`（features 内部相对路径）→ `createMockPlatform()`
//    （协议包的公开测试子路径）—— 扩展包不能反向 import 共享包内部文件；
// 2. `platform.feedback.error = vi.fn()` 保留（原件就是靠它断言「不弹 error toast」）。
//
// Task 3.2（扩展 HTTP 端口）之后：搜索与筛选项不再走共享 op（`searchSessionMessages` /
// `getSearchFilters`），改成 `platform.http.get('/session/{id}/messages/search[/filters]')`。
// 于是这里注入一个**受控 `platform.http`**（`get` 是 spy，按路径分派），并留一个
// `apiClient.call` 探针断言它**一次都没被调用**（AC3）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { providePlatform, resetPlatformForTests, type HttpPort, type PlatformContext } from '@broca/protocol'
import { createMockPlatform } from '@broca/protocol/testing'
import ChatSearchDialog from './ChatSearchDialog.vue'

const SEARCH_PATH = '/session/s-1/messages/search'
const FILTERS_PATH = '/session/s-1/messages/search/filters'

let platform: PlatformContext
/** 受控 `http.get`：每条用例按需指定搜索 / 筛选项的响应。 */
let get: ReturnType<typeof vi.fn>
/** `apiClient.call` 探针：搜索弹窗**不允许**再回落到协议表 op。 */
let call: ReturnType<typeof vi.fn>

type Responders = {
  search?: (query: Record<string, unknown>) => unknown
  filters?: () => unknown
}

/**
 * 装一个受控平台：`http.get` 按路径分派（搜索 / 筛选项），其余端口用 `createMockPlatform()`。
 *
 * `apiClient.call` 换成 spy 而不是「不提供」：AC3 要求「调用次数为 0」是**显式断言**，
 * 真有回落会当场数出来，而不是靠 UNKNOWN_OP 偶发冒泡。
 */
function makePlatform(responders: Responders = {}): void {
  const base = createMockPlatform()
  call = vi.fn(base.apiClient.call)
  get = vi.fn(async (path: string, options?: { query?: Record<string, unknown> }) => {
    if (path === FILTERS_PATH) return responders.filters ? responders.filters() : { tool_names: [] }
    if (path === SEARCH_PATH)
      return responders.search ? responders.search(options?.query ?? {}) : { messages: [], total: 0 }
    throw new Error(`unexpected http.get: ${path}`)
  })
  platform = {
    ...base,
    apiClient: { ...base.apiClient, call },
    http: { ...base.http, get: get as unknown as HttpPort['get'] },
  } as PlatformContext
  platform.feedback.error = vi.fn()
  providePlatform(platform)
}

beforeEach(() => makePlatform())
afterEach(() => resetPlatformForTests())

/** 点开某个 `UiSelect` 并选中 label 含 `label` 的选项（与 UiSelect 自己的用例同一手法）。 */
async function pickOption(wrapper: ReturnType<typeof mount>, testId: string, label: string): Promise<void> {
  const select = wrapper.get(`[data-testid="${testId}"]`)
  await select.get('input').trigger('focus')
  const option = select.findAll('[role="option"]').find((item) => item.text().includes(label))
  if (!option) throw new Error(`${testId} 里没有 ${label} 选项`)
  await option.trigger('click')
}

describe('shared ChatSearchDialog (migrated from dialog.test.ts)', () => {
  it('opens with the main-branch web layout and auto-searches', async () => {
    const wrapper = mount(ChatSearchDialog, {
      props: { visible: true, sessionId: 's-1' },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('消息搜索')
    expect(wrapper.find('[data-testid="search-reset"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="search-close"]').exists()).toBe(true)
    // 打开即搜索：会话在路径段，分页/排序在 query（`session_id` 不再出现在 query 里）
    expect(get).toHaveBeenCalledWith(SEARCH_PATH, { query: { order: 'desc', skip: 0, limit: 20 } })
    expect(call).not.toHaveBeenCalled()
  })

  it('supports Escape close and focus restoration for dismissible dialogs', async () => {
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    outside.focus()
    const wrapper = mount(ChatSearchDialog, { props: { visible: true }, attachTo: document.body })
    await nextTick()
    await wrapper.find('[role="dialog"]').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('update:visible')?.[0]).toEqual([false])
    await wrapper.setProps({ visible: false })
    await nextTick()
    expect(document.activeElement).toBe(outside)
    wrapper.unmount()
    outside.remove()
  })
})

/**
 * Task 3.2 的两条 AC（plan 里写的是 `ChatSearchDialog.test.ts`，实际文件是这一个 ——
 * 见任务报告里的偏差说明）。
 */
describe('shared ChatSearchDialog — search goes through platform.http', () => {
  it('search_passes_same_query_shape', async () => {
    makePlatform({
      search: () => ({ messages: [], total: 0 }),
      filters: () => ({ tool_names: ['bash', 'read_file'] }),
    })
    const wrapper = mount(ChatSearchDialog, { props: { visible: true, sessionId: 's-1' } })
    await flushPromises()

    await wrapper.get('[data-testid="search-keyword"] input').setValue('bug')
    await pickOption(wrapper, 'search-type', 'Tool')
    await pickOption(wrapper, 'search-tool', 'bash')

    // 300ms 防抖：等**带齐三个筛选**的那次搜索落到端口上（首次打开的那次不算）
    await vi.waitFor(
      () =>
        expect(get).toHaveBeenLastCalledWith(SEARCH_PATH, {
          query: expect.objectContaining({ keyword: 'bug', message_type: 'tool_call', tool_name: 'bash' }),
        }),
      { timeout: 2000 },
    )

    // 关键词 + 类型 + 工具 → 同一组参数，一个个字段都还在（只是从 op 参数搬到 query）
    expect(get).toHaveBeenLastCalledWith(SEARCH_PATH, {
      query: {
        keyword: 'bug',
        message_type: 'tool_call',
        tool_name: 'bash',
        order: 'desc',
        skip: 0,
        limit: 20,
      },
    })
    // AC3：一次都没有回落到协议表 op
    expect(call).not.toHaveBeenCalled()
  })

  it('filters_come_from_http', async () => {
    makePlatform({ filters: () => ({ tool_names: ['bash', 'read_file'] }) })
    const wrapper = mount(ChatSearchDialog, { props: { visible: true, sessionId: 's-1' } })
    await flushPromises()

    expect(get).toHaveBeenCalledWith(FILTERS_PATH)
    // 下拉内容仍来自该响应（`tool_names` 原样进选项）
    const select = wrapper.get('[data-testid="search-tool"]')
    await select.get('input').trigger('focus')
    expect(select.findAll('[role="option"]').map((option) => option.text())).toEqual(['bash', 'read_file'])
    expect(call).not.toHaveBeenCalled()
  })
})
