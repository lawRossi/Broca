import { describe, expect, it } from 'vitest'
import {
  DEFAULT_VOICE_OPTION,
  EDGE_VOICES,
  normalizeVoiceOptions,
  voiceSelectOptions,
} from './ttsVoices'

describe('ttsVoices（Edge 音色下拉选项）', () => {
  it('默认选项 value 为空（回落主进程默认音色）', () => {
    expect(DEFAULT_VOICE_OPTION.value).toBe('')
    expect(voiceSelectOptions()[0]).toEqual(DEFAULT_VOICE_OPTION)
  })

  it('包含常用中文音色且 value 为合法 Edge 音色名', () => {
    const values = EDGE_VOICES.map((v) => v.value)
    expect(values).toContain('zh-CN-XiaoxiaoNeural')
    expect(values).toContain('zh-CN-YunxiNeural')
    // value 形如 xx-XX-XxxNeural 或带方言段 xx-XX-liaoning-XxxNeural
    for (const v of values) expect(v).toMatch(/^[a-z]{2}-[A-Z]{2}-(\w+-)?\w+Neural$/)
  })

  it('voiceSelectOptions 保留配置里自定义的音色（不在列表则追加）', () => {
    const opts = voiceSelectOptions('ja-JP-NanamiNeural')
    expect(opts.some((o) => o.value === 'ja-JP-NanamiNeural')).toBe(true)
    // 已在列表内的不重复追加
    const opts2 = voiceSelectOptions('zh-CN-XiaoxiaoNeural')
    expect(opts2.filter((o) => o.value === 'zh-CN-XiaoxiaoNeural').length).toBe(1)
    // 空值不追加
    expect(voiceSelectOptions(undefined).length).toBe(1 + EDGE_VOICES.length)
  })

  it('normalizeVoiceOptions 兼容 string[] 与对象数组', () => {
    expect(normalizeVoiceOptions(['auto', 'enter'])).toEqual([
      { value: 'auto', label: 'auto' },
      { value: 'enter', label: 'enter' },
    ])
    expect(normalizeVoiceOptions([{ value: 'a', label: 'A' }])).toEqual([
      { value: 'a', label: 'A' },
    ])
    expect(normalizeVoiceOptions(undefined)).toEqual([])
  })
})
