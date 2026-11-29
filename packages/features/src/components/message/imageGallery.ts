/**
 * 图片附件 → 放大预览画廊（共享唯一实现）。
 *
 * 为什么单独抽一层：
 * - 缩略图在 TurnCard（历史轮次卡片）和 MessageItem（明细消息）里都会出现，
 *   两边必须用同一套「哪些算图片 / 展示地址怎么解析 / 点第几张」的规则；
 * - `url` 必须走 `resolveMediaUrl` 才能既兼容后端的 `/api/files/raw?path=`，
 *   也兼容历史数据里缺前缀的 `/files/raw?path=`（见 `mediaUrl.ts`）。
 */
import type { MessageFileRef } from '@broca/protocol'
import { resolveMediaUrl } from './mediaUrl.ts'

/** 一张可放大的图片（`url` 已按宿主 base 解析完成）。 */
export interface LightboxImage {
  name: string
  url: string
}

/** 画廊条目：额外带上它在原始附件数组里的下标，便于缩略图反查。 */
export interface GalleryImage extends LightboxImage {
  fileIndex: number
}

const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|bmp|svg|avif|ico)$/iu

/**
 * 是否图片附件。优先看 MIME（后端 `type`）；早期/历史数据可能没有 `type`，
 * 再用扩展名兜底，否则老图片会退化成文件卡片。
 */
export function isImageAttachment(file: Pick<MessageFileRef, 'type' | 'name'> & { type?: string }): boolean {
  if (file.type?.startsWith('image/')) return true
  return !file.type && IMAGE_EXT.test(file.name ?? '')
}

/**
 * 把附件列表收敛成画廊。非图片附件（文档、压缩包…）不参与放大预览。
 * @param base 宿主注入的媒体 base（`/api` 或 `<后端 origin>/api`）
 */
export function imageGallery(files: readonly MessageFileRef[] | null | undefined, base: string): GalleryImage[] {
  const gallery: GalleryImage[] = []
  ;(files ?? []).forEach((file, fileIndex) => {
    if (!isImageAttachment(file)) return
    gallery.push({ name: file.name, url: resolveMediaUrl(file.url, base), fileIndex })
  })
  return gallery
}
