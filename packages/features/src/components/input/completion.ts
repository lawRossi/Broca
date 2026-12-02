/** Completion token detection shared by Web and VS Code chat inputs (C01). */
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

// `@` mention and `/` command still need a word boundary (so `mail@example.com`
// does not open the mention list), but `#` file paths may be glued to the text
// before them. Both branches anchor at `$`, so only the trailing token matches.
const TOKEN_RE = /(?:(?:^|\s)([@/])|(#))([\w./-]*)$/

/** Only the trailing token is active; this avoids needing platform-specific caret APIs. */
export function detectCompletionToken(text: string): CompletionToken | null {
  const match = TOKEN_RE.exec(text)
  if (!match) return null
  const trigger = (match[1] ?? match[2]) as CompletionTrigger
  const query = match[3] ?? ''
  return { trigger, query, start: text.length - query.length - 1 }
}

export function applyCompletion(text: string, token: CompletionToken, option: CompletionOption): string {
  const suffix = option.label.includes(' ') ? `{${option.id}}` : option.label
  // `#` is only a UI trigger for file search — the message should contain the
  // bare path. Directory drill-down keeps the trigger (see ChatInput.choose()).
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
    return (source.options ?? []).filter((option) => option.label.toLowerCase().includes(token.query.toLowerCase()))
  }
  return []
}
