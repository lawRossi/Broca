/**
 * Task 2.2 — 文档与代码的一致性门禁（G1）。
 *
 * 三份文档回答的是同一个问题：「扩展要取数，该写什么？」。文档抄错一个字符，作者就会照抄
 * 一个不存在的 API —— 而这类错误**不会**让任何单元测试变红（代码是对的，只是文档在说谎）。
 * 所以这里把三处最容易漂移的地方钉成断言：
 *
 * 1. **示例 ≡ 代码**：`docs/frontend-extension-development.md` 里那段 `fetchStats()` 必须与
 *    `extensions/message-stats/src/frontend/MessageStatsCard.vue` 的**逐字**相同（改一边不改
 *    另一边就红）。示例写得越像真的，越容易漂——这是唯一能防住的办法。
 * 2. **第三方 API 有答案**：必须存在一节标题含「第三方 API」的 H2，且正文指向真实的先例
 *    `feishu-bridge`（否则「第三方 API 怎么调」等于没回答）。
 * 3. **端口清单 ≡ `PlatformContext`**：`docs/extensions-development.md` 的 `ExtensionContext`
 *    表必须枚举 `PlatformContext` 的**每一个**成员。历史上这张表漏了 `realtime` / `hostBridge`
 *    —— 漏掉的后果是作者以为「没有这个端口」，于是自己发明一套。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const source = (relative) => readFileSync(join(ROOT, relative), 'utf8')

const GUIDE = 'docs/frontend-extension-development.md'
const EXTENSIONS_DOC = 'docs/extensions-development.md'
const CARD = 'extensions/message-stats/src/frontend/MessageStatsCard.vue'
const PLATFORM_PORTS = 'packages/protocol/src/ports/platform.ts'

const FETCH_STATS_SIGNATURE = 'async function fetchStats(): Promise<void> {'

/** 所有 ```ts 代码块（去掉围栏，保留块内原文）。 */
export function tsBlocks(markdown) {
  const blocks = []
  for (const match of markdown.matchAll(/^```ts\n([\s\S]*?)^```$/gmu)) {
    blocks.push(match[1].replace(/\n+$/u, ''))
  }
  return blocks
}

/**
 * 从 SFC 的 `<script setup>` 里取出**顶格**的那个函数（签名行 → 行首 `}`）。
 * 只认顶格：函数体内的闭合花括号都有缩进，所以这条规则不会提前截断。
 */
export function topLevelFunction(sourceText, signature) {
  const start = sourceText.indexOf(signature)
  if (start < 0) return undefined
  const lines = sourceText.slice(start).split('\n')
  const out = []
  for (const line of lines) {
    out.push(line)
    if (out.length > 1 && line === '}') break
  }
  return out.join('\n')
}

describe('Task 2.2 — 文档示例与真实实现零差异', () => {
  it('docs_fetch_example_matches_message_stats_card', () => {
    const blocks = tsBlocks(source(GUIDE)).filter((block) => block.startsWith(FETCH_STATS_SIGNATURE))
    // 恰好一段：两段同签名就说明有人复制了一份「跟着一起漂」的副本。
    expect(blocks).toHaveLength(1)

    const card = source(CARD)
    const script = card.slice(card.indexOf('<script setup'), card.indexOf('</script>'))
    const implementation = topLevelFunction(script, FETCH_STATS_SIGNATURE)
    expect(implementation, `${CARD} 里找不到 ${FETCH_STATS_SIGNATURE}`).toBeDefined()

    // 逐字相等：文档里那一段就是这段函数本身（含缩进与注释）。
    expect(blocks[0]).toBe(implementation)
    // 再钉住关键语义，避免「两边一起被改成 apiclient」这种同时漂移。
    expect(blocks[0]).toContain("await http.get<SessionStats>(`/session/${id}/stats`, { silent: true })")
  })

  it('message_stats_readme_documents_the_port_call', () => {
    const readme = source('extensions/message-stats/README.md')
    // README 说的是**现在**的取数方式：端口，不是协议表 op。
    expect(readme).toContain("platform.http.get('/session/{id}/stats'")
    expect(readme).not.toContain("api.call('getSessionStats'")
  })
})

describe('Task 2.2 — 第三方 API 有明确答案', () => {
  it('third_party_api_section_points_at_extension_backend', () => {
    const guide = source(GUIDE)
    const heading = /^## .*第三方 API.*$/mu.exec(guide)
    expect(heading, `${GUIDE} 缺少标题含「第三方 API」的 H2 小节`).not.toBeNull()

    // 小节正文 = 该标题之后到下一个 H2 之前。
    const body = guide.slice(heading.index + heading[0].length).split(/^## /mu)[0]
    expect(body).toContain('feishu-bridge')
    // 答案必须是「走扩展自己的后端」，并且点明没有 CORS 问题。
    expect(body).toMatch(/自己的后端/u)
    expect(body).toMatch(/CORS/u)
    // 边界必须写清：这是约定，不是沙箱。
    expect(body).toMatch(/不是沙箱/u)
  })
})

describe('Task 2.2 — 端口清单与 PlatformContext 一致', () => {
  it('extension_context_table_lists_every_platform_port', () => {
    const portsSource = source(PLATFORM_PORTS)
    const start = portsSource.indexOf('interface PlatformContext {')
    expect(start, `${PLATFORM_PORTS} 里找不到 interface PlatformContext`).toBeGreaterThanOrEqual(0)
    const body = portsSource.slice(start, portsSource.indexOf('\n}', start))
    const members = [...body.matchAll(/readonly\s+([A-Za-z_]\w*)\s*:/gu)].map((match) => match[1])

    // 端口集合本身先钉住：少了/多了成员，这条会先红（后面的表格断言才有意义）。
    expect(members).toEqual([
      'platform',
      'apiClient',
      'realtime',
      'hostBridge',
      'http',
      'storage',
      'feedback',
      'capabilities',
    ])

    const doc = source(EXTENSIONS_DOC)
    const tableStart = doc.indexOf('## 4. `ExtensionContext`')
    expect(tableStart, `${EXTENSIONS_DOC} 里找不到 §4 ExtensionContext`).toBeGreaterThanOrEqual(0)
    // 该节正文 = 标题之后到下一个 H2 之前（从 `## ` 之后开始切，否则首元素会是空串）。
    const rest = doc.slice(tableStart + 1)
    const nextHeading = rest.search(/^## /mu)
    const table = nextHeading < 0 ? rest : rest.slice(0, nextHeading)

    // 表里漏一个端口就红：作者会以为「没有这个端口」，于是自己发明一套。
    const missing = members.filter((member) => !table.includes(`\`${member}\``))
    expect(missing, `${EXTENSIONS_DOC} §4 的 ExtensionContext 表漏了端口：${missing.join(', ')}`).toEqual([])
  })

  it('guide_lists_seven_ports_in_the_platform_adapter_step', () => {
    const guide = source(GUIDE)
    // §6 第 1 条历史上写「六个端口」，漏掉的正是 http（本计划的动机）。
    expect(guide).toContain('实现 `PlatformContext` **七个**端口')
    expect(guide).toMatch(/七个\*\*端口：[^\n]*`http`/u)
    // 端口说明本身必须给出契约三件套：签名 / 超时夹取 / 禁止裸网络。
    expect(guide).toMatch(/timeoutMs/u)
    expect(guide).toMatch(/12000/u)
    expect(guide).toMatch(/verify:arch/u)
  })
})
