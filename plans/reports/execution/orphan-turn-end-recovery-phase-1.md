# 孤儿 Turn 终态收敛 — Phase 1: 后端孤儿 Turn 收敛 — Execution Report

## Overview

| Item | Content |
|------|---------|
| Plan File | plans/orphan-turn-end-recovery-plan.md |
| Phase | Phase 1: 后端孤儿 Turn 收敛 |
| Status | ✅ Pass |

## Plan Anchor Confirmation

- [x] Re-read the plan document section for this phase before starting (goal / phase ACs / 并行执行图 / 3 个 Task 的 goal/依赖/steps/输出/AC)
- [x] 并行图确认：Task 1.1 无依赖；1.2、1.3 都只依赖 1.1，互不依赖 → 1.1 本地实现后，1.2 本地 + 1.3 委派并行
- [x] Acceptance criteria for each task confirmed（逐条复制到 Task Management）

## Task Completion

| Task | Status | Plan ACs | Actual Result | Deviation |
|:----:|:------:|----------|---------------|-----------|
| Task 1.1: TurnRecoveryService | ✅ | 终态写入 / 幂等 / 终态与其它 session 不受影响 / 字段完整（4 AC） | 新增 `broca/session/turn_recovery.py`，单事务写确定性补偿 TURN_END + `Turn.status='error'`；`broca/tests/session/test_turn_recovery.py` 4 个具名用例全绿 | 无；`role` 使用 `create_turn_end` 默认的 AGENT（与既有广播一致），未单独指定 SYSTEM |
| Task 1.2: 启动恢复接入收敛 | ✅ | 各残留 session await 一次 / dead 记录收敛而 alive 不动 / recovery 异常不中断 / 测试隔离（4 AC） | `IPCSessionRunner.restore_active_sessions()` 主循环 + 扫尾缝隙（dead 记录 / 无记录），`test_runner_restore.py` +3 具名用例全绿 | 无 |
| Task 1.3: 事件驱动的广播 handler | ✅ | crashed 广播 / stopped 广播 / 广播失败 DB 仍终态 / 重复事件单播 / ERROR 不收敛（5 AC） | 新增 `turn_recovery_notifier.py`（DEAD-only 门控 + 异常隔离）+ `main.py` 接线，`test_orphan_turn_broadcast.py` 5 具名用例（失败场景参数化 6 例）全绿 | 无 |

## Phase-Level AC Verification

- [x] 隔离 DB 中崩溃残留 turn 经事件 handler 后：DB `status='error'`、`is_active=false`、`ended_at` 非空；fake socket 捕获 1 条 `turn_end` → G1
  - `test_turn_recovery.py::test_finalize_orphan_turn_writes_terminal_state`（DB 终态 + 唯一 TURN_END + content=aborted）
  - `test_orphan_turn_broadcast.py::test_session_crashed_broadcasts_turn_end`（subscription/sender_id/data.status 断言）
  - API 侧 `session.py:645` 判据 `turn_status == "active" and end_time is None`：status=error + TURN_END 时间戳写入 → is_active=false、ended_at 非空（结构性保证，端到端脚本由 Phase 2 Task 2.4 覆盖）
- [x] 重启路径 `restore_active_sessions()` 处理后无 socket 也终态 → G3：`test_restore_finalizes_orphan_turns` + `test_restore_finalizes_turns_with_dead_runner_record`

## Goal Coverage（G1-G5 阶段内部分）

| G# | 阶段内证据 | 状态 |
|:--:|---|---|
| G1 | 终态写入 + 唯一 TURN_END + crashed 广播 + 字段完整 | ✅（G4 客户端对账留 Phase 2） |
| G2 | session_stopped 广播具名用例 | ✅ |
| G3 | restore 主循环 + dead 记录扫尾 + 异常容忍 | ✅ |
| G4 | **本阶段不涉及**（客户端对账，Phase 2） | ⏸ |
| G5 | 确定性 message_id 幂等 + 重复事件单播 + 终态 turn 不动 | ✅ |

## Test Evidence

| Item | Content |
|------|---------|
| Baseline file | `plans/reports/execution/orphan-turn-end-recovery-test-baseline.md` |
| Baseline command (core) | `LITELLM_LOCAL_MODEL_COST_MAP=True venv/bin/python -m pytest broca/tests/session/test_turn_service.py broca/tests/test_turn_end_ordering.py broca/tests/test_runner_restore.py broca/tests/test_runner_monitor.py broca/tests/test_runner_stop_semantics.py -q` |
| Baseline result (core) | 48 passed（另 web backend `test_crew_delete_broadcast.py` 3 passed） |
| Phase-end command (core) | `LITELLM_LOCAL_MODEL_COST_MAP=True venv/bin/python -m pytest broca/tests/session/test_turn_recovery.py broca/tests/test_runner_restore.py broca/tests/session/test_turn_service.py broca/tests/test_turn_end_ordering.py broca/tests/test_runner_monitor.py broca/tests/test_runner_stop_semantics.py -q` |
| Phase-end result (core) | **55 passed**（原 48 + 新 7：turn_recovery 4 + restore 3）in 1.27s |
| Phase-end command (web) | `LITELLM_LOCAL_MODEL_COST_MAP=True PYTHONPATH=... venv/bin/python -m pytest broca-web/backend/tests/test_orphan_turn_broadcast.py broca-web/backend/tests/test_crew_delete_broadcast.py -q` |
| Phase-end result (web) | **9 passed**（新 6 + 原 3）in 1.24s |
| Scope level | L2（changed modules → their test files + baseline regression scope）；L3 集成冒烟：`import app.main` 成功 |
| Scope rationale | 改动 `broca/session/turn_recovery.py`(新)、`broca/session_runner/manager.py`、`broca-web/backend/app/main.py`、`app/services/turn_recovery_notifier.py`(新) → 对应新增测试 + 基线中 session/runner/web-broadcast 测试 |
| Delta vs baseline | 无新失败；新增 13 条用例全绿；既有 51 条基线用例仍全绿 |
| Pre-existing failures carried over | 无（仅 DeprecationWarning / Pydantic 告警噪音） |
| Full suite run | ❌ 未运行（默认；无用户批准） |

## Deviations

无。实现严格按计划步骤执行；`create_turn_end()` 只把 turn_id 写进 data、DB 列需显式补设（实现细节，已加注释，不影响契约）。

## Quality Checklist

- [x] All phase-level ACs satisfied
- [x] All task-level ACs satisfied
- [x] No missing tasks（3/3 对照计划）
- [x] No extra functionality（仅计划要求的收敛服务 + 两处接线 + 广播模块）
- [x] Manually verified key behaviors（DEAD-only 门控、deterministic id 幂等、扫尾 alive 跳过）
- [x] Targeted tests run **once** at phase end；every failure attributed（无失败）
- [x] No full-suite run without explicit approval
- [x] Code follows project conventions（conftest HOME 隔离、fake socket / mock service、异常隔离）
- [x] Compatible with existing work（既有 runner_error AGENT_ERROR 转发保留、test_crew_delete_broadcast 仍绿、`import app.main` 通过）
