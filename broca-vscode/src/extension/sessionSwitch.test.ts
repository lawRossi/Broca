/**
 * 会话抽屉切换到别的会话 → 宿主「换面板」的纯决策。
 *
 * 回归背景（VS Code 独有）：抽屉里切会话时宿主只更新了面板标题和 `globalState`，
 * 面板的 socket / 历史 / workspace 仍绑定创建时的 sessionId —— 用户切了会话却还是
 * 旧内容（甚至旧会话的消息继续推进来）。现在切会话改成「同一列新开目标会话的面板，
 * 然后关掉旧面板」，决策逻辑抽在这里，`vscode` project 直接单测。
 */
import { describe, expect, it } from 'vitest'
import { findSessionIdForPanel, planOpenInNewPanel, planSessionSwitch } from './sessionSwitch'

describe('findSessionIdForPanel', () => {
  it('反查 panels（sessionId → panel）里该面板对应的会话', () => {
    const a = { id: 'panel-a' }
    const b = { id: 'panel-b' }
    const panels = new Map([
      ['s-a', a],
      ['s-b', b],
    ])
    expect(findSessionIdForPanel(panels, b)).toBe('s-b')
    expect(findSessionIdForPanel(panels, a)).toBe('s-a')
  })

  it('面板不在表里时返回 undefined（调用方据此只更新记录、不动面板）', () => {
    expect(findSessionIdForPanel(new Map(), { id: 'x' })).toBeUndefined()
    expect(findSessionIdForPanel(new Map([['s-a', { id: 'panel-a' }]]), { id: 'panel-a' })).toBeUndefined()
  })
})

describe('planSessionSwitch', () => {
  it('目标会话不同 → 换面板（from / to 都 trim）', () => {
    expect(planSessionSwitch('s-old', { sessionId: ' s-new ' })).toEqual({
      type: 'swap',
      from: 's-old',
      to: 's-new',
    })
  })

  it('与当前会话相同 → 不动面板（避免白开一个会话窗口）', () => {
    expect(planSessionSwitch('s1', { sessionId: 's1' })).toEqual({ type: 'noop', sessionId: 's1' })
  })

  it('载荷为空 / 空白 → noop 且不记录空 id', () => {
    for (const payload of [undefined, null, {}, { sessionId: '   ' }]) {
      expect(planSessionSwitch('s1', payload)).toEqual({ type: 'noop', sessionId: '' })
    }
  })

  it('删掉当前工作区最后一个会话（载荷为真·空串）→ 换成空状态面板', () => {
    // webview 上行 `''` = 「本面板不再承载任何会话」。`''` 就是 `NO_SESSION_PANEL_KEY`，
    // 所以这是「换到一个正式归属」而不是「没有意图」。回归：以前这里 noop，删空最后一个
    // 会话后面板一直停在已删会话上（输入框/侧栏还在，🔄 还会去 openChat 已删 id）。
    expect(planSessionSwitch('s1', { sessionId: '' })).toEqual({ type: 'swap', from: 's1', to: '' })
  })

  it('本来就是空状态面板 / 面板归属未知 → 空串也是 noop（不白建一个空面板）', () => {
    expect(planSessionSwitch('', { sessionId: '' })).toEqual({ type: 'noop', sessionId: '' })
    expect(planSessionSwitch(undefined, { sessionId: '' })).toEqual({ type: 'noop', sessionId: '' })
  })

  it('数字 id 也接受（协议里 id 可能是 number）', () => {
    expect(planSessionSwitch('s1', { sessionId: 42 })).toEqual({ type: 'swap', from: 's1', to: '42' })
  })

  it('面板归属未知（current 为 undefined）→ 只更新记录，不换面板', () => {
    expect(planSessionSwitch(undefined, { sessionId: 's-next' })).toEqual({
      type: 'noop',
      sessionId: 's-next',
    })
  })

  it('面板没有会话（current 为空串 = 空状态面板）→ 仍然是换面板', () => {
    // 空状态面板（`openEmptyChat()` 用 `''` 键挂在 `panels` 上）选中/创建会话时，
    // 必须走「同列新开目标会话面板 → 关掉空面板」，否则最后一个 tab 会永远停在空状态。
    expect(planSessionSwitch('', { sessionId: 'a' })).toEqual({ type: 'swap', from: '', to: 'a' })
    expect(planSessionSwitch('', { sessionId: ' a ' })).toEqual({ type: 'swap', from: '', to: 'a' })
  })

  it('空状态面板但载荷为空 → 仍 noop（不记录空 id）', () => {
    for (const payload of [undefined, null, {}, { sessionId: '' }, { sessionId: '   ' }]) {
      expect(planSessionSwitch('', payload)).toEqual({ type: 'noop', sessionId: '' })
    }
  })
})

describe('planOpenInNewPanel', () => {
  it('双击会话卡片（newPanel: true）→ 另开一个面板（本列新 tab，不分屏）', () => {
    expect(planOpenInNewPanel({ sessionId: 's-1', newPanel: true })).toBe(true)
  })

  it('不传 / 非 true 一律沿用宿主默认列（crew「查看聊天日志」等老调用方行为不变）', () => {
    for (const payload of [
      undefined,
      null,
      {},
      { sessionId: 's-1' },
      { sessionId: 's-1', newPanel: false },
      { sessionId: 's-1', newPanel: 'true' },
    ]) {
      expect(planOpenInNewPanel(payload)).toBe(false)
    }
  })
})
