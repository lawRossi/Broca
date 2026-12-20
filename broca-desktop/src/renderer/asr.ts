/**
 * ASR 客户端（渲染进程）：把本地 VAD 已切好的一段语音（16k Float32）发到后端
 * `WS /api/asr/stream` 识别成文本。
 *
 * 切句时机完全由本地 VAD 决定（G3/F5）：每段单独建一次 WS → 收 status:ready →
 * 分帧发 16k s16le PCM → 发 `{"type":"stop"}` 触发服务端 finish_session flush →
 * 累积 final 文本 → 收 status:done 收尾关闭。这样后端内置 VAD 的 350ms 不再影响切句。
 *
 * 端点存在前提：voice-input 扩展已启用加载（否则 /api/asr/stream 不存在 → 连接失败 → 报错）。
 * loopback 免鉴权（无 ?token=）。
 */
import {
  applyAsrMessage,
  initialAsrAccumulator,
  type AsrDownlink,
} from '../shared/asrText'

/** 由 config.backend.restUrl（http://host:port）推导 ASR WS 地址。 */
export function asrWsUrlFromRest(restUrl: string): string {
  const ws = restUrl.trim().replace(/^http/i, 'ws').replace(/\/+$/, '')
  return `${ws}/api/asr/stream`
}

/** Float32 [-1,1] → Int16 PCM（与后端 16k s16le 对应）。 */
export function float32To16Bit(f: Float32Array): Int16Array {
  const out = new Int16Array(f.length)
  for (let i = 0; i < f.length; i++) {
    const s = Math.max(-1, Math.min(1, f[i] ?? 0))
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  return out
}

export interface TranscribeOptions {
  /** 总体超时（含首次模型加载，默认 20s）。 */
  timeoutMs?: number
  /** 每个二进制帧的字节数（默认 3200 = 100ms @16k s16le）。 */
  frameBytes?: number
  /** 可注入 WebSocket 实现（测试用）。 */
  WebSocketImpl?: typeof WebSocket
}

/**
 * 把一段语音 PCM 送后端识别，返回该段识别文本。
 * 失败（error 帧 / 连接失败 / 端点缺失 / 超时）会 reject（Error），由调用方降级提示。
 */
export function transcribeSegment(
  wsUrl: string,
  pcm: Float32Array,
  opts: TranscribeOptions = {},
): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? 20000
  const frameBytes = opts.frameBytes ?? 3200
  const WS = opts.WebSocketImpl ?? WebSocket

  return new Promise<string>((resolve, reject) => {
    let acc = initialAsrAccumulator()
    let settled = false
    let sending = false
    let ws: WebSocket
    try {
      ws = new WS(wsUrl)
    } catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)))
      return
    }
    ws.binaryType = 'arraybuffer'

    const timer = setTimeout(() => fail('ASR 识别超时'), timeoutMs)

    function settle(): void {
      settled = true
      clearTimeout(timer)
      try {
        ws.close()
      } catch {
        /* ignore */
      }
    }
    function fail(message: string): void {
      if (settled) return
      settle()
      reject(new Error(message))
    }
    function succeed(): void {
      if (settled) return
      settle()
      resolve(acc.text)
    }
    function sendAll(): void {
      if (sending) return
      sending = true
      // 声明「本地已 VAD 切好整段」：后端据此跳过二次 VAD、整段解码，保住 pre-speech 前导静音
      // （否则后端 Silero VAD 会从自己的 onset 起切，削掉首字）。必须在音频帧之前发。
      ws.send(JSON.stringify({ type: 'config', sample_rate: 16000, client_vad: true }))
      const bytes = new Uint8Array(float32To16Bit(pcm).buffer)
      let offset = 0
      while (offset < bytes.length) {
        const end = Math.min(offset + frameBytes, bytes.length)
        ws.send(bytes.slice(offset, end).buffer)
        offset = end
      }
      ws.send(JSON.stringify({ type: 'stop' }))
    }

    ws.onmessage = (ev: MessageEvent) => {
      if (typeof ev.data !== 'string') return
      let msg: AsrDownlink
      try {
        msg = JSON.parse(ev.data) as AsrDownlink
      } catch {
        return
      }
      acc = applyAsrMessage(acc, msg)
      if (msg.type === 'status' && msg.state === 'ready') sendAll()
      if (acc.error) {
        fail(acc.error)
        return
      }
      if (acc.done) {
        succeed()
        return
      }
    }
    ws.onerror = () => fail('ASR 连接失败（/api/asr/stream 不可用？voice-input 扩展是否启用）')
    ws.onclose = () => {
      if (settled) return
      if (acc.text) succeed()
      else fail('ASR 连接已关闭')
    }
  })
}
