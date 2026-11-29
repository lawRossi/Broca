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
    for (const payload of [undefined, null, {}, { sessionId: '' }, { sessionId: '   ' }]) {
      expect(planSessionSwitch('s1', payload)).toEqual({ type: 'noop', sessionId: '' })
    }
  })

  it('数字 id 也接受（协议里 id 可能是 number）', () => {
    expect(planSessionSwitch('s1', { sessionId: 42 })).toEqual({ type: 'swap', from: 's1', to: '42' })
  })

  it('面板归属未知（current 缺失）→ 只更新记录，不换面板', () => {
    expect(planSessionSwitch(undefined, { sessionId: 's-next' })).toEqual({
      type: 'noop',
      sessionId: 's-next',
    })
    expect(planSessionSwitch('', { sessionId: 's-next' })).toEqual({ type: 'noop', sessionId: 's-next' })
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
