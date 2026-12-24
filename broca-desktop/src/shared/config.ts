/**
 * 配置唯一来源的类型 + 默认值 + 纯校验逻辑。
 *
 * 该文件 **不引入任何 node/electron 模块**，以便渲染进程也能安全地引用类型与
 * 校验函数（文件读写见 `src/main/configFile.ts`）。所有配置读写最终都落到
 * `~/.broca/desktop/config.json` 这一份（G6/F4）。
 */

export type SendMode = 'auto' | 'enter'

export interface VoiceConfig {
  backend: {
    restUrl: string
    socketUrl: string
  }
  selection: {
    sessionId?: string
    agentId?: string
  }
  vad: {
    minSilenceMs: number
    threshold: number
    minSpeechMs: number
  }
  sendMode: SendMode
  showMessages: boolean
  /** 悬浮球运行计时：选中 agent 运行中时在球内显示已运行时长。 */
  ballTimer: boolean
  tts: {
    enabled: boolean
    voice?: string
  }
  window: {
    x: number
    y: number
  }
}

export const DEFAULT_CONFIG: VoiceConfig = {
  backend: {
    restUrl: 'http://localhost:9000',
    socketUrl: 'http://localhost:6868',
  },
  selection: {},
  vad: {
    minSilenceMs: 400,
    threshold: 0.5,
    minSpeechMs: 250,
  },
  sendMode: 'auto',
  showMessages: true,
  ballTimer: true,
  tts: {
    enabled: true,
  },
  window: {
    x: 200,
    y: 200,
  },
}

export function getDefaultConfig(): VoiceConfig {
  return structuredClone(DEFAULT_CONFIG)
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function isValidUrl(v: unknown): v is string {
  if (typeof v !== 'string' || v.trim() === '') return false
  try {
    const u = new URL(v)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

export interface ConfigFieldError {
  field: string
  message: string
}

export interface ResolveResult {
  config: VoiceConfig
  errors: ConfigFieldError[]
}

/**
 * 把任意（可能损坏/缺键/含非法值的）输入解析为一份合法 VoiceConfig。
 * 规则：非法或缺失的字段回落到默认值，并在 errors 里记录（供可见提示）。
 * 这是"损坏/缺键回落默认"（G6/F6）与"非法值回落默认"（G6/F3）的核心纯逻辑。
 */
export function resolveConfig(raw: unknown): ResolveResult {
  const errors: ConfigFieldError[] = []
  const config = getDefaultConfig()
  if (!isRecord(raw)) {
    errors.push({ field: '(root)', message: '配置不是对象，整体回落默认' })
    return { config, errors }
  }

  const backend = isRecord(raw.backend) ? raw.backend : {}
  if (isValidUrl(backend.restUrl)) config.backend.restUrl = backend.restUrl
  else if (backend.restUrl !== undefined)
    errors.push({ field: 'backend.restUrl', message: '需为 http(s) URL，已回落默认' })

  if (isValidUrl(backend.socketUrl)) config.backend.socketUrl = backend.socketUrl
  else if (backend.socketUrl !== undefined)
    errors.push({ field: 'backend.socketUrl', message: '需为 http(s) URL，已回落默认' })

  const selection = isRecord(raw.selection) ? raw.selection : {}
  if (typeof selection.sessionId === 'string' && selection.sessionId !== '')
    config.selection.sessionId = selection.sessionId
  if (typeof selection.agentId === 'string' && selection.agentId !== '')
    config.selection.agentId = selection.agentId

  const vad = isRecord(raw.vad) ? raw.vad : {}
  if (isPositiveInt(vad.minSilenceMs)) config.vad.minSilenceMs = vad.minSilenceMs
  else if (vad.minSilenceMs !== undefined)
    errors.push({ field: 'vad.minSilenceMs', message: '需为正整数，已回落默认' })

  if (isFiniteNumber(vad.threshold) && vad.threshold > 0 && vad.threshold <= 1)
    config.vad.threshold = vad.threshold
  else if (vad.threshold !== undefined)
    errors.push({ field: 'vad.threshold', message: '需为 (0,1] 数值，已回落默认' })

  if (isPositiveInt(vad.minSpeechMs)) config.vad.minSpeechMs = vad.minSpeechMs
  else if (vad.minSpeechMs !== undefined)
    errors.push({ field: 'vad.minSpeechMs', message: '需为正整数，已回落默认' })

  if (raw.sendMode === 'auto' || raw.sendMode === 'enter') config.sendMode = raw.sendMode
  else if (raw.sendMode !== undefined)
    errors.push({ field: 'sendMode', message: "需为 'auto' 或 'enter'，已回落默认" })

  if (typeof raw.showMessages === 'boolean') config.showMessages = raw.showMessages
  else if (raw.showMessages !== undefined)
    errors.push({ field: 'showMessages', message: '需为布尔值，已回落默认' })

  if (typeof raw.ballTimer === 'boolean') config.ballTimer = raw.ballTimer
  else if (raw.ballTimer !== undefined)
    errors.push({ field: 'ballTimer', message: '需为布尔值，已回落默认' })

  const tts = isRecord(raw.tts) ? raw.tts : {}
  if (typeof tts.enabled === 'boolean') config.tts.enabled = tts.enabled
  else if (tts.enabled !== undefined)
    errors.push({ field: 'tts.enabled', message: '需为布尔值，已回落默认' })
  if (typeof tts.voice === 'string' && tts.voice !== '') config.tts.voice = tts.voice

  const win = isRecord(raw.window) ? raw.window : {}
  if (isFiniteNumber(win.x)) config.window.x = win.x
  else if (win.x !== undefined) errors.push({ field: 'window.x', message: '需为数值，已回落默认' })
  if (isFiniteNumber(win.y)) config.window.y = win.y
  else if (win.y !== undefined) errors.push({ field: 'window.y', message: '需为数值，已回落默认' })

  return { config, errors }
}

/**
 * 严格校验（供配置弹窗保存使用）：任意字段非法都判失败，不写入。
 * 返回 { ok, config, errors }；ok=false 时 config 为回落后的建议值，errors 为可见提示。
 */
export function validateConfigStrict(raw: unknown): ResolveResult & { ok: boolean } {
  const resolved = resolveConfig(raw)
  return { ...resolved, ok: resolved.errors.length === 0 }
}
