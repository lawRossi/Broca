/**
 * Phase 3 — the `AudioInput` mount point is a **token**, not a prop.
 *
 * Core no longer knows how a microphone works: `ChatInput` asks the component registry
 * "is `AudioInput` registered right now?" and, if so, mounts it and appends whatever is
 * `emit('text', chunk)`-ed. Everything microphone-specific (capture, ASR client, error
 * copy) lives in `extensions/voice-input` and is tested there — the ~10 cases that used
 * to live in `chatInput.capabilities.test.ts` migrated with the implementation.
 *
 * What must still hold here, because it is core's half of the contract:
 * 1. no implementation → no mic, only a `voice-hidden` marker;
 * 2. `unregister` takes effect **without a remount** (extension disabled at runtime);
 * 3. `text` events append to the composer exactly like typed input;
 * 4. `submit()` calls `commitAndStop()` **before** anything is emitted as a send, so a
 *    half-spoken sentence is not silently dropped;
 * 5. unmount calls `commitAndStop()` *and* `stop()` — the former flushes, only the
 *    latter releases the capture device.
 */
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { BrocaRegistryKey, ComponentRegistry } from '@broca/ui'
import ChatInput from './ChatInput.vue'

/**
 * Stand-in for the real `AudioInput`. It exposes exactly the documented contract
 * (`commitAndStop` / `stop`) and nothing else, so the test cannot accidentally depend
 * on extension internals.
 */
function fakeAudioInput() {
  const commitAndStop = vi.fn(async () => {})
  const stop = vi.fn(async () => {})
  const component = defineComponent({
    name: 'FakeAudioInput',
    props: {
      disabled: { type: Boolean, default: false },
      runnerAlive: { type: Boolean, default: true },
    },
    emits: ['text', 'recording'],
    setup(_props, { emit, expose }) {
      expose({ commitAndStop, stop })
      return () =>
        h('button', {
          'data-testid': 'voice-button',
          onClick: () => emit('text', '你好'),
        })
    },
  })
  return { component, commitAndStop, stop }
}

function mountWithRegistry(registry: ComponentRegistry) {
  return mount(ChatInput, {
    global: { provide: { [BrocaRegistryKey as symbol]: registry } },
  })
}

function textareaValue(wrapper: ReturnType<typeof mountWithRegistry>): string {
  return (wrapper.find('textarea').element as HTMLTextAreaElement).value
}

// `describe` 名字带 `voiceToken` 是有意的：AC 的验证命令是 `-t "voiceToken"`。
describe('ChatInput voiceToken (AudioInput mount point)', () => {
  it('no mic without token — only the voice-hidden marker', () => {
    const wrapper = mountWithRegistry(new ComponentRegistry())

    expect(wrapper.find('[data-testid="voice-button"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="voice-hidden"]').exists()).toBe(true)
    // The rest of the input box is untouched: the mount point adds no layout.
    expect(wrapper.find('[data-testid="send-button"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('unregister removes mic without remount', async () => {
    const { component } = fakeAudioInput()
    const registry = new ComponentRegistry()
    registry.register('AudioInput', component)
    const wrapper = mountWithRegistry(registry)

    expect(wrapper.find('[data-testid="voice-button"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="voice-hidden"]').exists()).toBe(false)

    // The extension was disabled at runtime: the very same mounted component must
    // drop the mic on the next tick (no reload, no remount).
    registry.unregister('AudioInput')
    await nextTick()
    expect(wrapper.find('[data-testid="voice-button"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="voice-hidden"]').exists()).toBe(true)

    // …and come back if it is enabled again (same wrapper, still no remount).
    registry.register('AudioInput', component)
    await nextTick()
    expect(wrapper.find('[data-testid="voice-button"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('appends text emitted by the registered implementation', async () => {
    const { component } = fakeAudioInput()
    const registry = new ComponentRegistry()
    registry.register('AudioInput', component)
    const wrapper = mountWithRegistry(registry)

    await wrapper.find('[data-testid="voice-button"]').trigger('click')

    expect(textareaValue(wrapper)).toBe('你好')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['你好'])
    // A second chunk is appended, not replaced (main's `input += text`).
    await wrapper.find('[data-testid="voice-button"]').trigger('click')
    expect(textareaValue(wrapper)).toBe('你好你好')
    wrapper.unmount()
  })

  it('commitAndStop before send — residual sentence lands before the message', async () => {
    const { component, commitAndStop } = fakeAudioInput()
    const registry = new ComponentRegistry()
    registry.register('AudioInput', component)
    const wrapper = mountWithRegistry(registry)

    await wrapper.find('textarea').setValue('已经打好的字')
    // The implementation reports it is recording; core must flush before sending.
    wrapper.findComponent({ name: 'FakeAudioInput' }).vm.$emit('recording', true)
    await nextTick()

    let sentAtCommit: number | undefined
    commitAndStop.mockImplementation(async () => {
      sentAtCommit = wrapper.emitted('sendWithFiles')?.length ?? 0
    })
    await wrapper.find('[data-testid="send-button"]').trigger('click')

    expect(commitAndStop).toHaveBeenCalledOnce()
    // Ordering is the whole point: nothing had been sent yet when the flush ran.
    expect(sentAtCommit).toBe(0)
    expect(wrapper.emitted('sendWithFiles')).toHaveLength(1)
    wrapper.unmount()
  })

  it('stops capture when unmounted', () => {
    const { component, commitAndStop, stop } = fakeAudioInput()
    const registry = new ComponentRegistry()
    registry.register('AudioInput', component)
    const wrapper = mountWithRegistry(registry)
    expect(wrapper.find('[data-testid="voice-button"]').exists()).toBe(true)

    wrapper.unmount()

    // `commitAndStop` alone only flushes text; the device is released by `stop()`.
    expect(commitAndStop).toHaveBeenCalled()
    expect(stop).toHaveBeenCalled()
  })
})
