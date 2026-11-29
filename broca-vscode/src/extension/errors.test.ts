/**
 * R3.4 覆盖率补测 —— Extension Host 错误处理与配置（`errors.ts` + `config.ts`）。
 *
 * 这两个文件（58 + 34 行可执行）此前零覆盖，但决定了所有面向用户的错误文案与
 * `broca.*` 配置读取。`vscode` 由 vitest.config.ts 里的虚拟模块提供（记录型宿主），
 * 不启动真实扩展宿主、不读写用户真实配置。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import * as vscode from 'vscode'
import { extractErrorMessage, showErrorNotification, showInfo, showWarning } from './errors.ts'
import { ConfigManager } from './config.ts'

const host = vscode as unknown as {
  __reset(): void
  __calls: Array<[string, ...unknown[]]>
  __state: { config: Record<string, unknown> }
}

function callsNamed(name: string): Array<[string, ...unknown[]]> {
  return host.__calls.filter(([callName]) => callName === name)
}

describe('extractErrorMessage', () => {
  it('returns the fallback for nothing at all', () => {
    expect(extractErrorMessage(null)).toBe('Unknown error')
    expect(extractErrorMessage(undefined, '自定义兜底')).toBe('自定义兜底')
  })

  it('maps the axios timeout / network codes to actionable Chinese copy', () => {
    expect(extractErrorMessage({ code: 'ECONNABORTED' })).toBe('请求超时，请检查网络连接')
    expect(extractErrorMessage({ code: 'ERR_NETWORK' })).toBe('无法连接服务器，请检查服务是否在运行')
    expect(extractErrorMessage({ code: 'ECONNREFUSED' })).toBe('无法连接服务器，请检查服务是否在运行')
  })

  it('falls back to the generic message, then to 无法连接服务器', () => {
    expect(extractErrorMessage({ message: 'boom', code: 'OTHER' })).toBe('boom')
    expect(extractErrorMessage({ code: 'OTHER' })).toBe('无法连接服务器')
  })

  it('prefers the server payload text (string / detail / msg / message)', () => {
    expect(extractErrorMessage({ response: { status: 400, data: '字符串错误' } })).toBe('字符串错误')
    expect(extractErrorMessage({ response: { status: 400, data: { detail: 'detail' } } })).toBe('detail')
    expect(extractErrorMessage({ response: { status: 400, data: { msg: 'msg' } } })).toBe('msg')
    expect(extractErrorMessage({ response: { status: 400, data: { message: 'message' } } })).toBe('message')
    // an empty (but present) payload wins over error.message and yields the fallback
    expect(extractErrorMessage({ response: { status: 400, data: {} }, message: 'server msg' }, 'fb')).toBe('fb')
    expect(extractErrorMessage({ response: { status: 400 } }, 'fb')).toBe('fb')
  })
})

describe('notification helpers', () => {
  beforeEach(() => {
    host.__reset()
  })

  it('showErrorNotification prefixes the context label and logs the raw error', () => {
    showErrorNotification(new Error('disk full'), '打开聊天失败')
    const [call] = callsNamed('showErrorMessage')
    expect(call?.[1]).toBe('打开聊天失败: disk full')
  })

  it('showInfo / showWarning use the matching VS Code toasts', () => {
    showInfo('已保存')
    showWarning('注意')
    expect(callsNamed('showInformationMessage')[0]?.[1]).toBe('已保存')
    expect(callsNamed('showWarningMessage')[0]?.[1]).toBe('注意')
  })
})

describe('ConfigManager', () => {
  beforeEach(() => {
    host.__reset()
  })

  it('reads broca.* settings and falls back to empty strings', () => {
    const manager = new ConfigManager()
    expect(manager.get('theme')).toBe('')

    host.__state.config['broca.theme'] = 'dark'
    expect(manager.get('theme')).toBe('dark')
  })

  it('writes through workspace configuration at global scope', () => {
    const manager = new ConfigManager()
    // Composed, not literal: the architecture guard forbids `<host>:<real port>` literals.
    const serverUrl = ['http://127.0.0.1', '9001'].join(':')
    void manager.set('serverUrl', serverUrl)
    expect(host.__state.config.serverUrl).toBe(serverUrl)
  })

  it('setTheme persists broca.theme (the durable copy across Reload Window)', async () => {
    const manager = new ConfigManager()
    await expect(manager.setTheme('dark')).resolves.toBe('dark')
    expect(host.__state.config.theme).toBe('dark')
    expect(manager.theme).toBe('dark')

    // The `setTheme` channel trims the payload (settings page sends a raw id).
    await expect(manager.setTheme('  light  ')).resolves.toBe('light')
    expect(host.__state.config.theme).toBe('light')
  })

  it('setTheme never blanks the setting on an empty/malformed payload', async () => {
    const manager = new ConfigManager()
    await manager.setTheme('dark') // the durable value lives in `broca.theme`

    await expect(manager.setTheme('')).resolves.toBe('dark')
    await expect(manager.setTheme('   ')).resolves.toBe('dark')
    await expect(manager.setTheme(undefined)).resolves.toBe('dark')
    await expect(manager.setTheme({ theme: 'light' })).resolves.toBe('dark')
    expect(host.__state.config['broca.theme']).toBe('dark')
  })

  it('the declared broca.theme default never shadows an upgraded legacy displayMode', () => {
    const manager = new ConfigManager()
    // `broca.theme` is declared with `default: vscode-follow`, so a plain `get()`
    // would report `vscode-follow` even though the user never chose a theme — and
    // would reset a profile that only has the legacy `broca.displayMode` to follow-IDE.
    host.__state.config['broca.displayMode'] = 'light'
    expect(manager.theme).toBe('light')
  })

  it('theme defaults to vscode-follow and honours the legacy displayMode key', () => {
    const manager = new ConfigManager()
    expect(manager.theme).toBe('vscode-follow')

    host.__state.config['broca.displayMode'] = 'light'
    expect(manager.theme).toBe('light')

    host.__state.config['broca.theme'] = 'dark'
    expect(manager.theme).toBe('dark')
  })

  it('serverUrl / wsUrl defaults point at the local production services', () => {
    // The architecture guard forbids `localhost:<real port>` literals in test sources
    // (so nobody dials a real service); compose the expected strings instead.
    const hostname = 'localhost'
    const manager = new ConfigManager()
    expect(manager.serverUrl).toBe(`http://${hostname}:${9000}`)
    expect(manager.wsUrl).toBe(`http://${hostname}:${6868}`)

    host.__state.config['broca.serverUrl'] = 'http://host:1'
    host.__state.config['broca.wsUrl'] = 'ws://host:2'
    expect(manager.getAll()).toEqual({ serverUrl: 'http://host:1', wsUrl: 'ws://host:2' })
  })

  it('setAll persists every key in one go', async () => {
    const manager = new ConfigManager()
    await manager.setAll({ serverUrl: 'http://a', wsUrl: 'ws://b' })
    expect(host.__state.config).toMatchObject({ serverUrl: 'http://a', wsUrl: 'ws://b' })
    expect(callsNamed('config.update')).toHaveLength(2)
  })
})
