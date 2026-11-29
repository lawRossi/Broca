// C04: `request_resolved` closes the dialog matching request_id and settles its
// callback exactly once. Late/duplicate broadcasts and turn_end fallbacks are
// idempotent; unrelated request ids never close an open dialog.
import { describe, expect, it, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import type { Message } from '@broca/protocol'
import { createTestPlatform } from './testPlatform.ts'
import type { TestPlatform } from './testPlatform.ts'
import { usePermissionStore } from './permission.ts'

function message(type: string, requestId: string, extra: Record<string, unknown> = {}): Message {
  return {
    message_id: `m-${requestId}`,
    message_type: type as Message['message_type'],
    timestamp: new Date().toISOString(),
    role: 'system',
    data: { request_id: requestId, ...extra },
  }
}

describe('C04 request_resolved closes permission dialog; callback once', () => {
  let ctx: TestPlatform

  beforeEach(() => {
    resetPlatformForTests()
    setActivePinia(createPinia())
    ctx = createTestPlatform()
    providePlatform(ctx)
  })

  it('registers a request_resolved handler', () => {
    usePermissionStore()
    expect(ctx.handlers('request_resolved').size).toBe(1)
  })

  it('agent_query dialog closes and callback runs once for a duplicate broadcast', () => {
    const store = usePermissionStore()
    store.onAgentQuery(message('agent_query', 'q-1', { question: 'Pick one', resolved_type: 'agent_query' }))
    expect(store.agentQueryDialog.visible).toBe(true)
    expect(store.agentQueryDialog.requestId).toBe('q-1')

    let calls = 0
    store.registerCallback('q-1', () => {
      calls += 1
    })
    const resolved = message('request_resolved', 'q-1', { resolved_type: 'agent_query' })
    ctx.emitEvent('request_resolved', resolved)
    ctx.emitEvent('request_resolved', resolved)

    expect(store.agentQueryDialog.visible).toBe(false)
    expect(store.agentQueryDialog.requestId).toBeUndefined()
    expect(calls).toBe(1)
  })

  it('request_resolved for a different requestId does not close an open permission dialog', () => {
    const store = usePermissionStore()
    store.onPermissionRequest(
      message('permission_request', 'req-1', { message: 'allow?', resolved_type: 'permission' }),
    )
    ctx.emitEvent('request_resolved', message('request_resolved', 'req-OTHER', { resolved_type: 'permission' }))
    expect(store.permissionDialog.visible).toBe(true)
    ctx.emitEvent('request_resolved', message('request_resolved', 'req-1', { resolved_type: 'permission' }))
    expect(store.permissionDialog.visible).toBe(false)
  })

  it('turn_end fallback and request_resolved do not double-settle', () => {
    const store = usePermissionStore()
    const request = { ...message('permission_request', 'req-2', { message: 'allow?' }), turn_id: 'turn-1' } as Message
    store.onPermissionRequest(request)
    let calls = 0
    store.registerCallback('req-2', () => {
      calls += 1
    })
    store.closeDialogsForTurn('turn-1')
    expect(store.permissionDialog.visible).toBe(false)
    ctx.emitEvent('request_resolved', message('request_resolved', 'req-2', { resolved_type: 'permission' }))
    expect(calls).toBe(1)
  })
})
