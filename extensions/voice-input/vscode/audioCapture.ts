/**
 * Extension Host 麦克风音频采集（**VOICE-INPUT 扩展的 VS Code 宿主实现**）
 *
 * 由于 VSCode webview CSP 限制，无法在 webview 中使用 getUserMedia。
 * 在 Extension Host (Node.js) 中通过系统音频工具（sox/ffmpeg/arecord）采集麦克风音频。
 *
 * 输出格式：16kHz / 16-bit / mono PCM（原始字节流）
 *
 * 落位：本文件属于 `extensions/voice-input/vscode/`（该扩展的 VS Code 宿主侧实现），
 * 由 `broca-vscode/src/extension/chatWebView.ts` 通过 `@broca/ext-voice-input/vscode` 引入。
 * 与 `tui/`（TUI 宿主实现）、`src/frontend/`（Web / webview 共享前端）并列。
 */

import { spawn, execFileSync, type ChildProcess } from 'child_process'
import * as os from 'os'
import * as fs from 'fs'
import * as path from 'path'

/**
 * VSCode from Dock/Finder doesn't inherit shell PATH (e.g. /opt/homebrew/bin).
 * Resolve binary by checking PATH + common install locations.
 */
const EXTRA_PATHS: Record<string, string[]> = {
  darwin: ['/opt/homebrew/bin', '/usr/local/bin', '/usr/local/homebrew/bin'],
  linux: ['/usr/local/bin'],
  win32: [],
}

function resolveBinary(name: string): string | null {
  // 1. Try PATH via `command -v`
  try {
    const sh = os.platform() === 'win32' ? 'cmd' : '/bin/sh'
    const cmd = os.platform() === 'win32' ? `where ${name}` : `command -v ${name}`
    const out = execFileSync(sh, ['/c', cmd], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    })
      .toString()
      .trim()
    if (out) return out.split('\n')[0].trim()
  } catch {
    // not in PATH
  }
  // 2. Fallback: check common locations
  const extra = EXTRA_PATHS[os.platform()] || []
  for (const dir of extra) {
    const candidate = path.join(dir, name)
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

export interface AudioCaptureOptions {
  onAudioFrame: (data: Buffer) => void
  onError: (error: string) => void
}

/**
 * 128ms 帧大小：16000 Hz × 0.128s = 2048 samples × 2 bytes/sample = 4096 bytes
 * 与 Web 版 AudioWorklet 的 ACCUMULATE_TARGET_MS=128 保持一致。
 * （曾误写为 8192 —— 那是 256ms，会让流式识别平白多一帧延迟。）
 */
const FRAME_SIZE = 4096

/**
 * sox 实时滤波链：去直流/低频 + 动态范围压缩（AGC）。
 *
 * `compand 0.05,0.2 6:-70,-60,-20 -3 -90 0.05`：
 *   - 0.05,0.2        attack 50ms / decay 200ms（响应足够快，又不会随噪声乱抖）
 *   - 6:-70,-60,-20   6dB soft-knee 的压缩曲线：-70dB 以下不动（压住底噪），
 *                     -60→0dB 的 60dB 动态范围压到 20dB（3:1）——即"自动增益"的效果
 *   - -3              输出增益 -3dB（避免峰值削波）
 *   - -90             初始音量 -90dB（起音为静音时不会一开始就把增益顶满）
 *   - 0.05            50ms lookahead（远小于 Web 端整体延迟，感知无感）
 * 取自 SoX man page `compand` 官方示例的实时化调参。
 */
const SOX_AUDIO_EFFECTS = ['highpass', '100', 'compand', '0.05,0.2', '6:-70,-60,-20', '-3', '-90', '0.05']

/**
 * ffmpeg 实时滤波链：语音频带 + FFT 降噪 + 动态范围压缩（AGC）+ 限幅。
 *
 *   - highpass=f=100,lowpass=f=8000   语音频带（去低频轰鸣 / 高频嘶声）
 *   - afftdn=nr=12:nf=-40            FFT 自适应降噪（无需噪声样本，512 采样窗口≈32ms 延迟）
 *   - acompressor=...                动态范围压缩（≈ AGC）：阈值 0.1、3:1、makeup 2 倍
 *   - alimiter=limit=0.9             前瞻限幅，防削波失真
 * 全部是短窗口/前瞻滤波，不缓冲整段（区别于会引入秒级延迟的 dynaudnorm / loudnorm）。
 *
 * 注意：**回声消除（AEC）无法在命令行工具里实时实现**（需要回放参考信号）。外放时若出现
 * ASR 重字，请戴耳机 / 关外放 —— 这是 sox/ffmpeg 方案相对浏览器 getUserMedia（自带 AEC）的
 * 固有短板，属已知限制。
 */
const FFMPEG_AUDIO_FILTER =
  'highpass=f=100,lowpass=f=8000,afftdn=nr=12:nf=-40,' +
  'acompressor=threshold=0.1:ratio=3:attack=5:release=50:makeup=2,alimiter=limit=0.9'

class AudioCapture {
  private process: ChildProcess | null = null
  private _isCapturing = false
  private _frameBuffer: Buffer = Buffer.alloc(0)

  get isCapturing(): boolean {
    return this._isCapturing
  }

  /**
   * 检测系统是否安装了可用的音频采集工具。
   * 按平台优先级检测：
   *   macOS:   sox → ffmpeg
   *   Linux:   arecord → sox → ffmpeg
   *   Windows: ffmpeg
   */
  static async isSupported(): Promise<boolean> {
    const platform = os.platform()

    const tools =
      platform === 'darwin' ? ['sox', 'ffmpeg'] : platform === 'win32' ? ['ffmpeg'] : ['arecord', 'sox', 'ffmpeg'] // linux

    for (const tool of tools) {
      if (resolveBinary(tool)) return true
    }
    return false
  }

  /**
   * 启动系统音频采集。
   * 根据平台选择最佳命令，spawn 后 pipe stdout 作为 PCM 数据流。
   */
  async start(options: AudioCaptureOptions): Promise<void> {
    if (this._isCapturing) {
      // fire-and-forget：不等旧进程退出（stop() 会自己 SIGKILL 释放麦克风），保持启动延迟
      void this.stop()
    }

    const platform = os.platform()
    const built = this._buildCommand(platform)

    if (!built) {
      throw new Error('未找到可用的音频采集工具（sox/ffmpeg/arecord），请安装后重试')
    }
    const { command, args } = built

    try {
      this.process = spawn(command, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
      })

      this._frameBuffer = Buffer.alloc(0)

      // 分帧：将不规则的 stdout chunk 切分为固定 128ms 帧再发送
      // 与 Web 版 AudioWorklet 行为一致，确保 ASR 流式解码 + endpoint 检测正常工作
      this.process.stdout!.on('data', (data: Buffer) => {
        if (!this._isCapturing) return
        this._frameBuffer = Buffer.concat([this._frameBuffer, data])
        while (this._frameBuffer.length >= FRAME_SIZE) {
          const frame = this._frameBuffer.subarray(0, FRAME_SIZE)
          this._frameBuffer = this._frameBuffer.subarray(FRAME_SIZE)
          options.onAudioFrame(Buffer.from(frame))
        }
      })

      let stderrBuffer = ''
      this.process.stderr!.on('data', (data: Buffer) => {
        stderrBuffer += data.toString()
        // 保留最近 1KB 用于错误报告
        if (stderrBuffer.length > 1024) {
          stderrBuffer = stderrBuffer.slice(-1024)
        }
      })

      this.process.on('error', (err: Error) => {
        this._isCapturing = false
        options.onError(`音频采集启动失败: ${err.message}`)
      })

      this.process.on('exit', (code) => {
        if (this._isCapturing && code !== null && code !== 0) {
          options.onError(`音频采集进程异常退出 (code=${code}): ${stderrBuffer.trim()}`)
        }
        this._isCapturing = false
        this.process = null
      })

      this._isCapturing = true
      console.log(`[AudioCapture] Started: ${command} ${args.join(' ')}`)
    } catch (err) {
      this._isCapturing = false
      this.process = null
      const message = err instanceof Error ? err.message : String(err)
      throw new Error(`音频采集启动失败: ${message}`)
    }
  }

  /**
   * 停止采集：终止子进程并**等待它真正退出**（释放麦克风设备）。
   *
   * 先 SIGTERM；200ms 内没退就 SIGKILL —— `ffmpeg` 会拦截 SIGTERM 做「优雅收尾」，而对着
   * 持续采集的麦克风 + stdout 管道它可能卡住不退，导致系统麦克风指示灯一直亮（旧的 1000ms
   * 兜底太长）。1s 后再兜底结算，保证调用方绝不悬挂。
   *
   * @returns 子进程退出（或兜底超时）后 resolve —— 调用方 `await` 它即可确保麦克风已释放。
   */
  stop(): Promise<void> {
    this._isCapturing = false
    this._frameBuffer = Buffer.alloc(0)
    const proc = this.process
    this.process = null
    console.log('[AudioCapture] Stopped')
    if (!proc) return Promise.resolve()

    return new Promise<void>((resolve) => {
      // 已经退出 → 无需再 kill
      if (proc.exitCode !== null || proc.signalCode !== null) {
        resolve()
        return
      }
      let settled = false
      let escalateTimer: ReturnType<typeof setTimeout> | undefined
      let hardTimer: ReturnType<typeof setTimeout> | undefined
      const done = (): void => {
        if (settled) return
        settled = true
        if (escalateTimer) clearTimeout(escalateTimer)
        if (hardTimer) clearTimeout(hardTimer)
        resolve()
      }
      proc.once('exit', done)
      try {
        proc.kill('SIGTERM')
      } catch {
        done()
        return
      }
      escalateTimer = setTimeout(() => {
        if (proc.exitCode === null && proc.signalCode === null) {
          try {
            proc.kill('SIGKILL')
          } catch {
            /* already dead */
          }
        }
      }, 200)
      hardTimer = setTimeout(done, 1000)
    })
  }

  /** 根据平台构建采集命令，按优先级选择第一个可用的工具 */
  private _buildCommand(platform: string): { command: string; args: string[] } | null {
    const candidates: Array<{ command: string; args: string[] }> = []

    // 音频滤波（必须全部使用实时/零延迟滤波器，否则流式 ASR 会有明显延迟）：
    //   sox:   highpass + compand（AGC/压缩）
    //   ffmpeg: highpass + lowpass + afftdn（降噪）+ acompressor（AGC）+ alimiter（限幅）
    // 注意：不能用 dynaudnorm（1s 窗口）或 gain -n（需全局峰值），它们会缓冲导致延迟。
    // arecord 直接吐裸 PCM（无滤波）——Linux 上它排第一，故 Linux 无 AGC/降噪，属已知取舍。
    if (platform === 'darwin') {
      // macOS: sox → ffmpeg
      candidates.push({
        command: 'sox',
        args: ['-d', '-r', '16000', '-c', '1', '-b', '16', '-t', 'raw', '-', ...SOX_AUDIO_EFFECTS],
      })
      // ffmpeg on macOS uses avfoundation for audio input
      candidates.push({
        command: 'ffmpeg',
        args: [
          '-y',
          '-f',
          'avfoundation',
          '-i',
          ':0',
          '-ar',
          '16000',
          '-ac',
          '1',
          '-af',
          FFMPEG_AUDIO_FILTER,
          '-f',
          's16le',
          '-',
        ],
      })
    } else if (platform === 'linux') {
      // Linux: arecord → sox → ffmpeg
      candidates.push({
        command: 'arecord',
        args: ['-r', '16000', '-f', 'S16_LE', '-c', '1', '-t', 'raw', '-'],
      })
      candidates.push({
        command: 'sox',
        args: ['-d', '-r', '16000', '-c', '1', '-b', '16', '-t', 'raw', '-', ...SOX_AUDIO_EFFECTS],
      })
      candidates.push({
        command: 'ffmpeg',
        args: [
          '-y',
          '-f',
          'alsa',
          '-i',
          'default',
          '-ar',
          '16000',
          '-ac',
          '1',
          '-af',
          FFMPEG_AUDIO_FILTER,
          '-f',
          's16le',
          '-',
        ],
      })
    } else {
      // Windows: ffmpeg
      candidates.push({
        command: 'ffmpeg',
        args: [
          '-y',
          '-f',
          'dshow',
          '-i',
          'audio=Default-Audio Device',
          '-ar',
          '16000',
          '-ac',
          '1',
          '-af',
          FFMPEG_AUDIO_FILTER,
          '-f',
          's16le',
          '-',
        ],
      })
    }

    // Return the first candidate whose binary is available (PATH + common locations)
    for (const c of candidates) {
      const resolved = resolveBinary(c.command)
      if (resolved) {
        return { command: resolved, args: c.args }
      }
    }
    return null
  }
}

export { AudioCapture }
export const audioCapture = new AudioCapture()
