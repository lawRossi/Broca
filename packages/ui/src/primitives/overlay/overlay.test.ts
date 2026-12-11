import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import UiDialog from './UiDialog.vue'
import UiDrawer from './UiDrawer.vue'
import UiTooltip from './UiTooltip.vue'
import UiDropdown from './UiDropdown.vue'
import UiDropdownMenu from './UiDropdownMenu.vue'
import UiDropdownItem from './UiDropdownItem.vue'
import UiConfirmHost from './UiConfirmHost.vue'
import UiToastHost from './UiToastHost.vue'
import { confirm, confirmRequests } from './confirm.ts'
import { showToast, toastItems } from './toast.ts'
import { revealInScrollContainer } from '../viewport.ts'

vi.mock('../viewport.ts', { spy: true })

/** 固定 30ms：`scheduleViewportSync` 走 requestAnimationFrame 才写样式。 */
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

/**
 * 假的 `window.visualViewport`。
 *
 * jsdom 没有这个 API，而移动端键盘的真实表现就是「它的高度变小、offsetTop 偏移」，
 * 只能靠它来复现。`set()` 改属性并派发 `resize`，与浏览器一致。
 */
function stubVisualViewport(initial: { height: number; offsetTop?: number; scale?: number }) {
  const listeners = new Map<string, Set<() => void>>()
  const state = { height: initial.height, offsetTop: initial.offsetTop ?? 0, scale: initial.scale ?? 1 }
  const viewport = {
    get height() {
      return state.height
    },
    get offsetTop() {
      return state.offsetTop
    },
    get scale() {
      return state.scale
    },
    addEventListener(type: string, handler: () => void) {
      const set = listeners.get(type) ?? new Set()
      set.add(handler)
      listeners.set(type, set)
    },
    removeEventListener(type: string, handler: () => void) {
      listeners.get(type)?.delete(handler)
    },
  }
  Object.defineProperty(window, 'visualViewport', { configurable: true, writable: true, value: viewport })
  return {
    set(next: { height?: number; offsetTop?: number; scale?: number }) {
      Object.assign(state, next)
      for (const handler of listeners.get('resize') ?? []) handler()
    },
    restore() {
      Object.defineProperty(window, 'visualViewport', { configurable: true, writable: true, value: undefined })
      listeners.clear()
    },
  }
}

describe('UiDialog', () => {
  it('uses a near-fullscreen panel on narrow viewports (fullscreen dialogs keep their contract)', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/primitives/overlay/UiDialog.vue'), 'utf8')
    const mobile = /@media \(max-width: 640px\)\s*\{([\s\S]*?)\n\}/.exec(source)?.[1] ?? ''
    // 70%/5vh 这类桌面内联样式在手机上会把弹窗压成窄条，必须被覆盖。
    expect(mobile).toMatch(
      /\.ui-dialog:not\(\.ui-dialog--fullscreen\)\s*\{[^}]*width:\s*calc\(100vw - 16px\) !important/,
    )
    expect(mobile).toMatch(/\.ui-dialog__title\s*\{[^}]*min-width:\s*0[^}]*text-overflow:\s*ellipsis/)
    expect(mobile).toMatch(/\.ui-dialog__footer\s*\{[^}]*flex-wrap:\s*wrap/)
  })

  it('supports main-branch dialog flags: hidden close button, no Escape close, passive overlay, draggable', async () => {
    const wrapper = mount(UiDialog, {
      props: {
        modelValue: true,
        title: 'Agent 提问',
        showClose: false,
        closeOnPressEscape: false,
        closeOnClickModal: false,
        modal: false,
        alignCenter: true,
        draggable: true,
      },
      slots: { default: '<p>body</p>' },
      attachTo: document.body,
    })
    await nextTick()
    const dialog = wrapper.find('[role="dialog"]')
    expect(dialog.classes()).toContain('ui-dialog--draggable')
    expect(wrapper.find('.ui-dialog-overlay').classes()).toContain('ui-dialog-overlay--passive')
    expect(wrapper.find('.ui-dialog-overlay').classes()).toContain('ui-dialog-overlay--center')
    expect(dialog.attributes('aria-modal')).toBe('false')
    expect(wrapper.find('[aria-label="Close dialog"]').exists()).toBe(false)

    await dialog.trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    // 头部拖拽：mousedown 后跟 mousemove 产生位移，关闭时复位。
    await wrapper.find('.ui-dialog__header').trigger('mousedown', { button: 0, clientX: 10, clientY: 10 })
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 40, clientY: 25 }))
    await nextTick()
    expect(dialog.attributes('style')).toContain('translate(30px, 15px)')
    window.dispatchEvent(new MouseEvent('mouseup'))
    await wrapper.setProps({ modelValue: false })
    await nextTick()
    expect(wrapper.find('[role="dialog"]').attributes('style')).not.toContain('translate')
    wrapper.unmount()
  })

  it('keeps modal dialogs escaping/trapping by default (backward compatible)', async () => {
    const wrapper = mount(UiDialog, {
      props: { modelValue: true, title: 'Default' },
      slots: { default: '<button>inside</button>' },
      attachTo: document.body,
    })
    await nextTick()
    const dialog = wrapper.find('[role="dialog"]')
    expect(dialog.attributes('aria-modal')).toBe('true')
    expect(wrapper.find('[aria-label="Close dialog"]').exists()).toBe(true)
    expect(dialog.attributes('style')).toContain('top: 15vh')
    await dialog.trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
    wrapper.unmount()
  })

  it('fullscreen 面板贴合动态视口，footer 不会被撑到屏幕外（回归：移动端看不到创建按钮）', async () => {
    const wrapper = mount(UiDialog, {
      props: { modelValue: true, title: 'Fullscreen', fullscreen: true },
      slots: { default: '<p>body</p>', footer: '<button>ok</button>' },
      attachTo: document.body,
    })
    await nextTick()
    const dialog = wrapper.find('[role="dialog"]')
    const style = dialog.attributes('style') ?? ''
    // 内联 100vh 会盖掉 CSS 的 100dvh：iOS Safari 的 100vh 是「工具栏收起」的大视口，
    // 整窗弹窗被撑出可见区域 → footer 的主按钮落在屏幕外，正文又没溢出到能滚动。
    expect(style).not.toContain('max-height')
    expect(style).toContain('width: 100%')
    expect(wrapper.find('.ui-dialog-overlay').classes()).toContain('ui-dialog-overlay--fullscreen')
    wrapper.unmount()
  })

  it('fullscreen CSS 走 dvh（并可被实测的 --ui-dialog-vh 覆盖），窄屏不给整窗弹窗留贴边 8px', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/primitives/overlay/UiDialog.vue'), 'utf8')
    const fullscreen = /\.ui-dialog--fullscreen\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ''
    // dvh 兜底 + 实测可视高度覆盖：键盘弹起时 dvh 不变，只有 --ui-dialog-vh 会让
    // footer 留在键盘上方（回归：移动端键盘一弹，footer 被压到键盘后面）。
    expect(fullscreen).toMatch(/height:\s*var\(--ui-dialog-vh,\s*100dvh\)/)
    expect(fullscreen).toMatch(/height:\s*100%;\s*\n\s*height:\s*var\(--ui-dialog-vh,\s*100dvh\);/)
    expect(fullscreen).toMatch(/max-height:\s*var\(--ui-dialog-vh,\s*100dvh\)/)
    const mobile = /@media \(max-width: 640px\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ''
    // 8px 贴边留白会把整窗弹窗顶出屏幕 16px，底部按钮又被裁掉。
    expect(mobile).toMatch(/\.ui-dialog-overlay--fullscreen\s*\{\s*padding:\s*0/)
    // 非整窗弹窗的 max-height 同样跟随实测可视高度。
    expect(mobile).toMatch(/max-height:\s*calc\(var\(--ui-dialog-vh,\s*100dvh\) - 16px\)/)
    expect(css).toMatch(/\.ui-overlay\s*\{[^}]*overflow:\s*hidden/)
  })

  it('键盘弹起：overlay 钉到 visual viewport（footer 留在键盘上方）', async () => {
    const viewport = stubVisualViewport({ height: 800 })
    const wrapper = mount(UiDialog, {
      props: { modelValue: true, title: '创建新会话', fullscreen: true },
      slots: { default: '<input id="field" />', footer: '<button>创建</button>' },
      attachTo: document.body,
    })
    await nextTick()
    const overlay = () => wrapper.get('.ui-dialog-overlay')
    expect(overlay().attributes('style')).toContain('height: 800px')

    // 键盘弹起：只剩 420px 可视高度，且被顶下去 24px（iOS 会连带滚动可视视口）。
    viewport.set({ height: 420, offsetTop: 24 })
    await sleep(30)
    const style = overlay().attributes('style') ?? ''
    expect(style).toContain('height: 420px')
    expect(style).toContain('top: 24px')
    expect(style).toContain('--ui-dialog-vh: 420px')
    wrapper.unmount()
    viewport.restore()
  })

  it('键盘弹起：把聚焦控件滚回可视区（iOS 不会替弹窗正文滚动）', async () => {
    const viewport = stubVisualViewport({ height: 800 })
    const wrapper = mount(UiDialog, {
      props: { modelValue: true, title: '创建新会话', fullscreen: true },
      slots: { default: '<div style="overflow-y: auto"><input id="field" /></div>' },
      attachTo: document.body,
    })
    await nextTick()
    const field = wrapper.get('#field').element as HTMLElement
    field.focus()
    vi.mocked(revealInScrollContainer).mockClear()

    viewport.set({ height: 420 })
    await sleep(30)
    expect(vi.mocked(revealInScrollContainer).mock.calls.at(-1)?.[0]).toBe(field)
    wrapper.unmount()
    viewport.restore()
  })

  it('双指缩放时不接管高度（弹窗不该跟着缩放一起缩）', async () => {
    const viewport = stubVisualViewport({ height: 800 })
    const wrapper = mount(UiDialog, {
      props: { modelValue: true, title: 'Zoom', fullscreen: true },
      slots: { default: '<p>body</p>' },
      attachTo: document.body,
    })
    await nextTick()
    viewport.set({ height: 400, scale: 2 })
    await sleep(30)
    expect(wrapper.get('.ui-dialog-overlay').attributes('style') ?? '').not.toContain('height: 400px')
    wrapper.unmount()
    viewport.restore()
  })

  it('renders a labelled modal and closes on Escape with focus restored', async () => {
    const opener = document.createElement('button')
    document.body.append(opener)
    opener.focus()
    const wrapper = mount(UiDialog, {
      props: { modelValue: true, title: 'Settings' },
      slots: { default: '<button id="inside">Inside</button>' },
      attachTo: document.body,
    })
    await nextTick()
    const dialog = wrapper.find('[role="dialog"]')
    expect(dialog.attributes('aria-modal')).toBe('true')
    expect(dialog.attributes('aria-label')).toBe('Settings')
    expect(wrapper.element.contains(document.activeElement)).toBe(true)
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Close dialog')
    await dialog.trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
    await wrapper.setProps({ modelValue: false })
    expect(document.activeElement).toBe(opener)
    wrapper.unmount()
    opener.remove()
  })

  it('traps Tab/Shift+Tab and honours disabled modal clicks', async () => {
    const wrapper = mount(UiDialog, {
      props: { modelValue: true, closeOnClickModal: false },
      slots: { default: '<button id="first">first</button><button id="last">last</button>' },
      attachTo: document.body,
    })
    await nextTick()
    const dialog = wrapper.find('[role="dialog"]')
    const last = document.querySelector<HTMLElement>('#last')
    last?.focus()
    let prevented = false
    await dialog.trigger('keydown', { key: 'Tab', preventDefault: () => (prevented = true) })
    expect(prevented).toBe(true)
    expect(document.activeElement?.id).toBe('first')
    await dialog.trigger('keydown', { key: 'Tab', shiftKey: true })
    expect(document.activeElement?.id).toBe('last')
    await wrapper.find('.ui-dialog-overlay').trigger('mousedown')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })
})

describe('UiDrawer', () => {
  it('supports beforeClose and return focus', async () => {
    let done: (() => void) | undefined
    const wrapper = mount(UiDrawer, {
      props: { modelValue: true, title: 'Details', beforeClose: (fn: () => void) => (done = fn) },
      slots: { default: '<button>close me</button>' },
      attachTo: document.body,
    })
    await nextTick()
    expect(wrapper.find('[role="dialog"]').attributes('aria-label')).toBe('Details')
    await wrapper.find('button').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    done?.()
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
    wrapper.unmount()
  })

  it('placement: 默认右侧，left 时贴左侧停靠', () => {
    const right = mount(UiDrawer, { props: { modelValue: true, title: 'R' }, attachTo: document.body })
    expect(right.find('.ui-drawer-overlay').classes()).toContain('ui-drawer-overlay--right')
    expect(right.find('.ui-drawer--right').exists()).toBe(true)
    right.unmount()

    const left = mount(UiDrawer, {
      props: { modelValue: true, title: 'L', placement: 'left' },
      attachTo: document.body,
    })
    expect(left.find('.ui-drawer-overlay').classes()).toContain('ui-drawer-overlay--left')
    expect(left.find('.ui-drawer--left').exists()).toBe(true)
    expect(left.find('.ui-drawer-overlay').attributes('data-placement')).toBe('left')
    left.unmount()
  })

  /**
   * 回归（VS Code webview / 手机上的 task/job 详情页）：
   * 宽度曾是内联 `style="width: 50%"`，任何窄容器都只能拿到一半宽度（400px 面板 → 200px），
   * 且无法用媒体查询覆盖。现在宽度走 `--ui-drawer-size` 自定义属性 + 窄屏整宽规则。
   */
  it('drives width through a custom property and goes full width on narrow panels', () => {
    const wrapper = mount(UiDrawer, {
      props: { modelValue: true, title: 'Task', size: 'min(50%, 720px)' },
      attachTo: document.body,
    })
    const panel = wrapper.find('.ui-drawer')
    const style = panel.attributes('style') ?? ''
    expect(style).toContain('--ui-drawer-size: min(50%, 720px)')
    // 不再写死内联 width，否则媒体查询无法覆盖（会需要 !important）。
    expect(style).not.toMatch(/(?:^|;)\s*width\s*:/)
    wrapper.unmount()

    const css = readFileSync(resolve(process.cwd(), 'src/primitives/overlay/UiDrawer.vue'), 'utf8')
    expect(css).toMatch(/width:\s*var\(--ui-drawer-size/)
    const narrow = /@media\s*\(max-width:\s*640px\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ''
    expect(narrow).toMatch(/width:\s*100%/)
    expect(css).not.toContain('!important')
  })

  /**
   * 回归（移动端「整页」抽屉）：不锁 body 时底层列表能在整页之下继续滚动
   * （iOS 还会带动地址栏、overscroll 穿透），观感变成「浮层压着可滚动页面」。
   */
  it('locks page scroll while open and restores it on close', async () => {
    document.body.style.overflow = ''
    const wrapper = mount(UiDrawer, {
      props: { modelValue: true, title: 'Task' },
      slots: { default: '<button>inside</button>' },
      attachTo: document.body,
    })
    await nextTick()
    expect(document.body.style.overflow).toBe('hidden')

    await wrapper.setProps({ modelValue: false })
    await nextTick()
    expect(document.body.style.overflow).toBe('')
    wrapper.unmount()
  })

  it('keeps the scroll lock until the last nested drawer closes', async () => {
    document.body.style.overflow = ''
    const outer = mount(UiDrawer, { props: { modelValue: true, title: 'Outer' }, attachTo: document.body })
    const inner = mount(UiDrawer, { props: { modelValue: true, title: 'Inner' }, attachTo: document.body })
    await nextTick()
    expect(document.body.style.overflow).toBe('hidden')

    await inner.setProps({ modelValue: false })
    expect(document.body.style.overflow).toBe('hidden')

    await outer.setProps({ modelValue: false })
    expect(document.body.style.overflow).toBe('')
    inner.unmount()
    outer.unmount()
  })

  it('releases the scroll lock when an open drawer is unmounted', async () => {
    document.body.style.overflow = ''
    const wrapper = mount(UiDrawer, { props: { modelValue: true, title: 'Gone' }, attachTo: document.body })
    await nextTick()
    expect(document.body.style.overflow).toBe('hidden')
    wrapper.unmount()
    expect(document.body.style.overflow).toBe('')
  })

  it('sizes to the dynamic viewport (100dvh) so mobile toolbars do not clip it', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/primitives/overlay/UiDrawer.vue'), 'utf8')
    expect(css).toMatch(/height:\s*100dvh/)
    // 不支持 dvh 的宿主仍有回退，且 overlay 裁掉溢出高度。
    expect(css).toMatch(/height:\s*100%;\s*\n\s*height:\s*100dvh;/)
    const overlay = /\.ui-drawer-overlay\s*\{([\s\S]*?)\}/.exec(css)?.[1] ?? ''
    expect(overlay).toMatch(/overflow:\s*hidden/)
  })
})

describe('UiTooltip', () => {
  it('shows on hover/focus, respects disabled and Escape', async () => {
    vi.useFakeTimers()
    const wrapper = mount(UiTooltip, { props: { content: 'Hint', placement: 'top', showAfter: 100 } })
    await wrapper.trigger('mouseenter')
    expect(wrapper.find('[role="tooltip"]').exists()).toBe(false)
    vi.advanceTimersByTime(100)
    await nextTick()
    expect(wrapper.find('[role="tooltip"]').text()).toBe('Hint')
    await wrapper.trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('[role="tooltip"]').exists()).toBe(false)

    const disabled = mount(UiTooltip, { props: { content: 'No', disabled: true } })
    await disabled.trigger('mouseenter')
    vi.advanceTimersByTime(500)
    await nextTick()
    expect(disabled.find('[role="tooltip"]').exists()).toBe(false)
    disabled.unmount()
    wrapper.unmount()
    vi.useRealTimers()
  })
})

describe('UiDropdown', () => {
  it('emits command from menu items and supports keyboard open/close', async () => {
    const wrapper = mount(UiDropdown, {
      props: { trigger: 'click' },
      slots: {
        default: '<button>open</button>',
        dropdown: `
          <UiDropdownMenu>
            <UiDropdownItem command="edit">Edit</UiDropdownItem>
            <UiDropdownItem command="delete" disabled>Delete</UiDropdownItem>
            <UiDropdownItem command="copy" divided>Copy</UiDropdownItem>
          </UiDropdownMenu>`,
      },
      global: { components: { UiDropdownMenu, UiDropdownItem } },
    })
    await wrapper.find('button').trigger('click')
    expect(wrapper.find('[role="menu"]').isVisible()).toBe(true)
    const items = wrapper.findAll('[role="menuitem"]')
    expect(items).toHaveLength(3)
    expect(items[1]?.attributes('aria-disabled')).toBe('true')
    await items[0]?.trigger('click')
    expect(wrapper.emitted('command')?.[0]).toEqual(['edit'])
    expect(wrapper.find('[role="menu"]').attributes('style')).toContain('display: none')
    await wrapper.trigger('keydown', { key: 'ArrowDown' })
    expect(wrapper.find('[role="menu"]').attributes('style')).not.toContain('display: none')
    await wrapper.trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('[role="menu"]').attributes('style')).toContain('display: none')
  })
})

describe('UiToast / UiConfirm', () => {
  beforeEach(() => {
    toastItems.splice(0)
    confirmRequests.splice(0)
    vi.useRealTimers()
  })

  it('renders toast types and dismisses them', async () => {
    const wrapper = mount(UiToastHost)
    showToast({ message: 'Saved', type: 'success', duration: 0 })
    showToast({ message: 'Failed', type: 'error', duration: 0 })
    await nextTick()
    const toasts = wrapper.findAll('[role="status"]')
    expect(toasts).toHaveLength(2)
    expect(toasts[0]?.classes()).toContain('ui-toast--success')
    expect(toasts[1]?.attributes('aria-live')).toBe('assertive')
    await toasts[0]?.find('button').trigger('click')
    expect(wrapper.findAll('[role="status"]')).toHaveLength(1)
  })

  it('defaults to Chinese labels so confirm dialogs match the app language', async () => {
    const wrapper = mount(UiConfirmHost, { attachTo: document.body })
    const accepted = confirm('确定要删除吗？')
    await nextTick()
    const labels = wrapper.findAll('button').map((button) => button.text())
    expect(labels).toEqual(['取消', '确定'])
    expect(wrapper.find('[role="alertdialog"]').attributes('aria-label')).toBe('确认')
    await wrapper.findAll('button')[1]?.trigger('click')
    await expect(accepted).resolves.toBe(true)
    wrapper.unmount()
  })

  it('resolves confirm promises on accept, cancel and Escape', async () => {
    const wrapper = mount(UiConfirmHost, { attachTo: document.body })
    const accepted = confirm('Continue?', 'Question')
    await nextTick()
    expect(wrapper.find('[role="alertdialog"]').attributes('aria-label')).toBe('Question')
    await wrapper.findAll('button')[1]?.trigger('click')
    await expect(accepted).resolves.toBe(true)

    const rejected = confirm('Delete?')
    await nextTick()
    await wrapper.find('[role="alertdialog"]').trigger('keydown', { key: 'Escape' })
    await expect(rejected).resolves.toBe(false)
    wrapper.unmount()
  })
})
