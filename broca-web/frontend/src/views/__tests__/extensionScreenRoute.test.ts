/**
 * `/files?path=…` deep link, end to end inside Vue (Task 3.5).
 *
 * The file screen moved into `@broca/ext-file-preview`, so the host no longer renders it
 * directly — it renders `<ExtensionScreen name="files" :scope="{ path }" />` through
 * `ExtensionScreenRoute.vue`. Two things can silently break there and neither shows up in
 * the extension's own tests (it just receives `undefined`):
 *
 * 1. the route stops reading `route.query.path`;
 * 2. `:scope` stops being forwarded (or is forwarded under a different key).
 *
 * So this test asserts the value that actually arrives as a prop on the contributed
 * screen component — the same channel the pre-migration `files.view.test.ts` covered.
 */
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'

/** `?path=` of the current "URL"; reset per case through `currentQuery`. */
let currentQuery: Record<string, string | string[] | undefined> = {}

vi.mock('vue-router', () => ({
  useRoute: () => ({ query: currentQuery }),
}))

import { BrocaExtensionsKey, createExtensionRegistry } from '@broca/features'
import ExtensionScreenRoute from '../ExtensionScreenRoute.vue'

const received: Record<string, unknown>[] = []

const FilesProbe = defineComponent({
  name: 'FilesProbe',
  props: {
    path: { type: [String, Array], default: undefined },
    sessionId: { type: String, default: '' },
  },
  setup(props) {
    received.push({ path: props.path, sessionId: props.sessionId })
    return () => h('div', { 'data-testid': 'files-probe' }, String(props.path ?? ''))
  },
})

function mountRoute(query: Record<string, string | string[] | undefined>) {
  currentQuery = query
  received.length = 0
  const registry = createExtensionRegistry()
  registry.addScreen('file-preview', 'files', FilesProbe)
  return mount(ExtensionScreenRoute, {
    global: { provide: { [BrocaExtensionsKey as symbol]: registry } },
  })
}

describe('ExtensionScreenRoute — /files deep link', () => {
  it('query_path_reaches_extension_screen_scope', () => {
    const wrapper = mountRoute({ path: '/tmp/a.md' })

    expect(wrapper.find('[data-testid="files-probe"]').exists()).toBe(true)
    // The one assertion that matters: the contributed screen *received* the deep link.
    expect(received[0]).toEqual({ path: '/tmp/a.md', sessionId: '' })
  })

  /**
   * 回归：`?session_id=` 必须经同一个 `:scope` 通道到扩展，否则文件浏览页只会发
   * `listFiles({ path: '.' })`，后端回落 cwd —— 从聊天页 📂 进来看到的不是会话 workspace。
   * key 名对不上（比如写成 `session_id`）在这里会变成 `''`，扩展侧则安静地用 cwd。
   */
  it('query_session_id_reaches_extension_screen_scope', () => {
    mountRoute({ session_id: 's-1' })

    expect(received[0]).toEqual({ path: undefined, sessionId: 's-1' })
  })

  it('session_id_a_repeated_query_uses_the_first_value_and_missing_is_empty', () => {
    mountRoute({ session_id: ['s-1', 's-2'] })
    expect(received[0]).toEqual({ path: undefined, sessionId: 's-1' })

    mountRoute({})
    expect(received[0]).toEqual({ path: undefined, sessionId: '' })
  })

  it('a_missing_query_still_renders_the_screen_without_a_path', () => {
    const wrapper = mountRoute({})

    expect(wrapper.find('[data-testid="files-probe"]').exists()).toBe(true)
    expect(received[0]).toEqual({ path: undefined, sessionId: '' })
  })

  it('a_repeated_query_uses_the_first_value', () => {
    // `?path=/a.md&path=/b.md` → vue-router hands over an array; picking one (not the
    // array) keeps the extension's `path` prop a plain string.
    mountRoute({ path: ['/a.md', '/b.md'] })

    expect(received[0]).toEqual({ path: '/a.md', sessionId: '' })
  })

  it('renders the disabled placeholder when the extension contributes no screen', () => {
    currentQuery = { path: '/tmp/a.md' }
    const registry = createExtensionRegistry()
    const wrapper = mount(ExtensionScreenRoute, {
      global: { provide: { [BrocaExtensionsKey as symbol]: registry } },
    })

    expect(wrapper.find('[data-testid="extension-screen-missing"]').exists()).toBe(true)
  })
})
