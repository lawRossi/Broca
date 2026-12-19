/**
 * 输入框补全 token 解析（移植自 packages/features/src/components/input/completion.ts）。
 *
 * 支持三种触发符：
 * - `@` agent 提及（需要词边界，避免 `mail@example.com` 误触发）
 * - `/` 命令（需要词边界）
 * - `#` 文件路径（可紧贴前文，如 `看docs#src/ma`）
 *
 * 只匹配文本末尾的 token（无需平台相关的光标 API）。纯逻辑、无 DOM/网络依赖。
 */
export type CompletionTrigger = '@' | '#' | '/'

export interface CompletionOption {
  readonly id: string
  readonly label: string
  readonly description?: string
}

export interface CompletionSource {
  readonly trigger: CompletionTrigger
  readonly options?: readonly CompletionOption[]
  readonly resolve?: (query: string) => CompletionOption[] | Promise<CompletionOption[]>
}

export interface CompletionToken {
  readonly trigger: CompletionTrigger
  readonly query: string
  readonly start: number
}

// `@` / `/` 需要词边界；`#` 可紧贴前文。两支都锚定 `$`，只命中末尾 token。
const TOKEN_RE = /(?:(?:^|\s)([@/])|(#))([\w./-]*)$/

/** 仅末尾 token 生效，避免依赖平台相关 caret API。 */
export function detectCompletionToken(text: string): CompletionToken | null {
  const match = TOKEN_RE.exec(text)
  if (!match) return null
  const trigger = (match[1] ?? match[2]) as CompletionTrigger
  const query = match[3] ?? ''
  return { trigger, query, start: text.length - query.length - 1 }
}

export function applyCompletion(text: string, token: CompletionToken, option: CompletionOption): string {
  const suffix = option.label.includes(' ') ? `{${option.id}}` : option.label
  // `#` 只是文件搜索的 UI 触发符，消息里要留裸路径；目录下钻由调用方保留触发符（见 choose）。
  const prefix = token.trigger === '#' ? '' : token.trigger
  return `${text.slice(0, token.start)}${prefix}${suffix} `
}

export async function resolveOptions(
  sources: readonly CompletionSource[],
  token: CompletionToken,
): Promise<readonly CompletionOption[]> {
  for (const source of sources) {
    if (source.trigger !== token.trigger) continue
    if (source.resolve) return await source.resolve(token.query)
    return (source.options ?? []).filter((option) =>
      option.label.toLowerCase().includes(token.query.toLowerCase()),
    )
  }
  return []
}
