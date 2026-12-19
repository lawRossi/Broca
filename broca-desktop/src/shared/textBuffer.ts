/**
 * 识别文本缓冲区（纯逻辑，渲染进程安全）。
 *
 * 累加语义 = 追加（append，不覆盖）；清除语义 = 清空后从空重新累加。
 * 对应 G3/F2（只保留单段/覆盖）与 G3/F3（清除后残留/新文本拼旧文本）。
 */

/** 追加一段识别文本到缓冲区（不覆盖已有内容）。 */
export function appendText(buffer: string, segment: string): string {
  if (!segment) return buffer
  return buffer + segment
}

/** 清空缓冲区（从空重新开始累加）。 */
export function clearText(): string {
  return ''
}

/** 缓冲区是否为空（空/纯空白都算空 —— 用于「空文本不发送」，G3/F6）。 */
export function isEmptyText(buffer: string): boolean {
  return buffer.trim() === ''
}
