// R3.5 / D9: `sendUndo` / `sendRedo` had no coverage at all, so I08 ("撤销/重做")
// could only be judged from a message-action rendering test. These two cases pin the
// uplink channel *name* and the payload frame, which is what the extension host reads.
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { providePlatform, resetPlatformForTests, webViewToExtensionChannels } from '@broca/protocol'
import { createRealtimeSlice } from './realtimeSlice.ts'
import { createTestPlatform } from './testPlatform.ts'
import type { TestPlatform } from './testPlatform.ts'

describe('realtime slice undo/redo uplink', () => {
  let ctx: TestPlatform

  beforeEach(() => {
    resetPlatformForTests()
    setActivePinia(createPinia())
    ctx = createTestPlatform()
    providePlatform(ctx)
  })

  it('sendUndo emits the protocol `undo` channel with the turn payload', async () => {
    const emit = vi.spyOn(ctx.realtime, 'emit')
    const realtime = createRealtimeSlice()

    await realtime.sendUndo({ targetMessageId: 'msg-7', level: 'turn', subscription: 'session-1', receiverId: 'ext-1' })

    expect(webViewToExtensionChannels.undo.name).toBe('undo')
    expect(emit).toHaveBeenCalledTimes(1)
    expect(emit).toHaveBeenCalledWith('undo', {
      targetMessageId: 'msg-7',
      level: 'turn',
      subscription: 'session-1',
      receiverId: 'ext-1',
    })
  })

  it('sendRedo emits the protocol `redo` channel and keeps omitted fields absent', async () => {
    const emit = vi.spyOn(ctx.realtime, 'emit')
    const realtime = createRealtimeSlice()

    await realtime.sendRedo({ receiverId: 'ext-1' })
    await realtime.sendUndo({ level: 'step' })

    expect(webViewToExtensionChannels.redo.name).toBe('redo')
    expect(emit.mock.calls.map(([channel]) => channel)).toEqual(['redo', 'undo'])
    // Spread-only frames: no `targetMessageId: undefined` leaking into the wire payload.
    expect(emit.mock.calls[0]?.[1]).toStrictEqual({ receiverId: 'ext-1' })
    expect(emit.mock.calls[1]?.[1]).toStrictEqual({ level: 'step' })
  })

  it('a transport failure is surfaced once through feedback and does not throw', async () => {
    vi.spyOn(ctx.realtime, 'emit').mockRejectedValueOnce(new Error('socket closed'))
    const error = vi.spyOn(ctx.feedback, 'error')
    const realtime = createRealtimeSlice()

    await expect(realtime.sendUndo({ targetMessageId: 'msg-7' })).resolves.toBeUndefined()
    expect(error).toHaveBeenCalledTimes(1)
    expect(error.mock.calls[0]?.[0]).toContain('socket closed')
  })
})
