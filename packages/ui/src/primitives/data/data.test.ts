import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createCommentVNode, h, nextTick } from 'vue'
import UiTable from './UiTable.vue'
import UiTableColumn from './UiTableColumn.vue'
import UiPagination from './UiPagination.vue'
import UiTag from './UiTag.vue'
import UiTabs from './UiTabs.vue'
import UiTabPane from './UiTabPane.vue'
import UiProgress from './UiProgress.vue'
import UiCollapse from './UiCollapse.vue'
import UiCollapseItem from './UiCollapseItem.vue'
import UiPanel from './UiPanel.vue'

describe('UiTable', () => {
  const columns = `
    <UiTableColumn prop="name" label="Name" sortable />
    <UiTableColumn prop="state" label="State" />`

  it('renders empty/loading states and rows with ARIA roles', async () => {
    const empty = mount(UiTable, {
      props: { data: [] },
      slots: { default: columns },
      global: { components: { UiTableColumn } },
    })
    await nextTick()
    expect(empty.text()).toContain('No data')
    await empty.setProps({ loading: true })
    expect(empty.find('[role="status"]').text()).toContain('Loading')
    await empty.setProps({
      loading: false,
      data: [
        { name: 'b', state: 'ok' },
        { name: 'a', state: 'bad' },
      ],
    })
    await nextTick()
    expect(empty.findAll('[role="row"]')).toHaveLength(3)
    expect(empty.findAll('[role="gridcell"]')[0]?.text()).toBe('b')
    await empty.find('tbody tr').trigger('click')
    expect(empty.emitted('row-click')?.[0]).toEqual([{ name: 'b', state: 'ok' }])
  })

  it('sorts with keyboard and exposes aria-sort', async () => {
    const wrapper = mount(UiTable, {
      props: { data: [{ name: 'b' }, { name: 'a' }] },
      slots: { default: columns },
      global: { components: { UiTableColumn } },
    })
    await nextTick()
    const header = wrapper.find('th[aria-sort]')
    expect(header.attributes('aria-sort')).toBe('none')
    await header.find('button').trigger('keydown', { key: 'Enter' })
    expect(wrapper.find('th[aria-sort]').attributes('aria-sort')).toBe('ascending')
    expect(wrapper.find('tbody tr td').text()).toBe('a')
    await wrapper.find('th[aria-sort] button').trigger('keydown', { key: ' ', keyCode: 32 })
    expect(wrapper.find('th[aria-sort]').attributes('aria-sort')).toBe('descending')
  })
})

describe('UiPagination', () => {
  it('emits page/size changes and disables boundary navigation', async () => {
    const wrapper = mount(UiPagination, {
      props: {
        currentPage: 1,
        pageSize: 10,
        total: 25,
        pageSizes: [10, 20],
        layout: 'total, sizes, prev, pager, next, jumper',
      },
    })
    expect(wrapper.text()).toContain('Total 25')
    expect(wrapper.find('[aria-label="Previous page"]').attributes('disabled')).toBeDefined()
    await wrapper.find('[aria-label="Page 2"]').trigger('click')
    expect(wrapper.emitted('update:currentPage')?.[0]).toEqual([2])
    expect(wrapper.find('[aria-current="page"]').attributes('aria-current')).toBe('page')
    await wrapper.find('select').setValue('20')
    expect(wrapper.emitted('size-change')?.[0]).toEqual([20])
    await wrapper.setProps({ currentPage: 3 })
    expect(wrapper.find('[aria-label="Next page"]').attributes('disabled')).toBeDefined()
  })

  it('collapses long page lists into a windowed pager with ellipsis', async () => {
    // 100 pages: 中间窗口 + 首尾页 + 省略号，不再一页一个按钮排开
    const wrapper = mount(UiPagination, { props: { currentPage: 10, pageSize: 10, total: 1000 } })
    const pageButtons = wrapper.findAll('[aria-label^="Page "]')
    const labels = pageButtons.map((button) => button.attributes('aria-label'))
    expect(pageButtons).toHaveLength(7)
    expect(labels[0]).toBe('Page 1')
    expect(labels[labels.length - 1]).toBe('Page 100')
    expect(labels).toContain('Page 10')
    expect(wrapper.findAll('.ui-pagination__ellipsis')).toHaveLength(2)

    // 点击省略号按一个窗口（5 页）跳转
    await wrapper.findAll('.ui-pagination__ellipsis')[1]?.trigger('click')
    expect(wrapper.emitted('update:currentPage')?.[0]).toEqual([15])
    await wrapper.findAll('.ui-pagination__ellipsis')[0]?.trigger('click')
    expect(wrapper.emitted('update:currentPage')?.[1]).toEqual([5])
  })

  it('keeps the last page reachable and only shows one ellipsis near the edges', () => {
    const first = mount(UiPagination, { props: { currentPage: 1, pageSize: 10, total: 1000 } })
    expect(first.findAll('[aria-label^="Page "]')).toHaveLength(7)
    expect(first.findAll('.ui-pagination__ellipsis')).toHaveLength(1)
    expect(first.find('[aria-label="Page 100"]').exists()).toBe(true)

    const last = mount(UiPagination, { props: { currentPage: 100, pageSize: 10, total: 1000 } })
    expect(last.findAll('[aria-label^="Page "]')).toHaveLength(7)
    expect(last.findAll('.ui-pagination__ellipsis')).toHaveLength(1)
    expect(last.find('[aria-label="Page 1"]').exists()).toBe(true)
  })

  it('normalises pagerCount to an odd number of at least 5', () => {
    const wrapper = mount(UiPagination, { props: { currentPage: 50, pageSize: 10, total: 1000, pagerCount: 4 } })
    expect(wrapper.findAll('[aria-label^="Page "]')).toHaveLength(5)
  })

  it('renders the compact simple pager without a page button per page', async () => {
    const wrapper = mount(UiPagination, {
      props: { currentPage: 1, pageSize: 20, total: 16064, simple: true, layout: 'prev, pager, next' },
    })
    // 窄屏放不下一排页码：只剩上一页 / 页码指示 / 下一页
    expect(wrapper.classes()).toContain('ui-pagination--simple')
    expect(wrapper.findAll('[aria-label^="Page "]')).toHaveLength(0)
    expect(wrapper.findAll('.ui-pagination__ellipsis')).toHaveLength(0)
    expect(wrapper.find('[data-testid="pagination-indicator"]').text()).toBe('1 / 804')
    expect(wrapper.find('[aria-label="Previous page"]').attributes('disabled')).toBeDefined()

    await wrapper.find('[aria-label="Next page"]').trigger('click')
    expect(wrapper.emitted('update:currentPage')?.[0]).toEqual([2])

    await wrapper.setProps({ currentPage: 804 })
    expect(wrapper.find('[data-testid="pagination-indicator"]').text()).toBe('804 / 804')
    expect(wrapper.find('[aria-label="Next page"]').attributes('disabled')).toBeDefined()
  })
})

describe('UiTag', () => {
  it('renders type/size variants and emits close', async () => {
    const wrapper = mount(UiTag, {
      props: { type: 'success', size: 'small', effect: 'plain', closable: true },
      slots: { default: 'OK' },
    })
    expect(wrapper.classes()).toContain('ui-tag--success')
    expect(wrapper.attributes('role')).toBe('status')
    await wrapper.find('[aria-label="Remove tag"]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})

describe('UiTabs', () => {
  it('supports ArrowRight/ArrowLeft with tablist ARIA', async () => {
    const wrapper = mount(UiTabs, {
      props: { modelValue: 'a' },
      slots: {
        default: `
          <UiTabPane name="a" label="A">panel A</UiTabPane>
          <UiTabPane name="b" label="B">panel B</UiTabPane>`,
      },
      global: { components: { UiTabPane } },
    })
    await nextTick()
    const tabs = wrapper.findAll('[role="tab"]')
    expect(tabs).toHaveLength(2)
    expect(tabs[0]?.attributes('aria-selected')).toBe('true')
    await tabs[0]?.trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['b'])
    await wrapper.setProps({ modelValue: 'b' })
    expect(wrapper.findAll('[role="tabpanel"]')[1]?.isVisible()).toBe(true)
  })
})

describe('UiProgress', () => {
  it('clamps the percentage and exposes progressbar semantics', () => {
    const wrapper = mount(UiProgress, { props: { percentage: 150, status: 'exception' } })
    expect(wrapper.attributes('aria-valuenow')).toBe('100')
    expect(wrapper.attributes('aria-valuetext')).toBe('100%')
    expect(wrapper.find('.ui-progress__bar--exception').exists()).toBe(true)
  })
})

describe('UiCollapse', () => {
  it('toggles by keyboard with aria-expanded', async () => {
    const wrapper = mount(UiCollapse, {
      props: { accordion: true },
      slots: { default: '<UiCollapseItem name="one" title="One">content</UiCollapseItem>' },
      global: { components: { UiCollapseItem } },
    })
    await nextTick()
    const header = wrapper.find('[aria-expanded]')
    expect(header.attributes('aria-expanded')).toBe('false')
    await header.trigger('keydown', { key: 'Enter' })
    expect(header.attributes('aria-expanded')).toBe('true')
    expect(wrapper.find('[role="region"]').isVisible()).toBe(true)
  })
})

/**
 * `UiPanel` —— 「带标题栏的面板容器」这一形态的唯一实现（Phase 3 / Task 3.1）。
 *
 * jsdom 不解析 `var()`，所以这里只做**结构性**断言；14 个计算样式字段的契约由
 * `broca-web/frontend/e2e/visual/smoke.spec.ts::smoke: ui-panel consumes panel tokens`
 * 在真实浏览器里逐字段钉住。
 */
describe('UiPanel', () => {
  it('renders title, actions and body', () => {
    const wrapper = mount(UiPanel, {
      props: { title: 'Session Info' },
      slots: { default: () => h('p', { class: 'probe-body' }, 'body'), actions: () => h('button', 'refresh') },
    })
    expect(wrapper.find('.ui-panel__title').text()).toBe('Session Inforefresh')
    expect(wrapper.find('.ui-panel__actions button').text()).toBe('refresh')
    expect(wrapper.find('.ui-panel__body .probe-body').text()).toBe('body')
  })

  it('renders the title as a div by default and honours titleTag', () => {
    const plain = mount(UiPanel, { props: { title: 'X' } })
    expect(plain.find('.ui-panel__title').element.tagName).toBe('DIV')
    const heading = mount(UiPanel, { props: { title: 'X', titleTag: 'h3' } })
    expect(heading.find('.ui-panel__title').element.tagName).toBe('H3')
  })

  it('forwards the title slot and titleAttrs to the title bar', () => {
    const wrapper = mount(UiPanel, {
      props: { titleAttrs: { 'data-testid': 'panel-title-probe' } },
      slots: { title: () => h('span', { class: 'probe-title' }, 'Probe Panel') },
    })
    const title = wrapper.find('.ui-panel__title')
    expect(title.attributes('data-testid')).toBe('panel-title-probe')
    expect(title.find('.probe-title').text()).toBe('Probe Panel')
  })

  it('omits the actions wrapper when the actions slot is empty', () => {
    const emptyTemplate = mount(UiPanel, {
      props: { title: 'X' },
      slots: { actions: () => [] },
    })
    expect(emptyTemplate.find('.ui-panel__actions').exists()).toBe(false)
    // `v-if` 落空渲染成注释节点，同样不能算「有 actions」。
    const conditional = mount(UiPanel, {
      props: { title: 'X' },
      slots: { actions: () => [createCommentVNode('v-if')] },
    })
    expect(conditional.find('.ui-panel__actions').exists()).toBe(false)
    const rendered = mount(UiPanel, {
      props: { title: 'X' },
      slots: { actions: () => h('button', 'go') },
    })
    expect(rendered.find('.ui-panel__actions').exists()).toBe(true)
  })

  it('applies the compact modifier as a class, not as inline values', () => {
    const wrapper = mount(UiPanel, { props: { title: 'X', compact: true } })
    expect(wrapper.classes()).toContain('ui-panel--compact')
  })

  it('consumes all twelve component-level --broca-panel-* tokens', () => {
    // 源码层断言（jsdom 不解析 var()）：换成手写值就会漏掉某个 token。
    // vitest-setup 会把 `ui` project 的 cwd 切到 packages/ui/（BROCA_TEST_PROJECT_ROOT）。
    const source = readFileSync(resolve(process.cwd(), 'src/primitives/data/UiPanel.vue'), 'utf8')
    const panelTokens = [...source.matchAll(/var\((--broca-panel-[\w-]+)\)/gu)].map((match) => match[1])
    expect(new Set(panelTokens)).toEqual(
      new Set([
        '--broca-panel-bg',
        '--broca-panel-border-color',
        '--broca-panel-radius',
        '--broca-panel-title-bg',
        '--broca-panel-title-color',
        '--broca-panel-title-border-color',
        '--broca-panel-title-padding',
        '--broca-panel-title-gap',
        '--broca-panel-title-font-size',
        '--broca-panel-title-font-weight',
        '--broca-panel-body-padding',
        '--broca-panel-actions-height',
      ]),
    )
  })
})
