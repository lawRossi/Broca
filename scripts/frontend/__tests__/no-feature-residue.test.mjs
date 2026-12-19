/**
 * Task 3.5 guard: the three migrated features must not creep back into the host.
 *
 * Phase 3 moved the screenshot overlay, the message-search dialog and the file-preview
 * page into `extensions/*`, and later the whole voice input (mic UI + audio capture + ASR
 * client) into `@broca/ext-voice-input` — and the whole point of G2 ("ownership") is that the host
 * has *one* copy: the extension's. Behaviour tests cannot prove absence (a re-added
 * dialog would just render again), so this guard asserts on the source text, using the
 * repo convention for these guards: read the real tree, and prove sensitivity against a
 * throwaway fixture instead of editing the working tree.
 *
 * Two rules:
 * 1. **Symbols / paths** — the seven ownership markers must not appear anywhere in
 *    `packages/**` or either host's `src/**` — neither in the file's text nor in its path.
 *    Any hit means an implementation or an import survived the migration (or came back).
 * 2. **Direction** — `packages/**` must never import `@broca/ext-*`. Shared packages sit
 *    *below* extensions in the dependency graph; a shared package importing an extension
 *    would make the host depend on a plugin (and break external/disabled installs).
 *
 * `extensions/**` is deliberately out of scope: that is where these symbols belong.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))

/**
 * Ownership markers: each one is a migrated implementation (or the old file path), not a
 * generic word. String-ish markers are matched against file text, path-shaped ones against
 * both text and path.
 */
export const RESIDUE_SYMBOLS = [
  'ScreenshotOverlay',
  'useScreenshot',
  'ChatSearchDialog',
  'FilePreviewDialog',
  'FilesScreen',
  'components/screenshot',
  'views/Files.vue',
  // Phase 3：语音输入（麦克风 UI + 音频采集 + ASR 客户端）整体归 `@broca/ext-voice-input`。
  // 三个标记刻意写成**路径形状**而不是裸符号名：`asrClient` 这个名字在 VS Code 宿主的
  // 原生 ASR 通道（现已归 `extensions/voice-input/vscode/asrClient.ts`）里是合法且必须
  // 保留的（G5），裸符号会把那条正确的代码判红。而 `platform/*` 是 Web 平台层的位置，
  // 语音实现从那里消失就是「彻底剥离」的真正判据。
  'platform/asrClient',
  'platform/audioRecorder',
  'platform/audioWorkletProcessor',
  // 聊天页右侧栏的「消息统计」卡片整体迁入 `@broca/ext-message-stats`。用**卡片专属**的
  // 标记，不用 `broca-chat-info__stat`：那是 `broca-chat-info__status`（Runner Status 的
  // 状态药丸，仍然合法留在核心里）的前缀，裸前缀会把它误判成残留。
  // 注意：`getSessionStats`（协议 op 名）**不是**残留标记 —— 协议表是取数的唯一事实源，
  // 卡片搬走以后这个 op 仍然由扩展调用。
  'broca-msg-stats',
  'broca-chat-info__stat-loading',
]

/** Directories whose contents must be free of {@link RESIDUE_SYMBOLS}. */
const SYMBOL_SCOPES = ['packages', 'broca-web/frontend/src', 'broca-vscode/src']

/** Scanned file extensions (anything else — images, json fixtures — is irrelevant). */
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.vue', '.mts', '.cts', '.js', '.mjs', '.css']

/** Files under `dir` (recursively), skipping `node_modules` / build output. */
function walk(dir) {
  const out = []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) out.push(full)
  }
  return out
}

/**
 * Scan `root` and return human-readable failures (empty array = clean).
 *
 * Exported so the fixture cases below can drive it with an injected tree.
 */
export function scanNoFeatureResidue(root) {
  const failures = []

  const symbolFiles = SYMBOL_SCOPES.flatMap((scope) => walk(join(root, scope)))
  for (const file of symbolFiles) {
    const text = readFileSync(file, 'utf8')
    const path = relative(root, file)
    for (const symbol of RESIDUE_SYMBOLS) {
      // Two of the markers are path-shaped (`components/screenshot`, `views/Files.vue`):
      // they betray the old layout through the file path as well as through a reference.
      if (text.includes(symbol) || path.includes(symbol)) {
        failures.push(`${path}: \`${symbol}\` belongs to extensions/ now`)
      }
    }
  }

  for (const file of walk(join(root, 'packages'))) {
    const text = readFileSync(file, 'utf8')
    // Only *imports* matter: prose in a comment/README explaining the split is fine.
    const imported = /(?:from\s*|import\s*\(\s*)['"]@broca\/ext-/.test(text)
    if (imported) {
      failures.push(`${relative(root, file)}: packages must not import @broca/ext-*`)
    }
  }

  // Stable order: scope order is a filesystem detail, the report should read the same today
  // and tomorrow (callers assert on the whole array).
  return failures.sort()
}

describe('no feature residue in the host (Task 3.5)', () => {
  let fixture
  afterEach(() => {
    if (fixture) rmSync(fixture, { recursive: true, force: true })
    fixture = undefined
  })

  function makeFixture(files) {
    fixture = mkdtempSync(join(tmpdir(), 'broca-residue-'))
    for (const [path, text] of Object.entries(files)) {
      const target = join(fixture, path)
      mkdirSync(join(target, '..'), { recursive: true })
      writeFileSync(target, text)
    }
    return fixture
  }

  it('the real tree carries no migrated implementation', () => {
    expect(scanNoFeatureResidue(ROOT)).toEqual([])
  })

  it('does not pass vacuously — the scopes really contain source files', () => {
    // A typo'd scope (`packages` → `package`) would make the rule above green forever.
    for (const scope of SYMBOL_SCOPES) {
      expect(walk(join(ROOT, scope)).length, `${scope} scanned no files`).toBeGreaterThan(10)
    }
  })

  it('flags an injected symbol in a host source file', () => {
    // The plan's sensitivity probe: `ScreenshotOverlay` reappearing in a shared package.
    const root = makeFixture({
      'packages/features/src/components/screenshot/ScreenshotOverlay.vue':
        "<script setup lang=\"ts\">\ndefineOptions({ name: 'ScreenshotOverlay' })\n</script>\n",
      'broca-web/frontend/src/views/Chat.vue': '<template><div /></template>\n',
    })

    expect(scanNoFeatureResidue(root)).toEqual([
      'packages/features/src/components/screenshot/ScreenshotOverlay.vue: `ScreenshotOverlay` belongs to extensions/ now',
      'packages/features/src/components/screenshot/ScreenshotOverlay.vue: `components/screenshot` belongs to extensions/ now',
    ])
  })

  it('flags a re-added import even when the file name is innocent', () => {
    const root = makeFixture({
      'broca-vscode/src/webview/src/App.vue':
        "<script setup lang=\"ts\">\nimport ChatSearchDialog from '@broca/features'\n</script>\n",
      'packages/features/src/index.ts': "export { default as ChatSearchDialog } from './old.vue'\n",
    })

    expect(scanNoFeatureResidue(root)).toEqual([
      'broca-vscode/src/webview/src/App.vue: `ChatSearchDialog` belongs to extensions/ now',
      'packages/features/src/index.ts: `ChatSearchDialog` belongs to extensions/ now',
    ])
  })

  it('flags a re-added web asr implementation (voice input belongs to the extension)', () => {
    // 语音输入的回归守卫：Web 平台层不允许再出现 ASR 客户端 / 采集器。用路径形状的标记，
    // 所以 VS Code 宿主自己的 `src/extension/asrClient.ts`（合法保留）不会被误判。
    const root = makeFixture({
      'broca-web/frontend/src/platform/asrClient.ts': 'export const asrClient = 1\n',
      'broca-vscode/src/extension/asrClient.ts': 'export const hostAsr = 1\n',
    })

    expect(scanNoFeatureResidue(root)).toEqual([
      'broca-web/frontend/src/platform/asrClient.ts: `platform/asrClient` belongs to extensions/ now',
    ])
  })

  it('flags the message-statistics card creeping back into the right sidebar', () => {
    // 卡片本体（模板 + 样式 + 取数）整体归 `@broca/ext-message-stats`：核心只留
    // `<ExtensionSlot name="right" />`。这条探针证明新标记真的会红，而不是只在注释里存在。
    const root = makeFixture({
      'packages/features/src/components/session/ChatInfoSidebar.vue':
        '<template><div class="broca-msg-stats__row">User Messages</div></template>\n',
    })

    expect(scanNoFeatureResidue(root)).toEqual([
      'packages/features/src/components/session/ChatInfoSidebar.vue: `broca-msg-stats` belongs to extensions/ now',
    ])
  })

  it('flags a shared package importing an extension', () => {
    const root = makeFixture({
      'packages/features/src/index.ts': "export { manifest } from '@broca/ext-screenshot'\n",
    })

    expect(scanNoFeatureResidue(root)).toEqual([
      'packages/features/src/index.ts: packages must not import @broca/ext-*',
    ])
  })

  it('allows extensions/ to own the symbols and a comment to name the package', () => {
    // The inverse of both rules: `extensions/**` is exactly where the implementations
    // live, and a shared package may still *explain* the split in prose — only an actual
    // `from '@broca/ext-*'` import is forbidden.
    const root = makeFixture({
      'extensions/screenshot/src/frontend/ScreenshotOverlay.vue': '<template><div /></template>\n',
      'packages/features/src/index.ts':
        "// 截图功能已迁入 `@broca/ext-screenshot`（宿主不再有实现）\nexport const ok = 1\n",
    })

    expect(scanNoFeatureResidue(root)).toEqual([])
  })
})
