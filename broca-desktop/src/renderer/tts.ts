/**
 * TTS 播报控制器（渲染进程，G5）—— Edge TTS + 流式播报 + 可打断。
 *
 * - 合成：主进程经 IPC 用 Edge TTS（`@andresaya/edge-tts`）合成 MP3，渲染进程拿到 base64 音频。
 * - 流式播报：上层把回复文本增量不断 `enqueue()` 进来，命中句末标点即切句并派发合成；
 *   合成与播放**流水线并行**（当前句播放时下一句已在合成），实现「边生成边朗读」。
 * - 打断：`stop()` 立即停当前音频、清空队列、`epoch++` 让在途合成结果作废、并通知主进程
 *   中止在途的 WebSocket 请求（barge-in / 新回复抢占 / 手动停止播报 / 关闭 TTS 开关）。
 * - echoCancelable = true：播放走 <audio>，经 Chromium 音频服务混音。Electron 45（Chromium 156）
 *   的 build 编译并默认启用了 Chrome-wide AEC（ChromeWideEchoCancellation，把整个输出设备上的
 *   播放混进 AEC 远端参考）——实测播报回采被压 ~10–20dB，因此朗读期间不再静默 VAD、保留语音打断。
 *   （若将来换回系统原生 TTS / macOS `say` 由别的进程发声，需把 echoCancelable 改回 false。）
 */
import { hasSpeakable, splitSentences } from '../shared/ttsReply'
import type { TtsSynthesizeResult } from '../shared/ipcTypes'

export interface TtsHooks {
  /** 合成失败等降级场景 → 上层显示可见提示。 */
  onDegrade(message: string): void
  /** 朗读状态变化（开始/结束）→ 供上层更新 UI（如停止播报按钮可用性）。 */
  onSpeakingChange?(): void
}

export interface SpeakOptions {
  /** Edge TTS 音色名（如 `zh-CN-XiaoxiaoNeural`）；空则用主进程默认音色。 */
  voiceName?: string
}

/** 合成节流 / 重试调优（默认值见 DEFAULT_TUNING，主要供测试覆写）。 */
export interface TtsTuning {
  /** 同时进行中的 Edge TTS 合成请求上限（限流，避免并发握手触发 429）。 */
  maxConcurrentSynth?: number
  /** 命中 429 限流时的最大重试次数（不含首次尝试）。 */
  maxRateLimitRetries?: number
  /** 退避基数（毫秒）：第 n 次重试等待 base * 2^(n-1)。 */
  retryBackoffMs?: number
}

const DEFAULT_TUNING: Required<TtsTuning> = {
  maxConcurrentSynth: 2,
  maxRateLimitRetries: 3,
  retryBackoffMs: 300,
}

/** 是否 429 限流错误（可退避重试）。主进程回传 status=429，或错误文本含 "server response: 429"。 */
function isRateLimited(res: { status?: number; error?: string }): boolean {
  if (res.status === 429) return true
  return /server response:\s*429\b/i.test(res.error ?? '')
}

interface SpeechItem {
  text: string
  epoch: number
  audioUrl: string | null
  failed: boolean
  synth: Promise<void>
}

function base64ToBlob(b64: string, type: string): Blob {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type })
}

export class TtsController {
  /** 打断/重置纪元：每次 stop() 自增，用来作废在途的合成结果与播放。 */
  private epoch = 0
  /** 尚未成句的文本残留（等后续增量拼句）。 */
  private buffer = ''
  /** 待播放的句子队列（按派发顺序；句内合成/播放流水线推进）。 */
  private items: SpeechItem[] = []
  private pumping = false
  private speaking = false
  private currentAudio: HTMLAudioElement | null = null
  /** 当 stop() 打断正在播放的句子时，用它解封 pump 里对播放结束的 await。 */
  private currentFinish: (() => void) | null = null
  private reqSeq = 0
  /** 合成并发信号量：当前占用的槽位数 + 等待队列。 */
  private activeSynth = 0
  private synthWaiters: Array<() => void> = []
  /** 退避 sleep 的中断回调（stop() 时全部唤醒）。 */
  private cancelSleeps = new Set<() => void>()
  private readonly tuning: Required<TtsTuning>

  constructor(
    private readonly hooks: TtsHooks,
    tuning: TtsTuning = {},
  ) {
    this.tuning = { ...DEFAULT_TUNING, ...tuning }
  }

  /** 当前是否正在朗读（供 barge-in / 回音保护判定）。 */
  get isSpeaking(): boolean {
    return this.speaking
  }

  /**
   * 朗读音频是否处于采集链路 AEC 的远端参考路径内。
   * 播放经渲染进程 <audio> → 走 Chromium 音频服务 → 在 Chrome-wide AEC（ChromeWideEchoCancellation，
   * Electron 45 / Chromium 156 的 build 默认启用）的混音参考里，实测回采被压 ~10–20dB。
   * 回音保护据此在朗读期间**不**静默 VAD（保留语音打断 / barge-in）。
   */
  get echoCancelable(): boolean {
    return true
  }

  private setSpeaking(value: boolean): void {
    if (this.speaking === value) return
    this.speaking = value
    this.hooks.onSpeakingChange?.()
  }

  /** 流式喂入回复文本增量；命中句末标点即把成句派发合成+播放。 */
  enqueue(chunk: string, opts: SpeakOptions = {}): void {
    if (!chunk) return
    this.buffer += chunk
    const { sentences, rest } = splitSentences(this.buffer)
    this.buffer = rest
    for (const s of sentences) this.dispatch(s, opts)
  }

  /** 回复结束/停止喂入：把残留文本作为最后一段派发。 */
  flush(opts: SpeakOptions = {}): void {
    const rest = this.buffer.trim()
    this.buffer = ''
    if (rest) this.dispatch(rest, opts)
  }

  /** 一次性朗读整段文本（enqueue + flush；便于测试与简单场景）。 */
  speak(text: string, opts: SpeakOptions = {}): void {
    this.enqueue(text, opts)
    this.flush(opts)
  }

  /** 中止当前朗读并清空待播队列（新回复 / barge-in / 关开关 / 手动停止播报）。 */
  stop(): void {
    this.epoch++
    this.buffer = ''
    // 立即停当前音频并解封 pump 的 await
    if (this.currentAudio) {
      try {
        this.currentAudio.pause()
        this.currentAudio.src = ''
      } catch {
        /* ignore */
      }
      this.currentAudio = null
    }
    this.currentFinish?.()
    this.currentFinish = null
    // 清空待播队列，回收已生成的 blob URL
    for (const it of this.items) {
      if (it.audioUrl) {
        try {
          URL.revokeObjectURL(it.audioUrl)
        } catch {
          /* ignore */
        }
      }
    }
    this.items = []
    // 唤醒所有等待合成槽位/退避 sleep 的请求：它们会检查 epoch 已变而立即放弃
    for (const w of this.synthWaiters.splice(0)) w()
    for (const cancel of this.cancelSleeps) cancel()
    this.cancelSleeps.clear()
    // 通知主进程中止在途合成（释放 WebSocket/网络）
    try {
      window.voiceApi?.ttsAbortAll?.()
    } catch {
      /* ignore */
    }
    this.setSpeaking(false)
  }

  private dispatch(sentence: string, opts: SpeakOptions): void {
    const clean = sentence.trim()
    if (!clean || !hasSpeakable(clean)) return // 纯符号/标点无音频可合成 → 跳过（不报错）
    const epoch = this.epoch
    const item: SpeechItem = {
      text: clean,
      epoch,
      audioUrl: null,
      failed: false,
      synth: Promise.resolve(),
    }
    item.synth = this.synthesize(clean, opts.voiceName, epoch).then((url) => {
      item.audioUrl = url
      if (!url) item.failed = true
    })
    this.items.push(item)
    this.setSpeaking(true)
    void this.pump()
  }

  private async synthesize(
    text: string,
    voiceName: string | undefined,
    epoch: number,
  ): Promise<string | null> {
    let attempt = 0
    for (;;) {
      if (epoch !== this.epoch) return null // 已被打断 → 丢弃
      const reqId = `tts-${++this.reqSeq}`
      // 并发信号量：占槽后才发 IPC，避免整段回复的 N 句同时握手触发 Edge TTS 限流（429）
      const acquired = await this.acquireSlot(epoch)
      if (!acquired) return null
      let res: TtsSynthesizeResult
      try {
        res = await window.voiceApi.ttsSynthesize(reqId, text, voiceName)
      } catch (e) {
        if (epoch === this.epoch) this.hooks.onDegrade(`TTS 合成失败：${(e as Error).message}`)
        return null
      } finally {
        this.releaseSlot()
      }
      if (epoch !== this.epoch) return null // 已被打断 → 丢弃
      if (res.ok && res.audio) {
        return URL.createObjectURL(base64ToBlob(res.audio, 'audio/mpeg'))
      }
      // aborted=被主动打断；NO_AUDIO=文本无可朗读内容/语种不匹配 → 均静默跳过，不弹错误
      if (res.aborted || res.code === 'NO_AUDIO') return null
      // 429 限流 → 静默退避重试（重试期间不弹窗，避免「播报正常却弹错误」）
      if (isRateLimited(res) && attempt < this.tuning.maxRateLimitRetries) {
        attempt++
        await this.sleep(this.tuning.retryBackoffMs * 2 ** (attempt - 1), epoch)
        continue
      }
      this.hooks.onDegrade(`TTS 合成失败：${res.error ?? '未知错误'}`)
      return null
    }
  }

  /** 占用一个合成并发槽位；等待期间被 stop() 打断（epoch 变化）则返回 false。 */
  private async acquireSlot(epoch: number): Promise<boolean> {
    while (this.activeSynth >= this.tuning.maxConcurrentSynth) {
      if (epoch !== this.epoch) return false
      await new Promise<void>((resolve) => this.synthWaiters.push(resolve))
    }
    if (epoch !== this.epoch) return false
    this.activeSynth++
    return true
  }

  private releaseSlot(): void {
    this.activeSynth = Math.max(0, this.activeSynth - 1)
    const next = this.synthWaiters.shift()
    if (next) next()
  }

  /** 可被 stop() 中断的退避等待；epoch 变化时立即 resolve（由调用方检查 epoch 退出）。 */
  private sleep(ms: number, epoch: number): Promise<void> {
    if (ms <= 0 || epoch !== this.epoch) return Promise.resolve()
    return new Promise<void>((resolve) => {
      let settled = false
      const done = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.cancelSleeps.delete(done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      this.cancelSleeps.add(done)
    })
  }

  /** 流水线：按队列顺序等待每句合成完成 → 播放 → 阻塞至播放结束。 */
  private async pump(): Promise<void> {
    if (this.pumping) return
    this.pumping = true
    try {
      while (this.items.length > 0) {
        const item = this.items[0] as SpeechItem
        await item.synth
        if (item.epoch !== this.epoch) break
        if (item.audioUrl) {
          await this.play(item.audioUrl, item.epoch)
        }
        if (item.epoch !== this.epoch) break
        if (this.items[0] === item) this.items.shift()
        if (item.audioUrl) {
          try {
            URL.revokeObjectURL(item.audioUrl)
          } catch {
            /* ignore */
          }
        }
      }
    } finally {
      this.pumping = false
      if (this.epoch === this.items[0]?.epoch && this.items.length > 0) {
        // pump 退出瞬间又有新句入队 → 继续
        void this.pump()
      } else if (this.items.length === 0) {
        this.setSpeaking(false)
      }
    }
  }

  /** 播放一个音频 URL，resolve 于「播放结束 / 出错 / 被 stop() 打断」。 */
  private play(url: string, epoch: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const audio = new Audio(url)
      this.currentAudio = audio
      let done = false
      const finish = (): void => {
        if (done) return
        done = true
        if (this.currentAudio === audio) this.currentAudio = null
        if (this.currentFinish === finish) this.currentFinish = null
        resolve()
      }
      this.currentFinish = finish
      audio.onended = finish
      audio.onerror = finish
      if (epoch !== this.epoch) {
        finish()
        return
      }
      audio.play().catch(() => finish())
    })
  }
}
