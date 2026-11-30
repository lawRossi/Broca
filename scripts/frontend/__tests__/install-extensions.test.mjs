/**
 * Task 2.3 guard — 生产部署接线（`extensions/` → `~/.broca/web/extensions/` + `.env`）。
 *
 * 这里钉的是两件**只靠人眼看不出来**的事：
 *
 * 1. `scripts/install.sh` 真的把 `extensions/` 同步进安装目录，并且排除了
 *    `node_modules` / `dist` / `src`。少了 `--exclude 'src'`，前端源码会跟着进安装
 *    目录；少了整个 rsync 段，后端扩展在安装布局下**静默不存在**（dev / pytest 全绿）。
 *    顺序也要钉：必须在「复制后端代码」之后 —— 防「装了后端忘了扩展」。
 * 2. `scripts/gen_backend_env.py` 生成的后端 `.env` 含 `BROCA_EXTENSIONS_DIR=`。
 *    后端 `Settings` 只读 `.env` 文件、不读 `os.environ`，所以键写在 shell 里或
 *    install.sh 里都无效，必须在生成器里，且生成器自己还要断言（缺键 = 静默退化）。
 *
 * 守卫的**灵敏度证明**不靠手工注释工作区文件：断言被抽成纯函数
 * `assertInstallScript` / `assertBackendEnvScript`，测试对真实源码做**内存里**的破坏性
 * 变异（把 rsync 行注释掉 / 删掉某个 exclude / 删掉 `.env` 键）再断言它抛错。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const source = (relative) => readFileSync(join(ROOT, relative), 'utf8')

/** install.sh 里扩展段的 rsync 必须带的三条排除项。 */
const REQUIRED_EXCLUDES = ["--exclude 'node_modules'", "--exclude 'dist'", "--exclude 'src'"]

/** `-d` 守卫：仓库里还没有 `extensions/` 时安装必须照旧成功。 */
const EXTENSIONS_DIR_GUARD = '[[ -d "$EXTENSIONS_SRC" ]]'

/** 后端 rsync 的落点（用于断言先后顺序）。 */
const BACKEND_RSYNC_TARGET = '"$PROJECT_ROOT/broca-web/backend/" "$BROCA_WEB_DIR/backend/"'

/** 扩展 rsync 的落点。 */
const EXTENSIONS_RSYNC_TARGET = '"$EXTENSIONS_SRC/" "$BROCA_WEB_DIR/extensions/"'

/**
 * 扩展 rsync 必须「命令 + 落点」成对出现。
 *
 * 只查落点字符串是不够的：把 `rsync -a --delete \` 那行注释掉时，下面的
 * `--exclude …` 与落点仍然是活代码，落点字符串照样在——所以把两者绑成一个块来匹配。
 */
const EXTENSIONS_RSYNC_BLOCK = new RegExp(
  `rsync -a --delete[\\s\\S]{0,300}?"\\$EXTENSIONS_SRC/"\\s+"\\$BROCA_WEB_DIR/extensions/"`,
)

/** 生成器里必须出现的行（键与值拼接的位置原样钉住）。 */
const EXTENSIONS_ENV_LINE = 'f"BROCA_EXTENSIONS_DIR={broca_home}/web/extensions\\n"'

/**
 * 丢掉注释行后的 shell 源码。
 *
 * 断言必须对「活代码」生效：只把 rsync 行注释掉时，字符串还在文件里但已经不执行了，
 * 守卫必须能变红。只处理行首（含缩进）的 `#`，避免误伤引号里的 `#`。
 */
function activeShellLines(text) {
  return text
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n')
}

/**
 * 校验 `scripts/install.sh`：扩展 rsync 存在、带全部排除项、有 `-d` 守卫、位于后端 rsync 之后。
 *
 * @param {string} text install.sh 源码
 * @returns {void} 断言通过时无返回值；失败时抛出带定位信息的 Error
 */
export function assertInstallScript(text) {
  const active = activeShellLines(text)

  if (!EXTENSIONS_RSYNC_BLOCK.test(active)) {
    throw new Error(
      'scripts/install.sh 里找不到扩展 rsync（"$EXTENSIONS_SRC/" → "$BROCA_WEB_DIR/extensions/"）—— 安装布局下后端扩展会静默不存在',
    )
  }

  for (const exclude of REQUIRED_EXCLUDES) {
    if (!active.includes(exclude)) {
      throw new Error(`scripts/install.sh 的扩展 rsync 缺少 ${exclude}（会把不该部署的文件搬进安装目录）`)
    }
  }

  if (!active.includes(EXTENSIONS_DIR_GUARD)) {
    throw new Error(
      `scripts/install.sh 缺少 ${EXTENSIONS_DIR_GUARD} 守卫 —— extensions/ 不存在时安装会直接失败`,
    )
  }

  const backendAt = active.indexOf(BACKEND_RSYNC_TARGET)
  if (backendAt < 0) {
    throw new Error('scripts/install.sh 里找不到后端 rsync（"$PROJECT_ROOT/broca-web/backend/" …）')
  }
  const extensionsAt = active.search(EXTENSIONS_RSYNC_BLOCK)
  if (extensionsAt < backendAt) {
    throw new Error('scripts/install.sh 的扩展 rsync 出现在后端 rsync 之前 —— 应为「装完后端再装扩展」')
  }
}

/**
 * 校验 `scripts/gen_backend_env.py`：渲染出的 `.env` 必须带 `BROCA_EXTENSIONS_DIR`，
 * 且生成器自己要断言该键存在。
 *
 * @param {string} text gen_backend_env.py 源码
 * @returns {void} 断言通过时无返回值；失败时抛出 Error
 */
export function assertBackendEnvScript(text) {
  if (!text.includes('BROCA_EXTENSIONS_DIR=')) {
    throw new Error('scripts/gen_backend_env.py 不再生成 BROCA_EXTENSIONS_DIR —— 后端只能靠布局推导，会静默错过扩展')
  }
  if (!text.includes(EXTENSIONS_ENV_LINE)) {
    throw new Error(`scripts/gen_backend_env.py 的 BROCA_EXTENSIONS_DIR 行不是期望的 ${EXTENSIONS_ENV_LINE}`)
  }
  if (!text.includes('assert_required_keys(content)')) {
    throw new Error('scripts/gen_backend_env.py 没有调用 assert_required_keys(content) —— 缺键不会被拦下')
  }
  if (!text.includes('"BROCA_EXTENSIONS_DIR",')) {
    throw new Error('scripts/gen_backend_env.py 的 REQUIRED_ENV_KEYS 未包含 BROCA_EXTENSIONS_DIR')
  }
}

describe('install.sh 生产部署接线', () => {
  it('部署 extensions/ 并排除 node_modules / dist / src', () => {
    expect(() => assertInstallScript(source('scripts/install.sh'))).not.toThrow()
  })

  it('扩展 rsync 位于后端 rsync 之后', () => {
    const active = activeShellLines(source('scripts/install.sh'))
    const backendAt = active.indexOf(BACKEND_RSYNC_TARGET)
    const extensionsAt = active.search(EXTENSIONS_RSYNC_BLOCK)
    expect(backendAt).toBeGreaterThan(-1)
    expect(extensionsAt).toBeGreaterThan(backendAt)
  })

  it('有 [[ -d "$EXTENSIONS_SRC" ]] 守卫（extensions/ 缺失时安装不失败）', () => {
    const text = source('scripts/install.sh')
    expect(text).toContain(EXTENSIONS_DIR_GUARD)
    // 守卫缺失分支必须只 mkdir + warn，不得 error/exit（否则没有 extensions/ 就装不上）
    expect(activeShellLines(text)).toContain('mkdir -p "$BROCA_WEB_DIR/extensions"')
  })
})

describe('gen_backend_env.py 写入 BROCA_EXTENSIONS_DIR', () => {
  it('生成行 + 自检都在', () => {
    expect(() => assertBackendEnvScript(source('scripts/gen_backend_env.py'))).not.toThrow()
  })
})

describe('守卫灵敏度证明（对真实源码做内存变异，不改工作区）', () => {
  const install = source('scripts/install.sh')
  const generator = source('scripts/gen_backend_env.py')

  it('把扩展 rsync 行注释掉后断言必须抛错', () => {
    const mutated = install.replace(/^(\s*)rsync -a --delete \\$/m, (_line, indent) => `${indent}#   rsync -a --delete \\`)
    expect(mutated).not.toBe(install)
    expect(() => assertInstallScript(mutated)).toThrow(/扩展 rsync/)
  })

  it("删掉 --exclude 'src' 后断言必须抛错", () => {
    const mutated = install.split(" --exclude 'src'").join('')
    expect(mutated).not.toBe(install)
    expect(mutated).not.toContain("--exclude 'src'")
    expect(() => assertInstallScript(mutated)).toThrow(/--exclude 'src'/)
  })

  it('删掉 -d 守卫后断言必须抛错', () => {
    const mutated = install.replace(EXTENSIONS_DIR_GUARD, '[[ -n "$EXTENSIONS_SRC" ]]')
    expect(mutated).not.toBe(install)
    expect(() => assertInstallScript(mutated)).toThrow(/-d/)
  })

  it('把扩展 rsync 挪到后端 rsync 之前后断言必须抛错', () => {
    const moved = `rsync -a --delete \\
  --exclude 'node_modules' --exclude 'dist' --exclude 'src' \\
  ${EXTENSIONS_RSYNC_TARGET}
`
    expect(() => assertInstallScript(moved + install)).toThrow(/之前/)
  })

  it('删掉 BROCA_EXTENSIONS_DIR 生成行后断言必须抛错', () => {
    const mutated = generator.replace(EXTENSIONS_ENV_LINE, '')
    expect(mutated).not.toBe(generator)
    expect(() => assertBackendEnvScript(mutated)).toThrow(/BROCA_EXTENSIONS_DIR/)
  })

  it('删掉 assert_required_keys(content) 调用后断言必须抛错', () => {
    const mutated = generator.replace('    assert_required_keys(content)\n', '')
    expect(mutated).not.toBe(generator)
    expect(() => assertBackendEnvScript(mutated)).toThrow(/assert_required_keys/)
  })
})
