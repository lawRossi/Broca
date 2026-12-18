/**
 * 适配器选择：**有宿主原生 ASR 就用宿主的，否则用扩展自带的 Web 实现**。
 *
 * 这条选择是「一份组件跑两个宿主」的关键（G5）：
 * - VS Code webview 的 `platform.hostBridge.asr` 由扩展宿主提供（原生采集 + 原生识别），
 *   扩展**不得**再安装第二份麦克风实现（`grep -rln "voice-button" broca-vscode/src` 必须为空）；
 * - Web 平台没有 `hostBridge.asr`（Phase 3 Task 3.4 把平台实现删了）→ 本扩展自带的
 *   `AsrClient` + `AudioRecorder` 就是唯一实现。
 *
 * 端口形状与 `@broca/features` 的 `AsrAdapter` 完全一致，因此宿主侧桥接对象可以直接返回。
 */
import type { AsrAdapter, AsrAdapterEvent } from '@broca/features'
import { asrClient, type AsrEvent } from './asrClient.ts'
import { audioRecorder } from './audioRecorder.ts'

// ==================== 端口（测试可替换） ====================

export interface AsrClientPort {
  connect(onEvent: (event: AsrEvent) => void): Promise<void>
  sendAudioFrame(data: ArrayBuffer): void
  /** 可选：收尾 flush（通知服务端吐出残余语音段）。老实现/假件可不提供。 */
  finish?(timeoutMs?: number): Promise<void>
  disconnect(): void
}

export interface AudioRecorderPort {
  start(onFrame: (data: ArrayBuffer) => void): Promise<void>
  stop(): void
}

export interface WebAdapterDeps {
  readonly client?: AsrClientPort
  readonly recorder?: AudioRecorderPort
  /** 麦克风错误 → 用户可读文案的映射（测试可替换）。 */
  readonly toError?: (error: unknown) => Error
}

/** 宿主平台里我们真正需要的那一小块（不 import 整个 `PlatformContext`，保持可测）。 */
export interface PlatformLike {
  readonly hostBridge?: { readonly asr?: AsrAdapter }
}

// ==================== 错误文案 ====================

/** getUserMedia 的 DOMException → 用户可读文案（与迁移前逐条一致）。 */
export function toMicError(error: unknown): Error {
  const name = (error as { name?: string } | null)?.name
  if (name === 'NotAllowedError' || name === 'SecurityError') return new Error('麦克风权限被拒绝')
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return new Error('未找到麦克风设备')
  return error instanceof Error ? error : new Error(String(error))
}

// ==================== Web 适配器 ====================

/**
 * 用扩展自带的 `AsrClient` + `AudioRecorder` 拼一个 `AsrAdapter`。
 *
 * 关键：`onEvent` 只登记回调，**不建连**。组件挂载即订阅，若订阅就握手，则每次页面加载
 * 都会尝试连一条 ASR WebSocket，服务端未启用 ASR 时控制台会刷 `WebSocket connection failed`。
 */
export function createWebAdapter(deps: WebAdapterDeps = {}): AsrAdapter {
  const client = deps.client ?? asrClient
  const recorder = deps.recorder ?? audioRecorder
  const mapError = deps.toError ?? toMicError

  let handler: ((event: AsrAdapterEvent) => void) | null = null
  let started = false

  function forward(event: AsrEvent): void {
    const sink = handler
    if (!sink) return
    sink(
      event.type === 'error'
        ? { type: event.type, error: event.message }
        : 'text' in event
          ? { type: event.type, text: event.text }
          : { type: event.type },
    )
  }

  return {
    get supported(): boolean {
      // 语音输入需要「ASR WebSocket」+「浏览器麦克风采集」两条链路，任一缺失都算不支持。
      return (
        typeof window !== 'undefined' &&
        typeof WebSocket !== 'undefined' &&
        typeof navigator !== 'undefined' &&
        typeof navigator.mediaDevices?.getUserMedia === 'function'
      )
    },
    async start(options?: { readonly locale?: string }): Promise<void> {
      void options
      if (started) return
      started = true
      try {
        // 1. 连接 ASR WebSocket（模型加载完成前 sendAudioFrame 会被静默丢弃）。
        await client.connect(forward)
        // 2. 启动麦克风采集，把 16k Int16 PCM 帧灌进 ASR 通道。
        await recorder.start((frame) => client.sendAudioFrame(frame))
      } catch (error) {
        started = false
        recorder.stop()
        client.disconnect()
        throw mapError(error)
      }
    },
    async stop(): Promise<void> {
      started = false
      recorder.stop()
      // 非流式引擎：先让服务端 flush 残余语音段（尾部 final），再断开，避免丢最后一句。
      try {
        await client.finish?.()
      } catch {
        // finish 失败不影响释放链路
      }
      client.disconnect()
    },
    onEvent(sink: (event: AsrAdapterEvent) => void): () => void {
      handler = sink
      /**
       * 永久退订（并把采集一并释放）：只在**组件卸载**时调用。
       *
       * 组件里停一次录音不能走这里 —— `handler` 是唯一入口，置 null 之后 `forward()`
       * 会把服务端事件全部丢掉，表现就是「第二次点麦克风永远识别不出字」。
       * 停止录音请用 `stop()`（只释放采集，保住订阅）。
       */
      return () => {
        if (handler === sink) handler = null
        started = false
        recorder.stop()
        client.disconnect()
      }
    },
  }
}

// ==================== 选择 ====================

/**
 * 解析本宿主实际要用的 ASR 适配器。
 *
 * 顺序：`platform.hostBridge.asr`（存在且 `supported`）→ 扩展自带的 Web 适配器。
 * 用 `supported` 一起判断的理由：VS Code 的桥接对象总是存在，但宿主可能禁用原生采集；
 * 那种情况下退回 Web 适配器，由它自己的 `supported` 决定按钮是否可用（不静默降级）。
 */
export function resolveAdapter(platform: PlatformLike | null | undefined, deps: WebAdapterDeps = {}): AsrAdapter {
  const bridge = platform?.hostBridge?.asr
  if (bridge && bridge.supported) return bridge
  return createWebAdapter(deps)
}
