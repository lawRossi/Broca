/**
 * guards 项目里「真实仓库状态」的跨文件互斥锁。
 *
 * 为什么需要：guards 的大部分用例都在 `fixture` 里自娱自乐，但有两个必须动**真实仓库**：
 *
 * 1. `verify-arch.test.mjs` —— 临时建 `extensions/zz-guards-probe/`，然后真跑一次
 *    `vitest list --project ext-zz-guards-probe`，证明「新建扩展目录即被 CI 收集」。
 * 2. `build-web-extensions.test.mjs` —— 对真实仓库跑一次 `build-web-extensions.mjs
 *    --skip-build`，证明现有扩展能被枚举、`index.json` 与磁盘一致。
 *
 * vitest 默认让**不同测试文件并行**，于是 (2) 扫描 `extensions/` 时正好撞上 (1) 的探针
 * 目录，构建脚本按既定规则报 `extensions/zz-guards-probe/package.json is missing` ——
 * 一条只在全量并行跑时出现、单跑那个文件必绿的红灯（已复现：`pnpm test:all` 偶发，
 * `--project guards scripts/frontend/__tests__/build-web-extensions.test.mjs` 必绿）。
 *
 * 为什么不直接给 guards 关掉并行（`fileParallelism: false`）：那会把十几个本来互不相干
 * 的 guard 全部串起来，只为保护一处共享目录；也说不清「到底谁和谁抢资源」。锁住真正
 * 共享的东西更准确，也能被后来新增的同类用例直接复用。
 *
 * 实现：`mkdir` 的原子性做锁（`node_modules/.cache/` 已被 .gitignore 覆盖），`Atomics.wait`
 * 做同步退避 —— 两个用例都是同步体，异步 sleep 需要改成 async 却没别的好处。超时/陈旧锁
 * 都会给出可读的失败原因，不会静默挂死。
 */
import { mkdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const LOCK_DIR = join(ROOT, 'node_modules/.cache/broca-guards-repo.lock')
/** 等锁上限：正常持有者只有几百毫秒（一次 `vitest list`），120s 是「真的卡死了」。 */
const WAIT_LIMIT_MS = 120_000
/** 持有者崩溃留下的锁：超过这个时间就认定是陈旧锁并清掉。 */
const STALE_MS = 120_000
const RETRY_MS = 20

function sleepSync(ms) {
  // 主线程也能用（Node 允许），不会像浏览器那样抛错。
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function acquire() {
  mkdirSync(dirname(LOCK_DIR), { recursive: true })
  const started = Date.now()
  for (;;) {
    try {
      mkdirSync(LOCK_DIR)
      return
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      // 持有者可能刚好在这一刻释放：stat 也可能不存在，那直接重试。
      let heldSince = started
      try {
        heldSince = statSync(LOCK_DIR).mtimeMs
      } catch {
        continue
      }
      if (Date.now() - heldSince > STALE_MS) {
        rmSync(LOCK_DIR, { recursive: true, force: true })
        continue
      }
      if (Date.now() - started > WAIT_LIMIT_MS) {
        throw new Error(
          `等待仓库状态锁超时（${WAIT_LIMIT_MS}ms）：${LOCK_DIR}\n` +
            '若有中断的测试进程，删除该目录即可（它只存在于 node_modules/.cache）。',
        )
      }
      sleepSync(RETRY_MS)
    }
  }
}

/** 在「真实仓库状态」互斥区内执行 `fn`（同步；`fn` 抛错也会释放锁）。 */
export function withRepoStateLock(fn) {
  acquire()
  try {
    return fn()
  } finally {
    rmSync(LOCK_DIR, { recursive: true, force: true })
  }
}
