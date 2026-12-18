/**
 * Edge TTS 常用音色下拉选项（渲染进程安全，纯数据 + 纯函数，无 node 依赖）。
 *
 * 用于配置弹窗把 `tts.voice` 从自由文本改成下拉选择；`value` 即 Edge 音色名
 * （`zh-CN-XiaoxiaoNeural` 之类），`label` 为带说明的中文友好名。
 * 空值 `''` 表示「默认」（主进程回落到 `zh-CN-XiaoxiaoNeural`）。
 */
export interface VoiceOption {
  value: string
  label: string
}

/** 空值的“默认”项（value='' → 主进程用默认音色）。 */
export const DEFAULT_VOICE_OPTION: VoiceOption = {
  value: '',
  label: '默认（晓晓 zh-CN-XiaoxiaoNeural）',
}

/** 精选常用 Edge 神经音色（普通话 / 方言 / 粤语 / 台湾 / 英语）。 */
export const EDGE_VOICES: VoiceOption[] = [
  // 普通话
  { value: 'zh-CN-XiaoxiaoNeural', label: '晓晓 · 女 · 温柔（普通话）' },
  { value: 'zh-CN-XiaoyiNeural', label: '晓伊 · 女 · 活泼（普通话）' },
  { value: 'zh-CN-YunxiNeural', label: '云希 · 男 · 阳光（普通话）' },
  { value: 'zh-CN-YunyangNeural', label: '云扬 · 男 · 专业播报（普通话）' },
  { value: 'zh-CN-YunjianNeural', label: '云健 · 男 · 激情（普通话）' },
  { value: 'zh-CN-YunxiaNeural', label: '云夏 · 男 · 少年（普通话）' },
  // 方言
  { value: 'zh-CN-liaoning-XiaobeiNeural', label: '晓北 · 女 · 东北话' },
  { value: 'zh-CN-shaanxi-XiaoniNeural', label: '晓妮 · 女 · 陕西话' },
  // 粤语 / 台湾
  { value: 'zh-HK-HiuMaanNeural', label: '曉曼 · 女 · 粤语' },
  { value: 'zh-HK-WanLungNeural', label: '雲龍 · 男 · 粤语' },
  { value: 'zh-TW-HsiaoChenNeural', label: '曉臻 · 女 · 台湾国语' },
  { value: 'zh-TW-YunJheNeural', label: '雲哲 · 男 · 台湾国语' },
  // 英语
  { value: 'en-US-AriaNeural', label: 'Aria · 女 · 英语(美)' },
  { value: 'en-US-GuyNeural', label: 'Guy · 男 · 英语(美)' },
  { value: 'en-US-EmmaMultilingualNeural', label: 'Emma · 女 · 多语种' },
]

/**
 * 组装下拉选项列表：
 * - 首项为「默认」；
 * - 其后为常用音色；
 * - 若当前配置值 `current` 非空且不在列表内（用户手改过 config.json），
 *   追加一项 `"<值>（当前）"` 以保留、不至于显示成默认。
 */
export function voiceSelectOptions(current?: string): VoiceOption[] {
  const opts: VoiceOption[] = [DEFAULT_VOICE_OPTION, ...EDGE_VOICES]
  if (current && !opts.some((o) => o.value === current)) {
    opts.push({ value: current, label: `${current}（当前）` })
  }
  return opts
}

/** 把 `string[]` 或 `VoiceOption[]` 归一为 `VoiceOption[]`（value=label）。 */
export function normalizeVoiceOptions(
  options: ReadonlyArray<string | VoiceOption> | undefined,
): VoiceOption[] {
  return (options ?? []).map((o) => (typeof o === 'string' ? { value: o, label: o } : o))
}
