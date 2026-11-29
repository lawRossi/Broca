/**
 * 类型门禁自测：VS Code webview 的 `.vue` 必须真的参与类型检查。
 *
 * 回归背景：`broca-vscode/tsconfig.webview.json` 只 include `*.ts`，而 webview 的代码
 * 主体（`App.vue` / `ConfigApp.vue` / `CrewApp.vue` + `@broca/features` 的共享屏幕）
 * 全在 `.vue` 里 —— 于是 `typecheck:all` 与 `verify:typecheck:apps` 都「0 error」，
 * 实际却藏着两条真实错误（`App.vue` 把 `screen: string` 传给要求 `WebviewScreen` 的
 * `isChatMounted` / `isSessionDrawerOpen`）。修复方式是：include 补 `.vue`、
 * 门禁命令从裸 `tsc` 换成 `vue-tsc`。这里把三处一起钉住，避免哪天又被改回去。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL("../../../", import.meta.url))
const read = (relative) => readFileSync(join(ROOT, relative), "utf8")

const webviewTsconfig = () =>
  JSON.parse(read("broca-vscode/tsconfig.webview.json"))
const vscodePkg = () => JSON.parse(read("broca-vscode/package.json"))
const frontendPkg = () => JSON.parse(read("broca-web/frontend/package.json"))
const rootPkg = () => JSON.parse(read("package.json"))
// tsconfig 允许 `/* … */` 注释（tsconfig.app.json 里就有），JSON.parse 前先剥掉。
// 只剥「独占一行」的注释：`"@/*": ["src/*"]` 这类路径映射里也有 `/*`，不能误伤。
const appTsconfig = () =>
  JSON.parse(
    read("broca-web/frontend/tsconfig.app.json")
      .replace(/^\s*\/\*[\s\S]*?\*\/\s*$/gm, "")
      .replace(/^\s*\/\/.*$/gm, ""),
  )

describe("webview typecheck gate (.vue included)", () => {
  it("tsconfig.webview.json 同时把 .ts 与 .vue 收进编译范围", () => {
    const include = webviewTsconfig().include ?? []
    expect(include.some((pattern) => pattern.includes("**/*.ts"))).toBe(true)
    expect(include.some((pattern) => pattern.endsWith("**/*.vue"))).toBe(true)
    expect(include.some((pattern) => pattern.endsWith("**/*.d.ts"))).toBe(true)
  })

  it("测试文件与产物不参与编译（否则 .test.ts 的替身会污染门禁）", () => {
    const exclude = webviewTsconfig().exclude ?? []
    expect(exclude.some((pattern) => pattern.endsWith("**/*.test.ts"))).toBe(
      true,
    )
    expect(webviewTsconfig().compilerOptions?.noEmit).toBe(true)
  })

  it("webview 的门禁命令是 vue-tsc（裸 tsc 看不见 .vue）", () => {
    const scripts = vscodePkg().scripts ?? {}
    expect(scripts["typecheck:webview"]).toMatch(/vue-tsc/)
    expect(scripts["typecheck:webview"]).toMatch(/tsconfig\.webview\.json/)
    // `pnpm typecheck:all` 只跑各包的 `typecheck`：必须把 webview 也串进去
    expect(scripts.typecheck).toMatch(/vue-tsc/)
    expect(scripts.typecheck).toMatch(/tsconfig\.webview\.json/)
  })

  it("vue-tsc 是 broca-vscode 的显式 devDependency（不能靠别的包碰巧装上）", () => {
    const devDeps = vscodePkg().devDependencies ?? {}
    expect(devDeps["vue-tsc"]).toBeTruthy()
  })

  it("CI 门禁脚本 verify-typecheck-apps 对 webview 用 vue-tsc", () => {
    const script = read("scripts/frontend/verify-typecheck-apps.mjs")
    expect(script).toMatch(/broca-chat', 'exec', 'vue-tsc'/)
    // 不允许留着「只检查 .ts」的裸 tsc 命令
    expect(script).not.toMatch(/broca-chat', 'exec', 'tsc'/)
  })

  it("Web 应用同样有 typecheck 脚本，且被 typecheck:all 串起来", () => {
    const scripts = frontendPkg().scripts ?? {}
    // `pnpm typecheck:all` 是 `pnpm -r --if-present typecheck`：脚本名不对就会被静默跳过
    expect(rootPkg().scripts?.["typecheck:all"]).toMatch(/if-present typecheck/)
    expect(scripts.typecheck).toMatch(/vue-tsc/)
    expect(scripts.typecheck).toMatch(/tsconfig\.app\.json/)
  })

  it("Web 的 tsconfig.app.json 同时收 .ts 与 .vue（裸 tsc 看不见模板错误）", () => {
    const include = appTsconfig().include ?? []
    expect(include.some((pattern) => pattern.endsWith("**/*.ts"))).toBe(true)
    expect(include.some((pattern) => pattern.endsWith("**/*.vue"))).toBe(true)
  })

  it("历史脚本 typecheck:report 只是别名，不允许第二份命令副本", () => {
    const scripts = frontendPkg().scripts ?? {}
    expect(scripts["typecheck:report"]).toMatch(/typecheck/)
    expect(scripts["typecheck:report"]).not.toMatch(/vue-tsc/)
  })

  it("CI 门禁 verify-typecheck-apps 对 Web 用同一份 tsconfig", () => {
    const script = read("scripts/frontend/verify-typecheck-apps.mjs")
    expect(script).toMatch(/frontend', 'exec', 'vue-tsc'/)
    expect(script).toMatch(/tsconfig\.app\.json/)
  })

  it("App.vue 的屏幕类型来自导航端口的收窄（不再把裸 string 交给 WebviewScreen 契约）", () => {
    const app = read("broca-vscode/src/webview/src/App.vue")
    expect(app).toMatch(/const screen = computed<WebviewScreen>/)
    expect(app).toMatch(/isWebviewScreen\(current\) \? current : 'chat'/)
  })
})
