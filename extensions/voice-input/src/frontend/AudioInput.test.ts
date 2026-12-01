/**
 * `AudioInput` 的可见性 / 交互契约。
 *
 * 这批用例是「迁移不许降级 UX」的证据：按钮始终渲染、不可用给原因、错误可关闭、
 * 卸载即释放采集（否则浏览器麦克风常亮）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { AsrAdapter, AsrAdapterEvent } from '@broca/features'
import AudioInput from './AudioInput.vue'
import { configureAudioInput, resetAudioInputRuntime } from './runtime.ts'

interface FakeAdapter extends AsrAdapter {
  /** 测试辅助：模拟宿主/服务端推事件。 */
  emit(event: AsrAdapterEvent): void
  handler: ((event: AsrAdapterEvent) => void) | null
  /** 退订（detach）被调用了几次 —— 只允许在卸载时发生。 */
  detachCalls: number
}

function makeAdapter({ supported = true } = {}): FakeAdapter {
  let handler: ((event: AsrAdapterEvent) => void) | null = null
  const adapter: FakeAdapter = {
    supported,
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    detachCalls: 0,
    onEvent(sink) {
      handler = sink
      adapter.handler = sink
      return () => {
        adapter.detachCalls += 1
        handler = null
        adapter.handler = null
      }
    },
    get handler() {
      return handler
    },
    set handler(value: ((event: AsrAdapterEvent) => void) | null) {
      handler = value
    },
    emit(event) {
      handler?.(event)
    },
  }
  return adapter
}

function mountInput(adapter: FakeAdapter, props: Record<string, unknown> = {}) {
  configureAudioInput({ platform: { hostBridge: { asr: adapter } } })
  return mount(AudioInput, { props })
}

const button = (wrapper: ReturnType<typeof mount>) => wrapper.find('[data-testid="voice-button"]')
const status = (wrapper: ReturnType<typeof mount>) => wrapper.find('[data-testid="voice-status"]')

describe('AudioInput', () => {
  let adapter: FakeAdapter

  beforeEach(() => {
    adapter = makeAdapter()
  })

  afterEach(() => {
    resetAudioInputRuntime()
  })

  it('clicking the mic starts recording and shows the partial transcript', async () => {
    const wrapper = mountInput(adapter)

    expect(status(wrapper).exists()).toBe(false)
    await button(wrapper).trigger('click')

    expect(adapter.start).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('recording')).toEqual([[true]])
    expect(status(wrapper).text()).toContain('正在聆听')

    adapter.emit({ type: 'partial', text: '你好' })
    await wrapper.vm.$nextTick()
    expect(status(wrapper).text()).toContain('你好')
  })

  it('a final segment is emitted as text and clears the preview', async () => {
    const wrapper = mountInput(adapter)
    await button(wrapper).trigger('click')
    adapter.emit({ type: 'partial', text: '你好' })
    adapter.emit({ type: 'final', text: '你好世界' })
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('text')).toEqual([['你好世界']])
    expect(status(wrapper).text()).not.toContain('你好世界')
  })

  it('commitAndStop flushes the pending partial before releasing capture', async () => {
    const wrapper = mountInput(adapter)
    await button(wrapper).trigger('click')
    adapter.emit({ type: 'partial', text: '残句' })

    await (wrapper.vm as unknown as { commitAndStop(): Promise<void> }).commitAndStop()

    expect(wrapper.emitted('text')).toEqual([['残句']])
    expect(adapter.stop).toHaveBeenCalledTimes(1)
  })

  /**
   * 回归（用户报障）：首次点击能识别；手动停止后浏览器 tab 仍显示录音，且**第二次点击
   * 识别不出任何字**。
   *
   * 根因一（本用例锁定）：`stop()` 曾经顺手调用了 `adapter.onEvent()` 的 detach —— 那是
   * 「永久退订」，Web 适配器的 `handler` 被置 null 后 `forward()` 直接丢弃所有服务端事件，
   * 于是第二次录音只剩「正在聆听…」。
   */
  it('a second recording session still receives recognition results', async () => {
    const wrapper = mountInput(adapter)

    await button(wrapper).trigger('click')
    adapter.emit({ type: 'final', text: '第一次' })
    await button(wrapper).trigger('click') // 停止录音
    await flushPromises()

    expect(adapter.stop).toHaveBeenCalledTimes(1)
    expect(adapter.handler).not.toBeNull()

    await button(wrapper).trigger('click') // 第二次录音
    await flushPromises()
    expect(adapter.start).toHaveBeenCalledTimes(2)

    adapter.emit({ type: 'partial', text: '第' })
    adapter.emit({ type: 'final', text: '第二次' })
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('text')).toEqual([['第一次'], ['第二次']])
  })

  it('unsubscribes from the adapter only on unmount, never on stop', async () => {
    const wrapper = mountInput(adapter)

    await button(wrapper).trigger('click')
    await button(wrapper).trigger('click') // 停止录音
    await flushPromises()
    expect(adapter.detachCalls).toBe(0)

    wrapper.unmount()
    await flushPromises()
    expect(adapter.detachCalls).toBe(1)
  })

  it('an ASR error releases the capture and the next click starts a fresh session', async () => {
    const wrapper = mountInput(adapter)
    await button(wrapper).trigger('click')

    adapter.emit({ type: 'error', error: 'ASR 连接已断开' })
    await flushPromises()

    // 链路已断 → 采集必须一起释放，否则麦克风常亮且下次 start 会被 `started` 判据挡住。
    expect(adapter.stop).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('recording')?.at(-1)).toEqual([false])

    await button(wrapper).trigger('click')
    await flushPromises()
    expect(adapter.start).toHaveBeenCalledTimes(2)

    adapter.emit({ type: 'final', text: '再说一次' })
    expect(wrapper.emitted('text')).toEqual([['再说一次']])
  })

  it('unmount during an in-flight start releases the capture that just opened', async () => {
    let resolveStart: (() => void) | undefined
    adapter.start = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveStart = resolve
        }),
    )
    const wrapper = mountInput(adapter)

    await button(wrapper).trigger('click') // 卡在权限弹窗
    wrapper.unmount()
    resolveStart?.()
    await flushPromises()

    // 采集是在卸载之后才打开的：必须还回去，否则麦克风一直亮着。
    expect(adapter.stop).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('recording')).toBeUndefined()
  })

  it('stops capture when unmounted mid-recording', async () => {
    const wrapper = mountInput(adapter)
    await button(wrapper).trigger('click')
    expect(adapter.start).toHaveBeenCalledTimes(1)

    wrapper.unmount()
    await Promise.resolve()

    // 恰好一次：卸载路径不许重复释放（否则 audioContext.close() 会二次调用）。
    expect(adapter.stop).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('text')).toBeUndefined()
  })

  it('does not emit text after unmount', async () => {
    const wrapper = mountInput(adapter)
    await button(wrapper).trigger('click')
    const sink = adapter.handler
    wrapper.unmount()

    sink?.({ type: 'final', text: '迟到的结果' })

    expect(wrapper.emitted('text')).toBeUndefined()
  })

  it('unsupported renders disabled button with reason', () => {
    const unsupported = makeAdapter({ supported: false })
    const wrapper = mountInput(unsupported)

    expect(button(wrapper).exists()).toBe(true)
    expect(button(wrapper).attributes('disabled')).toBeDefined()
    expect(button(wrapper).attributes('title')).toContain('不支持语音输入')
  })

  it('disabled when runner is not alive', () => {
    const wrapper = mountInput(adapter, { runnerAlive: false })

    expect(button(wrapper).attributes('disabled')).toBeDefined()
    expect(button(wrapper).attributes('title')).toBe('进程未运行')
  })

  it('disabled when the parent marks the input disabled (busy)', () => {
    const wrapper = mountInput(adapter, { disabled: true })

    expect(button(wrapper).attributes('disabled')).toBeDefined()
    expect(button(wrapper).attributes('title')).toBe('点击开始语音输入')
  })

  it('error banner dismisses', async () => {
    const wrapper = mountInput(adapter)
    await button(wrapper).trigger('click')

    adapter.emit({ type: 'error', error: '麦克风权限被拒绝' })
    await wrapper.vm.$nextTick()

    const banner = status(wrapper)
    expect(banner.exists()).toBe(true)
    expect(banner.find('[role="alert"]').text()).toBe('麦克风权限被拒绝')
    expect(wrapper.emitted('recording')?.at(-1)).toEqual([false])

    await banner.find('.broca-audio-input__clear').trigger('click')
    expect(status(wrapper).exists()).toBe(false)
  })

  it('host-declared audio support false disables the button with a reason', async () => {
    const wrapper = mountInput(adapter)
    adapter.emit({ type: 'voiceInputSupported', supported: false })
    await wrapper.vm.$nextTick()

    expect(button(wrapper).attributes('disabled')).toBeDefined()
    expect(button(wrapper).attributes('title')).toBe('当前环境不支持语音输入（未检测到可用音频采集）')
  })

  it('voiceInputStopped flushes the residual partial (VS Code host stops capture)', async () => {
    const wrapper = mountInput(adapter)
    await button(wrapper).trigger('click')
    adapter.emit({ type: 'partial', text: '还没说完' })

    adapter.emit({ type: 'voiceInputStopped' })
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('text')).toEqual([['还没说完']])
    expect(wrapper.emitted('recording')?.at(-1)).toEqual([false])
  })
})
