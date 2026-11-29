/**
 * 文件预览的纯函数层（Web / VS Code 共用）。
 *
 * 旧 Web 应用的 `FilePreview.vue`（`9df7101 项目结构调整` 前）里把「扩展名表 +
 * 类型判断 + 尺寸格式化」全写在组件内，重构时随组件一起丢失，文件浏览器于是
 * 失去了预览能力。这里把这部分抽成无副作用函数，组件只负责取数与渲染，
 * 两端的类型判断行为因此不会各自漂移，也便于单测。
 */

export type FilePreviewKind = 'text' | 'image' | 'video' | 'audio' | 'unsupported'

/** 扩展名 → 预览类别（与旧 `FilePreview.vue` 的 `extensionMap` 对齐并做了扩充）。 */
const KIND_BY_EXTENSION: Record<string, FilePreviewKind> = {
  // 图片
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  bmp: 'image',
  svg: 'image',
  ico: 'image',
  avif: 'image',
  tiff: 'image',
  tif: 'image',
  // 视频
  mp4: 'video',
  webm: 'video',
  mov: 'video',
  m4v: 'video',
  avi: 'video',
  mkv: 'video',
  flv: 'video',
  wmv: 'video',
  // 音频
  mp3: 'audio',
  wav: 'audio',
  ogg: 'audio',
  flac: 'audio',
  m4a: 'audio',
  aac: 'audio',
  opus: 'audio',
  wma: 'audio',
  // 文本 / 代码 / 配置
  txt: 'text',
  md: 'text',
  markdown: 'text',
  log: 'text',
  csv: 'text',
  tsv: 'text',
  json: 'text',
  jsonc: 'text',
  json5: 'text',
  xml: 'text',
  yaml: 'text',
  yml: 'text',
  toml: 'text',
  ini: 'text',
  cfg: 'text',
  conf: 'text',
  env: 'text',
  properties: 'text',
  html: 'text',
  htm: 'text',
  css: 'text',
  scss: 'text',
  sass: 'text',
  less: 'text',
  js: 'text',
  mjs: 'text',
  cjs: 'text',
  jsx: 'text',
  ts: 'text',
  tsx: 'text',
  vue: 'text',
  svelte: 'text',
  py: 'text',
  rb: 'text',
  php: 'text',
  go: 'text',
  rs: 'text',
  java: 'text',
  kt: 'text',
  swift: 'text',
  c: 'text',
  h: 'text',
  cpp: 'text',
  cc: 'text',
  hpp: 'text',
  cs: 'text',
  m: 'text',
  mm: 'text',
  sh: 'text',
  bash: 'text',
  zsh: 'text',
  fish: 'text',
  ps1: 'text',
  bat: 'text',
  sql: 'text',
  graphql: 'text',
  gql: 'text',
  proto: 'text',
  lua: 'text',
  r: 'text',
  gitignore: 'text',
  dockerignore: 'text',
  editorconfig: 'text',
  lock: 'text',
  diff: 'text',
  patch: 'text',
  srt: 'text',
  tex: 'text',
}

/** 小写扩展名（无扩展名时返回空串）。 */
export function fileExtension(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return ''
  return name.slice(dot + 1).toLowerCase()
}

/** 展示用文件名。 */
export function fileBaseName(path: string): string {
  return path.split(/[\\/]/).pop() || path
}

/**
 * 判定预览类别。MIME 优先（后端返回的 `mime_type` 更权威），扩展名兜底；
 * 两者都给不出结论时返回 `unsupported`，组件据此不发请求、直接提示。
 */
export function previewKind(path: string, mimeType?: string): FilePreviewKind {
  const mime = (mimeType ?? '').toLowerCase()
  if (mime) {
    if (mime.startsWith('image/')) return 'image'
    if (mime.startsWith('video/')) return 'video'
    if (mime.startsWith('audio/')) return 'audio'
    if (mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml') return 'text'
  }
  return KIND_BY_EXTENSION[fileExtension(path)] ?? 'unsupported'
}

/** 该类别走哪种后端编码：媒体走 base64，文本走 UTF-8。 */
export function previewEncoding(kind: FilePreviewKind): 'text' | 'base64' {
  return kind === 'text' || kind === 'unsupported' ? 'text' : 'base64'
}

/** 把 `content_base64` 拼成可直接塞进 `img/video/audio src` 的 data URL。 */
export function toDataUrl(base64: string, mimeType?: string): string {
  const mime = (mimeType ?? '').trim() || 'application/octet-stream'
  return `data:${mime};base64,${base64}`
}

/** MIME 兜底推导（后端没给 `mime_type` 时用扩展名猜一个够用的）。 */
export function guessMimeType(path: string, kind: FilePreviewKind): string {
  const ext = fileExtension(path)
  if (kind === 'image') {
    if (ext === 'svg') return 'image/svg+xml'
    return `image/${ext === 'jpg' ? 'jpeg' : ext || 'png'}`
  }
  if (kind === 'video') return ext === 'mov' ? 'video/quicktime' : `video/${ext || 'mp4'}`
  if (kind === 'audio') return ext === 'mp3' ? 'audio/mpeg' : `audio/${ext || 'wav'}`
  return 'text/plain'
}

/** 人类可读的尺寸（对齐旧预览弹窗的 `KB/MB` 展示）。 */
export function formatFileSize(bytes?: number): string {
  if (bytes === undefined || bytes === null || Number.isNaN(bytes)) return '-'
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const base = 1024
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(base)), units.length - 1)
  return `${parseFloat((bytes / base ** index).toFixed(2))} ${units[index]}`
}

/**
 * 文本预览要渲染的行。超过 `maxLines` 只保留前面的行并在末尾加省略提示，
 * 避免 10MB 的单行压缩包 JSON 之类把 DOM 撑爆。
 */
export function textLines(text: string, maxLines = 5000): { lines: string[]; omitted: number } {
  if (!text) return { lines: [], omitted: 0 }
  const all = text.split('\n')
  if (all.length <= maxLines) return { lines: all, omitted: 0 }
  return { lines: all.slice(0, maxLines), omitted: all.length - maxLines }
}
