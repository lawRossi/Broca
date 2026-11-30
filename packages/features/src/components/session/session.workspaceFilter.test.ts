// 会话管理抽屉「只看当前项目」筛选（VS Code 端默认开启）。
//
// 产品要求：VS Code 打开某个项目时，抽屉默认只列这个项目的会话，并可一键关掉。
// 过滤发生在**服务端**（`GET /session/sessions` 的 `workspace` 参数，见
// `broca-web/backend/tests/test_session_list_workspace_filter.py`），所以这里的断言是
// 「开关把状态传上去」+「列表原样渲染服务端结果」——**不允许**再回到前端过滤。
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import { BrocaCapabilitiesKey } from '@broca/ui'
import { providePlatform, resetPlatformForTests, type Session } from '@broca/protocol'
import { createTestPlatform } from '../../stores/testPlatform.ts'
import SessionSearchFilter from './SessionSearchFilter.vue'
import SessionList from './SessionList.vue'
import SessionDrawerScreen from '../../screens/SessionDrawer.vue'

const ws = (id: string, workspace: string | undefined): Session => ({
  session_id: id,
  description: id,
  workspace,
  created_at: '2025-01-01',
})

// 服务端已按范围筛过的一页：这里混着别的项目，是为了证明前端**不再**二次过滤。
const SERVED: Session[] = [ws('s-root', '/ws/project'), ws('s-other', '/ws/other')]

function drawer(props: Record<string, unknown>): VueWrapper {
  return mount(SessionDrawerScreen, {
    props: { visible: true, sessions: SERVED, ...props } as never,
    attachTo: document.body,
    global: { provide: { [BrocaCapabilitiesKey as symbol]: { has: () => false } } },
  })
}

const renderedIds = (wrapper: VueWrapper): string[] =>
  wrapper.findAll('[data-testid="session-list"] [data-session-id]').map((card) => card.attributes('data-session-id')!)

const switchOf = (wrapper: VueWrapper) => wrapper.get('[data-testid="session-workspace-filter"]')

beforeEach(() => {
  providePlatform(createTestPlatform())
})
afterEach(() => resetPlatformForTests())

describe('SessionSearchFilter 的「只看当前项目」开关', () => {
  it('没有 workspaceScope（Web 端）时不出现开关', () => {
    const wrapper = mount(SessionSearchFilter, { props: { keyword: '' } })
    expect(wrapper.find('[data-testid="session-workspace-filter"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('只看当前项目')
  })

  it('有 workspaceScope 时渲染开关，状态与 filterByWorkspace 同步', async () => {
    const wrapper = mount(SessionSearchFilter, {
      props: { keyword: '', workspaceScope: '/ws/project', filterByWorkspace: true },
    })
    const toggle = switchOf(wrapper)
    expect(toggle.attributes('role')).toBe('switch')
    expect(toggle.attributes('aria-checked')).toBe('true')
    expect(toggle.attributes('aria-label')).toBe('只看当前项目')
    expect(wrapper.text()).toContain('只看当前项目')

    await wrapper.setProps({ filterByWorkspace: false })
    expect(switchOf(wrapper).attributes('aria-checked')).toBe('false')
  })

  it('点开关本体与点文案都只 emit 一次（不会因为冒泡翻两次）', async () => {
    const wrapper = mount(SessionSearchFilter, {
      props: { keyword: '', workspaceScope: '/ws/project', filterByWorkspace: true },
    })
    await switchOf(wrapper).trigger('click')
    expect(wrapper.emitted('update:filterByWorkspace')).toEqual([[false]])

    await wrapper.get('[data-testid="session-workspace-filter-label"]').trigger('click')
    expect(wrapper.emitted('update:filterByWorkspace')).toEqual([[false], [false]])
  })

  it('标题里带出被筛选的目录，用户能确认筛的是谁', () => {
    const wrapper = mount(SessionSearchFilter, {
      props: { keyword: '', workspaceScope: '/ws/project', filterByWorkspace: true },
    })
    expect(wrapper.get('[data-testid="session-workspace-filter-wrap"]').attributes('title')).toContain('/ws/project')
  })
})

describe('会话管理抽屉：筛选是服务端的事，抽屉只显示结果', () => {
  it('开关状态受控，点击只上抛 update:filterByWorkspace（不改列表）', async () => {
    const wrapper = drawer({ defaultWorkspace: '/ws/project', filterByWorkspace: true })
    await nextTick()

    expect(switchOf(wrapper).attributes('aria-checked')).toBe('true')
    await switchOf(wrapper).trigger('click')

    expect(wrapper.emitted('update:filterByWorkspace')).toEqual([[false]])
    // 受控组件：host 没写回之前，列表还是服务端给的那一份
    expect(renderedIds(wrapper)).toEqual(['s-root', 's-other'])
    wrapper.unmount()
  })

  it('不做前端二次过滤（服务端已筛过的结果原样渲染）', async () => {
    const wrapper = drawer({ defaultWorkspace: '/ws/project', filterByWorkspace: true })
    await nextTick()
    // 回归：以前这里会把 /ws/other 的会话再滤掉，于是「第 1 页没有本项目会话」
    // 时看起来是空的 —— 现在交给服务端算，前端不得再动列表。
    expect(renderedIds(wrapper)).toEqual(['s-root', 's-other'])
    wrapper.unmount()
  })

  it('Web（没有 defaultWorkspace）：不出现开关', async () => {
    const wrapper = drawer({})
    await nextTick()
    expect(wrapper.find('[data-testid="session-workspace-filter"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('筛选开着且为空时提示「关闭筛选可查看全部」', async () => {
    const wrapper = drawer({ defaultWorkspace: '/ws/project', filterByWorkspace: true, sessions: [] })
    await nextTick()

    expect(wrapper.get('[data-testid="session-list-empty"]').text()).toContain('关闭「只看当前项目」')
    wrapper.unmount()
  })

  it('筛选关着且为空时是默认空态文案', async () => {
    const wrapper = drawer({ defaultWorkspace: '/ws/project', filterByWorkspace: false, sessions: [] })
    await nextTick()

    expect(wrapper.get('[data-testid="session-list-empty"]').text()).toBe('No sessions found.')
    wrapper.unmount()
  })
})

describe('SessionList 空态提示', () => {
  it('emptyHint 覆盖默认文案，未传时保持英文默认', () => {
    const custom = mount(SessionList, { props: { sessions: [], emptyHint: '当前项目下没有会话' } })
    expect(custom.get('[data-testid="session-list-empty"]').text()).toBe('当前项目下没有会话')

    const fallback = mount(SessionList, { props: { sessions: [] } })
    expect(fallback.get('[data-testid="session-list-empty"]').text()).toBe('No sessions found.')
  })
})
