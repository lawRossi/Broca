/**
 * Unified-diff parsing shared by the Web and VS Code hosts (main-branch parity).
 *
 * The backend returns the raw `git diff` output for a single file
 * (`GET /session/:id/turns/:turnId/file-diff`). We render it as a flat list of
 * coloured lines with a trailing line number on the new side, matching the
 * pre-refactor `ChatTurnCard` diff dialog.
 */

export interface UnifiedDiffLine {
  /** Line text without the leading `+`/`-`/space marker. */
  text: string
  /** `add` = `+`, `del` = `-`, `ctx` = unchanged, `head` = hunk header. */
  type: 'add' | 'del' | 'ctx' | 'head'
  /** New-file line number for `add`/`ctx`; `null` for `del` (old-file line). */
  lineNum: number | null
}

/** Git metadata lines we never render (they only describe the patch, not content). */
const SKIP_PREFIXES = [
  'diff --git',
  'index ',
  '--- ',
  '+++ ',
  'new file mode',
  'deleted file mode',
  'old mode',
  'new mode',
  'rename from',
  'rename to',
  'copy from',
  'copy to',
  'similarity index',
  'dissimilarity index',
  'Binary files',
] as const

/** `@@ -oldStart,oldLen +newStart,newLen @@` → the new-side start line, or null. */
function hunkStart(line: string): number | null {
  const match = /@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line)
  return match ? Number.parseInt(match[1]!, 10) : null
}

/**
 * Parse raw unified-diff text into displayable lines (main-branch parity).
 *
 * Empty input yields an empty array (the caller renders a “无变更” placeholder).
 */
export function parseUnifiedDiff(raw: string): UnifiedDiffLine[] {
  if (!raw) return []
  const lines: UnifiedDiffLine[] = []
  let newLineNum = 0
  // A trailing newline yields a spurious empty final segment; drop exactly one.
  const rows = raw.endsWith('\n') ? raw.slice(0, -1).split('\n') : raw.split('\n')

  for (const rawLine of rows) {
    if (SKIP_PREFIXES.some((prefix) => rawLine.startsWith(prefix))) continue

    if (rawLine.startsWith('@@')) {
      const start = hunkStart(rawLine)
      if (start !== null) newLineNum = start
      continue
    }
    // "\ No newline at end of file" — noise.
    if (rawLine.startsWith('\\')) continue

    if (rawLine.startsWith('+')) {
      lines.push({ text: rawLine.slice(1), type: 'add', lineNum: newLineNum })
      newLineNum++
    } else if (rawLine.startsWith('-')) {
      lines.push({ text: rawLine.slice(1), type: 'del', lineNum: null })
    } else {
      // Context lines keep their leading space so columns stay aligned in `pre`.
      lines.push({ text: rawLine, type: 'ctx', lineNum: newLineNum })
      newLineNum++
    }
  }
  return lines
}
