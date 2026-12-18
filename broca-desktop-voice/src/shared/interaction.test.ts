import { describe, expect, it } from 'vitest'
import {
  activeRequest,
  buildPermissionResponseMessage,
  buildUserAnswerMessage,
  classifyPermissionSpeech,
  dialogExpiryMs,
  enqueueRequest,
  GENERAL_PERMISSION_CHOICES,
  parseAgentQuery,
  parsePermissionRequest,
  parseRequestResolved,
  permissionChoices,
  removeRequest,
  removeRequestsByAgent,
  requestAnnouncement,
  TOOL_PERMISSION_CHOICES,
  type PendingAskUser,
  type PendingPermission,
} from './interaction'

const base = { message_id: 'm1', sender_id: 'agent-1', subscription: 'sess-1', turn_id: 'turn-1' }

describe('interaction · 入站解析', () => {
  it('解析 agent_query（question/options/request_id/timeout/sender）', () => {
    const req = parseAgentQuery({
      ...base,
      message_type: 'agent_query',
      content: '你要选哪个？',
      data: {
        request_id: 'q-1',
        question: '你要选哪个？',
        options: [{ name: '方案 A', description: '最快' }, { name: '方案 B' }],
        timeout: 300,
      },
    })
    expect(req).not.toBeNull()
    expect(req).toMatchObject({
      kind: 'ask',
      requestId: 'q-1',
      agentId: 'agent-1',
      turnId: 'turn-1',
      question: '你要选哪个？',
      timeout: 300,
    })
    expect(req!.options).toEqual([
      { name: '方案 A', description: '最快' },
      { name: '方案 B', description: '' },
    ])
  })

  it('agent_query 缺 request_id / sender_id → null', () => {
    expect(parseAgentQuery({ ...base, data: { question: 'x' } })).toBeNull()
    expect(
      parseAgentQuery({ message_type: 'agent_query', data: { request_id: 'q-1', question: 'x' } }),
    ).toBeNull()
  })

  it('agent_query 问题文本缺 data.question 时用 content 兜底', () => {
    const req = parseAgentQuery({
      ...base,
      content: '问题正文',
      data: { request_id: 'q-2' },
    })
    expect(req?.question).toBe('问题正文')
    expect(req?.options).toEqual([])
  })

  it('解析 permission_request（tool / general 归一）', () => {
    const tool = parsePermissionRequest({
      ...base,
      message_type: 'permission_request',
      data: { request_id: 'p-1', message: '工具 bash 需要你授权。', request_type: 'tool' },
    })
    expect(tool).toMatchObject({
      kind: 'permission',
      requestId: 'p-1',
      agentId: 'agent-1',
      message: '工具 bash 需要你授权。',
      requestType: 'tool',
    })
    const general = parsePermissionRequest({
      ...base,
      data: { request_id: 'p-2', message: '请授权', request_type: 'general' },
    })
    expect(general?.requestType).toBe('general')
    // 未知 request_type 一律归一为 general
    const unknown = parsePermissionRequest({
      ...base,
      data: { request_id: 'p-3', message: '请授权', request_type: 'weird' },
    })
    expect(unknown?.requestType).toBe('general')
  })

  it('permission_request 缺 request_id → null', () => {
    expect(parsePermissionRequest({ ...base, data: { message: 'x' } })).toBeNull()
  })

  it('解析 request_resolved 广播', () => {
    expect(
      parseRequestResolved({
        message_type: 'request_resolved',
        sender_id: 'server',
        data: { request_id: 'r-1', resolved_type: 'permission' },
      }),
    ).toEqual({ requestId: 'r-1', resolvedType: 'permission' })
    expect(parseRequestResolved({ data: {} })).toBeNull()
  })
})

describe('interaction · 回执消息构造', () => {
  it('user_answer 携带 answer + request_id，receiver_id=agent_id', () => {
    const msg = buildUserAnswerMessage({
      messageId: 'm-1',
      timestamp: '2026-01-01T00:00:00.000Z',
      senderId: 'client-1',
      receiverId: 'agent-1',
      subscription: 'sess-1',
      requestId: 'q-1',
      answer: '方案 A',
    })
    expect(msg).toMatchObject({
      message_type: 'user_answer',
      role: 'system',
      sender_id: 'client-1',
      receiver_id: 'agent-1',
      subscription: 'sess-1',
      data: { answer: '方案 A', request_id: 'q-1' },
    })
    expect((msg.data as Record<string, unknown>).session_action).toBeUndefined()
  })

  it('permission_response 携带 granted + request_id；有 sessionAction 才写 session_action', () => {
    const once = buildPermissionResponseMessage({
      messageId: 'm-2',
      timestamp: 't',
      senderId: 'client-1',
      receiverId: 'agent-1',
      subscription: 'sess-1',
      requestId: 'p-1',
      granted: true,
    })
    expect(once.data).toEqual({ granted: true, request_id: 'p-1' })

    const sessionAllow = buildPermissionResponseMessage({
      messageId: 'm-3',
      timestamp: 't',
      senderId: 'client-1',
      receiverId: 'agent-1',
      subscription: 'sess-1',
      requestId: 'p-4',
      granted: true,
      sessionAction: 'allow',
    })
    expect(sessionAllow.data).toEqual({
      granted: true,
      request_id: 'p-4',
      session_action: 'allow',
    })
  })
})

describe('interaction · 队列操作（按 request_id 幂等）', () => {
  const ask: PendingAskUser = {
    kind: 'ask',
    requestId: 'q-1',
    agentId: 'a',
    question: 'Q',
    options: [],
  }
  const perm: PendingPermission = {
    kind: 'permission',
    requestId: 'p-1',
    agentId: 'a',
    message: 'M',
    requestType: 'tool',
  }

  it('同 request_id 重复入队忽略', () => {
    const q1 = enqueueRequest([], ask)
    const q2 = enqueueRequest(q1, { ...ask })
    expect(q2).toBe(q1)
    expect(q2).toHaveLength(1)
  })

  it('FIFO：activeRequest 取队首；removeRequest 按 request_id', () => {
    const q = enqueueRequest(enqueueRequest([], ask), perm)
    expect(activeRequest(q)?.requestId).toBe('q-1')
    const after = removeRequest(q, 'q-1')
    expect(after.map((r) => r.requestId)).toEqual(['p-1'])
    expect(activeRequest([])).toBeNull()
  })

  it('removeRequestsByAgent 只清该 agent 的请求，不动其它 agent', () => {
    const askOther: PendingAskUser = { ...ask, requestId: 'q-2', agentId: 'b' }
    const q = enqueueRequest(enqueueRequest(enqueueRequest([], ask), perm), askOther)
    // 清 agent 'a'（ask q-1 + perm p-1）→ 只剩 agent 'b' 的 q-2
    const afterA = removeRequestsByAgent(q, 'a')
    expect(afterA.map((r) => r.requestId)).toEqual(['q-2'])
    // 清 agent 'b' → 空
    expect(removeRequestsByAgent(afterA, 'b')).toEqual([])
    // 不存在的 agent → 原样
    const noop = removeRequestsByAgent(q, 'zzz')
    expect(noop).toHaveLength(3)
  })

  it('dialogExpiryMs = (timeout + 5) * 1000，缺省 300s', () => {
    expect(dialogExpiryMs(90)).toBe(95_000)
    expect(dialogExpiryMs(undefined)).toBe(305_000)
    expect(dialogExpiryMs(0)).toBe(305_000)
  })
})

describe('interaction · 权限选项对齐 Web', () => {
  it('tool 四选一；general 二选一', () => {
    expect(permissionChoices('tool')).toBe(TOOL_PERMISSION_CHOICES)
    expect(permissionChoices('general')).toBe(GENERAL_PERMISSION_CHOICES)
    expect(TOOL_PERMISSION_CHOICES.map((c) => [c.granted, c.sessionAction])).toEqual([
      [false, 'forbid'],
      [false, undefined],
      [true, undefined],
      [true, 'allow'],
    ])
    expect(GENERAL_PERMISSION_CHOICES.map((c) => c.granted)).toEqual([false, true])
  })
})

describe('interaction · 语音权限回答归一', () => {
  it('允许 / 拒绝 / 没听清', () => {
    expect(classifyPermissionSpeech('允许')).toBe('grant')
    expect(classifyPermissionSpeech('可以，允许执行')).toBe('grant')
    expect(classifyPermissionSpeech('好的')).toBe('grant')
    expect(classifyPermissionSpeech('OK')).toBe('grant')
    expect(classifyPermissionSpeech('拒绝')).toBe('deny')
    expect(classifyPermissionSpeech('不允许')).toBe('deny')
    expect(classifyPermissionSpeech('不行，不要')).toBe('deny')
    expect(classifyPermissionSpeech('NO')).toBe('deny')
  })

  it('既含允许又含拒绝（如「不允许」里的「允许」）→ 先判拒绝，不误判为允许', () => {
    expect(classifyPermissionSpeech('不允许')).toBe('deny')
    expect(classifyPermissionSpeech('不好意思，我不同意')).toBe('deny')
  })

  it('无关 / 空 → null（保持弹窗，等待重答）', () => {
    expect(classifyPermissionSpeech('')).toBeNull()
    expect(classifyPermissionSpeech('今天天气怎么样')).toBeNull()
    expect(classifyPermissionSpeech('   ')).toBeNull()
  })
})

describe('interaction · TTS 朗读文案', () => {
  it('ask 有选项 → 连同选项名一起念；无选项 → 只念问题', () => {
    const req: PendingAskUser = {
      kind: 'ask',
      requestId: 'q',
      agentId: 'a',
      question: '选哪个？',
      options: [{ name: '甲', description: '' }, { name: '乙', description: '' }],
    }
    expect(requestAnnouncement(req)).toBe('选哪个？ 可选：甲，乙')
    expect(requestAnnouncement({ ...req, options: [] })).toBe('选哪个？')
  })

  it('permission → 消息 + 追问', () => {
    const req: PendingPermission = {
      kind: 'permission',
      requestId: 'p',
      agentId: 'a',
      message: '工具 bash 需要你授权。',
      requestType: 'tool',
    }
    expect(requestAnnouncement(req)).toBe('工具 bash 需要你授权。 允许还是拒绝？')
  })
})
