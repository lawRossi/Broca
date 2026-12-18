import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

/**
 * Single CI test entry for both clients (Task 5.1).
 *
 * Every project shares the same isolation setup file; no test opens a real
 * port or reads the developer's real `~/.broca/`. Package-level configs stay
 * in place for developer ergonomics, but `pnpm verify:test` runs only this
 * config so the whole monorepo is covered by one invocation.
 */
const setupFiles = [fileURLToPath(new URL('./scripts/frontend/vitest-setup.mjs', import.meta.url))]
const fromHere = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const PROJECT_ROOT = fromHere('./')
/**
 * `vue` 在仓库根不可解析（工作区根 package.json 不依赖它），所以把 root 统一到仓库根之后
 * 必须显式给一条别名。指向的仍是同一个真实目录 → 依旧只有**一份** Vue 实例（宿主/扩展
 * 共享运行时的那条不变量不受影响）。
 */
const vueAlias = { vue: fromHere('./packages/features/node_modules/vue') }

/**
 * R3.4 — virtual `vscode` module for the extension-host unit tests.
 *
 * `broca-vscode/src/extension/*` imports the real `vscode` API, which only exists
 * inside a running extension host. Rather than adding a stub file to the repo, the
 * module is provided by this Vite plugin so the `vscode` project can test the
 * extension modules under plain Node. Every notification/dialog call is recorded on
 * `globalThis.__vscodeHostCalls` so tests can assert user-visible behaviour.
 */
const VSCODE_STUB_ID = '\0broca-virtual:vscode'
const vscodeStubPlugin = {
  name: 'broca-vscode-stub',
  enforce: 'pre' as const,
  resolveId(id: string) {
    return id === 'vscode' ? VSCODE_STUB_ID : undefined
  },
  load(id: string) {
    if (id !== VSCODE_STUB_ID) return undefined
    return `
const calls = (globalThis.__vscodeHostCalls = globalThis.__vscodeHostCalls || [])
const state = (globalThis.__vscodeHostState = globalThis.__vscodeHostState || { config: {}, quickPick: undefined, input: [], commands: {}, warningAnswer: undefined, openDialog: [], treeViewVisible: false, treeVisibilityListeners: [], infoAnswer: undefined, webviewPanels: [], windowStateListeners: [], configListeners: [] })
const record = (name, args) => { calls.push([name, ...args]) }
export const __reset = () => { calls.length = 0; state.config = {}; state.input = []; state.quickPick = undefined; state.commands = {}; state.warningAnswer = undefined; state.openDialog = []; state.treeViewVisible = false; state.treeVisibilityListeners = []; state.infoAnswer = undefined; state.webviewPanels = []; state.windowStateListeners = []; state.configListeners = [] }
export const __state = state
export const __calls = calls
export class EventEmitter {
  constructor() { this.listeners = new Set() }
  get event() { return (listener) => { this.listeners.add(listener); return { dispose: () => this.listeners.delete(listener) } } }
  fire(value) { for (const listener of [...this.listeners]) listener(value) }
  dispose() { this.listeners.clear() }
}
export const Disposable = { from: (...items) => ({ dispose: () => items.forEach((i) => i && i.dispose && i.dispose()) }) }
export class TreeItem {
  constructor(label, collapsibleState) { this.label = label; this.collapsibleState = collapsibleState }
}
export class ThemeIcon { constructor(id, color) { this.id = id; this.color = color } }
export class ThemeColor { constructor(id) { this.id = id } }
export class MarkdownString {
  constructor(value = '') { this.value = value }
  appendMarkdown(value) { this.value += value; return this }
  appendText(value) { this.value += value; return this }
}
export class RelativePattern { constructor(base, pattern) { this.base = base; this.pattern = pattern } }
export class CancellationTokenSource {
  constructor() { this.token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) } }
  cancel() { this.token.isCancellationRequested = true }
  dispose() {}
}
export const TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 }
export const ProgressLocation = { SourceControl: 1, Window: 10, Notification: 15 }
export const ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 }
export const ViewColumn = { Active: -1, One: 1, Two: 2, Beside: -2 }
export const StatusBarAlignment = { Left: 1, Right: 2 }
export const ExtensionMode = { Production: 1, Development: 2, Test: 3 }
export const env = {
  language: 'zh-CN',
  appName: 'Visual Studio Code',
  openExternal: async (uri) => { record('openExternal', [uri]); return true },
  clipboard: { writeText: async (text) => record('clipboard.writeText', [text]), readText: async () => '' },
}
export const version = '1.90.0-test'
export const Uri = {
  file: (fsPath) => ({ fsPath, path: fsPath, scheme: 'file', fsPathOf: undefined, toString: () => fsPath }),
  joinPath: (base, ...parts) => Uri.file([base.fsPath ?? base, ...parts].join('/')),
  parse: (value) => ({ fsPath: value, path: value, scheme: '', toString: () => value }),
}
const disposable = () => ({ dispose() {} })
export const window = {
  showErrorMessage: (message, ...rest) => { record('showErrorMessage', [message, ...rest]); return Promise.resolve(undefined) },
  showInformationMessage: (message, ...rest) => { record('showInformationMessage', [message, ...rest]); return Promise.resolve(state.infoAnswer) },
  showWarningMessage: (message, ...rest) => { record('showWarningMessage', [message, ...rest]); return Promise.resolve(state.warningAnswer) },
  showInputBox: (options) => { record('showInputBox', [options]); return Promise.resolve(state.input.shift()) },
  showQuickPick: (items) => { record('showQuickPick', [items]); return Promise.resolve(state.quickPick) },
  showOpenDialog: (options) => { record('showOpenDialog', [options]); return Promise.resolve(state.openDialog) },
  withProgress: async (options, task) => { record('withProgress', [options]); return await task({ report: () => {} }, { isCancellationRequested: false, onCancellationRequested: () => disposable() }) },
  createOutputChannel: (name) => { record('createOutputChannel', [name]); return { append: () => {}, appendLine: () => {}, show: () => {}, dispose: () => {} } },
  createStatusBarItem: (alignment, priority) => { record('createStatusBarItem', [alignment, priority]); return { text: '', tooltip: '', command: undefined, show: () => {}, hide: () => {}, dispose: () => {} } },
  createTreeView: (id, options) => {
    record('createTreeView', [id, options])
    // 树视图的可见性契约：宿主靠它判断「用户点了 activity bar 图标」。
    return {
      id,
      visible: state.treeViewVisible,
      onDidChangeVisibility: (listener) => { state.treeVisibilityListeners.push(listener); return { dispose: () => { state.treeVisibilityListeners = state.treeVisibilityListeners.filter((l) => l !== listener) } } },
      dispose: () => {},
    }
  },
  /** Test helper: simulate the user clicking the activity bar icon. */
  __showTreeView: () => { state.treeViewVisible = true; for (const listener of [...state.treeVisibilityListeners]) listener({ visible: true }) },
  createTextEditorDecorationType: () => disposable(),
  registerWebviewViewProvider: (id, provider) => { record('registerWebviewViewProvider', [id, provider]); return disposable() },
  registerTreeDataProvider: (id, provider) => { record('registerTreeDataProvider', [id, provider]); return disposable() },
  /**
   * Webview panels (chat / settings / crew / create-session).
   *
   * The returned object is a *behavioural* fake, not a bare spy: dispose() fires
   * onDidDispose listeners like the real host does, __setVisible() fires
   * onDidChangeViewState, and webview.postMessage records into panel.posted so
   * tests can assert the downlink payloads.
   */
  createWebviewPanel: (viewType, title, viewColumn, options) => {
    record('createWebviewPanel', [viewType, title, viewColumn, options])
    const panel = {
      viewType, title, viewColumn, options, visible: true, active: true, disposed: false,
      posted: [], msgListeners: [], disposeListeners: [], viewStateListeners: [],
      webview: {
        html: '', cspSource: 'vscode-webview://stub', options,
        posted: [],
        postMessage: async (message) => { panel.webview.posted.push(message); return true },
        onDidReceiveMessage: (listener) => { panel.msgListeners.push(listener); return { dispose: () => { panel.msgListeners = panel.msgListeners.filter((l) => l !== listener) } } },
        asWebviewUri: (uri) => ({ ...uri, toString: () => 'vscode-webview://stub/' + (uri.path ?? uri.fsPath ?? '') }),
        getState: () => undefined,
        setState: async () => {},
      },
      onDidDispose: (listener) => { panel.disposeListeners.push(listener); return { dispose: () => { panel.disposeListeners = panel.disposeListeners.filter((l) => l !== listener) } } },
      onDidChangeViewState: (listener) => { panel.viewStateListeners.push(listener); return { dispose: () => { panel.viewStateListeners = panel.viewStateListeners.filter((l) => l !== listener) } } },
      reveal: () => { record('webview.reveal', [viewType, title]) },
      dispose: () => {
        if (panel.disposed) return
        panel.disposed = true
        record('webview.dispose', [viewType, title])
        for (const listener of [...panel.disposeListeners]) listener({ webviewPanel: panel })
      },
      /** Test helper: deliver a message from the webview to the host. */
      __emitMessage: async (message) => { for (const listener of [...panel.msgListeners]) await listener(message) },
      /** Test helper: simulate the user switching to / away from the panel's tab. */
      __setVisible: (visible) => { panel.visible = visible; for (const listener of [...panel.viewStateListeners]) listener({ webviewPanel: panel }) },
    }
    state.webviewPanels.push(panel)
    return panel
  },
  /** Test helper: simulate Alt+Tab between VS Code and another app. */
  onDidChangeWindowState: (listener) => { state.windowStateListeners.push(listener); return disposable() },
  __setWindowFocused: (focused) => { for (const listener of [...state.windowStateListeners]) listener({ focused }) },
  activeTextEditor: undefined,
  visibleTextEditors: [],
  terminals: [],
  createTerminal: () => ({ sendText: () => {}, show: () => {}, dispose: () => {} }),
}
export const workspace = {
  workspaceFolders: [{ uri: Uri.file('/ws'), name: 'ws', index: 0 }],
  getConfiguration: (section) => ({
    get: (key, fallback) => { const value = state.config[section + '.' + key] ?? state.config[key]; return value === undefined ? fallback : value },
    has: (key) => key in state.config,
    inspect: (key) => ({ key: section + '.' + key, globalValue: state.config[section + '.' + key], workspaceValue: undefined, workspaceFolderValue: undefined, defaultValue: undefined }),
    update: async (key, value) => { state.config[key] = value; state.config[section + '.' + key] = value; record('config.update', [key, value]) },
  }),
  onDidChangeConfiguration: (listener) => { state.configListeners.push(listener); return disposable() },
  /** Test helper: fire a workspace.onDidChangeConfiguration event for a section. */
  __fireConfigChange: (section) => { for (const listener of [...state.configListeners]) listener({ affectsConfiguration: (s) => s === section || s.startsWith(section + '.') }) },
  onDidChangeWorkspaceFolders: () => disposable(),
  onDidSaveTextDocument: () => disposable(),
  openTextDocument: async (uri) => ({ uri, getText: () => '', fileName: uri.fsPath ?? String(uri) }),
  findFiles: async (include) => { record('findFiles', [include]); return [] },
  fs: {
    readFile: async () => new Uint8Array(),
    writeFile: async (uri) => record('fs.writeFile', [uri]),
    createDirectory: async () => {},
    stat: async () => ({ isDirectory: () => true }),
  },
  asRelativePath: (value) => String(value),
  createFileSystemWatcher: () => ({ onDidChange: () => disposable(), onDidCreate: () => disposable(), onDidDelete: () => disposable(), dispose: () => {} }),
}
export const commands = {
  registerCommand: (id, handler) => { record('registerCommand', [id]); state.commands[id] = handler; return disposable() },
  registerTextEditorCommand: (id) => { record('registerCommand', [id]); return disposable() },
  executeCommand: async (id, ...args) => { record('executeCommand', [id, ...args]); return undefined },
}
export const languages = { registerHoverProvider: () => disposable() }
export const extensions = { getExtension: () => undefined, all: [] }
export const tasks = { registerTaskProvider: () => disposable() }
`
  },
}
/** Legacy assertions resolve fixtures from `process.cwd()`; keep per-project cwd. */
const cwdEnv = (path: string) => ({ BROCA_TEST_PROJECT_ROOT: fromHere(path) })

/**
 * Task 3.1 — **内置扩展的 project 按目录自动生成，不写任何 id 字面量。**
 *
 * 规则：`extensions/<id>/` 里同时有 `extension.json` **和** `src/` 才算一个带前端产物的
 * 扩展 → 一个 jsdom project（只收集该包 `src` 下的单元测试，共享 `setupFiles`，自己的
 * `BROCA_TEST_PROJECT_ROOT`）。于是「新建一个前端扩展」= 建目录，**不需要动这个文件**，
 * 也就不会有「测试写了但 CI 从没跑过」的漏网（包级 `vitest.config.ts` 只服务于单跑）。
 *
 * `src/` 这一条是为了**纯后端扩展**（`extensions/feishu-bridge/` 只有 `backend/`）：
 * 只看 `extension.json` 会给它生成一个只收集 `src/` 下测试、实际匹配零用例的
 * project —— `--passWithNoTests` 也不覆盖「test 文件匹配不到」这种空 project。
 *
 * 目录不存在时返回空数组：`extensions/` 早期并不存在，配置不能因此崩。
 */
const EXTENSIONS_DIR = fromHere('./extensions')
const hasFrontendSources = (id: string) => existsSync(join(EXTENSIONS_DIR, id, 'src'))
const extensionIds = (existsSync(EXTENSIONS_DIR) ? readdirSync(EXTENSIONS_DIR, { withFileTypes: true }) : [])
  .filter(
    (entry) =>
      entry.isDirectory() &&
      existsSync(join(EXTENSIONS_DIR, entry.name, 'extension.json')) &&
      hasFrontendSources(entry.name),
  )
  .map((entry) => entry.name)
  .sort()
const extensionProjects = extensionIds.map((id) => ({
  plugins: [vue()],
  resolve: { alias: vueAlias },
  test: {
    name: `ext-${id}`,
    root: PROJECT_ROOT,
    include: [`extensions/${id}/src/**/*.test.ts`, `extensions/${id}/vscode/**/*.test.ts`],
    environment: 'jsdom' as const,
    css: true,
    setupFiles,
    env: cwdEnv(`./extensions/${id}/`),
    clearMocks: true,
  },
}))

export default defineConfig({
  test: {
    /**
     * One on-disk transform cache for the whole run is **unsafe** here, so it is off.
     *
     * `@vitejs/plugin-vue` derives `data-v-*` (`descriptor.id` → `__scopeId`) from the file
     * path **relative to the project root**, and it keeps that descriptor in a
     * **module-level** cache keyed by absolute filename. Two projects with different `root`
     * therefore disagree about one shared SFC: whichever compiles it first wins the cache
     * entry, the other project gets a component whose scope id no longer matches the
     * stylesheet it just injected, and every `getComputedStyle` assertion in it silently
     * reads the initial value.
     *
     * `cache: false` disables Vite's *disk* transform cache but **not** that in-memory
     * descriptor cache, so it never was the real fix. The real fix is `root` uniformity:
     * every project runs with `root: PROJECT_ROOT` (the repo root) and only `include`
     * differs, so the relative path — hence `descriptor.id` — is identical in all of them.
     * `vueAlias` exists because the workspace root has no `vue` dependency, and it points
     * at the one real `vue` directory, so the single-instance invariant still holds.
     *
     * Regression that motivated this: with per-project roots the symptom appeared as soon
     * as the run had one more test file than before — `pnpm test:all` red on
     * `packages/features/src/components/session/session.test.ts`
     * (`text-overflow: ellipsis` read as `clip`) while `--project features` stayed green.
     * Adding a one-line dummy test was enough to flip it, which is how it was pinned.
     */
    cache: false,
    setupFiles,
    projects: [
      {
        test: {
          name: 'protocol',
          root: PROJECT_ROOT,
          include: ['packages/protocol/src/**/*.test.ts'],
          environment: 'node',
          setupFiles,
          env: cwdEnv('./packages/protocol/'),
          clearMocks: true,
        },
      },
      {
        plugins: [vue()],
        resolve: { alias: vueAlias },
        test: {
          name: 'ui',
          root: PROJECT_ROOT,
          include: ['packages/ui/src/**/*.test.ts'],
          environment: 'jsdom',
          css: true,
          setupFiles,
          env: cwdEnv('./packages/ui/'),
          clearMocks: true,
        },
      },
      {
        plugins: [vue()],
        resolve: { alias: vueAlias },
        test: {
          name: 'features',
          root: PROJECT_ROOT,
          include: ['packages/features/src/**/*.test.ts'],
          environment: 'jsdom',
          css: true,
          setupFiles,
          env: cwdEnv('./packages/features/'),
          clearMocks: true,
        },
      },
      {
        plugins: [vue()],
        resolve: {
          alias: { '@': fromHere('./broca-web/frontend/src'), ...vueAlias },
        },
        test: {
          name: 'web',
          root: PROJECT_ROOT,
          include: ['broca-web/frontend/src/**/*.test.ts'],
          exclude: ['e2e/visual/**', '**/node_modules/**', '**/dist/**'],
          environment: 'jsdom',
          globals: true,
          setupFiles,
          env: cwdEnv('./broca-web/frontend/'),
          deps: { inline: ['msw'] },
          clearMocks: true,
        },
      },
      {
        // `vue()` is needed by `dialogs.wiring.test.ts`, which wires the *real*
        // shared store (`@broca/features`) to the VS Code Realtime adapter — that
        // import graph pulls `.vue` SFCs. SFC mounting is still not done here.
        plugins: [vscodeStubPlugin, vue()],
        resolve: { alias: vueAlias },
        test: {
          name: 'vscode',
          root: PROJECT_ROOT,
          include: ['broca-vscode/src/**/*.test.ts'],
          environment: 'jsdom',
          setupFiles,
          env: cwdEnv('./broca-vscode/'),
          clearMocks: true,
        },
      },
      {
        test: {
          name: 'guards',
          root: PROJECT_ROOT,
          include: ['scripts/frontend/__tests__/**/*.test.mjs'],
          environment: 'node',
          setupFiles,
          env: cwdEnv('./'),
          clearMocks: true,
        },
      },
      {
        // 桌面语音悬浮球应用（Electron）的 node 环境单元测试：
        // 配置唯一来源 / 四态合并 / 选择 / 球色状态机 / 配置 IPC。
        test: {
          name: 'desktop-voice',
          root: PROJECT_ROOT,
          include: ['broca-desktop-voice/src/**/*.test.ts'],
          environment: 'node',
          setupFiles,
          env: cwdEnv('./broca-desktop-voice/'),
          clearMocks: true,
        },
      },
      // 内置扩展：一个含 `extension.json` 的目录 = 一个 project（见文件上方注释）。
      ...extensionProjects,
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'html'],
      reportsDirectory: './coverage',
      include: [
        'packages/protocol/src/**/*.ts',
        'packages/ui/src/**/*.{ts,vue}',
        'packages/features/src/**/*.{ts,vue}',
        'broca-web/frontend/src/**/*.{ts,vue}',
        'broca-vscode/src/**/*.{ts,vue}',
        'extensions/*/src/**/*.{ts,vue}',
      ],
      exclude: ['**/*.test.ts', '**/*.spec.ts', '**/*.d.ts', '**/node_modules/**', '**/dist/**'],
      // Task 5.1 AC. `pnpm verify:coverage` enforces these. Review R3.4 (Phase 5
      // Critical#2): the user chose the "add tests" route, so the backfill in
      // R3.4 made every package pass with the ORIGINAL thresholds -- they were
      // never lowered, and `verify:all` still runs without coverage (CI reports
      // it as a non-blocking artifact instead).
      thresholds: {
        'packages/protocol/src/**': { lines: 70, statements: 70, functions: 70, branches: 70 },
        'packages/ui/src/**': { lines: 70, statements: 70, functions: 70, branches: 70 },
        'packages/features/src/**': { lines: 70, statements: 70, functions: 70, branches: 70 },
        'broca-web/frontend/src/**': { lines: 50, statements: 50, functions: 50, branches: 50 },
        'broca-vscode/src/**': { lines: 50, statements: 50, functions: 50, branches: 50 },
        // Task 3.1: 扩展是新包，起点低一档（骨架期只有占位实现），但必须**有**阈值，
        // 否则「新增扩展」会成为绕过覆盖率约束的通道。
        'extensions/*/src/**': { lines: 60, statements: 60, functions: 60, branches: 60 },
      },
    },
  },
})
