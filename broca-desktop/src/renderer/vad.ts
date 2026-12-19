/**
 * 本地 VAD 封装（Silero-VAD wasm，经 @ricky0123/vad-web 的 MicVAD）。
 *
 * 职责：
 * - 采集麦克风（getUserMedia）+ 运行 Silero VAD 实时端点检测；
 * - 说话态由 `onSpeechRealStart`/`onSpeechEnd` 驱动（**不用** onSpeechStart：短促噪声在
 *   达到 minSpeechMs 前不会触发 onSpeechRealStart，从而不会闪蓝，G3/F6）；
 * - `vad.minSilenceMs` → redemptionMs（静音多久判定说完，G3 的「400ms 切断」）；
 * - `vad.threshold` → Silero 双阈值；`vad.minSpeechMs` → minSpeechMs；
 * - 每帧回调 RMS 供波形渲染；语音段（16k Float32）经 onSpeechEnd 交给 ASR（Task 2.2）；
 * - 麦克风错误（权限被拒/无设备）与设备中途拔掉 → 映射为可读文案回调（G3/F7/F14/F16）。
 *
 * 资产：vad.worklet + silero_vad_v5.onnx + onnxruntime wasm 均放在
 * `src/renderer/public/vad/`，经相对路径 `./vad/` 加载（dev 走 Vite dev server 的 http，
 * 打包后走主进程注册的 `app://` 自定义协议，见 src/main/index.ts）。
 */
import { MicVAD } from '@ricky0123/vad-web'
import type { VoiceConfig } from '../shared/config'
import { deviceLostError, toMicError } from '../shared/micError'
import { passesMinSpeech, vadFrameOptions } from '../shared/vadGating'

/** Silero 模型版本（v5 = 512 采样/帧 = 32ms 帧 → 400ms≈416ms、800ms=800ms）。 */
const VAD_MODEL = 'v5' as const

/**
 * 资产基路径（**绝对 URL**）。必须用绝对地址：工作台 `addModule`/`fetch` 相对**文档**解析，
 * 而 onnxruntime 的 wasm 路径相对**打包后的 JS 模块**（`assets/`）解析 —— 两者相对基准不同，
 * 用 `./vad/` 会导致 ORT 去 `assets/vad/` 找 wasm 而 404。统一成基于 location 的绝对 URL 后，
 * dev（http 根）与打包（app://bundle/）都指向同一处 `.../vad/`。
 */
function vadAssetBase(): string {
  try {
    return new URL('./vad/', window.location.href).href
  } catch {
    return './vad/'
  }
}

export interface VadCallbacks {
  /** 检测到有效语音（已达 minSpeechMs）→ 说话态开始（蓝）。 */
  onSpeechRealStart(): void
  /** 一段语音结束（静音达 minSilenceMs）并给出 16k Float32 语音段。 */
  onSpeechEnd(segment: Float32Array): void
  /** 语音太短被判噪声（未达 minSpeechMs），不产段。 */
  onVadMisfire(): void
  /** 每帧 RMS（0..1），驱动波形起伏。 */
  onFrameProcessed(rms: number): void
  /** 采集/初始化错误（权限被拒 / 无设备 / 资产加载失败）。 */
  onError(error: Error): void
  /** 录音过程中设备被拔掉/切换默认输入设备。 */
  onDeviceLost(error: Error): void
}

function rmsOf(frame: Float32Array): number {
  if (!frame.length) return 0
  let sum = 0
  for (let i = 0; i < frame.length; i++) {
    const v = frame[i] ?? 0
    sum += v * v
  }
  return Math.sqrt(sum / frame.length)
}

export class LocalVad {
  private vad: MicVAD | null = null
  private running = false
  /** 主动停止/销毁时置真，忽略由此触发的 track 'ended'。 */
  private intentionalStop = false
  private cb: VadCallbacks | null = null
  private activeTracks: MediaStreamTrack[] = []
  private aecEffectiveFlag = false

  get isRunning(): boolean {
    return this.running
  }

  /** 采集链路的 AEC（echoCancellation）是否生效（供回音保护判定，Task 3.2.2 / G5/F5）。 */
  get aecEffective(): boolean {
    return this.aecEffectiveFlag
  }

  async start(vadCfg: VoiceConfig['vad'], cb: VadCallbacks): Promise<void> {
    if (this.running) return
    this.cb = cb
    this.intentionalStop = false
    const frameOpts = vadFrameOptions(vadCfg)
    const assetBase = vadAssetBase()
    try {
      const vad = await MicVAD.new({
        model: VAD_MODEL,
        baseAssetPath: assetBase,
        onnxWASMBasePath: assetBase,
        ortConfig: (ort) => {
          ort.env.logLevel = 'error'
          // Electron 渲染进程默认非跨源隔离（无 SharedArrayBuffer）→ 用单线程 wasm
          ort.env.wasm.numThreads = 1
        },
        startOnLoad: false,
        ...frameOpts,
        onSpeechRealStart: () => cb.onSpeechRealStart(),
        onVADMisfire: () => cb.onVadMisfire(),
        onSpeechEnd: (audio: Float32Array) => {
          if (!passesMinSpeech(audio.length, vadCfg.minSpeechMs)) {
            cb.onVadMisfire()
            return
          }
          cb.onSpeechEnd(audio)
        },
        onFrameProcessed: (_probs, frame) => cb.onFrameProcessed(rmsOf(frame)),
        getStream: async () => {
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
          })
          this.aecEffectiveFlag =
            stream.getAudioTracks()[0]?.getSettings().echoCancellation !== false
          this.watchStream(stream)
          return stream
        },
      })
      this.vad = vad
      await vad.start()
      this.running = true
    } catch (e) {
      this.running = false
      this.vad = null
      cb.onError(toMicError(e))
    }
  }

  /** 配置改动（阈值/时长）即时生效：更新正在运行的 frame processor 选项。 */
  updateOptions(vadCfg: VoiceConfig['vad']): void {
    this.vad?.setOptions(vadFrameOptions(vadCfg))
  }

  async stop(): Promise<void> {
    this.intentionalStop = true
    await this.teardown()
  }

  private watchStream(stream: MediaStream): void {
    this.activeTracks = stream.getAudioTracks()
    for (const track of this.activeTracks) {
      track.addEventListener('ended', () => {
        if (this.intentionalStop) return
        void this.handleDeviceLost()
      })
    }
  }

  private async handleDeviceLost(): Promise<void> {
    const cb = this.cb
    await this.teardown()
    cb?.onDeviceLost(deviceLostError())
  }

  private async teardown(): Promise<void> {
    this.intentionalStop = true
    this.running = false
    this.activeTracks = []
    const vad = this.vad
    this.vad = null
    if (vad) {
      try {
        await vad.destroy()
      } catch {
        /* 忽略销毁异常 */
      }
    }
  }
}
