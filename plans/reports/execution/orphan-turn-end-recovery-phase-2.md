# 孤儿 Turn 终态收敛 — Phase 2: 客户端对账 — Execution Report

## Overview

| Item | Content |
|------|---------|
| Plan File | `plans/orphan-turn-end-recovery-plan.md` |
| Phase | Phase 2: 客户端对账 |
| Status | ✅ Pass |
| User gate | 用户指令「继续下个阶段」= 批准 Phase 1 并进入 Phase 2；本阶段结束再次暂停待评审 |

## Plan Anchor Confirmation

- [x] 实施前重新通读计划 Phase 2 全部内容（阶段 AC、并行图、Task 2.1-2.4 的步骤/依赖/产出/AC）
- [x] 逐字复制 Task AC 到任务管理工具；依赖按各 Task 的「依赖」字段设置
- [x] 确认 ready set：2.1（依赖 1.1）与 2.3（依赖 1.1）可并行；2.2 依赖 2.1；2.4 等待全部
- [x] 基线文件已有 Phase 1 记录；因 Phase 2 触及新区域（features / TUI），在 Phase 1 基线上补记一次范围，不重复跑旧范围

## Task Completion

| Task | Status | Plan ACs | Actual Result | Deviation |
|:----:|:------:|----------|---------------|-----------|
| Task 2.1: turnsSlice 对账能力 | ✅ | 4 AC (3 具名 + 1 enabling) | 抽出 `finalizeTurn()`（终态幂等、计时/tracker/dialog 清理语义不变）；新增 `reconcileActiveTurns()`：仅本地有 active 时请求 `getSessionTurns(skip=0, limit=max(5, activeCount))`，请求后校验 session + generation；后端 `is_active=false`/`ended_at` 非空 → `error`/`completed`，后端缺失且 `forceTerminal` → `error`，后端仍 active → 不动；纯读 API，不改 DB/不回写 active | 无 |
| Task 2.2: Web / VS Code 重连与 runner 状态接线 | ✅ | 3 具名 AC | CONNECT 处理中按 `runnerInfo.status ∈ {dead,none}` 决定 `forceTerminal`，空 session / bootstrap 期间跳过；新增 `runnerAlive` true→false watch（`forceTerminal=true`）；对账终结的 turn 若 agent 无其它 active turn 则置 idle；原有 `turn_end` agent idle 路径未改 | 无 |
| Task 2.3: TUI 重连对账 | ✅ | 2 具名 AC | `reconcile_active_turns(force_terminal=False)` 只读对账、不替换 `turn_summaries`/游标；`handle_connect` 订阅成功后调用；API 异常只通知；2 个具名测试通过（delegated to `assistant`） | 无 |
| Task 2.4: 端到端目标验收 | ✅ | G1-G5 五条 | 按 5 步脚本逐条走查（下表），并跑 Phase 2 定向回归（core 55 / web 9 / frontend 44 / typecheck 通过）；G1-G5 全部成立 | 无（typecheck 暴露的 2 处类型问题在阶段内修复） |

## Test Evidence

| Item | Content |
|------|---------|
| Baseline file | `plans/reports/execution/orphan-turn-end-recovery-test-baseline.md`（含 Phase 1 与 Phase 2 补充范围） |
| Baseline commands | Phase 1: core `... pytest broca/tests/session/test_turn_service.py broca/tests/test_turn_end_ordering.py broca/tests/test_runner_restore.py broca/tests/test_runner_monitor.py broca/tests/test_runner_stop_semantics.py -q` → 48 passed；web `... pytest broca-web/backend/tests/test_crew_delete_broadcast.py -q` → 3 passed。Phase 2 补充：`pnpm --filter @broca/features test -- turns.test.ts chat.test.ts` → 58 files / 743 passed（pnpm `--` 过滤未生效，实际跑完整个 features 包）；`... pytest broca-tui/tests/test_stores.py -q` → 43 passed / 2 failed |
| Phase-end command — core | `LITELLM_LOCAL_MODEL_COST_MAP=True venv/bin/python -m pytest broca/tests/session/test_turn_recovery.py broca/tests/test_runner_restore.py broca/tests/session/test_turn_service.py broca/tests/test_turn_end_ordering.py broca/tests/test_runner_monitor.py broca/tests/test_runner_stop_semantics.py -q` |
| Phase-end result — core | **55 passed**（1.47s；与 Phase 1 phase-end 相同计数，`test_turn_recovery.py` 内新增 2 行前置/后置摘要断言未新增用例） |
| Phase-end command — web | `LITELLM_LOCAL_MODEL_COST_MAP=True PYTHONPATH=/Users/luoweiang/code/Broca:/Users/luoweiang/code/Broca/broca-web/backend venv/bin/python -m pytest broca-web/backend/tests/test_orphan_turn_broadcast.py broca-web/backend/tests/test_crew_delete_broadcast.py -q` |
| Phase-end result — web | **9 passed**（1.51s） |
| Phase-end command — frontend | `pnpm --filter @broca/features exec vitest run --config vitest.config.ts src/stores/turns.test.ts src/stores/chat.test.ts src/stores/turn.runningState.test.ts` |
| Phase-end result — frontend | **44 passed**（3 files: turns 5 / chat 34 / turn.runningState 5） |
| Phase-end command — TUI | `LITELLM_LOCAL_MODEL_COST_MAP=True venv/bin/python -m pytest broca-tui/tests/test_orphan_turn_recovery.py -q`（delegatee L1，2 passed；phase-end 未重复同一 scope） |
| Static check | `pnpm --filter @broca/features typecheck` → 首次发现 2 个 TS 错误，修复后通过（见 Deviations） |
| Scope level | L2（changed modules' test files）+ L3（`turn.runningState.test.ts` — `finalizeTurn` 改写终态语义的直接依赖回归） |
| Scope rationale | Phase 2 改动 `packages/features/src/stores/{turnsSlice,chat}.ts`、`broca-tui/broca_tui/stores/chat_store.py`，并强化 Phase 1 的 `test_turn_recovery.py` → 对应上述 core/web/frontend/TUI 定向集合 |
| Delta vs baseline | 无新增失败；Phase 1 范围 48→55 / 3→9 的增长全部来自计划内新增用例；frontend 基线包级 743 passed，phase-end 定向 44 passed |
| Pre-existing failures carried over | TUI `broca-tui/tests/test_stores.py::TestChatStore::test_clear_messages` 与 `::test_increment_turn_steps`（Python 3.14 `asyncio.get_event_loop()` 无默认 loop，与计划无关；新增 TUI 测试 stub `_notify_change` 规避，未改生产实现） |
| Full suite run | ❌ 未运行（execute-tasks 规则：需用户显式批准或计划要求） |

## 端到端验收脚本（Task 2.4，逐条结果）

| 步骤 | 结果 | 证据 |
|:----:|------|------|
| 1. 测试 DB 建 session + turn，仅 TURN_START；断言 API `is_active=true` | ✅ 通过。隔离 DB fixture 中构造仅有 TURN_START 的 active turn，新增前置断言 `get_turn_page_summaries()[turn_id].end_time is None`；API 侧 `is_active = status=='active' and end_time is None`（`broca-web/backend/app/api/session.py:639-645`） | `broca/tests/session/test_turn_recovery.py::test_finalize_orphan_turn_writes_terminal_state`；core 55 passed |
| 2. 触发 `session_crashed`（fake socket），断言 DB `status=error`、唯一 TURN_END、广播字段 | ✅ 通过。DB 终态 + 唯一 `msg_orphan_end_<turn_id>` + `data.status=aborted`；fake socket 捕获 `subscription=session_id` / `sender_id=agent_id` / `data.status=aborted`；新增后置断言 `end_time is not None`（API `is_active=false, ended_at` 非空） | `test_finalize_orphan_turn_writes_terminal_state`、`test_compensation_message_fields`、`broca-web/backend/tests/test_orphan_turn_broadcast.py::test_session_crashed_broadcasts_turn_end`；core 55 + web 9 |
| 3. 前端/TUI 保留本地 active turn，后端终态，触发 connect → 卡片「中断」 | ✅ 通过。Web/VS Code 共享 `chat.ts` CONNECT 对账把卡片置 `error` 并把 agent 置 idle；TUI connect handler 同样纠正且保留历史列表/游标 | `chat.test.ts::test_connect_reconciles_stale_turn`、`broca-tui/tests/test_orphan_turn_recovery.py::test_connect_reconciles_orphan_turn`；frontend 44 + TUI 2 |
| 4. 重复崩溃/恢复后 TURN_END 仍唯一，卡片计时/状态不被改写 | ✅ 通过。确定性 message_id + 二次返回空列表；`finalizeTurn` 对已终态卡片直接 no-op（不重置 duration/status），防重复广播 | `test_finalize_orphan_turn_is_idempotent`、`test_duplicate_crash_no_duplicate_broadcast`、`turns.test.ts::test_reconcile_is_read_only_and_never_reactivates_terminal_card` |
| 5. 对照：后端仍 `is_active=true` 的 turn 重连后保持「进行中」 | ✅ 通过。前端/TUI 对账只认后端明确终态，后端 active 不动；runner 仍 alive 时 watch 不触发 | `turns.test.ts::test_reconcile_preserves_live_turn`、`chat.test.ts::test_runner_death_reconciles_turn`（alive 不变断言）、`test_reconcile_keeps_live_and_history` |

### Goal Contract 复核

| G# | 结论 | 关键守护 |
|:--:|:----:|----------|
| G1 | ✅ | 步骤 1-2 具名用例 + fake socket 字段断言 |
| G2 | ✅ | `test_session_stopped_broadcasts_turn_end`（web 9 passed 内） |
| G3 | ✅ | `test_restore_finalizes_orphan_turns` / `test_restore_finalizes_turns_with_dead_runner_record`（core 55 内） |
| G4 | ✅ | 3 个前端/TUI 具名用例 + `runnerAlive` watch + 双 session 守卫 |
| G5 | ✅ | 2 个幂等具名用例 + `finalizeTurn` 终态 no-op + 缺失 turn 只有 `forceTerminal` 才终结 |

## Deviations

1. **并行图与依赖字段的小不一致**：计划图中 `Task 2.1 → Task 2.3`，但 Task 2.3 的「依赖」字段只写 Task 1.1（TUI 不依赖 Web turnsSlice）。按 `create-tasks` 规则以显式依赖字段为准：2.2/2.3 并行，2.4 等待全部。已在任务 details 中记录，未影响 2.4 的汇合语义。
2. **phase-end typecheck 发现并修复 2 处类型问题**（均为非行为变更）：`toChangedFiles()` 参数未接受 `null`（`finalizeTurn` 允许显式 null 清空）；`getSessionTurns` 的内联 params 对象含 `execution_id` 触发 protocol 参数类型的 excess-property 检查（改为先声明 `params` 变量，与 `fetchTurnPage` 既有写法一致）。修复后 typecheck 通过，frontend 44 用例复测通过。
3. **基线命令的 pnpm 过滤**：`pnpm --filter @broca/features test -- turns.test.ts chat.test.ts` 实际跑完整个包（743 passed）；phase-end/任务级定向验证改用 `pnpm --filter @broca/features exec vitest run --config vitest.config.ts <files>`，过滤生效。
4. **TUI Python 3.14 基线失败未修**：`_notify_change()` 的 `asyncio.get_event_loop()` 在两个既有测试中失败；属于计划外环境/历史问题，新增测试通过 stub UI 通知规避，生产实现未动。

## Quality Checklist

- [x] 所有 phase-level AC 满足（内存 platform 中 connect 纠正卡片且 live turn 不变；TUI 纠正且旧 turn 不丢）
- [x] 所有 task-level AC 满足（2.1 4 条、2.2 3 条、2.3 2 条、2.4 5 条）
- [x] 无遗漏任务（对照计划 Phase 2 任务清单 2.1-2.4）
- [x] 无额外功能（未加固定超时/自动重试/第三种状态文案；正常 `turn_end` 路径未改）
- [x] 关键行为已人工核对（session/generation 守卫、终态不可回退、forceTerminal 只在 runner 明确 dead/none）
- [x] 定向测试按 scope 各运行一次（修复后仅复测受影响的 frontend scope）；失败均有归因
- [x] 未在无批准情况下运行全量测试
- [x] 代码遵循项目约定（TS strict / vitest / pytest-asyncio / fake socket / 隔离 HOME）
- [x] 与 Phase 1 成果兼容（后端权威收敛 + 广播 + 启动恢复均未改动）

## 阶段后追加（用户临时需求，不属于原计划）

用户追加「把进行中的 turn 挪到最后」。在 `packages/features/src/stores/turnsSlice.ts` 增加 `compareTurnOrder()`：`isActive` 优先于 `sequenceNumber`（进行中卡片恒排在末尾），并在 `handleTurnStart` / `finalizeTurn` / 历史合并三处统一使用；turn 终结后按 sequence 回到时间线位置。回归用例 `turns.test.ts::test_active_turn_sorts_last_after_history_merge` 验证历史合并后活跃卡片在末尾、终结后归位。

验证：`pnpm --filter @broca/features exec vitest run --config vitest.config.ts src/stores/turns.test.ts src/stores/chat.test.ts src/stores/turn.runningState.test.ts` → **45 passed**（原 44 + 本用例）；`pnpm --filter @broca/features typecheck` → 通过。TUI 展示顺序未改（用户限定「前端」，即 Web / VS Code 共享层）。
