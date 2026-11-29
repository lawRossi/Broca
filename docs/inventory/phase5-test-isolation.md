# Task 5.1 统一测试 / 隔离记录

**迁移选择**：明确迁移（不做桥接二选一）。VS Code 侧 4 个 `node:test` 文件全部改为 vitest，`pnpm verify:test` 通过根 `vitest.config.ts` 一次运行覆盖 protocol/ui/features/web/vscode/guards 六个 project。原 7 个中的 6 个 utils 测试已在 Phase 3 进入 `packages/protocol/src/logic/*.test.ts`，不重复迁移（计划「7 个」口径偏差由编排者登记）。原断言描述、文件名与用例名保持不变；518 个 VS Code 用例数迁移前后一致。

- 统一入口：`pnpm verify:test` = `pnpm test:all` = `vitest run --config vitest.config.ts`（CI workflow 的 `verify:all` 原样调用）。
- 隔离：所有 project 共用 `scripts/frontend/vitest-setup.mjs`：每例创建临时 fake home（`BROCA_TEST_HOME`）、jsdom 下补 `matchMedia`/`ResizeObserver`/`IntersectionObserver`、按 project 设置并恢复 cwd。测试代码不读真实 `~/.broca/`、不监听真实端口；`verify:arch` 对 63 个测试文件静态扫描 home/端口字面量。
- 契约：C01–C14 各有独立可定位用例（`scripts/frontend/__tests__/contract-ids.test.mjs`，15 例含计划表对齐）；协议生成器单次产出 protocol 544 + bridge 394 = 938 个契约用例（由 `contract.test.ts` / `bridge.contract.test.ts` 执行）。总用例 1159。
- 守卫：`pnpm verify:arch` 现在额外扫描测试源文件的显式 `any` / Element Plus / 未登记 channel，并校验根 eslint `no-explicit-any: error`；`BROCA_STRICT_LINT=0` 仅是逃生阀，Phase 4.1 后默认全仓 error。依赖方向与 token 漂移分别由同链的 `verify-typecheck-apps.mjs`、`verify-ui-tokens.mjs` 覆盖。

## 破坏性验证（临时目录，工作树无残留）

`node scripts/frontend/verify-arch.mjs --root <tmp-fixture>`：干净 fixture exit 0；同时注入 `any`、`<el-button/>` + `ElMessage` + `element-plus` 导入、未登记 channel 后 exit 1，输出见 `/tmp/verify-p5-5.1-destructive.log`；随后对真实工作树复验 exit 0。同类负向探针已固化为 `verify-arch.test.mjs` 的 6 个用例（含依赖方向与隔离违规）。

## 失败 → 通过记录（本阶段修复）

| 问题 | 失败证据 | 修复 / 通过证据 |
|---|---|---|
| 4 个 `node:test` 文件在 vitest 下报 `No test suite found` | `/tmp/verify-p5-5.1-coverage-baseline.log` | 改用 `import { it as test } from 'vitest'`，518 用例全通过；`/tmp/verify-p5-5.1-test-2.log`，并由守卫用例长期锁定 |
| 统一单进程运行后 ui/vscode 中按 `process.cwd()` 解析的断言失败（4 suites / 4 tests） | `/tmp/verify-p5-5.1-coverage-baseline.log`、`/tmp/verify-p5-5.1-coverage-3.log` 前的失败段 | setup 文件按 project 设置/恢复 cwd；源路径断言保留双候选路径；最终 `/tmp/verify-p5-5.1.log` 全绿 |
| `verify:arch` 在缺 baseline 文件时跳过 strict Element Plus 计数（可被绕过） | 新增守卫用例首次失败（`expected +0 to be 1`，`/tmp/verify-p5-5.1-test-1.log`） | strict 模式先判 `count > 0`，再读 baseline；`/tmp/verify-p5-5.1-test-2.log` 通过 |
| 迁移测试中 `(config: any)` / `as any`（axios adapter 桩）违反 no-explicit-any | 静态扫描发现 | 改为 `InternalAxiosRequestConfig` + `NonNullable<AxiosInstance['defaults']['adapter']>`；守卫全绿 |

## 覆盖率实测与偏差（等待编排者决定）

`pnpm test:coverage`（1159 用例全通过，但阈值判定 exit 1；日志 `/tmp/verify-p5-5.1-coverage-final.log`）。阈值保持 AC 原值 `protocol/ui/features 70%`、`apps 50%`，**未降低**；因未达标，`verify:test` 不挂 coverage（阈值由 `verify:coverage` 显式执行）。

| 范围 | lines | statements | functions | branches |
|---|---:|---:|---:|---:|
| protocol | 82.43% | 81.46% | 73.99% | 66.96% |
| ui | 90.62% | 85.08% | 85.25% | 76.33% |
| features | 47.88% | 45.77% | 47.65% | 50.34% |
| web app | 26.66% | 24.62% | 16.94% | 18.74% |
| vscode app | 9.40% | 9.68% | 8.70% | 12.15% |

注：V8 provider 对未被测试导入的 3 个 VS Code `.vue` 入口（App/ConfigApp/CrewApp）无法直接映射，已从覆盖率分母排除。协议分支覆盖 66.96% 亦低于 70%。建议由编排者决定补测试范围或登记正式偏差，不在本任务内调整阈值。

最终验证：`pnpm verify:static && pnpm verify:test` exit 0，日志 `/tmp/verify-p5-5.1.log`。
