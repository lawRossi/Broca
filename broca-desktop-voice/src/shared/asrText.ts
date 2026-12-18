/**
 * ASR 下行消息累积（纯逻辑，渲染进程安全）。
 *
 * 下行协议（后端 `WS /api/asr/stream`，见 extensions/voice-input/backend/extension.py）：
 *   { type:'status', state:'loading'|'ready'|'done' }
 *   { type:'partial', text:'...' }
 *   { type:'final',   text:'...' }
 *   { type:'error',   message:'...' }
 *
 * 非流式引擎：每段产出一个 `final`；`{type:'stop'}` 让服务端 flush 尾段并回 `status:done`。
 * 这里把一串下行消息归约成 `{ text, done, error }` —— 累加所有 `final` 文本直到 `done`。
 */

export interface AsrDownlink {
  type?: string
  text?: string
  state?: string
  message?: string
}

export interface AsrAccumulator {
  text: string
  done: boolean
  error: string | null
}

export function initialAsrAccumulator(): AsrAccumulator {
  return { text: '', done: false, error: null }
}

/** 应用一条下行消息，返回新的累加器（纯函数，不修改入参）。 */
export function applyAsrMessage(acc: AsrAccumulator, msg: AsrDownlink): AsrAccumulator {
  switch (msg.type) {
    case 'final':
      return { ...acc, text: acc.text + (msg.text ?? '') }
    case 'status':
      return msg.state === 'done' ? { ...acc, done: true } : acc
    case 'error':
      return { ...acc, error: msg.message ?? 'ASR 识别错误' }
    default:
      return acc
  }
}

/** 归约一串下行消息（便于单测 / 回放）：累加所有 final 直到 done。 */
export function collectFinalText(messages: AsrDownlink[]): AsrAccumulator {
  return messages.reduce((acc, m) => applyAsrMessage(acc, m), initialAsrAccumulator())
}
