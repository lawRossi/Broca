/**
 * 消息统计卡片的回归用例（迁移前这些断言挂在 `ChatInfoSidebar` 上，卡片迁入扩展后
 * 逐条跟过来，保证「样式/功能不退化」不是口头承诺）。
 *
 * 平台端口用 `providePlatform()` 注入一个受控替身：`http.get` 是 `vi.fn()`，于是每条
 * 用例都能断言「什么时候打了几次哪个 path、带不带 `silent`」—— 取数时机（挂载 / 切会话 /
 * 宿主刷新 / 轮询）就是这张卡片的全部行为。**断言点从「调了哪个 op」变成「打了哪个 path」**：
 * 卡片已从协议表 op（`getSessionStats`）迁到 `platform.http`，op 名字不该再出现在这里。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { HttpPort, SessionStats } from '@broca/protocol'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import { createMockPlatform } from '@broca/protocol/testing'
import MessageStatsCard from './MessageStatsCard.vue'
import { POLL_INTERVAL_MS, statCount } from './statsModel'

const STATS: SessionStats = {
  total_messages: 30,
  messages_by_type: {
    'MessageType.USER_MESSAGE': 4,
    'MessageType.AGENT_RESPONSE': 6,
    'MessageType.TOOL_CALL': 19,
  },
  tool_call_errors: 1,
}

type GetHandler = (path: string, options?: { readonly silent?: boolean }) => Promise<unknown>

/**
 * 受控平台：`http.get` 由用例逐条指定行为，返回值就是这张卡片的唯一数据源。
 * 注意 `providePlatform()` 必须在 `mount()` **之前**调用 —— 组件在 setup 里取一次端口。
 * 其余端口（`apiClient` 等）保留 `createMockPlatform()` 的默认实现：卡片**不应该**再碰
 * `apiClient.call`，真有调用会以 UNKNOWN_OP / 断言失败的形式冒出来。
 */
function provideStats(handler: GetHandler) {
  const get = vi.fn(handler)
  const base = createMockPlatform()
  // `apiClient.call` 换成 spy：卡片**不允许**回落到协议表 op，AC 要求「调用次数为 0」是显式断言，
  // 而不是「碰巧没人写那条用例」。`createMockPlatform()` 的 `call` 是普通函数，所以自己包一层。
  //
  // 两处 `as unknown as` 是必要的：`ApiClient['call']` 是**泛型方法**（`<N extends RestOpName>`），
  // `vi.fn()` 造出来的是非泛型的 `Mock<...>`，直接赋值过不了 tsc（会用 F 的那一次实例化去比对）。
  // 断言成「普通函数 → Promise<unknown>」再换回泛型签名，语义不变、类型也不再打架。
  const call = vi.fn(base.apiClient.call as unknown as (...args: unknown[]) => Promise<unknown>)
  const http: HttpPort = { ...base.http, get: get as unknown as HttpPort['get'] }
  const apiClient = { ...base.apiClient, call: call as unknown as typeof base.apiClient.call }
  providePlatform({ ...base, apiClient, http })
  return { get, call }
}

function mountCard(props: Record<string, unknown> = {}) {
  return mount(MessageStatsCard, { props: { sessionId: 's-1', runnerAlive: true, ...props } })
}

beforeEach(() => {
  provideStats(async () => STATS)
})

afterEach(() => {
  vi.useRealTimers()
  resetPlatformForTests()
})

describe('MessageStatsCard', () => {
  it('fetches on mount and renders the four counters of the old side panel', async () => {
    const wrapper = mountCard()
    await flushPromises()

    expect(wrapper.get('[data-testid="stat-user-messages"]').text()).toBe('4')
    expect(wrapper.get('[data-testid="stat-assistant-messages"]').text()).toBe('6')
    expect(wrapper.get('[data-testid="stat-tool-calls"]').text()).toBe('19')
    expect(wrapper.get('[data-testid="stat-tool-errors"]').text()).toBe('1')
    // 标题与四行标签与迁移前逐字一致（用户看到的是同一张卡片）。
    // 标题栏现在是 `@broca/ui` 的 `UiPanel` 提供的（`.ui-panel__title`），扩展不再持有形态样式。
    expect(wrapper.get('.ui-panel__title').text()).toBe('Message Statistics')
    expect(wrapper.find('.broca-msg-stats__title').exists()).toBe(false)
    expect(wrapper.text()).toContain('User Messages')
    expect(wrapper.text()).toContain('Assistant Responses')
    expect(wrapper.text()).toContain('Tool Calls')
    expect(wrapper.text()).toContain('Tool Call Errors')
    wrapper.unmount()
  })

  it('fetches stats through platform.http for the given session', async () => {
    const { get, call } = provideStats(async () => STATS)
    const wrapper = mountCard({ sessionId: 's-42' })
    await flushPromises()

    // path 不带 `/api` 前缀（宿主拼 baseURL）；`silent` 是行为要求，不是风格选择。
    expect(get).toHaveBeenCalledWith('/session/s-42/stats', { silent: true })
    expect(get).toHaveBeenCalledTimes(1)
    // 只走端口，绝不回落到协议表 op（`getSessionStats` 已从 `rest.ts` 删除，回落会 UNKNOWN_OP）。
    expect(call).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('keeps testids', async () => {
    provideStats(async () => STATS)
    const wrapper = mountCard()
    await flushPromises()

    // 迁移的铁律是「DOM 与 testid 一个不变」：这些 id 被真实页面 smoke（I04）与
    // `packages/features` 的 DOM 快照同时依赖，改一个就会连带两处门禁变红。
    for (const id of [
      'message-stats-card',
      'panel-title-message-stats',
      'stat-user-messages',
      'stat-assistant-messages',
      'stat-tool-calls',
      'stat-tool-errors',
    ]) {
      expect(wrapper.find(`[data-testid="${id}"]`).exists()).toBe(true)
    }
    // 标题与核心侧另外两张卡同一族前缀（Phase 2 / Task 2.3 加的锚点族）。
    expect(wrapper.findAll('[data-testid^="panel-title-"]').map((node) => node.attributes('data-testid'))).toEqual([
      'panel-title-message-stats',
    ])
    // 加载态 id 只在请求在飞时出现（另一条用例覆盖「消失」）。
    expect(wrapper.find('[data-testid="stat-loading"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('accepts both `MessageType.`-prefixed and bare keys, and defaults to 0', async () => {
    provideStats(async () => ({
      total_messages: 5,
      // 只有裸 key（后端换了序列化方式）与只有前缀 key 混着来也要认。
      messages_by_type: { USER_MESSAGE: 3, 'MessageType.AGENT_RESPONSE': 2 },
      tool_call_errors: 0,
    }))
    const wrapper = mountCard()
    await flushPromises()

    expect(wrapper.get('[data-testid="stat-user-messages"]').text()).toBe('3')
    expect(wrapper.get('[data-testid="stat-assistant-messages"]').text()).toBe('2')
    // 两个 key 都没有 → 0，而不是空白/undefined。
    expect(wrapper.get('[data-testid="stat-tool-calls"]').text()).toBe('0')
    wrapper.unmount()
  })

  it('highlights tool call errors only when they are above zero', async () => {
    let payload: SessionStats = { ...STATS, tool_call_errors: 0 }
    provideStats(async () => payload)
    const wrapper = mountCard()
    await flushPromises()

    expect(wrapper.get('[data-testid="stat-tool-errors"]').classes()).not.toContain('is-error')

    payload = { ...STATS, tool_call_errors: 3 }
    await wrapper.setProps({ refreshTick: 1 })
    await flushPromises()
    expect(wrapper.get('[data-testid="stat-tool-errors"]').text()).toBe('3')
    expect(wrapper.get('[data-testid="stat-tool-errors"]').classes()).toContain('is-error')
    wrapper.unmount()
  })

  it('shows the spinner row while the request is in flight', async () => {
    let resolve: ((value: unknown) => void) | undefined
    provideStats(async () => await new Promise((done) => (resolve = done)))
    const wrapper = mountCard()
    await flushPromises()
    expect(wrapper.find('[data-testid="stat-loading"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('刷新中...')

    resolve?.(STATS)
    await flushPromises()
    expect(wrapper.find('[data-testid="stat-loading"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keeps the last values when a later request fails', async () => {
    const get = vi.fn<GetHandler>().mockResolvedValueOnce(STATS).mockRejectedValueOnce(new Error('boom'))
    const base = createMockPlatform()
    const http: HttpPort = { ...base.http, get: get as unknown as HttpPort['get'] }
    providePlatform({ ...base, http })

    const wrapper = mountCard()
    await flushPromises()
    expect(wrapper.get('[data-testid="stat-user-messages"]').text()).toBe('4')

    await wrapper.setProps({ refreshTick: 1 })
    await flushPromises()
    // 失败不清空（迁移前也是静默保留旧值），loading 复位。
    expect(wrapper.get('[data-testid="stat-user-messages"]').text()).toBe('4')
    expect(wrapper.find('[data-testid="stat-loading"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('re-fetches when the host switches session', async () => {
    const { get } = provideStats(async () => STATS)
    const wrapper = mountCard({ sessionId: 's-1' })
    await flushPromises()
    expect(get).toHaveBeenCalledTimes(1)

    await wrapper.setProps({ sessionId: 's-2' })
    await flushPromises()
    expect(get).toHaveBeenCalledTimes(2)
    expect(get).toHaveBeenLastCalledWith('/session/s-2/stats', { silent: true })
    wrapper.unmount()
  })

  it('re-fetches when the host raises refreshTick', async () => {
    const { get } = provideStats(async () => STATS)
    const wrapper = mountCard()
    await flushPromises()
    expect(get).toHaveBeenCalledTimes(1)

    await wrapper.setProps({ refreshTick: 1 })
    await flushPromises()
    expect(get).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('does nothing without a session id', async () => {
    const { get } = provideStats(async () => STATS)
    const wrapper = mountCard({ sessionId: '' })
    await flushPromises()

    expect(get).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="stat-user-messages"]').text()).toBe('0')
    // 空态不退化（Phase 3 / Task 3.3 AC）：没会话时卡片**不消失**，标题栏与四行标签都在，
    // 值全为 0；面板形态与有值态是同一份 `UiPanel`（形态与取数状态无关）。
    expect(wrapper.get('.ui-panel__title').text()).toBe('Message Statistics')
    expect(wrapper.findAll('.broca-msg-stats__row')).toHaveLength(4)
    expect(wrapper.get('[data-testid="stat-assistant-messages"]').text()).toBe('0')
    expect(wrapper.get('[data-testid="stat-tool-calls"]').text()).toBe('0')
    expect(wrapper.get('[data-testid="stat-tool-errors"]').text()).toBe('0')
    wrapper.unmount()
  })

  it('polls every 10s only while the runner is alive, and stops on unmount', async () => {
    vi.useFakeTimers()
    const { get } = provideStats(async () => STATS)
    const wrapper = mountCard()
    await flushPromises()
    expect(get).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
    expect(get).toHaveBeenCalledTimes(2)

    // runner 停了 → 轮询空转但不发请求（迁移前 `if (chat?.runnerAlive)` 的同一语义）。
    await wrapper.setProps({ runnerAlive: false })
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2)
    expect(get).toHaveBeenCalledTimes(2)

    await wrapper.setProps({ runnerAlive: true })
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
    expect(get).toHaveBeenCalledTimes(3)

    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3)
    expect(get).toHaveBeenCalledTimes(3)
  })
})

describe('statCount', () => {
  it('prefers the first matching key and falls back to 0', () => {
    expect(statCount(undefined, 'USER_MESSAGE')).toBe(0)
    expect(statCount({}, 'USER_MESSAGE')).toBe(0)
    expect(statCount({ USER_MESSAGE: 2 }, 'MessageType.USER_MESSAGE', 'USER_MESSAGE')).toBe(2)
    expect(
      statCount({ 'MessageType.USER_MESSAGE': 7, USER_MESSAGE: 2 }, 'MessageType.USER_MESSAGE', 'USER_MESSAGE'),
    ).toBe(7)
    // 0 是合法值，不能被兜成别的（迁移前的 `!= null` 判定）。
    expect(statCount({ USER_MESSAGE: 0 }, 'MessageType.USER_MESSAGE', 'USER_MESSAGE')).toBe(0)
  })
})
