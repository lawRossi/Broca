/**
 * 统一文件上传模块
 *
 * 所有文件上传统一走后端本地落盘通道（`POST /api/files/upload`）：后端保存到
 * `<broca_home>/uploads/YYYYMMDD/<encodedName>_<uuid6>.<ext>`，返回 local media ref
 * 需要的元数据（local_path + sha256 + display url）。
 *
 * 外部对象存储（Cloudflare R2 / Supabase S3）直传通道已移除。
 */

import { sha256 as jsSha256 } from 'js-sha256'
import { apiClient } from './apiClient'

interface UploadResponseData {
  name: string
  url: string
  path: string
  local_path: string
  size: number
  type: string
  sha256: string
}

// ==================== 类型定义 ====================

export interface UploadResult {
  name: string
  url: string
  path: string
  size: number
  type: string
  /** 后端本地落盘时的绝对路径 */
  local_path?: string
  /** 文件内容的 SHA-256（hex），用于构造 media ref */
  sha256?: string
}

// ==================== SHA-256 计算 ====================

/** 将 ArrayBuffer 转为小写 hex 字符串 */
function toHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let hex = ''
  for (let i = 0; i < bytes.length; i++) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0')
  }
  return hex
}

/**
 * 计算 ArrayBuffer 的 SHA-256（hex）。
 * 优先使用 Web Crypto（crypto.subtle，仅 secure context：https / localhost 可用）；
 * 非 secure context（http 非 localhost）或不可用时回退到纯 JS 实现 js-sha256，
 * 保证 sha256 始终可得，避免 media ref 无法构造。
 */
export async function computeSha256FromBuffer(buffer: ArrayBuffer): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    try {
      const digest = await crypto.subtle.digest('SHA-256', buffer)
      return toHex(digest)
    } catch {
      // 非 secure context 等情况下 crypto.subtle 会抛错，回退到纯 JS 实现
    }
  }
  return jsSha256(new Uint8Array(buffer))
}

/** 计算 File 的 SHA-256（hex） */
export async function computeSha256(file: File): Promise<string> {
  return computeSha256FromBuffer(await file.arrayBuffer())
}

// ==================== 上传（后端本地落盘） ====================

/**
 * 上传单个文件到后端本地磁盘。
 * 返回 local_path + sha256，供后续构造 local media ref 使用。
 * @param file 要上传的文件
 * @param customPath 自定义路径（可选，后端当前忽略，仅保留参数兼容）
 * @returns 上传结果
 */
export async function uploadFile(file: File, customPath?: string): Promise<UploadResult> {
  return uploadToBackend(file, customPath)
}

/** 后端本地落盘通道 */
async function uploadToBackend(file: File, customPath?: string): Promise<UploadResult> {
  const formData = new FormData()
  formData.append('file', file, file.name)
  if (customPath) formData.append('path', customPath)

  const data = (await apiClient.call('uploadFile', formData as unknown as Record<string, unknown>, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 120000,
  })) as UploadResponseData

  return {
    name: data.name,
    url: data.url,
    path: data.path,
    size: data.size,
    type: data.type,
    local_path: data.local_path,
    sha256: data.sha256,
  }
}
