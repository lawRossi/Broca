import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDefaultConfig, resolveConfig, validateConfigStrict } from './config'
import { loadOrInitConfig, saveConfigTo } from '../main/configFile'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dv-config-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('默认值（enabling）', () => {
  it('首次启动无配置文件时生成含默认值的 config.json', () => {
    const file = join(dir, 'config.json')
    const { config, created, warnings } = loadOrInitConfig(file)
    expect(created).toBe(true)
    expect(warnings).toEqual([])
    expect(config.vad.minSilenceMs).toBe(400)
    expect(config.sendMode).toBe('auto')
    expect(config.showMessages).toBe(true)
    expect(config.ballTimer).toBe(true)
    expect(config.tts.enabled).toBe(true)
    // 文件被生成
    const onDisk = JSON.parse(readFileSync(file, 'utf8'))
    expect(onDisk.vad.minSilenceMs).toBe(400)
    expect(onDisk.sendMode).toBe('auto')
  })
})

describe('损坏/缺键回落（G6/F6）', () => {
  it('config.json 为非法 JSON 或缺字段时回落默认且不覆盖用户文件', () => {
    const file = join(dir, 'config.json')
    const bad = '{not valid json'
    writeFileSync(file, bad, 'utf8')
    const { config, created, warnings } = loadOrInitConfig(file)
    expect(created).toBe(false)
    expect(warnings.length).toBeGreaterThan(0)
    expect(config).toEqual(getDefaultConfig())
    // 不覆盖用户文件（内容保持原样）
    expect(readFileSync(file, 'utf8')).toBe(bad)
  })

  it('缺键时用默认值补全，非法字段回落默认并记录警告', () => {
    const file = join(dir, 'config.json')
    writeFileSync(file, JSON.stringify({ vad: { minSilenceMs: -5 }, sendMode: 'weird' }), 'utf8')
    const { config, warnings } = loadOrInitConfig(file)
    expect(config.vad.minSilenceMs).toBe(400)
    expect(config.sendMode).toBe('auto')
    expect(config.backend.restUrl).toBe('http://localhost:9000')
    expect(warnings.some((w) => w.includes('vad.minSilenceMs'))).toBe(true)
    expect(warnings.some((w) => w.includes('sendMode'))).toBe(true)
  })
})

describe('resolveConfig / 严格校验（G6/F3）', () => {
  it('resolveConfig 对非对象输入整体回落默认', () => {
    const { config, errors } = resolveConfig(null)
    expect(config).toEqual(getDefaultConfig())
    expect(errors.length).toBeGreaterThan(0)
  })

  it('validateConfigStrict 拒绝非法值（负数/非数字）', () => {
    const bad = { ...getDefaultConfig(), vad: { ...getDefaultConfig().vad, minSilenceMs: -1 } }
    const res = validateConfigStrict(bad)
    expect(res.ok).toBe(false)
    expect(res.errors.some((e) => e.field === 'vad.minSilenceMs')).toBe(true)
  })

  it('ballTimer 配置：布尔值生效，非法值回落默认并报错', () => {
    expect(resolveConfig({ ballTimer: false }).config.ballTimer).toBe(false)
    const bad = resolveConfig({ ballTimer: 'yes' })
    expect(bad.config.ballTimer).toBe(true) // 默认开启
    expect(bad.errors.some((e) => e.field === 'ballTimer')).toBe(true)
  })

  it('saveConfigTo 非法值不写入坏值', () => {
    const file = join(dir, 'config.json')
    // 先写入一份有效配置
    const good = getDefaultConfig()
    expect(saveConfigTo(file, good).ok).toBe(true)
    // 再试图写入非法 minSilenceMs
    const bad = { ...good, vad: { ...good.vad, minSilenceMs: -5 } }
    const res = saveConfigTo(file, bad)
    expect(res.ok).toBe(false)
    // 磁盘上仍是合法的旧值
    const onDisk = JSON.parse(readFileSync(file, 'utf8'))
    expect(onDisk.vad.minSilenceMs).toBe(400)
  })

  it('saveConfigTo 合法值写盘并可回读', () => {
    const file = join(dir, 'config.json')
    const good = getDefaultConfig()
    good.vad.minSilenceMs = 800
    const res = saveConfigTo(file, good)
    expect(res.ok).toBe(true)
    const onDisk = JSON.parse(readFileSync(file, 'utf8'))
    expect(onDisk.vad.minSilenceMs).toBe(800)
  })
})
