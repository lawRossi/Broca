/**
 * 文件预览纯函数回归（`9df7101 项目结构调整` 丢掉旧 `FilePreview.vue` 后，
 * 文件浏览器一度完全没有预览能力；这里的类型判断是弹窗取数的唯一依据）。
 */
import { describe, expect, it } from 'vitest'
import {
  fileBaseName,
  fileExtension,
  formatFileSize,
  guessMimeType,
  previewEncoding,
  previewKind,
  textLines,
  toDataUrl,
} from './filePreview.ts'

describe('fileExtension / fileBaseName', () => {
  it('handles unix and windows separators plus dotfiles', () => {
    expect(fileExtension('/a/b/README.md')).toBe('md')
    expect(fileExtension('C:\\ws\\src\\App.Vue')).toBe('vue')
    // dotfile 不算扩展名
    expect(fileExtension('/ws/.gitignore')).toBe('')
    expect(fileExtension('/ws/TrailingDot.')).toBe('')
    expect(fileBaseName('/a/b/README.md')).toBe('README.md')
    expect(fileBaseName('C:\\ws\\x.ts')).toBe('x.ts')
    expect(fileBaseName('')).toBe('')
  })
})

describe('previewKind', () => {
  it('uses mime type first', () => {
    expect(previewKind('a.bin', 'image/png')).toBe('image')
    expect(previewKind('a.bin', 'video/mp4')).toBe('video')
    expect(previewKind('a.bin', 'audio/mpeg')).toBe('audio')
    expect(previewKind('a.bin', 'text/plain')).toBe('text')
    expect(previewKind('a.bin', 'application/json')).toBe('text')
    expect(previewKind('a.bin', 'application/xml')).toBe('text')
  })

  it('falls back to the extension table', () => {
    expect(previewKind('/ws/logo.PNG')).toBe('image')
    expect(previewKind('/ws/clip.webm')).toBe('video')
    expect(previewKind('/ws/voice.mp3')).toBe('audio')
    expect(previewKind('/ws/src/main.ts')).toBe('text')
    expect(previewKind('/ws/config.yaml')).toBe('text')
    expect(previewKind('/ws/Makefile')).toBe('unsupported')
    expect(previewKind('/ws/archive.zip')).toBe('unsupported')
  })
})

describe('previewEncoding', () => {
  it('sends media as base64 and everything else as text', () => {
    expect(previewEncoding('text')).toBe('text')
    expect(previewEncoding('unsupported')).toBe('text')
    expect(previewEncoding('image')).toBe('base64')
    expect(previewEncoding('video')).toBe('base64')
    expect(previewEncoding('audio')).toBe('base64')
  })
})

describe('toDataUrl / guessMimeType', () => {
  it('builds a data url and defaults the mime', () => {
    expect(toDataUrl('AAA', 'image/png')).toBe('data:image/png;base64,AAA')
    expect(toDataUrl('AAA')).toBe('data:application/octet-stream;base64,AAA')
  })

  it('guesses a usable mime when the backend omits it', () => {
    expect(guessMimeType('/a/pic.jpg', 'image')).toBe('image/jpeg')
    expect(guessMimeType('/a/pic.svg', 'image')).toBe('image/svg+xml')
    expect(guessMimeType('/a/clip.mov', 'video')).toBe('video/quicktime')
    expect(guessMimeType('/a/voice.mp3', 'audio')).toBe('audio/mpeg')
    expect(guessMimeType('/a/x.txt', 'text')).toBe('text/plain')
  })
})

describe('formatFileSize', () => {
  it('renders human readable sizes', () => {
    expect(formatFileSize(undefined)).toBe('-')
    expect(formatFileSize(0)).toBe('0 B')
    expect(formatFileSize(512)).toBe('512 B')
    expect(formatFileSize(1024)).toBe('1 KB')
    expect(formatFileSize(1536)).toBe('1.5 KB')
    expect(formatFileSize(1024 * 1024)).toBe('1 MB')
  })
})

describe('textLines', () => {
  it('keeps everything under the cap', () => {
    expect(textLines('a\nb')).toEqual({ lines: ['a', 'b'], omitted: 0 })
    expect(textLines('')).toEqual({ lines: [], omitted: 0 })
  })

  it('truncates very long files and reports the omitted line count', () => {
    const text = Array.from({ length: 10 }, (_, i) => `l${i}`).join('\n')
    expect(textLines(text, 3)).toEqual({ lines: ['l0', 'l1', 'l2'], omitted: 7 })
  })
})
