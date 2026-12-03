/**
 * Task 5.3 —— 外部扩展端到端用例的「安装」工具。
 *
 * 一个关键决定：fixture **不写进 `broca-web/frontend/public/extensions/`**，而是直接写进
 * smoke 构建产物 `.smoke-dist/extensions/`（`public/` 的拷贝，git-ignored）。
 *
 * 理由：`public/extensions/index.json` 是**入库**文件，`build-web-extensions.test.mjs`
 * 断言它恰好是 `{"extensions":[]}`。若用例先改它再在 `afterAll` 里恢复，那么任何一次
 * 失败/中断都会让工作树变脏，而「跑完 `git status` 干净」正是 5.3 的验收项之一。
 * 写到构建产物里，浏览器看到的字节完全一样（`vite preview` 就从那里读盘），
 * 却一秒钟都不用担心污染仓库。
 *
 * 顺序也由此固定：`buildSmokeBundle()`（`emptyOutDir: true` 会清空目录）→ **再**安装 fixture
 * → `startSmokeServer()`。反了就什么都没了。
 */
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** `vite preview` 服务的目录（见 `../visual/smoke.vite.config.ts`）。 */
export const SMOKE_DIST = fileURLToPath(new URL('../visual/.smoke-dist/', import.meta.url))
const servedExtensionsDir = join(SMOKE_DIST, 'extensions')
const fixtureDir = fileURLToPath(new URL('./fixtures/hello-external/', import.meta.url))

/** fixture 的名字：`index.json` 里的目录名必须与它、与 `extension.json.id` 全等。 */
export const EXTERNAL_ID = 'hello-external'

export interface FixtureOverrides {
  /** 覆盖 `extension.json.apiVersion`（版本协商用例用 999）。 */
  readonly apiVersion?: number
  /** 整份替换 `index.js`（`activate` 抛错用例）。 */
  readonly entry?: string
}

/** 把 fixture 拷进被服务的目录，并让 `index.json` 指向它。 */
export function installExternalExtension(overrides: FixtureOverrides = {}): void {
  const target = join(servedExtensionsDir, EXTERNAL_ID)
  mkdirSync(target, { recursive: true })
  copyFileSync(join(fixtureDir, 'index.js'), join(target, 'index.js'))

  const manifest = JSON.parse(readFileSync(join(fixtureDir, 'extension.json'), 'utf8')) as Record<string, unknown>
  if (overrides.apiVersion !== undefined) manifest.apiVersion = overrides.apiVersion
  writeFileSync(join(target, 'extension.json'), `${JSON.stringify(manifest, null, 2)}\n`)

  if (overrides.entry !== undefined) writeFileSync(join(target, 'index.js'), overrides.entry)

  writeIndex([EXTERNAL_ID])
}

/** 重写 `index.json`：`[]` 等价于「没装任何外部扩展」。 */
export function writeIndex(directories: readonly string[]): void {
  mkdirSync(servedExtensionsDir, { recursive: true })
  writeFileSync(join(servedExtensionsDir, 'index.json'), `${JSON.stringify({ extensions: directories })}\n`)
}

/** 还原成出厂状态（空索引 + 删掉 fixture 目录），`afterAll` 调用。 */
export function uninstallExternalExtension(): void {
  writeIndex([])
  rmSync(join(servedExtensionsDir, EXTERNAL_ID), { recursive: true, force: true })
}

/* ─────────────── G5：panel-external（通过核心原语渲染 + 覆盖 --broca-panel-*） ─────────────── */

const panelFixtureDir = fileURLToPath(new URL('./fixtures/panel-external/', import.meta.url))

/** 第二个 fixture：它渲染宿主原语 `ctx.ui.UiPanel`，并用注入的 CSS 覆盖面板 token。 */
export const PANEL_EXTERNAL_ID = 'panel-external'

export interface PanelFixtureOverrides {
  /** 整份替换 `style.css`：`''` 等价于「覆盖被删除」，用来证明生效的是覆盖本身。 */
  readonly style?: string
}

/**
 * 装 `panel-external`（三个文件：manifest + 入口 + 样式）。
 *
 * 与 `hello-external` 同一落点（构建产物的 `extensions/`），理由见文件头：
 * 不碰入库的 `public/extensions/index.json`，跑完 `git status` 依然干净。
 * **`style` 必须由 manifest 声明、由 loader 注入** —— 用 `page.addStyleTag` 手写一段
 * 等价 CSS 是另一回事（那测的是浏览器继承，不是「扩展经加载器拿到形态」）。
 */
export function installPanelExtension(overrides: PanelFixtureOverrides = {}): void {
  const target = join(servedExtensionsDir, PANEL_EXTERNAL_ID)
  mkdirSync(target, { recursive: true })
  copyFileSync(join(panelFixtureDir, 'index.js'), join(target, 'index.js'))
  copyFileSync(join(panelFixtureDir, 'extension.json'), join(target, 'extension.json'))
  const style = overrides.style ?? readFileSync(join(panelFixtureDir, 'style.css'), 'utf8')
  writeFileSync(join(target, 'style.css'), style)
  writeIndex([PANEL_EXTERNAL_ID])
}

/** 卸掉 `panel-external`（不动索引，调用方自己决定索引该写什么）。 */
export function uninstallPanelExtension(): void {
  rmSync(join(servedExtensionsDir, PANEL_EXTERNAL_ID), { recursive: true, force: true })
}
