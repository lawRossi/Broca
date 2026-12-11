#!/usr/bin/env node
// ============================================================================
// scripts/frontend/gen-protocol-inventory.mjs
// ----------------------------------------------------------------------------
// 从 `@broca/protocol` 的 TS 表**重建** `docs/inventory/protocol-ops.csv`
// （评审 M-4：清单此前只能手工维护、列结构还错位）。
//
//   node scripts/frontend/gen-protocol-inventory.mjs           # 重写 CSV
//   node scripts/frontend/gen-protocol-inventory.mjs --check    # 只比对，有 diff 则 exit 1（供 CI）
//   node scripts/frontend/gen-protocol-inventory.mjs --stdout   # 打印到 stdout
//
// 列结构（7 列，所有行一致）：
//   kind,name,direction,method,path,payload_type,source
//   - kind: rest | channel | event | signal | subscription | type
//   - method/path 仅 rest 行有值，其余行留空
//   - source 为稳定的文件/表引用（不含行号，避免代码移动导致清单漂移）
//
// 数据来源（单一事实源，全部按表格结构解析 TS 源码，不复制常量）：
//   packages/protocol/src/operations/rest.ts     → rest 行（method/path 描述符 + RestResponseMap 的响应类型）
//   packages/protocol/src/operations/events.ts   → channel / event / subscription 行
//   packages/protocol/src/operations/signals.ts  → signal 行
//   packages/protocol/src/types/message.ts       → type 行（三种跨端 payload 类型）
//   rest 行 source 统一为协议表本身（Phase 4.1 后 Web api/*.ts 已删除，全部走 apiClient.call(op)）
// ============================================================================
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const CSV_PATH = path.join(ROOT, 'docs/inventory/protocol-ops.csv')
const MATRIX_PATH = path.join(ROOT, 'docs/inventory/protocol-platform-matrix.csv')
const HEADER = ['kind', 'name', 'direction', 'method', 'path', 'payload_type', 'source']
const MATRIX_HEADER = ['op', 'web', 'vscode', 'uplink_mode', 'uplink_name']

const REST_FILE = 'packages/protocol/src/operations/rest.ts'
const EVENTS_FILE = 'packages/protocol/src/operations/events.ts'
const SIGNALS_FILE = 'packages/protocol/src/operations/signals.ts'
const MESSAGE_TYPES_FILE = 'packages/protocol/src/types/message.ts'

const read = (relPath) => fs.readFileSync(path.join(ROOT, relPath), 'utf8')

// ---------------------------------------------------------------------------
// CSV helpers
// ---------------------------------------------------------------------------
function csvCell(value) {
  const text = String(value ?? '')
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

const csvRow = (cells) => cells.map(csvCell).join(',')

// ---------------------------------------------------------------------------
// TS source helpers
// ---------------------------------------------------------------------------
/** Returns the source of the `{...}` block that starts at the first `{` after `marker`. */
function braceBlock(source, marker) {
  const start = source.indexOf(marker)
  if (start < 0) throw new Error(`未找到标记: ${marker}`)
  const open = source.indexOf('{', start)
  if (open < 0) throw new Error(`标记后没有块起始: ${marker}`)
  let depth = 0
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(open + 1, i)
    }
  }
  throw new Error(`块未闭合: ${marker}`)
}

/** `name: <helper><Payload>('channelName', ...)` — payload 类型取泛型实参原文。 */
function parseChannelEntries(block) {
  const entries = []
  const pattern = /(\w+):\s*(downlink|uplink)<([^>]+)>\s*\(\s*'([^']+)'/g
  for (const match of block.matchAll(pattern)) {
    const [, , helper, payload, channelName] = match
    entries.push({
      key: match[1],
      direction: helper === 'downlink' ? 'extension→webview' : 'webview→extension',
      payload: payload.trim(),
      name: channelName,
    })
  }
  return entries
}

/** `name: defineEvent<Payload>('eventName', 'direction', ...)` */
function parseEventEntries(block) {
  const entries = []
  const pattern = /(\w+):\s*define(?:Event|Signal)<([^>]+)>\s*\(\s*'([^']+)',\s*'([^']+)'/g
  for (const match of block.matchAll(pattern)) {
    entries.push({
      key: match[1],
      payload: match[2].trim(),
      name: match[3],
      direction: match[4],
    })
  }
  return entries
}

/** `export const X = defineEvent<Payload>('name', 'direction', ...)` — 单条定义常量。 */
function parseSingleDefinition(source, constName) {
  const pattern = new RegExp(
    `export const ${constName} = define(?:Event|Signal)<([^>]+)>\\s*\\(\\s*'([^']+)',\\s*'([^']+)'`,
  )
  const match = pattern.exec(source)
  if (!match) throw new Error(`未找到单条定义常量: ${constName}`)
  return { payload: match[1].trim(), name: match[2], direction: match[3] }
}

/** `'a', 'b', ...` array literal entries (used for the derived message_type tables). */
function parseStringArray(source, marker) {
  const start = source.indexOf(marker)
  if (start < 0) throw new Error(`未找到数组标记: ${marker}`)
  const open = source.indexOf('[', start)
  const close = source.indexOf(']', open)
  return [...source.slice(open + 1, close).matchAll(/'([^']+)'/g)].map((match) => match[1])
}

// ---------------------------------------------------------------------------
// Row builders
// ---------------------------------------------------------------------------
const rows = []

// --- type：三种跨端 payload 类型 ---
for (const name of ['Message', 'RequestResolvedData', 'CrewEventData']) {
  rows.push({ kind: 'type', name, direction: 'protocol', method: '', path: '', payload: name, source: MESSAGE_TYPES_FILE })
}

// --- rest：描述符 method/path + RestResponseMap 的响应类型 + api 来源模块 ---
const restSource = read(REST_FILE)
const restDescriptors = [...restSource.matchAll(/^\s{2}(\w+):\s*\{\s*method:\s*'(\w+)',\s*path:\s*'([^']*)'[^}]*\}/gm)].map((match) => {
  const descriptor = match[0]
  const channel = /channel:\s*webViewChannel\('([^']+)'\)/.exec(descriptor)
  const uplinkName = channel ? channel[1] : match[1]
  return {
    name: match[1],
    method: match[2],
    path: match[3],
    uplinkMode: channel ? 'channel' : /passthrough:\s*true/.test(descriptor) ? 'passthrough' : /httpOnly:\s*true/.test(descriptor) ? 'httpOnly' : 'missing',
    uplinkName,
  }
})
const responseBlock = braceBlock(restSource, 'export interface RestResponseMap')
const restResponses = new Map(
  [...responseBlock.matchAll(/^\s{2}(\w+):\s*(.+?)\s*$/gm)].map((match) => [match[1], match[2].replace(/,$/, '')]),
)

for (const descriptor of restDescriptors) {
  const payload = restResponses.get(descriptor.name)
  if (!payload) throw new Error(`RestResponseMap 缺少 op 的响应类型: ${descriptor.name}`)
  const source = `${REST_FILE} (${descriptor.name})`
  rows.push({
    kind: 'rest',
    name: descriptor.name,
    direction: 'http',
    method: descriptor.method,
    path: descriptor.path,
    payload,
    source,
  })
}

// --- channel：59 downlink + 59 uplink + 11 untyped literal ---
const eventsSource = read(EVENTS_FILE)
const channelTables = [
  ['export const extensionToWebViewChannels', 'extensionToWebViewChannels'],
  ['export const webViewToExtensionChannels', 'webViewToExtensionChannels'],
  ['export const untypedLiteralChannels', 'untypedLiteralChannels'],
]
for (const [marker, tableName] of channelTables) {
  for (const entry of parseChannelEntries(braceBlock(eventsSource, marker))) {
    rows.push({
      kind: 'channel',
      name: entry.name,
      direction: entry.direction,
      method: '',
      path: '',
      payload: entry.payload,
      source: `${EVENTS_FILE} (${tableName})`,
    })
  }
}

// --- event：message_type 派生表(33) + 生命周期(6) + crew_event(1) ---
for (const name of parseStringArray(eventsSource, 'export const MESSAGE_EVENT_NAMES')) {
  rows.push({
    kind: 'event',
    name,
    direction: 'socket→app',
    method: '',
    path: '',
    payload: 'Message',
    source: `${EVENTS_FILE} (socketMessageEvents)`,
  })
}
for (const entry of parseEventEntries(braceBlock(eventsSource, 'export const socketLifecycleEvents'))) {
  rows.push({
    kind: 'event',
    name: entry.name,
    direction: entry.direction,
    method: '',
    path: '',
    payload: entry.payload,
    source: `${EVENTS_FILE} (socketLifecycleEvents)`,
  })
}
{
  // crewEvent 是单条 defineEvent（`export const crewEvent = defineEvent<...>(...)`），按语句解析
  const entry = parseSingleDefinition(eventsSource, 'crewEvent')
  rows.push({
    kind: 'event',
    name: entry.name,
    direction: entry.direction,
    method: '',
    path: '',
    payload: entry.payload,
    source: `${EVENTS_FILE} (crewEvent)`,
  })
}

// --- subscription：crew:<session_id> 独立订阅 ---
rows.push({
  kind: 'subscription',
  name: 'crew:<session_id>',
  direction: 'socket→extension',
  method: '',
  path: '',
  payload: 'CrewEventData',
  source: `${EVENTS_FILE} (CREW_SUBSCRIPTION_PREFIX)`,
})

// --- signal：socket message_type(22) + crew_event(1) + webview 推送(12) ---
const signalsSource = read(SIGNALS_FILE)
for (const name of parseStringArray(signalsSource, 'export const SIGNAL_MESSAGE_TYPES')) {
  rows.push({
    kind: 'signal',
    name,
    direction: 'socket→app',
    method: '',
    path: '',
    payload: 'Message',
    source: `${SIGNALS_FILE} (socketSignals)`,
  })
}
{
  const entry = parseSingleDefinition(signalsSource, 'crewEventSignal')
  rows.push({
    kind: 'signal',
    name: entry.name,
    direction: entry.direction,
    method: '',
    path: '',
    payload: entry.payload,
    source: `${SIGNALS_FILE} (crewEventSignal)`,
  })
}
for (const entry of parseEventEntries(braceBlock(signalsSource, 'export const webviewSignals'))) {
  rows.push({
    kind: 'signal',
    name: entry.name,
    direction: entry.direction,
    method: '',
    path: '',
    payload: entry.payload,
    source: `${SIGNALS_FILE} (webviewSignals)`,
  })
}

// ---------------------------------------------------------------------------
// op × 平台可用性矩阵（Task R1.1）：每个 REST op 必须有明确的 webview 上行模式。
// channel = 命名 channel；passthrough = 以 op 名发信封由宿主 HTTP 透传；
// httpOnly = web-only（认证/bootstrap），禁止 webview 调用。
// ---------------------------------------------------------------------------
const matrixRows = restDescriptors.map((descriptor) => ({
  op: descriptor.name,
  web: 'yes',
  vscode: descriptor.uplinkMode === 'httpOnly' ? 'no' : 'yes',
  uplink_mode: descriptor.uplinkMode,
  uplink_name: descriptor.uplinkMode === 'httpOnly' ? '' : descriptor.uplinkName,
}))
if (matrixRows.some((row) => row.uplink_mode === 'missing')) {
  throw new Error(`REST op 缺少上行模式声明: ${matrixRows.filter((row) => row.uplink_mode === 'missing').map((row) => row.op).join(', ')}`)
}
// Phase 2 / Task 2.2：新增 listExtensions + setExtensionEnabled（均为 passthrough）
// plugin-config-editor / Task 1.4：新增 getExtensionConfig + saveExtensionConfig（同为 passthrough）
// Phase 3 / Task 3.4：channel 42 → 39 = 删掉 3 条扩展私有上行 channel（消息统计拉取、
// 消息搜索、搜索筛选器）；passthrough 31 → 29 = 那 5 条 rest op 里另有 2 条是 passthrough
// （文件信息、文件编辑），加起来正好是 rest 77 → 72 的差额；httpOnly 不变。
// Phase 4 / Task 4.1：passthrough 29 → 22 = 删掉 7 条**全是 passthrough** 的零消费者 op
// （getRunners / getRunnerStats / getCommand / getJobExecutions / updateJob /
// getTaskComments / getTaskChildren），与 rest 72 → 65 同额；channel / httpOnly 不变。
// 27b9b3a「chore(broca-web): 清理死代码」：passthrough 22 → 20 = 删掉 2 条前端 → 协议 → 后端
// 的死链 op（getAgentConfigs / updateAgentStatus，后端无路由、生产代码从不调用，同为
// passthrough），与 rest 65 → 63 同额；channel / httpOnly 不变。同一提交只同步了
// `rest.test.ts` / `bridge*.test.ts` 的计数 pin，漏了本脚本 → 本行是对它的补齐。
const UPLINK_EXPECTED = { channel: 39, passthrough: 20, httpOnly: 4 }
for (const [mode, expected] of Object.entries(UPLINK_EXPECTED)) {
  const actual = matrixRows.filter((row) => row.uplink_mode === mode).length
  if (actual !== expected) {
    throw new Error(`上行模式分母漂移：${mode} = ${actual}，期望 ${expected}`)
  }
}
const matrixCsv = [csvRow(MATRIX_HEADER), ...matrixRows.map((row) => csvRow(MATRIX_HEADER.map((key) => row[key])))].join('\n') + '\n'

// ---------------------------------------------------------------------------
// 自检：分母与评审记录的 71/129/40/35/1/3 对齐，任何偏差直接失败（避免静默漏行）
// ---------------------------------------------------------------------------
// Phase 1 / Task 1.3：channel 132 → 133 = 新增 `httpRequest`（扩展出网唯一通道，宿主代为
// 执行；不是 REST op，故 rest 仍是 77）。
// Phase 3 / Task 3.4：扩展私有条目清零 —— rest 77 → 72（消息统计 / 消息搜索 / 搜索筛选器 /
// 文件信息 / 文件编辑 5 条，其中「文件信息」零消费者、纯删除），channel 133 → 128（对应 5 条
// 通道：拉取+推送上下行各一对），signal 35 → 34（消息统计信号）。event / subscription / type 不变。
// Phase 3 / Task 3.5：channel 128 → 127 = 再删 `searchFilters` 下行（宿主 `handleGetSearchFilters`
// 是它唯一的生产者，删掉该方法后 webview / Web 两端都零消费者）。rest 仍是 72（它不是 REST op）。
// Phase 4 / Task 4.1：rest 72 → 65 = 删掉 7 条零消费者 REST op（全部是 passthrough，无 channel
// 绑定、无 socket signal）→ channel / event / signal / subscription / type 一律不变。
// 27b9b3a：rest 65 → 63 = 删掉 2 条前端 → 协议 → 后端的死链 op（getAgentConfigs /
// updateAgentStatus，见上）；两条都不是 channel 绑定，channel 仍是 127。
const EXPECTED = { rest: 63, channel: 127, event: 40, signal: 34, subscription: 1, type: 3 }
for (const [kind, expected] of Object.entries(EXPECTED)) {
  const actual = rows.filter((row) => row.kind === kind).length
  if (actual !== expected) {
    throw new Error(`清单分母漂移：${kind} = ${actual}，期望 ${expected}（协议表或解析规则已变，请确认后同步本脚本）`)
  }
}

const csv = [csvRow(HEADER), ...rows.map((row) => csvRow([row.kind, row.name, row.direction, row.method, row.path, row.payload, row.source]))].join('\n') + '\n'

const mode = process.argv[2]
if (mode === '--stdout') {
  process.stdout.write(csv)
} else if (mode === '--check') {
  const current = fs.existsSync(CSV_PATH) ? fs.readFileSync(CSV_PATH, 'utf8') : ''
  const currentMatrix = fs.existsSync(MATRIX_PATH) ? fs.readFileSync(MATRIX_PATH, 'utf8') : ''
  if (current !== csv || currentMatrix !== matrixCsv) {
    console.error('清单与协议表不一致，请运行: node scripts/frontend/gen-protocol-inventory.mjs')
    process.exitCode = 1
  } else {
    console.log(`protocol-ops.csv 已同步（${rows.length} 行，7 列）；protocol-platform-matrix.csv 已同步（${matrixRows.length} 行）`)
  }
} else {
  fs.writeFileSync(CSV_PATH, csv)
  fs.writeFileSync(MATRIX_PATH, matrixCsv)
  const counts = Object.keys(EXPECTED).map((kind) => `${kind}=${EXPECTED[kind]}`).join(' ')
  console.log(`已重建 ${path.relative(ROOT, CSV_PATH)}：${rows.length} 行（${counts}），7 列；platform-matrix ${matrixRows.length} 行`)
}
