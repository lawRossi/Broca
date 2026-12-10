// Phase 3 / Task 3.6 — 「协议表不得含扩展私有条目」守卫（名字 + path + allowlist 三向）。
//
// 背景：Phase 1 给扩展加了 `platform.http`（扩展自己取自己的数据，不必动共享协议表）。
// Task 3.4 因此删掉了 5 条扩展私有 REST op / 5 条 channel / 1 条 signal。本文件是那批**删除
// 的正向守卫** —— 三类回归都要当场变红：
//   1. 名字回来（`getSessionStats` 又被加进 `restOperations`）；
//   2. 换个名字指向同一 path（`inspectFile` → `/files/info`）；
//   3. 把共享条目「顺手清干净」（`previewFile` / `listFiles` 被误删）。
//
// 为什么必须有第 3 条：黑名单只能证明「坏东西不在」，不能证明「好东西还在」。没有 allowlist
// 时，一次把 `/files*` 全删的过度清理会让前两条**更绿**。
import { describe, expect, it } from 'vitest'
import { extensionToWebViewChannels, untypedLiteralChannels, webViewToExtensionChannels } from './events.ts'
import { restOperations } from './rest.ts'
import { allSignalDefinitions } from './signals.ts'

/**
 * 扩展私有的 8 个名字（rest op + channel + signal 三处去重后的全集）。
 *
 * `getSearchFilters` / `searchMessages` 在 rest 与 channel 两侧各有一份，所以断言必须**逐表**
 * 覆盖：只查 `restOperations` 会漏掉「op 删了、同名 channel 还留着」这种半删状态。
 */
const EXTENSION_PRIVATE_NAMES = [
  'getSessionStats',
  'searchSessionMessages',
  'getSearchFilters',
  'editFile',
  'getFileInfo',
  'fetchSessionStats',
  'sessionStats',
  'searchMessages',
] as const

/** 5 张表：REST + 3 类 channel + signal。名字必须一个都不出现。 */
function tables(): Array<{ label: string; names: readonly string[] }> {
  return [
    { label: 'restOperations', names: Object.keys(restOperations) },
    { label: 'extensionToWebViewChannels', names: Object.keys(extensionToWebViewChannels) },
    { label: 'webViewToExtensionChannels', names: Object.keys(webViewToExtensionChannels) },
    { label: 'untypedLiteralChannels', names: Object.keys(untypedLiteralChannels) },
    { label: 'allSignalDefinitions', names: Object.keys(allSignalDefinitions) },
  ]
}

/**
 * REST path 是**模板字符串**（`'/session/${sessionId}/stats'`）。比对前先把 `${…}` 归一成一个
 * 字面段，否则「把 `sessionId` 改名成 `sid`」就能绕过下面的黑名单 —— 变量名会变，path 形状不会。
 */
function normalizePath(path: string): string {
  return path.replace(/\$\{[^}]*\}/g, '_')
}

/**
 * 这 4 个 path 前缀是**扩展的 HTTP 面**，扩展自己用 `platform.http` 打；共享协议表里出现任何
 * 命中即违规（不管 op 叫什么名字）。动态段用 `[^/]+` 而不是字面量 `_`，这样写死一个真实 id
 * （`/session/abc/stats`）也躲不过去。
 *
 * `…/messages/search` 用**前缀**匹配，因此同时覆盖 `…/messages/search/filters`。
 */
const FORBIDDEN_PATH_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: '/session/{id}/stats', pattern: /^\/session\/[^/]+\/stats/ },
  { label: '/session/{id}/messages/search', pattern: /^\/session\/[^/]+\/messages\/search/ },
  { label: '/files/info', pattern: /^\/files\/info/ },
  { label: '/files/edit', pattern: /^\/files\/edit/ },
]

/**
 * `/session/` 第二段是**固定单词**（不是会话 id）的核心路由，它不是被删掉的扩展端点：
 * `/session/sessions`（会话列表）。
 *
 * 豁免写成显式清单，而不是「动态段必须长得像 `${…}`」—— 后者会让「写死一个真实 id」的回归
 * 从黑名单里漏过去，正是这条守卫要防的改名逃逸的另一种形式。
 *
 * 注：`runners` 曾在此列（为 `/session/runners/stats` 豁免）。该后端端点与对应协议 op
 * `getRunnerStats` 均已删除（零消费者），豁免随之失效，故一并移除以免守卫变松。
 */
const STATIC_SESSION_SEGMENTS = new Set(['sessions'])

/**
 * **共享面 allowlist**（比黑名单更重要的一条）：这两条后端都在用，但不是「扩展私有」。
 *
 * - `previewFile`（`/files/preview`）：后端路由属 `file-preview` 扩展，但**核心在消费** ——
 *   核心 Chat 视图（`broca-web/frontend/src/views/Chat.vue`）用它打开聊天里的用户附件预览，
 *   所以它是共享面，绝不能跟着扩展一起删。
 * - `listFiles`（`/files`）：核心后端 + 核心目录选择器（`packages/features/src/components/session/
 *   WorkspacePickerDialog.vue`）在用。
 *
 * 断言写成「**仍然存在且 path 不变**」：将来有人「顺手清干净」会立刻变红，而不是像黑名单那样
 * 越删越绿。
 */
const SHARED_OPS: ReadonlyArray<{ op: keyof typeof restOperations; path: string; why: string }> = [
  {
    op: 'listFiles',
    path: '/files',
    why: '核心后端 `/files` + 核心 WorkspacePickerDialog 的目录选择器在消费',
  },
  {
    op: 'previewFile',
    path: '/files/preview',
    why: '后端属 file-preview 扩展，但核心 Chat 视图在消费（聊天页附件预览），是共享面',
  },
]

describe('Phase 3 / Task 3.6 extension-private ops guard', () => {
  it('the tables it guards are actually populated (guard must not be vacuously green)', () => {
    // 导入写错 / 表被清空时，下面所有「不存在」断言都会假绿 —— 先把分母钉住。
    expect(Object.keys(restOperations).length).toBeGreaterThan(60)
    expect(Object.keys(extensionToWebViewChannels).length).toBe(57)
    expect(Object.keys(webViewToExtensionChannels).length).toBe(59)
    expect(Object.keys(untypedLiteralChannels).length).toBe(11)
    expect(Object.keys(allSignalDefinitions).length).toBeGreaterThan(30)
  })

  it('names: 8 个扩展私有名字在 5 张表里一个都不剩', () => {
    for (const { label, names } of tables()) {
      const survivors = EXTENSION_PRIVATE_NAMES.filter((name) => names.includes(name))
      expect(survivors, `${label} 里仍有扩展私有名字（应改走 platform.http，见 Phase 3 / Task 3.4）`).toEqual([])
    }
  })

  it('path blacklist: 没有任何 REST 条目指向扩展的 HTTP 面（改名也躲不过）', () => {
    const offenders: string[] = []
    for (const [op, descriptor] of Object.entries(restOperations)) {
      const normalized = normalizePath(descriptor.path)
      const secondSegment = /^\/session\/([^/]+)/.exec(normalized)?.[1]
      // `/session/sessions` 之类的核心静态路由不是「会话 id」段，豁免（清单见上）
      if (secondSegment !== undefined && STATIC_SESSION_SEGMENTS.has(secondSegment)) continue
      for (const { label, pattern } of FORBIDDEN_PATH_PATTERNS) {
        if (pattern.test(normalized)) offenders.push(`${op} → ${descriptor.path}（命中黑名单 ${label}）`)
      }
    }
    // 这些端点由扩展自己用 `platform.http.get/put('/…')` 打；共享表里出现即结构回退。
    expect(offenders).toEqual([])
  })

  it('path blacklist: 归一化本身能吃掉模板变量改名（否则守卫可被绕过）', () => {
    // 自证：`${sessionId}` 与 `${sid}` 归一后同样命中黑名单
    expect(normalizePath('/session/${sessionId}/stats')).toBe('/session/_/stats')
    expect(normalizePath('/session/${sid}/messages/search/filters')).toBe('/session/_/messages/search/filters')
    for (const path of ['/session/${sessionId}/stats', '/session/${sid}/stats', '/session/abc/stats']) {
      expect(
        FORBIDDEN_PATH_PATTERNS.some(({ pattern }) => pattern.test(normalizePath(path))),
        path,
      ).toBe(true)
    }
  })

  it('allowlist: 共享的 listFiles / previewFile 仍然存在且 path 不变', () => {
    for (const { op, path, why } of SHARED_OPS) {
      const descriptor = restOperations[op]
      expect(descriptor, `共享 op ${op} 被删了 —— ${why}`).toBeDefined()
      expect(descriptor.path, `${op} 的 path 变了 —— ${why}`).toBe(path)
      expect(descriptor.bindings.http).toBe(true)
    }
  })
})
