// Task 3.3 — 从 `packages/features/src/components/dialog/chatSearchResults.test.ts` **原样搬入**
// （`cp` 复制，原件保留到 Task 3.5 才删）。用例名/断言逐条未改，唯一改动是测试平台：
// 原文件用 `@broca/features` 内部的 `stores/testPlatform.ts`（内部相对路径，扩展包不能
// 反向依赖），这里换成协议包公开的测试子路径 `@broca/protocol/testing#createMockPlatform`
// —— 同样是「内存 PlatformContext，无网络/无 DOM/无端口」。
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { providePlatform, resetPlatformForTests, type ApiClient, type Message } from '@broca/protocol'
import { createMockPlatform } from '@broca/protocol/testing'
import ChatSearchDialog from './ChatSearchDialog.vue'

function message(overrides: Partial<Message> = {}): Message {
  return {
    message_id: 'm-1',
    message_type: 'agent_response',
    timestamp: '2025-01-01T10:00:00',
    role: 'assistant',
    data: { content: 'hello world' },
    ...overrides,
  }
}

type SearchHandler = (params: Record<string, unknown>) => unknown
type FiltersHandler = () => unknown

function makeClient(handlers: { search?: SearchHandler; filters?: FiltersHandler } = {}) {
  const call = vi.fn(async (op: string, params: Record<string, unknown>) => {
    if (op === 'searchSessionMessages') {
      return handlers.search ? handlers.search(params) : { messages: [], total: 0 }
    }
    if (op === 'getSearchFilters') {
      return handlers.filters ? handlers.filters() : { tool_names: [] }
    }
    return {}
  })
  return { client: { call } as unknown as ApiClient, call }
}

beforeEach(() => {
  providePlatform(createMockPlatform())
})
afterEach(() => resetPlatformForTests())

describe('shared ChatSearchDialog — main-branch web parity', () => {
  it('opens with the 🔍 消息搜索 layout and auto-searches without a keyword', async () => {
    const { client, call } = makeClient({ search: () => ({ messages: [message()], total: 1 }) })
    const wrapper = mount(ChatSearchDialog, {
      props: { visible: true, sessionId: 's-1', apiClient: client },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('🔍')
    expect(wrapper.text()).toContain('消息搜索')
    expect(wrapper.find('[data-testid="search-reset"]').text()).toBe('重置')
    expect(wrapper.find('[data-testid="search-close"]').text()).toBe('关闭')
    for (const header of ['发送者', '类型', '内容预览', '时间']) {
      expect(wrapper.text()).toContain(header)
    }
    expect(wrapper.find('[data-testid="search-count"]').text()).toContain('1')
    expect(wrapper.findAll('[data-testid="search-result"]')).toHaveLength(1)

    // main 分支打开即搜索（空关键词 → 列出最近消息），并下发分页参数。
    expect(call).toHaveBeenCalledWith('searchSessionMessages', {
      session_id: 's-1',
      order: 'desc',
      skip: 0,
      limit: 20,
    })
  })

  it('loads tool-name filter options from getSearchFilters', async () => {
    const { client, call } = makeClient({ filters: () => ({ tool_names: ['bash', 'read_file'] }) })
    mount(ChatSearchDialog, { props: { visible: true, sessionId: 's-1', apiClient: client } })
    await flushPromises()
    expect(call).toHaveBeenCalledWith('getSearchFilters', { session_id: 's-1' })
  })

  it('debounces keyword typing and forwards it as the server keyword filter', async () => {
    const { client, call } = makeClient()
    const wrapper = mount(ChatSearchDialog, {
      props: { visible: true, sessionId: 's-1', apiClient: client },
    })
    await flushPromises()
    call.mockClear()

    await wrapper.find('[data-testid="search-keyword"] input').setValue('bug')
    await vi.waitFor(
      () => expect(call).toHaveBeenCalledWith('searchSessionMessages', expect.objectContaining({ keyword: 'bug' })),
      { timeout: 1500 },
    )
  })

  it('toggles newest/oldest ordering from the time column', async () => {
    const { client, call } = makeClient({ search: () => ({ messages: [message()], total: 1 }) })
    const wrapper = mount(ChatSearchDialog, {
      props: { visible: true, sessionId: 's-1', apiClient: client },
    })
    await flushPromises()
    call.mockClear()

    await wrapper.find('[data-testid="search-sort"]').trigger('click')
    await vi.waitFor(
      () => expect(call).toHaveBeenCalledWith('searchSessionMessages', expect.objectContaining({ order: 'asc' })),
      { timeout: 1500 },
    )
  })

  it('renders the empty state with main-branch copy', async () => {
    const { client } = makeClient({ search: () => ({ messages: [], total: 0 }) })
    const wrapper = mount(ChatSearchDialog, {
      props: { visible: true, sessionId: 's-1', apiClient: client },
    })
    await flushPromises()
    const empty = wrapper.find('[data-testid="search-empty"]')
    expect(empty.exists()).toBe(true)
    expect(empty.text()).toContain('没有匹配的消息')
    expect(empty.text()).toContain('尝试修改筛选条件或关键词')
  })

  it('opens a message detail with friendly/raw JSON views and goes back', async () => {
    const wrapper = mount(ChatSearchDialog, {
      props: { visible: true, results: [message({ data: { content: 'the error happened here' } })] },
    })
    await flushPromises()

    expect(wrapper.findAll('[data-testid="search-result"]')).toHaveLength(1)
    await wrapper.find('[data-testid="search-result"]').trigger('click')

    expect(wrapper.text()).toContain('返回搜索结果')
    expect(wrapper.text()).toContain('Agent')
    expect(wrapper.find('[data-testid="search-toggle-json"]').text()).toBe('查看原始 JSON')

    await wrapper.find('[data-testid="search-toggle-json"]').trigger('click')
    expect(wrapper.find('[data-testid="search-toggle-json"]').text()).toBe('友好视图')
    expect(wrapper.find('pre').text()).toContain('"content"')

    await wrapper.find('[data-testid="search-back"]').trigger('click')
    expect(wrapper.findAll('[data-testid="search-result"]')).toHaveLength(1)
  })

  it('never renders result content as raw HTML', async () => {
    const wrapper = mount(ChatSearchDialog, {
      props: { visible: true, results: [message({ data: { content: '<img src=x onerror=alert(1)>' } })] },
    })
    await flushPromises()
    expect(wrapper.find('img').exists()).toBe(false)
    const preview = wrapper.find('[data-testid="search-result"]').text()
    expect(preview).not.toContain('<img')
  })

  it('shows the file path for file tools', async () => {
    const tool = message({
      message_id: 'm-tool',
      message_type: 'tool_call',
      role: 'assistant',
      data: { tool_name: 'read_file', arguments: JSON.stringify({ path: '/tmp/a.ts' }), result: 'ok' },
    })
    const wrapper = mount(ChatSearchDialog, { props: { visible: true, results: [tool] } })
    await flushPromises()
    const result = wrapper.find('[data-testid="search-result"]')
    expect(result.text()).toContain('[read_file]')
    expect(result.text()).toContain('/tmp/a.ts')
  })

  it('paginates server results from the footer', async () => {
    const { client, call } = makeClient({
      search: () => ({ messages: [message()], total: 50 }),
    })
    const wrapper = mount(ChatSearchDialog, {
      props: { visible: true, sessionId: 's-1', apiClient: client },
    })
    await flushPromises()
    expect(wrapper.find('.broca-search__footer').exists()).toBe(true)
    expect(wrapper.text()).toContain('第 1/3 页')
    call.mockClear()

    await wrapper.find('[aria-label="Page 2"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('第 2/3 页')
    expect(call).toHaveBeenCalledWith('searchSessionMessages', expect.objectContaining({ skip: 20 }))
  })

  it('collapses many pages into a windowed pager instead of one button per page', async () => {
    // 50 页：只渲染 7 个页码 + 省略号，末页依然可达
    const { client, call } = makeClient({ search: () => ({ messages: [message()], total: 1000 }) })
    const wrapper = mount(ChatSearchDialog, {
      props: { visible: true, sessionId: 's-1', apiClient: client },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('第 1/50 页')
    expect(wrapper.findAll('[aria-label^="Page "]')).toHaveLength(7)
    expect(wrapper.find('[aria-label="Page 50"]').exists()).toBe(true)

    call.mockClear()
    await wrapper.find('[aria-label="Page 50"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('第 50/50 页')
    expect(call).toHaveBeenCalledWith('searchSessionMessages', expect.objectContaining({ skip: 980 }))
    expect(wrapper.find('[aria-label="Next page"]').attributes('disabled')).toBeDefined()
  })

  it('clamps the page back when the result set shrinks', async () => {
    const wrapper = mount(ChatSearchDialog, {
      props: { visible: true, results: [message()], total: 100 },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('第 1/5 页')
    await wrapper.find('[aria-label="Page 3"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('第 3/5 页')

    // 结果变少（例如宿主刷新了列表）后不应停在超出范围的空页
    await wrapper.setProps({ total: 20 })
    await flushPromises()
    expect(wrapper.text()).not.toContain('第 3/5 页')
    expect(wrapper.find('.broca-search__footer').exists()).toBe(false)
  })

  it('renders the mobile card layout when mobile is set', async () => {
    const wrapper = mount(ChatSearchDialog, {
      props: { visible: true, mobile: true, results: [message()] },
    })
    await flushPromises()
    expect(wrapper.find('table').exists()).toBe(false)
    expect(wrapper.findAll('.broca-search__card')).toHaveLength(1)
    expect(wrapper.find('[role="dialog"]').classes()).toContain('broca-search-dialog--mobile')
  })

  it('uses the compact pager on mobile instead of a squeezed row of page buttons', async () => {
    const wrapper = mount(ChatSearchDialog, {
      props: { visible: true, mobile: true, results: [message()], total: 16064 },
    })
    await flushPromises()

    // 804 页在 390px 宽度下排不下：只保留「上一页 / 页码 / 下一页」
    expect(wrapper.find('.ui-pagination').classes()).toContain('ui-pagination--simple')
    expect(wrapper.findAll('[aria-label^="Page "]')).toHaveLength(0)
    expect(wrapper.find('[data-testid="pagination-indicator"]').text()).toBe('1 / 804')
    // 页码文案改由指示器承担，不再重复一行「第 x/y 页」
    expect(wrapper.find('.broca-search__pageinfo').exists()).toBe(false)

    await wrapper.find('[aria-label="Next page"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="pagination-indicator"]').text()).toBe('2 / 804')
    expect(wrapper.emitted('pageChange')?.[0]).toEqual([2])
    // 桌面端仍是完整分页条
    const desktop = mount(ChatSearchDialog, {
      props: { visible: true, results: [message()], total: 16064 },
    })
    await flushPromises()
    expect(desktop.find('.ui-pagination').classes()).not.toContain('ui-pagination--simple')
    expect(desktop.findAll('[aria-label^="Page "]').length).toBe(7)
    expect(desktop.find('.broca-search__pageinfo').text()).toBe('第 1/804 页')
  })

  it('does not autofocus the keyword input on mobile (would pop the soft keyboard)', async () => {
    const mobile = mount(ChatSearchDialog, {
      props: { visible: true, mobile: true, results: [message()] },
      attachTo: document.body,
    })
    await nextTick()
    expect(document.activeElement).not.toBe(mobile.find('[data-testid="search-keyword"] input').element)
    mobile.unmount()

    const desktop = mount(ChatSearchDialog, {
      props: { visible: true, results: [message()] },
      attachTo: document.body,
    })
    await nextTick()
    expect(document.activeElement).toBe(desktop.find('[data-testid="search-keyword"] input').element)
    desktop.unmount()
  })

  it('uses host-supplied results without fetching', async () => {
    const { client, call } = makeClient()
    const wrapper = mount(ChatSearchDialog, {
      props: { visible: true, results: [message({ message_id: 'host-1' })], total: 1, apiClient: client },
    })
    await flushPromises()
    expect(wrapper.findAll('[data-testid="search-result"]')).toHaveLength(1)
    expect(call).not.toHaveBeenCalledWith('searchSessionMessages', expect.anything())
  })
})
