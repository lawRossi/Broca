// Architecture guard for the frontend unification workspace.
// Phase 5 scope: full-repo strict scan (packages + apps + all test sources),
// no-explicit-any / Element Plus / unregistered channel / dependency direction /
// single lockfile; token drift is checked by verify-ui-tokens.mjs in the same
// `pnpm verify:arch` chain.
//
// `--root <dir>` points the scan at a throwaway fixture (used by the guard
// self-tests in scripts/frontend/__tests__/verify-arch.test.mjs).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const rootArg = process.argv.indexOf('--root')
const ROOT = rootArg >= 0 ? path.resolve(process.argv[rootArg + 1] ?? '.') : fileURLToPath(new URL('../..', import.meta.url))
const PACKAGES = path.join(ROOT, 'packages')
/**
 * Task 3.1 — 内置扩展（`extensions/<id>/src`）和两个 app 一样按 **app 规则**扫描：
 * 深链 import、重复协议类型、`types.ts` 单一事实源、以及由 `TEST_ROOTS` 派生的测试
 * 隔离扫描都自动覆盖到它。**注意**：`any` 规则不在 `APPS` 这条链上（现有 `anyType`
 * 只遍历 `PACKAGES`），所以下面另起一段独立的 `extensions` 扫描。
 */
const EXTENSIONS = path.join(ROOT, 'extensions')
const APPS = [path.join(ROOT, 'broca-web/frontend/src'), path.join(ROOT, 'broca-vscode/src'), EXTENSIONS]
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '.turbo', 'coverage'])
// Two-stage guard: Phase 2–3 = packages strict / apps baseline; Phase 4.1+ flips to全仓 error.
// Phase 4.1 done: strict is now the default; set BROCA_STRICT_LINT=0 only as an explicit escape hatch.
const STRICT = process.env.BROCA_STRICT_LINT !== '0'
const violations = []

function walk(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, exts, out)
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full)
  }
  return out
}

function relative(file) {
  return path.relative(ROOT, file)
}

function readLines(file) {
  return fs.readFileSync(file, 'utf8').split('\n')
}

function withoutComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

// --- 1. packages/** strict rules ---
const packageFiles = walk(PACKAGES, ['.ts', '.vue', '.tsx'])
const frameworkImport = /from\s+['"](vue|pinia|axios|socket\.io-client|socket\.io|vscode|element-plus|@element-plus\/icons-vue)['"]|import\s+['"](vue|pinia|axios|socket\.io-client|socket\.io|vscode|element-plus)['"]/
const anyType = /(:\s*any\b|<\s*any\s*>|\bas\s+any\b|\bany\[\])/
const allowedImports = {
  protocol: [],
  ui: [],
  features: ['@broca/protocol', '@broca/ui'],
}
// Review m-4: UI must stay free of store/API/business dependencies, not just pinia/stores.
const uiForbiddenApi = /\baxios\b|\bfetch\s*\(|socket\.io|XMLHttpRequest|\bWebSocket\b/

for (const file of packageFiles) {
  const source = withoutComments(fs.readFileSync(file, 'utf8'))
  const rel = relative(file)
  const pkg = rel.split('/')[1]
  const imports = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1])
  if (pkg === 'protocol' && frameworkImport.test(source)) {
    violations.push(`${rel}: @broca/protocol must not import framework/platform packages`)
  }
  if (/element-plus|@element-plus|<el-|\bElMessage(?:Box)?\b/.test(source)) {
    violations.push(`${rel}: packages/** must not reference Element Plus`)
  }
  if (anyType.test(source)) {
    violations.push(`${rel}: explicit any is forbidden in packages/**`)
  }
  if (
    pkg === 'ui' &&
    (/pinia|\/stores\/|\/@broca\/features/.test(source) || uiForbiddenApi.test(source))
  ) {
    violations.push(`${rel}: @broca/ui must not contain store, API or business dependencies`)
  }
  const allowed = allowedImports[pkg]
  if (allowed) {
    for (const spec of imports.filter((spec) => spec.startsWith('@broca/'))) {
      if (!allowed.includes(spec)) {
        violations.push(`${rel}: forbidden dependency ${spec} from @broca/${pkg}`)
      }
    }
  }
}

// --- 1-zero-network. extensions/** must reach the network through `platform.http` ---
// G3 的反向约束：端口存在的意义是「扩展不自己发请求」。没有这条门禁时，绕过端口在技术
// 上零成本（同源代码 `fetch` 照样能用），而端口只有**约定**约束力 —— 所以约定必须由 CI
// 指名文件路径来执行，而不是靠文档。
// 只禁四个会真的出网的 API；注释/文档字符串先由 `withoutComments` 剥掉再匹配，否则
// `// 不要用 fetch(` 这种说明文字会把规则自己判红。
const RAW_NETWORK_APIS = [
  // `(?:^|[^.\w$])` 排除 `platform.http.fetch()` 这类**对象方法**：禁的是全局裸 API。
  [/(?:^|[^.\w$])fetch\s*\(/, 'fetch()'],
  [/\baxios\b/, 'axios'],
  [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
  [/\bEventSource\b/, 'EventSource'],
]
// `new WebSocket` 的唯一例外：ASR 是**流式**协议，`platform.http` 不支持 WebSocket /
// 流式响应（见计划「非目标」），所以 `voice-input` 必须自建一条到 ASR 服务的 socket。
// 写成显式 allowlist 而不是「不扫这个目录」：例外要能被 grep 到、要能解释。
const WEBSOCKET_ALLOWED = ['extensions/voice-input/']
const WEBSOCKET_CONSTRUCT = /\bnew\s+WebSocket\s*\(/
const isWebSocketAllowed = (rel) => WEBSOCKET_ALLOWED.some((prefix) => rel.startsWith(prefix))

// --- 1-zero. extensions/** : same no-explicit-any rule as packages/** (Task 3.1) ---
// Adding `extensions` to `APPS` does **not** cover `any`: `anyType` is evaluated over
// `packageFiles`, whose walk root is `PACKAGES`. Extensions are first-class source
// packages, so they get an independent scan instead of a silently missing rule.
const extensionFiles = walk(EXTENSIONS, ['.ts', '.vue', '.tsx'])
for (const file of extensionFiles) {
  const source = withoutComments(fs.readFileSync(file, 'utf8'))
  const rel = relative(file)
  if (anyType.test(source)) {
    violations.push(`${rel}: explicit any is forbidden in extensions/**`)
  }
  if (/element-plus|@element-plus|<el-|\bElMessage(?:Box)?\b/.test(source)) {
    violations.push(`${rel}: extensions/** must not reference Element Plus`)
  }
  for (const [pattern, api] of RAW_NETWORK_APIS) {
    if (pattern.test(source)) {
      violations.push(`${rel}: extensions/** must not call ${api} directly — use ctx.platform.http`)
    }
  }
  if (WEBSOCKET_CONSTRUCT.test(source) && !isWebSocketAllowed(rel)) {
    violations.push(
      `${rel}: extensions/** must not open a WebSocket directly — only ${WEBSOCKET_ALLOWED.join(', ')} ` +
        `is allowlisted (ASR streams over its own socket; platform.http has no WebSocket/streaming)`,
    )
  }
}

// --- 1-zero-b. dependency direction: packages/** must never depend on an extension ---
// 方向固定为 `protocol → ui → features → extensions → app`。共享包反向 import 一个扩展会
// 让「停用/卸载扩展」在构建期就不成立（共享包离不开它），而这类错误不会让任何用例变红：
// 扩展还在，import 照样解析得到。
const EXTENSION_IMPORT = /(?:from\s+|import\s+)['"](@broca\/ext-[^'"]*)['"]/
for (const file of packageFiles) {
  const source = withoutComments(fs.readFileSync(file, 'utf8'))
  const match = source.match(EXTENSION_IMPORT)
  if (match) {
    violations.push(`${relative(file)}: packages/** must not depend on an extension (found ${match[1]})`)
  }
}

// --- 1a-zero. shared stores must be platform-free (Task 3.1 AC) ---
// We assert via regex here rather than an ESLint config so `pnpm verify:arch` is
// a single gate. Patterns are intentionally specific: a bare `io(` would also
// match `audio(` / `studio(` (see plan §风险 CR-7).
const STORE_FILES = walk(path.join(PACKAGES, 'features/src/stores'), ['.ts', '.vue'])
  .filter((file) => !file.endsWith('.test.ts') && !file.endsWith('.spec.ts'))
const STORE_FORBIDDEN_IMPORT = /from\s+['"](?:axios|socket\.io|socket\.io-client|vscode|element-plus|@element-plus\/icons-vue)['"]|import\s+['"](?:axios|socket\.io|vscode|element-plus)['"]/
const STORE_FORBIDDEN_GLOBAL = /\blocalStorage\b|\bsessionStorage\b|\bwindow\.location\b/
const STORE_FORBIDDEN_API = /\baxios\s*\(|\bXMLHttpRequest\b|\bWebSocket\s*\(|\bio\s*\(|\bElMessage(?:Box)?\s*\(/
for (const file of STORE_FILES) {
  const source = withoutComments(fs.readFileSync(file, 'utf8'))
  const rel = relative(file)
  if (STORE_FORBIDDEN_IMPORT.test(source)) {
    violations.push(`${rel}: shared stores must not import platform packages (axios/socket.io/vscode/Element Plus)`)
  }
  if (STORE_FORBIDDEN_GLOBAL.test(source)) {
    violations.push(`${rel}: shared stores must not use browser globals (localStorage/sessionStorage/location)`)
  }
  if (STORE_FORBIDDEN_API.test(source)) {
    violations.push(`${rel}: shared stores must not call platform APIs directly (use PlatformContext)`)
  }
}

// --- 1b. apps must consume shared packages by name (Task R1.3 / review M-9) ---
for (const file of APPS.flatMap((dir) => walk(dir, ['.ts', '.vue', '.tsx']))) {
  const source = withoutComments(fs.readFileSync(file, 'utf8'))
  const deepImports = [...source.matchAll(/from\s+['"]((?:\.\.\/)+packages\/[^'"]+)['"]/g)].map((m) => m[1])
  if (deepImports.length > 0) {
    violations.push(`${relative(file)}: apps must import shared packages by name, found ${deepImports.join(', ')}`)
  }
}

// --- 1a. single source of truth for domain types (review M-5) ---
const protocolTypeNames = new Set()
for (const file of walk(path.join(PACKAGES, 'protocol/src'), ['.ts'])) {
  const source = withoutComments(fs.readFileSync(file, 'utf8'))
  for (const match of source.matchAll(/export\s+(?:interface|type|const|class|function)\s+([A-Za-z_]\w*)/g)) {
    protocolTypeNames.add(match[1])
  }
}
const appTypeModules = APPS.flatMap((dir) => walk(dir, ['.ts'])).filter((file) => path.basename(file) === 'types.ts')
for (const file of appTypeModules) {
  const source = withoutComments(fs.readFileSync(file, 'utf8'))
  for (const match of source.matchAll(/export\s+(?:interface|type|const|class)\s+([A-Za-z_]\w*)/g)) {
    if (protocolTypeNames.has(match[1])) {
      violations.push(`${relative(file)}: duplicate protocol type '${match[1]}' — re-export from @broca/protocol instead`)
    }
  }
}

// --- 1b. unregistered channel literals (Task 1.2c) ---
// Registry = channel/event/signal/subscription rows of the single protocol inventory.
const CHANNEL_KINDS = new Set(['channel', 'event', 'signal', 'subscription'])
const inventoryFile = path.join(ROOT, 'docs/inventory/protocol-ops.csv')
const registeredChannels = new Set()
if (!fs.existsSync(inventoryFile)) {
  violations.push('docs/inventory/protocol-ops.csv is missing (protocol channel registry)')
}
for (const line of readLines(inventoryFile)) {
  if (!line.trim() || line.startsWith('kind,')) continue
  const [kind, name] = line.split(',')
  if (CHANNEL_KINDS.has(kind) && name) registeredChannels.add(name.trim())
}

// Matches the three ways channel names appear in Extension Host / webview code:
// postMessage({ type: 'x' }), message.type === 'x', and switch (message.type) cases.
// Scoped switches over non-webview type fields (e.g. ASR events, keyboard keys)
// are excluded by the switch subject and the messaging gate.
const POST_MESSAGE_LITERAL = /post(?:Message|ToPanel)\s*\(\s*[^)]*?\{\s*[^}]*?\btype\s*:\s*['"]([A-Za-z][\w:-]*)['"]/g
const TYPE_COMPARE_LITERAL = /\b(?:message|msg|data)\.type\s*(?:===|!==|==)\s*['"]([A-Za-z][\w:-]*)['"]/g
const TYPE_SWITCH = /switch\s*\(\s*(?:message|msg|data)\.type\s*\)\s*\{([\s\S]*?)\n\s*\}/g
const CASE_LITERAL = /\bcase\s+['"]([A-Za-z][\w:-]*)['"]\s*:/g
const MESSAGING_GATE = /onDidReceiveMessage|addEventListener\(\s*['"]message['"]|post(?:Message|ToPanel)\s*\(/

function findChannelLiterals(file) {
  const source = withoutComments(fs.readFileSync(file, 'utf8'))
  const names = new Set()
  for (const pattern of [POST_MESSAGE_LITERAL, TYPE_COMPARE_LITERAL]) {
    for (const match of source.matchAll(pattern)) names.add(match[1])
  }
  if (MESSAGING_GATE.test(source)) {
    for (const block of source.matchAll(TYPE_SWITCH)) {
      for (const match of block[1].matchAll(CASE_LITERAL)) names.add(match[1])
    }
  }
  return names
}

for (const file of packageFiles) {
  for (const name of findChannelLiterals(file)) {
    if (!registeredChannels.has(name)) {
      violations.push(`${relative(file)}: unregistered channel literal '${name}' (packages strict)`)
    }
  }
}

// --- 2. apps migration counts: zero is the contract ---
// Element Plus was removed in Phase 4.1, so there is no baseline any more: any
// occurrence of `el-*`, `ElMessage(Box)` or an `element-plus` import is a violation.
const appFiles = APPS.flatMap((dir) => walk(dir, ['.ts', '.vue', '.js']))
const appSource = appFiles.map((file) => withoutComments(fs.readFileSync(file, 'utf8'))).join('\n')
const counts = {
  'el-tags': (appSource.match(/<el-[a-z-]+/g) || []).length,
  'el-message': (appSource.match(/\bElMessage(?:Box)?\b/g) || []).length,
  'element-plus-import': (appSource.match(/from\s+['"]element-plus/g) || []).length,
}
for (const [name, count] of Object.entries(counts)) {
  if (count > 0) violations.push(`apps ${name}=${count} must be 0 (Element Plus was removed in 4.1)`)
}
const countSummary = Object.entries(counts)
  .map(([name, count]) => `${name}=${count}`)
  .join(', ')

// Phase 1: apps unregistered channels are a warn-only baseline count; Phase 4.1 flips to error.
// Scope = Extension Host + webview (the webview channel pair); Web socket events are
// registered from brocaSocket.ts directly rather than scanned as channel literals.
const channelAppFiles = walk(path.join(ROOT, 'broca-vscode/src'), ['.ts', '.vue', '.js'])
let unregisteredAppChannels = 0
const unregisteredAppSamples = []
for (const file of channelAppFiles) {
  for (const name of findChannelLiterals(file)) {
    if (!registeredChannels.has(name)) {
      unregisteredAppChannels += 1
      if (unregisteredAppSamples.length < 12) {
        unregisteredAppSamples.push(`${relative(file)}:${name}`)
      }
    }
  }
}
if (unregisteredAppChannels > 0) {
  const message =
    `apps have ${unregisteredAppChannels} unregistered channel literal(s): ${unregisteredAppSamples.join(', ')}`
  if (STRICT) violations.push(message)
  else console.warn(`verify:arch WARN: ${message} (warn-only baseline; Phase 4.1 -> error)`)
}

// --- 2b. full-repo strict scan of test sources (Task 5.1, two-stage guard flipped) ---
// The two-stage guard is now at "全仓 error": migrated tests must obey the same
// rules as production code. Guard self-test fixtures live outside these roots.
const TEST_ROOTS = [...APPS, path.join(ROOT, 'packages'), path.join(ROOT, 'scripts/frontend/src')]
const testFiles = TEST_ROOTS.flatMap((dir) =>
  walk(dir, ['.test.ts', '.test.tsx', '.test.mjs', '.spec.ts']),
)
const isolationHome = /~\/\.broca\/|(?:^|["'`\s])(?:\/Users\/|\/home\/)[^"'`\s]+\/\.broca\//
const isolationPort = /https?:\/\/(?:localhost|127\.0\.0\.1):(?:9001|6666)\b/
for (const file of testFiles) {
  const source = withoutComments(fs.readFileSync(file, 'utf8'))
  const rel = relative(file)
  if (anyType.test(source)) violations.push(`${rel}: explicit any is forbidden in test sources (no-explicit-any: error)`)
  if (/element-plus|@element-plus|<el-|\bElMessage(?:Box)?\b/.test(source)) {
    violations.push(`${rel}: test sources must not reference Element Plus`)
  }
  for (const name of findChannelLiterals(file)) {
    if (!registeredChannels.has(name)) {
      violations.push(`${rel}: unregistered channel literal '${name}' (test sources strict)`)
    }
  }
  if (isolationHome.test(source) || isolationPort.test(source)) {
    violations.push(`${rel}: test must use fake home / mocked transport, not real ~/.broca/ or real ports`)
  }
}

// The eslint root config is part of the same gate: shared packages must keep
// no-explicit-any at error level even when an app-level config relaxes it.
const eslintConfigFile = path.join(ROOT, 'eslint.config.mjs')
if (!fs.existsSync(eslintConfigFile)) {
  violations.push('eslint.config.mjs is missing (no-explicit-any: error guard)')
} else if (!/['"]@typescript-eslint\/no-explicit-any['"]\s*:\s*['"]error['"]/.test(fs.readFileSync(eslintConfigFile, 'utf8'))) {
  violations.push('eslint.config.mjs must set @typescript-eslint/no-explicit-any: error')
}

// --- 3. single lockfile ---
const obsoleteLockfiles = ['broca-web/frontend/pnpm-lock.yaml', 'broca-vscode/package-lock.json']
for (const rel of obsoleteLockfiles) {
  if (fs.existsSync(path.join(ROOT, rel))) violations.push(`obsolete lockfile still present: ${rel}`)
}
if (!fs.existsSync(path.join(ROOT, 'pnpm-lock.yaml'))) {
  violations.push('root pnpm-lock.yaml is missing')
}

if (violations.length) {
  console.error('verify:arch FAILED')
  for (const violation of violations) console.error(`  - ${violation}`)
  process.exit(1)
}
console.log(
  `verify:arch OK [${STRICT ? 'strict' : 'baseline'}] (${packageFiles.length} package files, ` +
    `${extensionFiles.length} extension files, ${testFiles.length} test files checked; ` +
    `apps ${countSummary}; ` +
    `unregistered channels: 0 in packages, ${unregisteredAppChannels} in apps ` +
    `${STRICT ? '[error]' : '[warn-only baseline]'})`,
)
