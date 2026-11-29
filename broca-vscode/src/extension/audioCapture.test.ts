/**
 * R3.4 覆盖率补测 —— Extension Host 麦克风采集（`audioCapture.ts`，84 行零覆盖）。
 *
 * 该模块通过 sox/ffmpeg/arecord 拉 PCM 流。测试把 `child_process` / `os` / `fs`
 * 全部打桩（不 spawn 真实进程、不读系统 PATH），覆盖工具探测、分帧、错误与退出语义。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'

const execFileSync = vi.fn()
const spawn = vi.fn()
vi.mock('child_process', () => {
  const mock = {
    execFileSync: (...args: unknown[]) => execFileSync(...args),
    spawn: (...args: unknown[]) => spawn(...args),
  }
  return { ...mock, default: mock }
})

const platform = { current: 'darwin' }
const existsSync = vi.fn(() => false)
vi.mock('os', () => ({ platform: () => platform.current }))
vi.mock('fs', () => ({
  existsSync: (...args: unknown[]) => existsSync(...args),
}))

const { AudioCapture } = await import('./audioCapture.ts')

class FakeProcess extends EventEmitter {
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  // a real `kill()` only sets signalCode once the process actually dies; tests opt in
  kill = vi.fn<(signal: string) => boolean>(() => true)
}

const FRAME_SIZE = 8192

/** Make `command -v <tool>` answer like a shell would: only the requested tool resolves. */
function onlyTool(available: string[]) {
  execFileSync.mockImplementation((_sh: string, args: string[]) => {
    const probed = available.find((tool) => String(args).includes(tool))
    if (!probed) throw new Error('not found')
    return Buffer.from(`${probed}\n`)
  })
}

describe('AudioCapture tool detection', () => {
  beforeEach(() => {
    execFileSync.mockReset()
    existsSync.mockReset()
    existsSync.mockReturnValue(false)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    platform.current = 'darwin'
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('reports support when the preferred tool is on PATH', async () => {
    onlyTool(['sox', 'ffmpeg'])
    await expect(AudioCapture.isSupported()).resolves.toBe(true)
    expect(execFileSync.mock.calls[0]![0]).toBe('/bin/sh')
    expect(String(execFileSync.mock.calls[0]![1])).toContain('command -v sox')
  })

  it('falls back to the next candidate tool and gives up when none exist', async () => {
    // macOS: sox missing → ffmpeg present
    onlyTool(['ffmpeg'])
    await expect(AudioCapture.isSupported()).resolves.toBe(true)

    execFileSync.mockReset()
    execFileSync.mockImplementation(() => {
      throw new Error('missing')
    })
    platform.current = 'linux'
    await expect(AudioCapture.isSupported()).resolves.toBe(false)
  })

  it('checks the well-known install directories when PATH lookup fails', async () => {
    execFileSync.mockImplementation(() => {
      throw new Error('not in PATH')
    })
    existsSync.mockImplementation((candidate: string) => candidate === '/opt/homebrew/bin/sox')
    await expect(AudioCapture.isSupported()).resolves.toBe(true)
  })

  it('uses cmd/where on windows and has no extra search paths', async () => {
    execFileSync.mockReset()
    execFileSync.mockImplementation((_sh: string, args: string[]) => {
      if (String(args).startsWith('cmd')) throw new Error('nope')
      return Buffer.from('')
    })
    existsSync.mockReturnValue(false)
    platform.current = 'win32'
    await expect(AudioCapture.isSupported()).resolves.toBe(false)
    // empty output from `where` counts as "not found"
    expect(execFileSync).toHaveBeenCalled()
  })
})

describe('AudioCapture streaming', () => {
  let capture: InstanceType<typeof AudioCapture>
  let child: FakeProcess
  let frames: Buffer[]
  let errors: string[]

  beforeEach(() => {
    execFileSync.mockReset()
    onlyTool(['sox', 'ffmpeg'])
    spawn.mockReset()
    child = new FakeProcess()
    spawn.mockReturnValue(child)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.useFakeTimers()
    platform.current = 'darwin'
    capture = new AudioCapture()
    frames = []
    errors = []
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  const options = () => ({
    onAudioFrame: (data: Buffer) => frames.push(data),
    onError: (message: string) => errors.push(message),
  })

  it('spawns the resolved sox command with the 16kHz raw filter chain', async () => {
    await capture.start(options())

    expect(capture.isCapturing).toBe(true)
    expect(spawn).toHaveBeenCalledWith(
      'sox',
      ['-d', '-r', '16000', '-c', '1', '-b', '16', '-t', 'raw', '-', 'highpass', '100', 'gain', '3'],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
  })

  it('falls back to ffmpeg when sox is missing on macOS', async () => {
    onlyTool(['ffmpeg'])
    await capture.start(options())
    expect(spawn.mock.calls[0]![0]).toBe('ffmpeg')
    expect(spawn.mock.calls[0]![1]).toContain('avfoundation')
  })

  it('uses arecord first on linux and ffmpeg/dshow on windows', async () => {
    platform.current = 'linux'
    onlyTool(['arecord', 'sox', 'ffmpeg'])
    await capture.start(options())
    expect(spawn.mock.calls.at(-1)![0]).toBe('arecord')
    capture.stop()

    platform.current = 'win32'
    onlyTool(['ffmpeg'])
    await capture.start(options())
    expect(spawn.mock.calls.at(-1)![0]).toBe('ffmpeg')
    expect(spawn.mock.calls.at(-1)![1]).toContain('dshow')
  })

  it('throws a helpful error when no capture tool exists', async () => {
    execFileSync.mockImplementation(() => {
      throw new Error('missing')
    })
    existsSync.mockReturnValue(false)
    await expect(capture.start(options())).rejects.toThrow(/未找到可用的音频采集工具/)
    expect(capture.isCapturing).toBe(false)
  })

  it('re-frames the raw stream into fixed 128ms chunks', async () => {
    await capture.start(options())

    child.stdout.emit('data', Buffer.alloc(FRAME_SIZE - 1))
    expect(frames).toHaveLength(0)

    child.stdout.emit('data', Buffer.alloc(2))
    expect(frames).toHaveLength(1)
    expect(frames[0]!.length).toBe(FRAME_SIZE)

    child.stdout.emit('data', Buffer.alloc(FRAME_SIZE * 2))
    expect(frames).toHaveLength(3)
  })

  it('ignores frames that arrive after stop', async () => {
    await capture.start(options())
    capture.stop()
    child.stdout.emit('data', Buffer.alloc(FRAME_SIZE * 2))
    expect(frames).toHaveLength(0)
  })

  it('reports a spawn error through onError', async () => {
    await capture.start(options())
    child.emit('error', new Error('EACCES'))
    expect(errors[0]).toBe('音频采集启动失败: EACCES')
    expect(capture.isCapturing).toBe(false)
  })

  it('a non-zero exit reports the trimmed stderr tail', async () => {
    await capture.start(options())
    child.stderr.emit('data', Buffer.from('boom: no device\n'))
    child.emit('exit', 1)
    expect(errors[0]).toContain('音频采集进程异常退出 (code=1): boom: no device')
    expect(capture.isCapturing).toBe(false)
  })

  it('a clean exit stays silent', async () => {
    await capture.start(options())
    child.emit('exit', 0)
    expect(errors).toHaveLength(0)
    expect(capture.isCapturing).toBe(false)
  })

  it('keeps only the last 1KB of stderr', async () => {
    await capture.start(options())
    child.stderr.emit('data', Buffer.alloc(2048, 'x'))
    child.stderr.emit('data', Buffer.from('TAIL'))
    child.emit('exit', 2)
    expect(errors[0]).toContain('TAIL')
    expect(errors[0]!.length).toBeLessThan(1100)
  })

  it('restarting stops the previous process first', async () => {
    await capture.start(options())
    const first = child
    await capture.start(options())
    expect(first.kill).toHaveBeenCalledWith('SIGTERM')
  })

  it('stop sends SIGTERM then escalates to SIGKILL if the process lingers', async () => {
    await capture.start(options())
    child.exitCode = null
    child.signalCode = null
    capture.stop()
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
    expect(capture.isCapturing).toBe(false)

    await vi.advanceTimersByTimeAsync(1000)
    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
  })

  it('stop is a no-op when nothing is running and tolerates a dead process', () => {
    expect(() => capture.stop()).not.toThrow()
    expect(capture.isCapturing).toBe(false)
  })
})
