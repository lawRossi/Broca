/**
 * 浏览器麦克风音频采集（**扩展自己的**实现）。
 *
 * 迁移自 `broca-web/frontend/src/platform/audioRecorder.ts`，唯一差异是 AudioWorklet 的
 * 加载方式：原实现用 Vite 的 `?url` 资源导入（`import workletUrl from './audioWorkletProcessor.js?url'`），
 * 那要求处理器是扩展包里的一个**独立资源文件**并由构建器改写；扩展是 workspace 包，
 * 走 `?url` 会在「宿主直接引用源码」与「库构建」两种模式下产生两份路径语义。
 * 这里把处理器源码内联成字符串 + `Blob` URL —— 只有一份真相，任何模式下都成立
 * （`addModule` 完成后立刻 `revokeObjectURL`，不留内存泄漏）。
 *
 * 音频链路（未改）：
 *   microphone → MediaStreamSource → AudioWorkletNode → zeroGain(0) → destination
 *   AudioWorkletNode 在音频线程累积采样 → postMessage → 主线程 Float32→Int16 → 回调
 *   zeroGain 断开实际播放，避免回声导致 ASR 重字。
 */

/** AudioWorklet 处理器源码（运行在 AudioWorklet 全局作用域，不可用 DOM API）。 */
export const WORKLET_SOURCE = `
class PcmCollectorProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const targetMs = (options.processorOptions && options.processorOptions.targetMs) || 128
    // sampleRate 是 AudioWorklet 全局变量
    this._targetSize = Math.round((sampleRate * targetMs) / 1000)
    this._chunks = []
    this._chunkCount = 0
  }

  process(inputs) {
    const input = inputs[0]
    if (input && input.length > 0 && input[0].length > 0) {
      // 拷贝一份，避免音频线程 buffer 被复用
      this._chunks.push(new Float32Array(input[0]))
      this._chunkCount += input[0].length
    }

    if (this._chunkCount >= this._targetSize) {
      const output = new Float32Array(this._chunkCount)
      let offset = 0
      for (const chunk of this._chunks) {
        output.set(chunk, offset)
        offset += chunk.length
      }
      this._chunks = []
      this._chunkCount = 0
      this.port.postMessage(output)
    }

    return true
  }
}

registerProcessor('pcm-collector', PcmCollectorProcessor)
`

const TARGET_SAMPLE_RATE = 16000
const ACCUMULATE_TARGET_MS = 128 // 每 ~128ms 向主线程发送一帧

/** Float32 → Int16 转换（范围 [-1,1] → [-32768, 32767]） */
function float32To16Bit(float32: Float32Array): Int16Array {
  const int16 = new Int16Array(float32.length)
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i] ?? 0))
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  return int16
}

/** 线性插值重采样 */
function resample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return input
  const ratio = fromRate / toRate
  const outputLength = Math.round(input.length / ratio)
  const output = new Float32Array(outputLength)
  for (let i = 0; i < outputLength; i++) {
    const srcIndex = i * ratio
    const index = Math.floor(srcIndex)
    const frac = srcIndex - index
    const a = input[index] ?? 0
    const b = input[index + 1] ?? 0
    output[i] = a + frac * (b - a)
  }
  return output
}

/** 把内联的处理器源码变成可 `addModule` 的 URL。 */
function createWorkletUrl(): string {
  return URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }))
}

export class AudioRecorder {
  private audioContext: AudioContext | null = null
  private mediaStream: MediaStream | null = null
  private workletNode: AudioWorkletNode | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private zeroGain: GainNode | null = null
  private _actualSampleRate = TARGET_SAMPLE_RATE
  private _isRecording = false

  get isRecording(): boolean {
    return this._isRecording
  }

  /**
   * 请求麦克风权限并开始录音。
   *
   * 首次调用时通过 getUserMedia 获取 MediaStream（会触发权限弹窗 / iOS 提示）。`stop()`
   * 会释放麦克风，所以「停 → 再开」会重新 getUserMedia（权限已授予，不会重复弹窗）；
   * 只有同一个 `start()` 周期内的重复调用才复用已开的 stream。
   *
   * @param onAudioFrame 每 ~128ms 回调一次，参数为 16kHz Int16 PCM 数据的 ArrayBuffer
   * @throws DOMException (NotAllowedError) 如果用户拒绝权限
   * @throws Error 如果不是安全上下文（iPhone 通过 HTTP 访问时）
   */
  async start(onAudioFrame: (data: ArrayBuffer) => void): Promise<void> {
    // 安全上下文检查：iOS Safari / Android Chrome 要求 HTTPS 才开放 mediaDevices
    if (!window.isSecureContext) {
      throw new Error(
        '当前页面不是 HTTPS 环境，浏览器禁止使用麦克风。' +
          '请通过 https:// 地址访问（iPhone 首次访问需点击「访问此网站」信任自签证书）。',
      )
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('浏览器不支持 getUserMedia，请使用最新版 Safari / Chrome')
    }

    // 重复调用时先清理上一次（只拆音频图，麦克风还开着就继续用）
    if (this._isRecording) {
      this._teardownGraph()
    }

    // 1. 获取麦克风 stream（已开着就复用，避免同一次录音里反复 getUserMedia）
    if (!this.mediaStream || !this.mediaStream.getTracks().some((t) => t.readyState === 'live')) {
      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          sampleRate: TARGET_SAMPLE_RATE,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        },
      })
    }

    // 2. 创建 AudioContext（优先 16kHz，不支持时用默认）
    try {
      this.audioContext = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE })
    } catch {
      this.audioContext = new AudioContext()
    }

    if (!this.audioContext.audioWorklet) {
      throw new Error('浏览器不支持 AudioWorklet，请使用最新版 Chrome / Firefox / Safari')
    }

    this._actualSampleRate = this.audioContext.sampleRate

    // 3. 加载 AudioWorklet 模块（内联源码 → Blob URL）
    const workletUrl = createWorkletUrl()
    try {
      await this.audioContext.audioWorklet.addModule(workletUrl)
    } finally {
      URL.revokeObjectURL(workletUrl)
    }

    // 4. 创建节点并连接
    //    source → workletNode → zeroGain(0) → destination
    //    zeroGain 断开实际播放，防止麦克风音频回放到扬声器 → 回声 → ASR 重字
    this.source = this.audioContext.createMediaStreamSource(this.mediaStream)

    this.workletNode = new AudioWorkletNode(this.audioContext, 'pcm-collector', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      processorOptions: { targetMs: ACCUMULATE_TARGET_MS },
    })

    this.zeroGain = this.audioContext.createGain()
    this.zeroGain.gain.value = 0

    this.source.connect(this.workletNode)
    this.workletNode.connect(this.zeroGain)
    this.zeroGain.connect(this.audioContext.destination)

    // 5. 处理 worklet 发来的 Float32 数据 → 重采样 → Int16 → 回调
    let frameCount = 0
    this.workletNode.port.onmessage = (e: MessageEvent) => {
      if (!this._isRecording) return

      const float32 = e.data as Float32Array

      const output =
        this._actualSampleRate !== TARGET_SAMPLE_RATE
          ? resample(float32, this._actualSampleRate, TARGET_SAMPLE_RATE)
          : float32

      const int16 = float32To16Bit(output)

      // 诊断日志：每 20 帧（~2.5s）输出一次帧能量，用于排查音频质量
      if (++frameCount % 20 === 0) {
        let sumSq = 0
        for (let i = 0; i < output.length; i++) sumSq += (output[i] ?? 0) * (output[i] ?? 0)
        const rms = Math.sqrt(sumSq / output.length)
        console.debug(`[AudioRecorder] frame#${frameCount} samples=${output.length} rms=${rms.toFixed(5)}`)
      }

      onAudioFrame(int16.buffer as ArrayBuffer)
    }

    this._isRecording = true
  }

  /**
   * 停止录音：断开音频图、关闭 AudioContext，**并释放麦克风**。
   *
   * 为什么释放而不是缓存 stream 给下次复用：只要 track 还是 `live`，浏览器 tab 上的
   * 录音指示就不会熄灭 —— 用户看到的是「已经关掉录音了，tab 还在录音」。麦克风权限是
   * 按 origin 记住的，下次 `start()` 重新 `getUserMedia` 不会重复弹权限框，所以「复用
   * stream」换来的那点延迟不值得一直占着麦克风。
   */
  stop(): void {
    this._teardownGraph()
    this._releaseStream()
  }

  /** 只拆音频图，保留 MediaStream（`start()` 在重复调用时复用已开的麦克风）。 */
  private _teardownGraph(): void {
    this._isRecording = false

    if (this.workletNode) {
      this.workletNode.port.onmessage = null
      this.workletNode.disconnect()
      this.workletNode = null
    }
    if (this.source) {
      this.source.disconnect()
      this.source = null
    }
    if (this.zeroGain) {
      this.zeroGain.disconnect()
      this.zeroGain = null
    }
    if (this.audioContext) {
      this.audioContext.close().catch(() => {})
      this.audioContext = null
    }
  }

  /** 停掉所有 track 并丢弃缓存 —— 浏览器据此熄灭 tab 上的录音指示。 */
  private _releaseStream(): void {
    if (!this.mediaStream) return
    this.mediaStream.getTracks().forEach((t) => t.stop())
    this.mediaStream = null
  }

  /**
   * 彻底释放所有资源（包括 MediaStream tracks）。
   * 应在页面卸载 / 组件销毁时调用（`stop()` 已经会释放，本方法是幂等的补充）。
   */
  destroy(): void {
    this.stop()
    this._releaseStream()
  }

  /**
   * 检查麦克风权限和设备可用性。
   * @returns true 表示有可用麦克风且权限已授予
   */
  static async checkPermission(): Promise<boolean> {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      return false
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      stream.getTracks().forEach((t) => t.stop())
      return true
    } catch {
      return false
    }
  }
}

/** 单例导出 */
export const audioRecorder = new AudioRecorder()
