/**
 * 附件展示 URL 解析（Web / VS Code 共用）。
 *
 * 后端产出的展示 URL 都是 **API 相对** 的：`/api/files/raw?path=...`（本地上传通道 /
 * `read_image` 的 local 媒体引用）。这类 URL 只有在「与后端同源」时才可直接丢给
 * `<img src>`：
 *
 * - Web：`/api` 由 vite（dev）/ nginx（prod）反代到后端 → 用默认 `mediaBaseUrl = '/api'`
 *   即可，解析结果仍是 `/api/files/raw?...`；
 * - VS Code webview：页面来源是 `vscode-webview://`，相对路径会被当成 webview 内部资源
 *   → 必须带上后端 origin，宿主传 `mediaBaseUrl = \`${serverUrl}/api\``。
 *
 * 同时兼容**历史数据**：早期后端返回不带 `/api` 前缀的 `/files/raw?path=...`，
 * 这种 URL 在浏览器里直接 404（vite 只代理 `/api`），因此这里统一补齐前缀后再拼接
 * API base —— 老消息里的粘贴图片也能恢复显示，不需要数据迁移。
 */

import { inject, type InjectionKey } from 'vue'

/** 宿主的 API base（`/api` 或 `${serverUrl}/api`）；由 `createBrocaPlugin` 提供。 */
export const MEDIA_BASE_KEY: InjectionKey<string> = Symbol.for('broca.mediaBase')

/** 默认 API base：与 Web 的 `http.baseURL` 一致（同源反代）。 */
export const DEFAULT_MEDIA_BASE = '/api'

/** 已带 scheme 的绝对 URL（https: / data: / blob: / ref: …）或协议相对 URL。 */
const ABSOLUTE_URL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i

/**
 * 把后端展示 URL 解析成宿主可加载的绝对/同源 URL。
 *
 * - 空值 → `''`（`<img src="">` 会显示破图，宁可留空也不拼出无效地址）
 * - 绝对 URL（云存储公网地址、data:、ref: 等）→ 原样返回
 * - 非 `/` 开头的相对路径 → 原样返回（不由本函数猜测）
 * - `/api/...` 或 `/files/...` → 归一成 `${mediaBase}/files/...` 形式
 */
export function resolveMediaUrl(url: string | null | undefined, mediaBase: string = DEFAULT_MEDIA_BASE): string {
  if (!url) return ''
  if (ABSOLUTE_URL.test(url)) return url
  if (!url.startsWith('/')) return url

  // `/api/xxx` 与历史 `/xxx` 归一到同一个「API 相对路径」再拼宿主 base。
  const apiPath = url === '/api' || url.startsWith('/api/') ? url.slice('/api'.length) : url
  const base = mediaBase.replace(/\/+$/, '')
  return `${base}${apiPath}`
}

/** 组件内使用：读取宿主注入的 API base（未接线时回落到 Web 同源约定）。 */
export function useMediaBase(): string {
  return inject(MEDIA_BASE_KEY, DEFAULT_MEDIA_BASE)
}
