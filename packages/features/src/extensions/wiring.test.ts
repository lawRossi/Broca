/**
 * Task 1.3 — the extension mount points must be invisible until an extension uses them.
 *
 * `ChatWorkspace` gained two `<ExtensionSlot>`s (`header-actions` after the built-in
 * 📂 entry, `dialogs` right after the host's `<slot name="dialogs" />`). This file pins
 * both halves of that contract:
 *
 * 1. `no_contributions_keeps_dom_identical` — with nothing registered, the rendered
 *    screen is byte-identical to the pre-Task-1.3 version. The `BASELINE_TESTIDS` array
 *    was captured by dumping the same mount **with `ChatWorkspace.vue` temporarily
 *    reverted to `HEAD`**, then compared against the instrumented version
 *    (`diff` of the two `wrapper.html()` dumps: 13112 bytes, identical; the
 *    `data-testid` order is identical as well). An empty `<ExtensionSlot>` renders no
 *    element *and* no wrapper, so nothing shifts.
 * 2. A contribution actually lands where the plan says it should, and disappears again
 *    when the extension is removed — including the DOM order relative to the host's own
 *    dialogs slot.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { BrocaCapabilitiesKey } from '@broca/ui'
import { providePlatform, resetPlatformForTests, type Message, type Session } from '@broca/protocol'
import { createTestPlatform } from '../stores/testPlatform.ts'
import ChatWorkspace from '../screens/ChatWorkspace.vue'
import { BrocaExtensionsKey } from './keys'
import { createExtensionRegistry, type ExtensionRegistry } from './registry'

/**
 * `data-testid` order on the pre-Task-1.3 chat screen (dumped with `ChatWorkspace.vue`
 * reverted to `HEAD`, see the file header). Any *addition* — a wrapper element, a
 * placeholder, a reordered node — shows up as a diff here.
 */
const BASELINE_TESTIDS = [
  // `open-search` 已不在核心：Task 5.2 把 🔍 迁进 `extensions/message-search`
  // （`header-actions` 槽贡献），停用扩展时入口必须真的消失。
  'chat-workspace',
  'open-session-drawer',
  'open-settings',
  'toggle-display-mode',
  'agent-sidebar',
  'message-list',
  'list-header',
  'message-icon',
  'message-sender',
  'message-time',
  'user-message-text',
  'chat-input',
  'chat-input-textarea',
  // Phase 3：麦克风迁进 `extensions/voice-input`，本用例集没有注册 `AudioInput`
  // token，所以基线里是空占位 `voice-hidden` 而不是按钮。
  'voice-hidden',
  'send-button',
  'chat-info-sidebar',
  'info-tasks',
  'info-jobs',
  'info-refresh',
] as const

const session: Session = {
  session_id: 's-1',
  description: 'Research',
  workspace: '/tmp/a',
  created_at: '2025-01-01',
}
const message: Message = {
  message_id: 'm1',
  message_type: 'user_message',
  role: 'user',
  timestamp: '2025-01-01T00:00:00Z',
  data: { content: 'hello' },
}

const Probe = (testId: string) =>
  defineComponent({
    name: `Probe-${testId}`,
    setup: () => () => h('span', { 'data-testid': testId }, testId),
  })

function mountWorkspace(registry?: ExtensionRegistry) {
  const provide: Record<symbol, unknown> = {
    [BrocaCapabilitiesKey as symbol]: {
      has: (name: string) => ['nativeFilePicker', 'nativeAudio'].includes(name),
    },
  }
  if (registry) provide[BrocaExtensionsKey as symbol] = registry
  return mount(ChatWorkspace, {
    props: { messages: [message], session },
    global: { provide },
    slots: { dialogs: '<div data-testid="host-dialogs">host</div>' },
  })
}

function testIds(wrapper: ReturnType<typeof mountWorkspace>): string[] {
  return wrapper.findAll('[data-testid]').map((element) => element.attributes('data-testid') ?? '')
}

beforeEach(() => {
  providePlatform(createTestPlatform())
})
afterEach(() => resetPlatformForTests())

describe('ChatWorkspace extension mount points', () => {
  it('no_contributions_keeps_dom_identical', () => {
    // Case A: no extension plugin at all (the pre-Task-1.3 wiring).
    const bare = mountWorkspace()
    expect(testIds(bare)).toEqual([...BASELINE_TESTIDS, 'host-dialogs'])
    expect(bare.html()).not.toContain('extension-outlet')
    expect(bare.html()).not.toContain('broca-extension')
    const bareHtml = bare.html()

    // Case B: the plugin is installed but no extension contributed anything.
    const withRegistry = mountWorkspace(createExtensionRegistry())
    expect(testIds(withRegistry)).toEqual([...BASELINE_TESTIDS, 'host-dialogs'])
    expect(withRegistry.html()).toBe(bareHtml)

    bare.unmount()
    withRegistry.unmount()
  })

  it('renders a header-actions contribution and nothing else new', async () => {
    const registry = createExtensionRegistry()
    const wrapper = mountWorkspace(registry)
    expect(testIds(wrapper)).not.toContain('ext-header-probe')

    registry.addSlot('alpha', 'header-actions', Probe('ext-header-probe'))
    await nextTick()

    expect(testIds(wrapper).filter((id) => !BASELINE_TESTIDS.includes(id as never))).toEqual([
      'ext-header-probe',
      'host-dialogs',
    ])
    // Inside the header action row, after the built-in entries.
    const actions = wrapper.get('.broca-chat-workspace__actions')
    expect(actions.html()).toContain('ext-header-probe')

    wrapper.unmount()
  })

  it('renders a dialogs contribution right after the host dialogs slot', async () => {
    const registry = createExtensionRegistry()
    const wrapper = mountWorkspace(registry)

    registry.addSlot('alpha', 'dialogs', Probe('ext-dialogs-probe'))
    await nextTick()

    const html = wrapper.html()
    expect(html).toContain('ext-dialogs-probe')
    // Contract from the plan: the extension dialogs mount *after* `#dialogs`.
    expect(html.indexOf('host-dialogs')).toBeLessThan(html.indexOf('ext-dialogs-probe'))

    registry.removeExtension('alpha')
    await nextTick()
    expect(wrapper.html()).not.toContain('ext-dialogs-probe')

    wrapper.unmount()
  })
})
