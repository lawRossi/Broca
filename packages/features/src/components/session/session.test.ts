import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import type { Agent, ApiClient, Session } from '@broca/protocol'
import SessionCard from './SessionCard.vue'
import SessionDrawer from './SessionDrawer.vue'
import SessionList from './SessionList.vue'
import SessionSearchFilter from './SessionSearchFilter.vue'
import AgentSidebar from './AgentSidebar.vue'
import ChatInfoSidebar from './ChatInfoSidebar.vue'
import { runnerLabel, sessionTitle } from './sessionModel.ts'
import type { Agent as ExtendedAgent } from '../../stores/agentSlice.ts'

const sessions: Session[] = [
  { session_id: 's-1', description: 'Research', workspace: '/tmp/a', runner_status: 'alive', created_at: '2025-01-01' },
  { session_id: 's-2', description: '', workspace: '/tmp/b', runner_status: 'none', created_at: '2025-01-02' },
]

const agents: Agent[] = [
  { agent_id: 'a1', config_id: 'c1', session_id: 's-1', name: 'Alice', status: 'idle', created_at: '2025-01-01' },
  { agent_id: 'a2', config_id: 'c2', session_id: 's-1', name: 'Bob', created_at: '2025-01-01' },
]

/**
 * 单击要等「双击窗口」（`SessionCard.DOUBLE_CLICK_WINDOW_MS = 250`）过去才 emit `open`
 * —— 否则双击的第一击就已经把当前视图切走，双击退化成单击。测试里真实等待即可。
 */
const pastDoubleClickWindow = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 320))

describe('shared session drawer', () => {
  it('opens with ARIA dialog, escapes, closes on backdrop and restores focus', async () => {
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    outside.focus()
    const wrapper = mount(SessionDrawer, { props: { visible: true }, attachTo: document.body })
    await nextTick()
    expect(wrapper.find('[role="dialog"]').attributes('aria-modal')).toBe('true')

    await wrapper.find('[role="dialog"]').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('update:visible')?.[0]).toEqual([false])

    await wrapper.setProps({ visible: false })
    await nextTick()
    expect(document.activeElement).toBe(outside)

    await wrapper.setProps({ visible: true })
    await nextTick()
    const overlay = wrapper.find('.ui-drawer-overlay')
    await overlay.trigger('mousedown')
    expect(wrapper.emitted('update:visible')?.length).toBeGreaterThanOrEqual(2)
    wrapper.unmount()
    outside.remove()
  })

  it('uses full-screen width and 16px inputs on mobile', () => {
    const wrapper = mount(SessionDrawer, { props: { visible: true, mobile: true } })
    expect(wrapper.classes()).toContain('broca-session--mobile')
    expect(wrapper.attributes('data-font-size')).toBe('16px')
    // 面板自身不再重复一个搜索框（搜索由 SessionSearchFilter 提供）
    expect(wrapper.find('[data-testid="drawer-search"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="session-drawer-panel"]').exists()).toBe(true)
  })
})

describe('shared session list', () => {
  it('卡片展示 description/workspace/运行状态/启停/删除', async () => {
    const wrapper = mount(SessionList, { props: { sessions, total: 2, pageSize: 1 } })
    expect(wrapper.findAll('[data-session-id]')).toHaveLength(2)

    // description 优先，缺失时回退 session_id
    expect(wrapper.find('[data-session-id="s-1"] [data-testid="session-open"]').text()).toBe('Research')
    expect(wrapper.find('[data-session-id="s-2"] [data-testid="session-open"]').text()).toBe('s-2')
    // workspace
    expect(wrapper.find('[data-session-id="s-1"] [data-testid="session-workspace"]').text()).toContain('/tmp/a')
    // 运行状态
    expect(wrapper.find('[data-session-id="s-1"] [data-testid="session-status"]').text()).toContain('Running')
    expect(wrapper.find('[data-session-id="s-2"] [data-testid="session-status"]').text()).toContain('Idle')
    // 启停按钮文案随状态变化
    expect(wrapper.find('[data-session-id="s-1"] [data-testid="session-toggle-runner"]').text()).toBe('停止')
    expect(wrapper.find('[data-session-id="s-2"] [data-testid="session-toggle-runner"]').text()).toBe('启动')

    // 点击卡片（标题以外的区域）打开会话；点击标题进入编辑
    await wrapper.find('[data-session-id="s-1"]').trigger('click')
    await pastDoubleClickWindow()
    expect(wrapper.emitted('open')?.[0]).toEqual(['s-1'])
    await wrapper.find('[data-session-id="s-1"] [data-testid="session-open"]').trigger('click')
    expect(wrapper.find('[data-session-id="s-1"] [data-testid="session-title-input"]').exists()).toBe(true)
    await wrapper.find('[data-session-id="s-2"] [data-testid="session-remove"]').trigger('click')
    expect(wrapper.emitted('remove')?.[0]).toEqual(['s-2'])
  })

  it('双击卡片在新 tab/面板打开：撤销单击的「当前 tab 打开」', async () => {
    const wrapper = mount(SessionCard, { props: { session: sessions[0]! } })
    const card = wrapper.get('[data-session-id="s-1"]')

    // 真实点击序列是 click → click → dblclick
    await card.trigger('click')
    await card.trigger('click')
    await card.trigger('dblclick')
    expect(wrapper.emitted('openInNew')?.[0]).toEqual(['s-1'])

    // 第一击挂起的「当前 tab 打开」已随双击撤销：不会先跳走再开新面板
    await pastDoubleClickWindow()
    expect(wrapper.emitted('open')).toBeUndefined()
  })

  it('双击头部/底部按钮区不会冒泡成「新面板打开」', async () => {
    const wrapper = mount(SessionCard, { props: { session: sessions[0]! } })
    await wrapper.get('[data-testid="session-toggle-runner"]').trigger('dblclick')
    await wrapper.get('[data-testid="session-remove"]').trigger('dblclick')
    await wrapper.get('[data-testid="session-open"]').trigger('dblclick')
    expect(wrapper.emitted('openInNew')).toBeUndefined()
  })

  it('关掉 doubleClickOpen（移动端）时单击立即打开、双击无额外语义', async () => {
    const wrapper = mount(SessionCard, { props: { session: sessions[0]!, doubleClickOpen: false } })
    const card = wrapper.get('[data-session-id="s-1"]')
    await card.trigger('click')
    // 不等双击窗口就已经 emit（触屏没有可靠的 dblclick，不该白付延迟）
    expect(wrapper.emitted('open')?.[0]).toEqual(['s-1'])
    await card.trigger('dblclick')
    expect(wrapper.emitted('openInNew')).toBeUndefined()
  })

  it('SessionList 转发 openInNew 与 doubleClickOpen（移动端关掉双击语义）', async () => {
    const wrapper = mount(SessionList, { props: { sessions, doubleClickOpen: false } })
    await wrapper.get('[data-session-id="s-1"]').trigger('click')
    expect(wrapper.emitted('open')?.[0]).toEqual(['s-1'])

    const desktop = mount(SessionList, { props: { sessions } })
    const card = desktop.get('[data-session-id="s-1"]')
    await card.trigger('click')
    await card.trigger('dblclick')
    expect(desktop.emitted('openInNew')?.[0]).toEqual(['s-1'])
    await pastDoubleClickWindow()
    expect(desktop.emitted('open')).toBeUndefined()
  })

  it('描述可编辑：回车保存走 updateSession，Esc 取消；无描述时按 session_id 展示', async () => {
    const call = vi.fn(async () => ({}))
    const client = { call } as unknown as ApiClient
    // s-2 无描述 → 标题回退 session_id
    const wrapper = mount(SessionCard, { props: { session: sessions[1]!, apiClient: client } })
    expect(wrapper.get('[data-testid="session-open"]').text()).toBe('s-2')

    await wrapper.get('[data-testid="session-edit"]').trigger('click')
    const input = wrapper.get('[data-testid="session-title-input"]')
    expect((input.element as HTMLInputElement).placeholder).toBe('s-2')
    await input.setValue('日报整理')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()

    expect(call).toHaveBeenCalledWith('updateSession', { session_id: 's-2', description: '日报整理' })
    expect(wrapper.get('[data-testid="session-open"]').text()).toBe('日报整理')
    expect(wrapper.emitted('refresh')).toHaveLength(1)

    // 编辑入口是 main 分支样式的铅笔图标（SVG），不是文字按钮
    expect(wrapper.get('[data-testid="session-edit"]').find('svg').exists()).toBe(true)

    // ✕ 取消不保存
    await wrapper.get('[data-testid="session-edit"]').trigger('click')
    await wrapper.get('[data-testid="session-title-input"]').setValue('不要保存')
    await wrapper.get('[data-testid="session-edit-cancel"]').trigger('click')
    await flushPromises()
    expect(call).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-testid="session-open"]').text()).toBe('日报整理')

    // ✓ 保存按钮同样生效
    await wrapper.get('[data-testid="session-edit"]').trigger('click')
    await wrapper.get('[data-testid="session-title-input"]').setValue('再改一次')
    await wrapper.get('[data-testid="session-edit-save"]').trigger('click')
    await flushPromises()
    expect(call).toHaveBeenLastCalledWith('updateSession', { session_id: 's-2', description: '再改一次' })
    expect(wrapper.get('[data-testid="session-open"]').text()).toBe('再改一次')
  })

  it('workspace 过长时省略显示，hover 展示完整路径', async () => {
    const longPath = '/var/folders/1w/fn4fmrw147n50w8fmgpzlkh80000gn/T/broca_session_9jvo2e0l/very/deep/workspace'
    const longSession: Session = { ...sessions[0]!, workspace: longPath }
    const wrapper = mount(SessionCard, { props: { session: longSession } })

    const text = wrapper.get('.broca-session-card__workspace-text')
    expect(text.text()).toBe(longPath)
    // 省略号依赖 overflow/text-overflow/nowrap 与 flex 收缩
    const styles = getComputedStyle(text.element)
    expect(styles.textOverflow).toBe('ellipsis')
    expect(styles.whiteSpace).toBe('nowrap')

    await wrapper.get('.ui-tooltip').trigger('mouseenter')
    await new Promise((resolve) => setTimeout(resolve, 10))
    await nextTick()
    expect(wrapper.get('[role="tooltip"]').text()).toBe(longPath)
  })

  it('启停按钮调用 restartRunner/stopRunner 并请求刷新', async () => {
    const call = vi.fn(async () => ({}))
    const client = { call } as unknown as ApiClient

    const running = mount(SessionCard, { props: { session: sessions[0]!, apiClient: client } })
    await running.find('[data-testid="session-toggle-runner"]').trigger('click')
    await flushPromises()
    expect(call).toHaveBeenCalledWith('stopRunner', { session_id: 's-1' })
    expect(running.emitted('refresh')).toHaveLength(1)
    expect(running.find('[data-testid="session-status"]').text()).toContain('Stopping')

    const stopped = mount(SessionCard, { props: { session: sessions[1]!, apiClient: client } })
    await stopped.find('[data-testid="session-toggle-runner"]').trigger('click')
    await flushPromises()
    expect(call).toHaveBeenLastCalledWith('restartRunner', { session_id: 's-2' })
    expect(stopped.find('[data-testid="session-status"]').text()).toContain('Starting')
  })

  /**
   * 回归：「启动 session 后一直显示启动中」。
   *
   * 点「启动」写的是**本地乐观值**（`localStatus='starting'`），它以前是一个永不失效的
   * 覆盖层：列表刷新回 `alive` 之后卡片仍然显示 Starting、按钮仍然写「停止」。
   * 现在服务端状态一变就让位。
   */
  it('启停的乐观状态在服务端状态到达后让位（回归：一直显示 Starting）', async () => {
    const call = vi.fn(async () => ({}))
    const client = { call } as unknown as ApiClient
    const idle: Session = { ...sessions[1]!, runner_status: 'none' }

    const wrapper = mount(SessionCard, { props: { session: idle, apiClient: client } })
    expect(wrapper.get('[data-testid="session-status"]').text()).toContain('Idle')

    await wrapper.get('[data-testid="session-toggle-runner"]').trigger('click')
    await flushPromises()
    // 点击后立刻给反馈
    expect(wrapper.get('[data-testid="session-status"]').text()).toContain('Starting')

    // 宿主刷新回真实状态：starting → alive
    await wrapper.setProps({ session: { ...idle, runner_status: 'starting' } })
    await nextTick()
    expect(wrapper.get('[data-testid="session-status"]').text()).toContain('Starting')

    await wrapper.setProps({ session: { ...idle, runner_status: 'alive' } })
    await nextTick()
    expect(wrapper.get('[data-testid="session-status"]').text()).toContain('Running')
    // 按钮跟着回到「停止」，不会停在「启动中…」
    expect(wrapper.get('[data-testid="session-toggle-runner"]').text()).toBe('停止')
  })

  it('启停失败时撤掉乐观状态（不卡在 Starting/Stopping）', async () => {
    const call = vi.fn(async () => {
      throw new Error('runner 启动失败')
    })
    const client = { call } as unknown as ApiClient
    const idle: Session = { ...sessions[1]!, runner_status: 'none' }

    const wrapper = mount(SessionCard, { props: { session: idle, apiClient: client } })
    await wrapper.get('[data-testid="session-toggle-runner"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="session-status"]').text()).toContain('Idle')
    expect(wrapper.get('[data-testid="session-toggle-runner"]').text()).toBe('启动')
  })

  it('shows runner status and falls back to id as title', () => {
    expect(sessionTitle(sessions[0]!)).toBe('Research')
    expect(sessionTitle(sessions[1]!)).toBe('s-2')
    expect(runnerLabel(sessions[0]!)).toBe('Running')
  })

  it('keeps filter inputs at 16px and emits changes', async () => {
    const wrapper = mount(SessionSearchFilter, { props: { keyword: '', category: '' } })
    expect(wrapper.attributes('data-font-size')).toBe('16px')
    await wrapper.find('[data-testid="session-filter-input"] input').setValue('research')
    expect(wrapper.emitted('update:keyword')?.at(-1)).toEqual(['research'])
    await wrapper.find('[data-testid="session-create"]').trigger('click')
    expect(wrapper.emitted('create')).toHaveLength(1)
  })
})

describe('shared sidebars', () => {
  it('toggles agent visibility via filter dropdown', async () => {
    const wrapper = mount(AgentSidebar, { props: { agents, visibleIds: ['a1'], mobile: true } })
    // Dropdown checkboxes: [0]="全部", [1]=a1, [2]=a2 (v-show keeps them in DOM)
    const checkboxes = wrapper.findAll('input[type="checkbox"]')
    // Find the checkbox for a2 (3rd checkbox: 全部, a1, a2)
    const a2Checkbox = checkboxes.find((cb) => (cb.element as HTMLInputElement).getAttribute('aria-label') === 'Bob')
    if (a2Checkbox) {
      await a2Checkbox.setValue(true)
      expect(wrapper.emitted('toggle')?.some((e) => e[0] === 'a2' && e[1] === true)).toBe(true)
    }
    expect(wrapper.classes()).toContain('broca-session--mobile')
  })

  it('过滤菜单支持点击外部 / Esc 收起（回归：弹出后点页面其他地方不关闭）', async () => {
    const wrapper = mount(AgentSidebar, { props: { agents }, attachTo: document.body })
    const trigger = wrapper.get('[data-testid="agent-filter-trigger"]')
    const menu = () => wrapper.get('.broca-agent-sidebar__filter-menu')
    expect(menu().isVisible()).toBe(false)

    await trigger.trigger('click')
    expect(menu().isVisible()).toBe(true)
    expect(trigger.attributes('aria-expanded')).toBe('true')

    // 菜单内部点击（勾选 Agent）不应收起
    await menu().trigger('pointerdown')
    expect(menu().isVisible()).toBe(true)

    // 点页面其它地方 → 收起
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await nextTick()
    expect(menu().isVisible()).toBe(false)

    // 再打开 → Esc 收起
    await trigger.trigger('click')
    expect(menu().isVisible()).toBe(true)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(menu().isVisible()).toBe(false)

    // 点触发按钮本身仍走 toggle（不会被外部点击判定提前关掉）
    await trigger.trigger('click')
    expect(menu().isVisible()).toBe(true)
    await trigger.trigger('click')
    expect(menu().isVisible()).toBe(false)

    wrapper.unmount()
    // 卸载后不应再留着 document 上的监听（再派发也不会报错）
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  })

  // Regression: counters used to overflow the stat grid inside the sidebar, and
  // each counter painted its own raised block (4 shadows) instead of one panel.
  it('renders full counters inside one shared stats panel', () => {
    const statsAgent: ExtendedAgent = {
      ...agents[0]!,
      status: 'idle',
      type: 'main-agent',
      total_llm_calls: 224,
      last_context_length: 145855,
      total_input_tokens: 19_843_897,
      total_output_tokens: 155_101,
    }
    const wrapper = mount(AgentSidebar, { props: { agents: [statsAgent] } })
    const stats = wrapper.get('[data-testid="agent-stats"]')
    const values = stats.findAll('.broca-agent-sidebar__stat-value').map((n) => n.text())

    // Full, comma-separated numbers (compact units would hide precision).
    expect(values).toEqual(['224', '145,855', '19,843,897', '155,101'])
    // All four counters share the single panel — no per-counter blocks.
    expect(stats.findAll('.broca-agent-sidebar__stat')).toHaveLength(4)
  })

  it('renders session id / runner panel and emits refresh/navigate (no stats card in core)', async () => {
    const wrapper = mount(ChatInfoSidebar, { props: { session: sessions[0] } })

    expect(wrapper.text()).toContain('s-1')
    // 「消息统计」卡片已迁入 `@broca/ext-message-stats`（`right` 槽贡献）：
    // 没有扩展宿主时这里**一个统计行都不该有**，否则就是核心残留。
    expect(wrapper.text()).not.toContain('Message Statistics')
    expect(wrapper.text()).not.toContain('Tool Call Errors')
    // 渲染位本身必须在（扩展要靠它把卡片挂进侧栏）。
    expect(wrapper.findComponent({ name: 'ExtensionSlot' }).exists()).toBe(true)
    // 卡片头用**稳定 testid** 作锚（真实页面门禁 I04 按 `[data-testid^="panel-title-"]`
    // 取三张卡片头）。改名/删掉这里，I04 就不再覆盖第三张卡片 —— 这条断言是它在 jsdom
    // 侧的对应物，跑得快、失败信息直白。
    expect(wrapper.find('[data-testid="panel-title-session-info"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="panel-title-runner-status"]').exists()).toBe(true)

    await wrapper.find('[data-testid="info-refresh"]').trigger('click')
    expect(wrapper.emitted('refresh')).toHaveLength(1)
    await wrapper.find('[data-testid="info-tasks"]').trigger('click')
    expect(wrapper.emitted('navigate')?.at(-1)).toEqual(['tasks'])
    await wrapper.find('[data-testid="info-jobs"]').trigger('click')
    expect(wrapper.emitted('navigate')?.at(-1)).toEqual(['jobs'])
  })
})

/**
 * Task 4.1 / G4：`paused` 在**真实组件渲染**里必须是「已暂停」。
 *
 * 起因（审查发现的真实缺陷）：Web 侧栏的状态胶囊走的是组件内的 `statusConfig`
 * 映射，而不是 store 里的 `getStatusText()`。当初只补了 store，paused 就落到
 * `disconnected` 兜底、把「已暂停」渲染成「断开」——单测（store 层）全绿而界面错。
 * 因此这里必须断言**组件 DOM**：文案 + `data-status` + 着色，三者缺一都不算"看得见"。
 */
describe('AgentSidebar paused 渲染（G4）', () => {
  const pausedAgents: Agent[] = [
    { agent_id: 'p1', config_id: 'c1', session_id: 's-1', name: 'Broca', status: 'paused', created_at: '2025-01-01' },
    { agent_id: 'p2', config_id: 'c2', session_id: 's-1', name: 'Idle', status: 'idle', created_at: '2025-01-01' },
    {
      agent_id: 'p3',
      config_id: 'c3',
      session_id: 's-1',
      name: 'Gone',
      status: 'disconnected',
      created_at: '2025-01-01',
    },
  ]

  it('paused 胶囊文案为「已暂停」且取 warning 配色（不退化成「断开」）', () => {
    const wrapper = mount(AgentSidebar, { props: { agents: pausedAgents } })
    const card = wrapper.get('[data-testid="agent-card-p1"]')
    const pill = card.get('.broca-agent-sidebar__status')

    expect(pill.text()).toBe('已暂停')
    expect(pill.attributes('data-status')).toBe('paused')
    expect(pill.text()).not.toBe('断开')
    expect(pill.text()).not.toBe('空闲')
    // 与 running/idle 可区分：warning 色，不是 muted 灰（断开）
    expect(pill.attributes('style')).toContain('var(--broca-color-warning)')
    expect(pill.attributes('style')).not.toContain('var(--broca-color-fg-muted)')
  })

  it('同一侧栏里 paused / idle / disconnected 三者文案互不相同', () => {
    const wrapper = mount(AgentSidebar, { props: { agents: pausedAgents } })
    const label = (id: string): string =>
      wrapper.get(`[data-testid="agent-card-${id}"] .broca-agent-sidebar__status`).text()

    expect([label('p1'), label('p2'), label('p3')]).toEqual(['已暂停', '空闲', '断开'])
  })

  it('paused 不显示中断按钮（只有 running/busy 才有），也不带 running 的脉冲点', () => {
    const wrapper = mount(AgentSidebar, { props: { agents: pausedAgents } })
    const card = wrapper.get('[data-testid="agent-card-p1"]')

    expect(card.find('[data-testid="agent-stop-btn"]').exists()).toBe(false)
    expect(card.get('.broca-agent-sidebar__status-dot').classes()).not.toContain('is-pulse')
  })
})
