#!/usr/bin/env node
// 一条命令跑完「后端核心 + 核心兼容套件 + 所有扩展后端」的 pytest。
//
// 为什么需要它：Phase 4 起有功能专属的后端路由住在 `extensions/<id>/backend/`，
// 而它们的测试在 `extensions/<id>/backend/tests/`。`broca-web/backend` 的 pytest
// 只收 `tests/`，所以 `poetry run pytest` 会**安静地**漏掉这些套件 —— 那种「全绿
// 但从未运行」是最坏的绿灯。这里对每个存在的扩展测试目录各跑一次，并把每个套件
// 的计数单独打印出来，让「真的被收集」肉眼可查。
//
// 另一片同类的「幽灵绿灯」：`broca-web/tests/`（unit + integration，344 个用例）。
// 它既不在 `broca-web/backend/tests`（cwd=BACKEND 时收不到），也不能和后者在同一个
// pytest 进程里跑 —— 两棵树都是名为 `tests` 的包，一起收集会撞
// `ModuleNotFoundError: No module named 'tests.conftest'`。于是它长期只被人手动
// `pytest broca-web/tests` 跑过，直到 8 个红灯里躺着唯一能发现「dev 实例读写生产
// 数据目录」的守卫（`test_data_dir_isolation.py`）。这里给它单独一个套件（cwd=仓库根）。
//
// 环境：扩展测试靠自己的 conftest 前置 `broca-web/backend` 到 sys.path 才能
// `import app.*`；这里再显式传一次 PYTHONPATH，保证 conftest 之前的收集阶段
// （rootdir / 插件导入）也能解析。本机 poetry 在仓库根与 `broca-web/backend` 下
// 解析到同一个 env，所以 cwd 的选择只影响 rootdir，不影响解释器。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const BACKEND = path.join(ROOT, 'broca-web', 'backend')
const EXTENSIONS = path.join(ROOT, 'extensions')
const POETRY = process.platform === 'win32' ? 'poetry.cmd' : 'poetry'

/** pytest -q 的最后一行（`12 passed, 2 warnings in 3.1s`）就是我们要的计数。 */
function summarize(stdout) {
  const lines = stdout.split('\n').map((line) => line.trim()).filter(Boolean)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (/\bpassed\b|\bfailed\b|\berror\b|no tests ran/.test(lines[index])) return lines[index]
  }
  return '(no summary line)'
}

function runSuite({ label, cwd, pytestArgs, extraEnv }) {
  process.stdout.write(`\n[test:backend] ${label}  (cwd: ${path.relative(ROOT, cwd) || '.'})\n`)
  const result = spawnSync(POETRY, ['run', 'pytest', '-q', ...pytestArgs], {
    cwd,
    env: { ...process.env, ...extraEnv },
    encoding: 'utf8',
  })
  if (result.error) {
    process.stderr.write(`[test:backend] ${label} 无法启动: ${result.error.message}\n`)
    return { label, ok: false, summary: 'spawn failed' }
  }
  // 失败时把输出完整打出来（成功的套件只打汇总行，避免刷屏）。
  if (result.status !== 0) {
    process.stdout.write(result.stdout ?? '')
    process.stderr.write(result.stderr ?? '')
  }
  const summary = summarize(result.stdout ?? '')
  process.stdout.write(`[test:backend] ${label} → ${summary}\n`)
  return { label, ok: result.status === 0, summary }
}

/** 哪些扩展带后端测试目录（`extensions/<id>/backend/tests`）。 */
function extensionTestSuites() {
  if (!fs.existsSync(EXTENSIONS)) return []
  return fs
    .readdirSync(EXTENSIONS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => path.join(EXTENSIONS, entry.name, 'backend'))
    .filter((backendDir) => fs.existsSync(path.join(backendDir, 'tests')))
    .sort()
}

const suites = [
  { label: 'core: broca-web/backend/tests', cwd: BACKEND, pytestArgs: [], extraEnv: {} },
  // 与上一条**必须分开跑**（两棵 `tests` 包命名冲突，见文件头）。cwd 用仓库根：
  // 该套件的 conftest 自己把 `broca-web/backend` 前置到 sys.path。
  {
    label: 'core: broca-web/tests (unit + integration)',
    cwd: ROOT,
    pytestArgs: ['broca-web/tests'],
    extraEnv: {},
  },
  ...extensionTestSuites().map((backendDir) => ({
    label: `extension: ${path.relative(EXTENSIONS, backendDir).replace(/[\\/]backend$/, '')}/backend/tests`,
    cwd: backendDir,
    pytestArgs: ['tests'],
    extraEnv: { PYTHONPATH: [BACKEND, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) },
  })),
]

const results = suites.map(runSuite)
const failed = results.filter((result) => !result.ok)

process.stdout.write('\n[test:backend] ── 汇总 ──\n')
for (const result of results) {
  process.stdout.write(`  ${result.ok ? '✓' : '✗'} ${result.label}: ${result.summary}\n`)
}
process.stdout.write(`[test:backend] ${results.length} 个套件，${failed.length} 个失败\n`)

process.exit(failed.length === 0 ? 0 : 1)
