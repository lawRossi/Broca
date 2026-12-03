/**
 * Task 2.1 — 扩展裸网络门禁（G3）的自测：`extensions/**` 里出现 `fetch(` / `axios` /
 * `XMLHttpRequest` / `EventSource` 必须被 `verify:arch` 判失败，且**违规串里带文件相对
 * 路径**（「指名文件」是这条门的全部价值：只说"有扩展违规"等于没有信息）。
 *
 * 手法照 `verify-arch.test.mjs` 的先例：`verify-arch.mjs` 原生支持 `--root <dir>`，所以
 * 每个用例在 `mkdtempSync` 的临时树里放文件、真跑一次脚本、断言**退出码 + 输出**。
 * 这样断言的是"门禁真的会拦"，而不是"正则能匹配" —— 后者在门禁被注释掉时依然是绿的。
 *
 * 三条用例分别对应：
 * 1. 反例：裸 `fetch('/api/x')` 被拦，输出含该文件路径。
 * 2. 白名单：`new WebSocket` 只放过 `extensions/voice-input/`（ASR 是流式，端口不支持），
 *    其它扩展出现则拦 —— 两次运行对比，证明"白名单按路径生效"而不是"规则不存在"。
 * 3. 正例：`ctx.platform.http.get('/x')` 不报（否则作者会被逼回裸网络），注释里的
 *    `fetch(` 也不报（`withoutComments` 生效，文档字符串不会误伤）。
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const ARCH_SCRIPT = join(ROOT, 'scripts/frontend/verify-arch.mjs')

let fixture

beforeEach(() => {
  fixture = mkdtempSync(join(tmpdir(), 'broca-ext-network-guard-'))
  mkdirSync(join(fixture, 'docs/inventory'), { recursive: true })
  mkdirSync(join(fixture, 'packages/shared/src'), { recursive: true })
  writeFileSync(join(fixture, 'docs/inventory/protocol-ops.csv'), 'kind,name\nchannel,ping\n')
  writeFileSync(join(fixture, 'pnpm-lock.yaml'), '')
  writeFileSync(
    join(fixture, 'eslint.config.mjs'),
    "export default [{ rules: { '@typescript-eslint/no-explicit-any': 'error' } }]\n",
  )
  writeFileSync(join(fixture, 'packages/shared/src/ok.ts'), 'export const ok = 1\n')
})

afterEach(() => rmSync(fixture, { recursive: true, force: true }))

function put(relative, text) {
  const target = join(fixture, relative)
  mkdirSync(join(target, '..'), { recursive: true })
  writeFileSync(target, text)
}

function runArch() {
  return spawnSync(process.execPath, [ARCH_SCRIPT, '--root', fixture], { cwd: ROOT, encoding: 'utf8' })
}

describe('Task 2.1 — extensions/** 裸网络门禁', () => {
  it('flags_raw_fetch_in_extensions', () => {
    const file = 'extensions/probe/src/frontend/raw.ts'
    put(file, "export async function load() {\n  const response = await fetch('/api/x')\n  return response.text()\n}\n")

    const result = runArch()

    expect(result.status, result.stdout + result.stderr).toBe(1)
    // 「指名文件路径」是 AC 的核心：输出里必须出现**相对**路径，不是绝对路径、不是只报扩展名。
    expect(result.stderr).toContain(file)
    expect(result.stderr).toContain('must not call fetch() directly')
    // 指向替代方案：只说"不许"会让作者去改门禁，而不是改用端口。
    expect(result.stderr).toContain('ctx.platform.http')
  })

  it('websocket_allowlist_is_voice_input_only', () => {
    const allowed = 'extensions/voice-input/src/frontend/asrClient.ts'
    const blocked = 'extensions/message-stats/src/frontend/socket.ts'
    const socketCall = "const ws = new WebSocket('ws://127.0.0.1/asr')\n"

    // ① 只有白名单目录里的 `new WebSocket` → 整棵树仍然是绿的。
    put(allowed, socketCall)
    const allowlisted = runArch()
    expect(allowlisted.status, allowlisted.stdout + allowlisted.stderr).toBe(0)
    expect(allowlisted.stdout).toContain('verify:arch OK')

    // ② 同一个构造式出现在别的扩展 → 判失败并点名那个文件，白名单文件不出现在违规里。
    put(blocked, socketCall)
    const flagged = runArch()
    expect(flagged.status, flagged.stdout + flagged.stderr).toBe(1)
    expect(flagged.stderr).toContain(blocked)
    expect(flagged.stderr).toContain('must not open a WebSocket directly')
    expect(flagged.stderr).not.toContain(allowed)
  })

  it('platform_http_is_the_blessed_egress_and_comments_do_not_trip_it', () => {
    put(
      'extensions/message-stats/src/frontend/MessageStatsCard.vue',
      [
        '<script setup lang="ts">',
        'const platform = usePlatform()',
        "// 不要写 fetch('/api/x')：扩展统一走 platform.http（门禁会拦裸网络）。",
        "const stats = await platform.http.get('/session/1/stats')",
        '</script>',
        '',
        '<template><div>{{ stats }}</div></template>',
        '',
      ].join('\n'),
    )

    const result = runArch()

    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(result.stderr).not.toContain('must not call')
  })
})
