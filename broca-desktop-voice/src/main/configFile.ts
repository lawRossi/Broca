/**
 * `~/.broca/desktop-voice/config.json` 的读写（唯一来源，G6/F4）。
 * 只负责文件 IO + 调用 shared/config 的纯解析/校验逻辑。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { getDefaultConfig, resolveConfig, validateConfigStrict, type VoiceConfig } from '../shared/config'

export function configFilePath(home: string = homedir()): string {
  return join(home, '.broca', 'desktop-voice', 'config.json')
}

export interface LoadResult {
  config: VoiceConfig
  created: boolean
  warnings: string[]
}

/** 原子写盘（先写临时文件再 rename，避免写盘半截）。 */
export function writeConfigAtomic(filePath: string, config: VoiceConfig): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', 'utf8')
  renameSync(tmp, filePath)
}

/**
 * 启动时加载配置：
 * - 文件不存在 → 生成默认配置并写盘（首次启动，AC: 生成配置文件）；
 * - 文件损坏 → 回落默认值 + 警告，**不覆盖用户文件**（G6/F6）；
 * - 文件有效/缺键 → 合并默认值，非法/缺失字段回落默认并记录警告。
 */
export function loadOrInitConfig(filePath: string): LoadResult {
  if (!existsSync(filePath)) {
    const config = getDefaultConfig()
    writeConfigAtomic(filePath, config)
    return { config, created: true, warnings: [] }
  }
  let text: string
  try {
    text = readFileSync(filePath, 'utf8')
  } catch (err) {
    return {
      config: getDefaultConfig(),
      created: false,
      warnings: [`读取 config.json 失败，已回落默认：${(err as Error).message}`],
    }
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    // 损坏：回落默认，绝不覆盖用户文件
    return {
      config: getDefaultConfig(),
      created: false,
      warnings: ['config.json 解析失败（损坏），已回落默认值，且未覆盖用户文件'],
    }
  }
  const { config, errors } = resolveConfig(raw)
  return {
    config,
    created: false,
    warnings: errors.map((e) => `${e.field}: ${e.message}`),
  }
}

export interface SaveResult {
  ok: boolean
  config: VoiceConfig
  errors: string[]
}

/**
 * 配置弹窗保存：严格校验，非法字段直接拒绝（不写入坏值，G6/F3）。
 * 成功则原子写盘并返回落盘后的配置。
 */
export function saveConfigTo(filePath: string, raw: unknown): SaveResult {
  const { ok, config, errors } = validateConfigStrict(raw)
  const messages = errors.map((e) => `${e.field}: ${e.message}`)
  if (!ok) {
    return { ok: false, config, errors: messages }
  }
  writeConfigAtomic(filePath, config)
  return { ok: true, config, errors: [] }
}
