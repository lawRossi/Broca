/**
 * TTS 播报纯逻辑（渲染进程安全，G5）。
 *
 * 依据后端 `agent_response` 分片（`retry_llm` 给每个流式 chunk 赋递增 `index`、同一响应同一
 * `message_id`；engine `_do_flush` 逐片下发）：
 * - 一条完整回复 = 同一 `message_id` 的 `content` 分片按 `index` 升序拼接；
 * - `reasoning_content`（思考）不朗读；
 * - 一次 turn 可能多次 LLM 生成（多个 `message_id`）→ 取「最后一条非空回复」朗读；
 * - `tts.enabled` 开关；`tts.voice` 指定系统音色（匹配不到则交给系统默认）。
 *
 * 流式播报（Task 3.2 / edge TTS）：`splitSentences` 把持续到达的回复增量按句末标点切成
 * 可朗读的句子（命中即派发，不等整段回复生成完），并兜底对超长无标点片段按逗号/定长切分。
 */
export interface ReplyFragment {
  /** 同一响应同一 message_id；缺省用 '' 归一组。 */
  message_id?: string
  content: string
  reasoning_content: string
  /** 分片序号（同一 message_id 内递增）。 */
  index: number
}

export interface VoiceLike {
  name: string
}

/** 单条消息的 content 分片按 index 升序拼成完整回复（忽略 reasoning_content / 空内容）。 */
export function assembleReplyByIndex(fragments: ReplyFragment[]): string {
  return fragments
    .filter((f) => typeof f.content === 'string' && f.content !== '')
    .slice()
    .sort((a, b) => a.index - b.index)
    .map((f) => f.content)
    .join('')
}

/**
 * 一次 turn 内所有 agent_response 分片 → 取「最后一条回复文本」：
 * 按 message_id 分组（保持出现顺序）→ 组内 assembleReplyByIndex → 从最后一组倒序取第一个非空。
 */
export function pickLastReplyText(fragments: ReplyFragment[]): string {
  const groups = new Map<string, ReplyFragment[]>()
  const order: string[] = []
  for (const f of fragments) {
    const key = f.message_id ?? ''
    let arr = groups.get(key)
    if (!arr) {
      arr = []
      groups.set(key, arr)
      order.push(key)
    }
    arr.push(f)
  }
  for (let i = order.length - 1; i >= 0; i--) {
    const text = assembleReplyByIndex(groups.get(order[i] as string) ?? []).trim()
    if (text) return text
  }
  return ''
}

/** 是否朗读（tts.enabled 开关，G5/F1）。 */
export function shouldSpeak(ttsEnabled: boolean): boolean {
  return ttsEnabled === true
}

/**
 * 依 `tts.voice` 选系统音色：
 * - 无可用语音（空列表）→ undefined（调用方降级，G5/F3）；
 * - 未指定 voiceName → undefined（用系统默认）；
 * - 指定且匹配到 → 该音色；匹配不到 → undefined（回退系统默认，不崩溃）。
 */
export function pickVoice<T extends VoiceLike>(
  voices: T[] | undefined | null,
  voiceName?: string,
): T | undefined {
  if (!voices || voices.length === 0) return undefined
  if (!voiceName) return undefined
  return voices.find((v) => v.name === voiceName)
}

// ---------- 流式播报：按句切分 ----------

/** 句末标点（中英文）：命中后即可派发朗读。 */
const SENTENCE_TERMINATORS = new Set(['。', '！', '？', '!', '?', '；', ';', '…', '\n'])
/** 句末标点后常跟的收尾符号（引号/括号）：并入同一句。 */
const TRAILING_CLOSERS = new Set(['」', '』', '”', '’', '"', "'", ')', '）', '】', '》'])
/** 超长无句末标点时优先在这些分隔符处切分。 */
const SOFT_SEPARATORS = ['，', ',', '、', '；', ';', ' ']

/**
 * 把持续到达的文本增量按句末标点切出可朗读的句子：
 * - 遇到句末标点（+收尾引号）即切出一句；
 * - 剩余未成句的部分保留在 `rest` 里等后续增量（不提前朗读半句）；
 * - 若残留片段超过 `maxLen` 仍无句末标点 → 优先在靠后的逗号/顿号处切，否则定长硬切，
 *   避免单句过长（合成慢、打断不灵）。
 */
export function splitSentences(
  input: string,
  maxLen = 80,
): { sentences: string[]; rest: string } {
  const sentences: string[] = []
  let start = 0
  let i = 0
  while (i < input.length) {
    if (SENTENCE_TERMINATORS.has(input[i] as string)) {
      let end = i + 1
      while (
        end < input.length &&
        (SENTENCE_TERMINATORS.has(input[end] as string) || TRAILING_CLOSERS.has(input[end] as string))
      )
        end++
      const seg = input.slice(start, end).trim()
      if (seg) sentences.push(seg)
      start = end
      i = end
    } else {
      i++
    }
  }
  let rest = input.slice(start)
  while (rest.length > maxLen) {
    const window = rest.slice(0, maxLen)
    let cut = -1
    for (const sep of SOFT_SEPARATORS) {
      const idx = window.lastIndexOf(sep)
      if (idx > cut) cut = idx
    }
    const segEnd = cut >= Math.floor(maxLen * 0.3) ? cut + 1 : maxLen
    const seg = rest.slice(0, segEnd).trim()
    if (seg) sentences.push(seg)
    rest = rest.slice(segEnd)
  }
  return { sentences, rest }
}

/** 是否含可朗读字符（Unicode 字母/数字/CJK）。纯标点/符号/空白 → 不朗读（edge 会返回 NO_AUDIO）。 */
export function hasSpeakable(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text)
}

/**
 * 把回复正文清洗为适合朗读的文本：
 * - 去掉围栏代码块（含未闭合的）、markdown 表格、图片、HTML 标签、裸 URL
 *   （朗读无意义且常触发无音频错误）；
 * - 链接/行内代码保留可读文本、去掉 markdown 标记符号（#、*、_、`、>、列表符号、
 *   分隔线、竖线/井号等特殊符号）。
 * 清洗后若无可朗读字符，调用方应跳过合成。
 */
export function toSpeakable(text: string): string {
  if (!text) return ''
  let t = text
  // 围栏代码块（``` / ~~~）整块丢弃
  t = t.replace(/```[\s\S]*?```/g, ' ')
  t = t.replace(/~~~[\s\S]*?~~~/g, ' ')
  // 未闭合的围栏代码块（流式/截断时）→ 从开始标记丢到结尾
  t = t.replace(/```[\s\S]*$/g, ' ')
  t = t.replace(/~~~[\s\S]*$/g, ' ')
  // markdown 表格：含竖线的行（表头/分隔行/数据行）整行丢弃
  t = t.replace(/^.*\|.*$/gm, ' ')
  // 行内代码保留其文本
  t = t.replace(/`([^`]*)`/g, '$1')
  t = t.replace(/`/g, ' ') // 残留反引号
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ') // 图片
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // 链接 → 文本
  t = t.replace(/<[^>]+>/g, ' ') // HTML 标签
  t = t.replace(/https?:\/\/\S+/g, ' ') // 裸 URL
  t = t.replace(/^[ \t]*#{1,6}[ \t]*/gm, '') // 标题井号
  t = t.replace(/^[ \t]*[-*+][ \t]+/gm, '') // 列表符号
  t = t.replace(/^[ \t]*>[ \t]?/gm, '') // 引用
  t = t.replace(/^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/gm, ' ') // 分隔线
  t = t.replace(/[*_~]+/g, ' ') // 强调/删除线
  t = t.replace(/[|#]+/g, ' ') // 残留竖线/井号等特殊符号
  t = t.replace(/[ \t]+/g, ' ')
  return t.trim()
}
