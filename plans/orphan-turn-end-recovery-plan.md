# 孤儿 Turn 终态收敛（崩溃后 TurnCard 不再卡在「进行中」）

## 概述
- **目标**（用户原话）：「有时系统崩溃，导致一个 turn 没有 turn end 消息，前端 turncard 会一直显示进行中」。修复后：runner 崩溃 / 主动停止 / 后端重启后，无论前端当时是否在线，孤儿 turn 都会变成终态（显示「中断」），已打开的页面无需手动刷新也能纠正。
- **背景**：引擎在 `broca/loop_engine/engine.py:875-923` 顺序执行 `on_turn_end → save_turn_end → on_turn_finalized`，`LifecycleBroadcastHook.on_turn_finalized()`（`:91-107`）才发 Socket.IO `turn_end`。崩溃可能发生在持久化前、持久化后广播前、或前端断线期间；当前没有任何 turn 级对账：`Turn.status` 保持 `active`，`getSessionTurns` 用 `end_time is None` 推导 `is_active=true`（`broca-web/backend/app/api/session.py:639-645`），`turnsSlice` 只认 `turn_end` 把卡片置为终态（`packages/features/src/stores/turnsSlice.ts:328-349`）。runner 级心跳已有 `session_crashed` / `session_stopped` 事件（`broca/session_runner/monitor.py:343-386`），但 Web 后端只消费 `runner_error`（`broca-web/backend/app/main.py:148-185`），没有消费者收敛 turn。
- **约束条件**：Python 3.12+ / Vue 3 + Pinia 共享 features 包；测试必须隔离真实 `~/.broca/`（`broca/tests/conftest.py:31-32`）；不引入跨版本 DB migration。
- **非目标**：不改变正常 turn 的 `turn_end` 时序与乱序保护；不给健康运行中的 turn 加固定超时；不自动重试/续跑被中断的 turn；不新增第三种卡片状态文案（沿用「中断」）；不处理「进程仍存活、仅心跳抖动」的 ERROR 状态（属于 runner 保活范畴，误判会提前终结仍在执行的工作）。

## 目标契约（Goal Contract）
> 逐条以系统外部可观测行为定义；执行完成后必须逐条走一遍，而不是只勾任务。

| # | 触发条件 | 可观测结果 | 判定方式 | 可达性（靠什么实现 / 最大未知） |
|:-:|---|---|---|---|
| G1 | runner 进程意外退出并被监控判死（`session_crashed` 且 `RunnerStatus.DEAD`），某 turn 仍 `active` 且无 TURN_END | DB 中该 turn `status='error'` 且出现恰好一条 TURN_END；`GET /api/session/turns` 返回 `is_active=false`、`ended_at` 非空；在线客户端收到 `turn_end` 广播 | `pytest broca/tests/session/test_turn_recovery.py::test_finalize_orphan_turn_writes_terminal_state` + `pytest broca-web/backend/tests/test_orphan_turn_broadcast.py::test_session_crashed_broadcasts_turn_end` | Task 1.1 + 1.3；最大未知：补偿消息写入与状态更新是否同一事务、广播订阅字段是否齐全 |
| G2 | 用户主动停止 runner，`session_stopped` 发出且 turn 未结束 | 同 G1 的终态结果；Agent 状态仍按既有逻辑处理，不误报崩溃 | `pytest broca-web/backend/tests/test_orphan_turn_broadcast.py::test_session_stopped_broadcasts_turn_end` | Task 1.3；事件签名已确认（`RunnerProcessInfo` 单参数） |
| G3 | 后端服务重启，`restore_active_sessions()` 回收残留 runner；前端当时不在线 | 所有残留 session 的孤儿 turn 在 DB 中变终态；重启后加载历史不再显示「进行中」；无需广播也可能正确 | `pytest broca/tests/test_runner_restore.py::test_restore_finalizes_orphan_turns` | Task 1.2；启动路径目前只清 runner 与 agent，需补 turn 收敛 |
| G4 | 前端断线期间发生崩溃，随后 Socket.IO 重连；或 runner 轮询发现 `alive → dead` | Web / VS Code / TUI 中本地仍 active 且后端已终态的卡片在重连/轮询后变为「中断」；后端仍 active 的 turn 不被误终结 | `pnpm --filter @broca/features test -- turns.test.ts` 与 `chat.test.ts` 中具名用例；`pytest broca-tui/tests/test_orphan_turn_recovery.py` | Task 2.1-2.3；坑：历史合并以本地状态为准（`turnsSlice.ts:438-447`），必须按后端 `is_active` 显式改写 |
| G5 | 同一崩溃事件重复发出、恢复流程重复执行；或 turn 已正常结束 | 不产生重复 TURN_END、不把终态 turn 改回 active；广播重复也不会重置卡片计时/状态 | `pytest broca/tests/session/test_turn_recovery.py::test_finalize_orphan_turn_is_idempotent` 和 `::test_terminal_turns_are_untouched` | Task 1.1（确定性 message_id + 过滤已有 TURN_END）；前端 `handleTurnEnd` 已按 turn_id 幂等 |

**端到端验收脚本**（在 Task 2.4 执行；Python 测试用隔离 HOME / 临时 DB，前端用内存 platform）：
1. 在测试 DB 建 session + turn，写入 TURN_START 消息但不写 TURN_END（模拟崩溃点），断言 `getSessionTurns` 的 `is_active=true`。
2. 触发 `session_crashed`（fake socket server 捕获 `send_message`），断言：DB `status='error'`、TURN_END 唯一、广播消息 `subscription=session_id` / `sender_id=agent_id` / `data.status='aborted'`。
3. 前端测试 store 中保留一个本地 active turn，mock `getSessionTurns` 返回步骤 2 后的 DB 状态，触发 `connect` 事件 → 卡片状态为 `error`、文案「中断」；TUI 走同样路径。
4. 再触发一次 `session_crashed` 并重复恢复 → DB 中 TURN_END 仍只有一条，卡片计时/状态不被改写。
5. 对照场景：后端仍 `is_active=true` 的 turn 在重连后保持「进行中」。

## 目标覆盖矩阵
| G# | 守护它的 AC（任务#） | 反演：若这条 G 坏了，哪条 AC 会变红 |
|:-:|---|---|
| G1 | Task 1.1 AC1、AC4；Task 1.3 AC1、AC3 | `test_finalize_orphan_turn_writes_terminal_state`、`test_session_crashed_broadcasts_turn_end` |
| G2 | Task 1.3 AC2 | `test_session_stopped_broadcasts_turn_end` |
| G3 | Task 1.2 AC1、AC2 | `test_restore_finalizes_orphan_turns` |
| G4 | Task 2.1 AC1-3；Task 2.2 AC1-3；Task 2.3 AC1-2；Task 2.4 AC4 | `test_reconcile_finalizes_backend_ended_turn`、`test_connect_reconciles_stale_turn`、`test_connect_reconciles_orphan_turn` |
| G5 | Task 1.1 AC2、AC3；Task 1.3 AC4；Task 2.1 AC4 | `test_finalize_orphan_turn_is_idempotent`、`test_terminal_turns_are_untouched` |

**未被覆盖的 G**：无。

## 相关材料
- `broca/loop_engine/engine.py:875-923`（`_finalize_turn` 的落库/广播顺序）、`broca/loop_engine/hooks/lifecycle_broadcast_hook.py:91-107`（`send_turn_end`）。
- `broca/session/session_manager.py:523-549`（`save_turn_end` 唯一写入口）、`broca/session/service.py:96-175`（`get_batch` / `update_batch`）、`broca/session/service.py:685-843`（`get_turn_page_summaries`，`end_time is None` 判据）、`broca/session/service.py:932-977`（`create_message` 的重复 id 幂等）、`broca/session/database.py:142-156`（`get_multi_session`）。
- `broca/session/models.py:85-86, 111-152, 572-600`（MessageType / Turn.status / `create_turn_end`）。
- `broca/session_runner/manager.py:984-1022`（`restore_active_sessions`、`_retire_orphan`）、`broca/session_runner/monitor.py:343-386`（`converge_dead` / `converge_stopped` 的事件）、`broca/session_runner/events.py:94-135`（`on/emit` 串行 await + 异常隔离）。
- `broca-web/backend/app/main.py:145-195`（RunnerManager 初始化与 `runner_error` handler 参考）、`broca/communication/socketio_server.py:700-725`（`send_message(msg, subscription=...)`）。
- `packages/features/src/stores/turnsSlice.ts:293-349, 361-447`（`handleTurnStart/handleTurnEnd`、历史合并）、`packages/features/src/stores/chat.ts:40-95, 207-219`（DI 与 CONNECT handler）、`packages/features/src/stores/realtimeSlice.ts:100-149`（重连只重订阅）、`packages/protocol/src/logic/turnStatus.ts:17-36`（终态不可回退）。
- `broca-tui/broca_tui/stores/chat_store.py:396-409, 664-780, 969-1011`（connect handler、历史加载、`finalize_turn_summary`）。
- 测试参考：`broca/tests/session/test_turn_service.py:19-58`、`broca/tests/test_runner_restore.py:83-104`、`broca/tests/test_runner_monitor.py:21-58`、`broca-web/backend/tests/test_crew_delete_broadcast.py:44-52`、`packages/features/src/stores/turns.test.ts:10-42`、`packages/features/src/stores/chat.test.ts:1-45`、`broca-tui/tests/test_stores.py`。

## 总体方案
1. **后端权威收敛**：新增 `TurnRecoveryService.finalize_orphan_turns(session_id, reason)`，扫描该 session 中 `status ∈ {active, NULL}` 且**没有** TURN_END 消息的 turn，在一个 DB 事务内写补偿 TURN_END（`message_id = msg_orphan_end_<turn_id>` 确定性幂等键，`data.status='aborted'`，`content` 含崩溃原因）并更新 `Turn.status='error'`。返回写出的消息供调用方广播。
2. **事件触发**：Web 后端对 `session_crashed` / `session_stopped` / `runner_error` 注册统一 handler：先收敛 DB，再按 subscription 广播补偿消息。handler 抽成可单测的模块，避免写在 `main.py` 内联闭包里。
3. **启动触发**：`restore_active_sessions()` 在回收每个残留 runner 后调用同一服务收敛 DB（此时无前端在线，不广播）；先落库，后续任何重连拉历史都能看到终态。
4. **客户端对账**：Web / VS Code 共享的 `turnsSlice` 增加 `reconcileActiveTurns()`：按 `getSessionTurns(skip=0)` 结果显式把「本地 active、后端已 ended」的 turn 走既有终态逻辑；`chat.ts` 在 CONNECT 与 `runnerAlive` 由 true 变 false 时调用（带 session/generation 守卫）。TUI 在 connect handler 中做同样对账，但不替换已加载的历史列表。
5. **为什么成立**：DB 在崩溃/启动时被修复（G1-G3），在线客户端由广播即时纠正、离线客户端由重连/轮询对账兜底（G4），确定性 id + 终态过滤保证重复事件无害（G5）。正常 turn 的 `turn_end` 路径完全不动。

## 执行计划

### Phase 1: 后端孤儿 Turn 收敛
**目标**：任何 runner 生命周期终止后，DB 中不再留下「无 TURN_END 的 active turn」，且在线订阅者能收到终态广播。

**阶段验收标准**（独立于任务 AC 的并集）：
- [ ] 在隔离 DB 中创建 1 个崩溃残留 turn，经事件 handler 处理后，直接调用 turn 列表 API 得到 `status='error'`、`is_active=false`、`ended_at` 非空；fake socket 捕获到 1 条 `turn_end` — 验证: `pytest broca/tests/session/test_turn_recovery.py broca-web/backend/tests/test_orphan_turn_broadcast.py` — → G1
- [ ] 后端重启路径（`restore_active_sessions`）处理后，同一断言在没有 socket server 的情况下也成立 — 验证: `pytest broca/tests/test_runner_restore.py::test_restore_finalizes_orphan_turns` — → G3

**并行执行图**：
```
Task 1.1 ──┬─→ Task 1.2
           └─→ Task 1.3
```
> 1.2、1.3 都只依赖 1.1 定义的 `finalize_orphan_turns(session_id, reason)` 契约，互不依赖，可并行。

#### Task 1.1: TurnRecoveryService（原子 + 幂等收敛）
- **目标**：让「孤儿 active turn」在 DB 中变成终态并有唯一 TURN_END 消息，作为所有触发点的唯一入口。
- **依赖**：无
- **步骤**：
  1. 新增 `broca/session/turn_recovery.py`：`TurnRecoveryService.finalize_orphan_turns(session_id: str, reason: str) -> list[Message]`。依赖 `get_turn_service()` / `get_message_service()` 或 `db_manager`，不依赖 Socket.IO。
  2. 筛选逻辑：该 session 下 `status` 为 `active` 或 `NULL` 的 turn（在 `TurnService` 增加 `get_active_turn_ids(session_id)` 或用 `get_batch` + Python 过滤 `None`），再用 `get_turn_page_summaries(ids)` 排除 `end_time` 非空者；已正常结束的 turn 一律跳过。
  3. 对每个孤儿 turn：用 `MessageProtocol.create_turn_end(turn_id, result='aborted', message_id=f'msg_orphan_end_{turn_id}', session_id=..., agent_id=..., sender_id=..., subscription=..., execution_id=turn.execution_id, content=f'Turn ended abnormally: {reason}')` 构造消息；`data.status` 为 `aborted`，DB `Turn.status` 写 `error`（沿用现有 API 词表，卡片显示「中断」）；`sequence_number` 取该 turn 现有消息最大值 + 1（参考 `MessageService.create_message` 的字段拼装，`content` 进 `data["content"]`）。
  4. 在一个 `db_manager.get_multi_session()` 事务内写消息 + 更新 Turn.status；写入前先用 `message_service.get(deterministic_id)` 预检（或用 savepoint 捕获 `IntegrityError`），已存在则只确保 status 更新、不重复写消息。返回本次实际新写出的消息列表（重复调用时为空）。
  5. 新增 `broca/tests/session/test_turn_recovery.py`，复用 `broca/tests/conftest.py` 的 HOME 隔离与 `broca/tests/session/test_turn_service.py:19-58` 的 DB fixture；每例用独立 session_id 避免互污。
- **预期产出**：`broca/session/turn_recovery.py`、`TurnService.get_active_turn_ids`（如采用）、`broca/tests/session/test_turn_recovery.py`。
- **验收标准**：
  - [ ] 只写 TURN_START、无 TURN_END 的 active turn 经收敛后：`Turn.status='error'`，DB 中恰好 1 条 TURN_END，`message_id='msg_orphan_end_<turn_id>'`，`data.status='aborted'` — 验证: `pytest broca/tests/session/test_turn_recovery.py::test_finalize_orphan_turn_writes_terminal_state` — → G1
  - [ ] 连续调用两次后 TURN_END 总数仍为 1、Turn.status 不变、第二次返回不产生重复广播消息 — 验证: `pytest broca/tests/session/test_turn_recovery.py::test_finalize_orphan_turn_is_idempotent` — → G5
  - [ ] 已有 TURN_END 但 status 仍为 active 的 turn 不变，其它 session 的 active turn 不受影响 — 验证: `pytest broca/tests/session/test_turn_recovery.py::test_terminal_turns_are_untouched` — → G5
  - [ ] 补偿消息字段完整：`subscription/session_id/turn_id/sender_id=agent_id/execution_id` 均可从返回值读取 — 验证: `pytest broca/tests/session/test_turn_recovery.py::test_compensation_message_fields` — → G1

#### Task 1.2: 启动恢复接入收敛
- **目标**：后端重启后历史 API 不再把残留 turn 报成进行中，即使当时没有前端在线。
- **依赖**：Task 1.1
- **步骤**：
  1. 在 `broca/session_runner/manager.py:984-1022` 的 `restore_active_sessions()` 循环中，`_retire_orphan(info)` 且 agent 断连重置后，对每个被处理的 session 调用 `TurnRecoveryService().finalize_orphan_turns(info.session_id, reason='runner gone at startup')`；异常只记日志，不影响其余 session 回收。
  2. **补扫尾缝隙**：runner 可能已先落库为 `dead`（`converge_dead` 执行过），而补偿 turn 尚未完成就再次断电；此时 `repo.list_active()` 不会返回它。启动恢复再用 `turn_service.get_batch(filters={'status': 'active'})` 按 session 分组，对 `repo.get(session_id)` 为 `None` 或 `status='dead'` 的 session 也调用收敛。新增 `TurnRecoveryService.finalize_all_orphan_turns(get_runner_status)` 或在 manager 内做同样的过滤，禁止关闭仍有 alive/starting runner 的 turn。
  3. 保持「先收敛 DB，再允许新 runner 启动」的顺序；不在此处广播（无订阅者）。
  4. 扩展 `broca/tests/test_runner_restore.py` 的 manager fixture：注入 mock recovery service，断言每个残留 session 都被调用一次；服务抛异常时 `restore_active_sessions()` 仍返回原检查数；另加一条「runner 记录已是 dead 但 turn 仍 active」的用例。
- **预期产出**：修改后的 `restore_active_sessions()` 与具名回归测试。
- **验收标准**：
  - [ ] 两个残留 runner 记录经启动恢复后，recovery 服务按 session_id 各调用一次且被 await — 验证: `pytest broca/tests/test_runner_restore.py::test_restore_finalizes_orphan_turns` — → G3
  - [ ] runner 记录已是 `dead`、turn 仍 `active` 时，启动恢复也把该 turn 收敛为终态；有 alive runner 的活跃 turn 不被收敛 — 验证: `pytest broca/tests/test_runner_restore.py::test_restore_finalizes_turns_with_dead_runner_record` — → G3
  - [ ] recovery 抛异常时启动恢复不中断，仍完成 runner 回收与 agent 断连重置 — 验证: `pytest broca/tests/test_runner_restore.py::test_restore_tolerates_recovery_failure` — → G3
  - [ ] 新增测试不硬编码真实 `~/.broca/` 路径、使用现有 HOME 隔离 fixture — `[enabling]` — → G3

#### Task 1.3: 事件驱动的广播 handler
- **目标**：在线的 Web / VS Code / TUI 客户端在崩溃或停止发生时立即收到补偿 `turn_end`，无需刷新。
- **依赖**：Task 1.1
- **步骤**：
  1. 新增 `broca-web/backend/app/services/turn_recovery_notifier.py`：暴露 `register_turn_recovery_handlers(manager, get_socket_server)`（或等价可注入函数），内部对 `session_crashed`、`session_stopped`、`runner_error` 三个事件各注册 handler：从 `RunnerProcessInfo.session_id` 取 id → `await service.finalize_orphan_turns(sid, reason)` → 对返回消息 `await server.send_message(msg, subscription=sid)`。每一步异常单独捕获记录，不让 handler 抛到 EventBus。
     - **关键门控**：`session_crashed` 同时用于「心跳超时但进程仍活」（`monitor.py:290`，`status=ERROR`）和「进程已判死」（`converge_dead`，`status=DEAD`）。只有 `status == RunnerStatus.DEAD` 才收敛 turn；心跳抖动的 ERROR 状态跳过，避免把可能继续执行的 turn 提前判死。
  2. 在 `broca-web/backend/app/main.py:148-195` 替换/保留现有 `runner_error` 注册：调用新注册函数；`get_socket_server` 返回 `app.state.socketio_runtime._server`，未初始化时返回 None 并跳过广播（DB 收敛仍执行）。
  3. 新增 `broca-web/backend/tests/test_orphan_turn_broadcast.py`，仿 `test_crew_delete_broadcast.py:44-52` 用 fake socket server 记录 `(message, subscription)`，并用 monkeypatch 隔离 recovery 服务或使用隔离 DB。
- **预期产出**：notifier 模块、`main.py` 接线、具名广播测试。
- **验收标准**：
  - [ ] `emit('session_crashed', info)` 后 fake socket 收到 1 条 `turn_end`，`subscription` 为 session_id、`sender_id` 为 turn 的 agent_id、`data.status='aborted'` — 验证: `pytest broca-web/backend/tests/test_orphan_turn_broadcast.py::test_session_crashed_broadcasts_turn_end` — → G1
  - [ ] `emit('session_stopped', info)` 产生同样的补偿广播，且不触发 `session_crashed` 语义的额外错误通知 — 验证: `pytest broca-web/backend/tests/test_orphan_turn_broadcast.py::test_session_stopped_broadcasts_turn_end` — → G2
  - [ ] socket server 不可用或 `send_message` 抛异常时，turn 已在 DB 收敛且 handler 不向外抛错 — 验证: `pytest broca-web/backend/tests/test_orphan_turn_broadcast.py::test_broadcast_failure_keeps_db_terminal` — → G1
  - [ ] 同一事件连续发两次只产生 1 条广播（重复收敛返回空列表） — 验证: `pytest broca-web/backend/tests/test_orphan_turn_broadcast.py::test_duplicate_crash_no_duplicate_broadcast` — → G5
  - [ ] `session_crashed` 且 `status='error'`（心跳超时、进程仍活）时不收敛、不广播；`status='dead'` 才收敛 — 验证: `pytest broca-web/backend/tests/test_orphan_turn_broadcast.py::test_heartbeat_error_does_not_finalize` — → G1

### Phase 2: 客户端对账
**目标**：即使补偿广播在客户端断线期间丢失，重连或 runner 状态变更后的卡片也与后端权威状态一致。

**阶段验收标准**（独立于任务 AC 的并集）：
- [ ] 内存 platform 中：本地 active turn + 后端 `is_active=false` 的 API 响应 → 触发 `connect` 后卡片文案从「进行中」变「中断」；后端仍 active 的 turn 保持原样 — 验证: `pnpm --filter @broca/features test -- turns.test.ts chat.test.ts` — → G4
- [ ] TUI store 在 connect handler 中完成同样纠正且已加载的旧 turn 不被清掉 — 验证: `pytest broca-tui/tests/test_orphan_turn_recovery.py` — → G4

**并行执行图**：
```
Task 2.1 ──┬─→ Task 2.2 ──┐
           └─→ Task 2.3 ──┼─→ Task 2.4
                          │
```
> 2.2 与 2.3 分别改 Web/VS Code 共享层和 TUI，互不依赖；2.4 等待全部实现任务。

#### Task 2.1: turnsSlice 对账能力
- **目标**：给前端一个「以 DB 为准」的终态纠正入口，且不破坏正常活跃 turn。
- **依赖**：Task 1.1（后端 API 已返回终态；契约是 `getSessionTurns` 的 `is_active` / `status` 字段）
- **步骤**：
  1. 在 `packages/features/src/stores/turnsSlice.ts` 抽出 `finalizeTurn(turnId, status, messageId?)` 供 `handleTurnEnd` 与对账共用，保持 `closeDialogsForTurn` / 计时器 / tracker 清理语义不变。
  2. 新增 `reconcileActiveTurns(options?: { forceTerminal?: boolean }): Promise<void>`：仅在本地存在 active turn 时请求 `getSessionTurns({ session_id: deps.sessionId(), skip: 0, limit: max(5, activeCount), execution_id: ... })`；请求返回后再次校验 `deps.sessionId()` 与 generation，避免切会话竞态。
  3. 判定：后端同名 turn 且 `is_active === false`（或 `ended_at` 非空）→ `finalizeTurn(turnId, backend.status === 'error' ? 'error' : 'completed')`；后端完全缺失且 `forceTerminal` 为真（runner 已 dead）→ 以 `error` 终结；后端仍 active 或未知 → 不动。不要把 `status='active'` 的卡片改写回去（`packages/protocol/src/logic/turnStatus.ts:17-36`）。
  4. 在 `packages/features/src/stores/turns.test.ts` 用 `createTestPlatform()` + `vi.spyOn(ctx.apiClient, 'call')` 注入响应，新增具名用例。
- **预期产出**：`turnsSlice` 新 API 与 4 个具名测试。
- **验收标准**：
  - [ ] 后端 `is_active=false, status='error'` 时本地 active turn 变为 `isActive=false/status='error'` — 验证: `pnpm --filter @broca/features test -- turns.test.ts -t 'test_reconcile_finalizes_backend_ended_turn'` — → G4
  - [ ] 后端 `is_active=true` 时本地 active turn 保持 `isActive=true` 且计时未停 — 验证: `pnpm --filter @broca/features test -- turns.test.ts -t 'test_reconcile_preserves_live_turn'` — → G4
  - [ ] 后端缺失该 turn 且 `forceTerminal=true` 时终结为 `error`；`forceTerminal=false` 时不动 — 验证: `pnpm --filter @broca/features test -- turns.test.ts -t 'test_reconcile_missing_turn'` — → G4
  - [ ] 对账不新增 TURN_END 消息、不改 DB（纯读 API），也不把已终态 turn 改回 active — `[enabling]` — → G4

#### Task 2.2: Web / VS Code 重连与 runner 状态接线
- **目标**：用户断线重连、或 runner 轮询发现进程死亡后，卡片自动纠正，无需刷新页面。
- **依赖**：Task 2.1
- **步骤**：
  1. 在 `packages/features/src/stores/chat.ts` 的 `realtime.on(CONNECT, ...)` 中调用 `void turns.reconcileActiveTurns({ forceTerminal: runner.runnerInfo.value?.status === 'dead' || runner.runnerInfo.value?.status === 'none' })`，自行 catch；`sessionId.value` 为空或正在 bootstrap 时跳过（复用 `bootstrapGeneration` 或等价守卫）。
  2. 新增对 `runner.runnerAlive` 的 `watch`：`true → false` 时调用 `turns.reconcileActiveTurns({ forceTerminal: true })`；`false → true` 不处理（避免误杀新 turn）。
  3. 确认 `turn_end` 事件路径仍把对应 agent 置 idle（`chat.ts:169-176`）；对账终结的 turn 若该 agent 无其它 active turn，也应置 idle。
  4. 在 `packages/features/src/stores/chat.test.ts` 新增：mock `getSessionTurns`、`ctx.emitEvent('connect', ...)`、翻转 runnerInfo 状态的具名用例。
- **预期产出**：`chat.ts` 接线 + 具名 store 测试。
- **验收标准**：
  - [ ] 已有本地 active turn 且后端终态时，触发 `connect` 后卡片文案为「中断」 — 验证: `pnpm --filter @broca/features test -- chat.test.ts -t 'test_connect_reconciles_stale_turn'` — → G4
  - [ ] runner 从 alive 变为 dead 后卡片被终结；alive 状态不变时不被终结 — 验证: `pnpm --filter @broca/features test -- chat.test.ts -t 'test_runner_death_reconciles_turn'` — → G4
  - [ ] `sessionId` 为空或 bootstrap 进行中触发 connect 不调用 API、不报错 — 验证: `pnpm --filter @broca/features test -- chat.test.ts -t 'test_reconnect_guards'` — → G4

#### Task 2.3: TUI 重连对账
- **目标**：TUI 断线期间丢失广播后，重连同样纠正卡片，且不丢失已加载的历史分页。
- **依赖**：Task 1.1（后端 API 契约）
- **步骤**：
  1. 在 `broca-tui/broca_tui/stores/chat_store.py` 新增 `async def reconcile_active_turns(self, force_terminal: bool = False)`：调用 `self._api.get_session_turns(skip=0, limit=max(3, active_count))`，仅对本地 `is_active` 且后端 `is_active=False` 的 turn 调 `finalize_turn_summary(turn_id, 'error' 或 'completed', ...)`；不替换 `self.turn_summaries`（区别于 `load_turn_history` 的 `:765` 全量覆盖）。
  2. 在 `chat_store.py:396-409` 的 `connect` handler 中，订阅成功后 `await self.reconcile_active_turns(force_terminal=...)`；API 失败只 `_notify_error` 或记日志，不影响连接与订阅。
  3. 新增 `broca-tui/tests/test_orphan_turn_recovery.py`，用 mock api client 返回终态/活跃两种响应。
- **预期产出**：TUI 对账方法与具名测试。
- **验收标准**：
  - [ ] connect 后本地 active 且后端 `is_active=False` 的 turn 变为 `status='error'`、`is_active=False` — 验证: `pytest broca-tui/tests/test_orphan_turn_recovery.py::test_connect_reconciles_orphan_turn` — → G4
  - [ ] 后端仍活跃的 turn 与已加载的旧 turn 列表均保持不变 — 验证: `pytest broca-tui/tests/test_orphan_turn_recovery.py::test_reconcile_keeps_live_and_history` — → G4

#### Task 2.4: 端到端目标验收
- **目标**：证明用户原话描述的问题在三种崩溃时点下都消失，而不只是各模块测试变绿。
- **依赖**：Task 1.1, 1.2, 1.3, 2.1, 2.2, 2.3
- **步骤**：
  1. 按「端到端验收脚本」1-5 顺序执行，逐条记录命令输出 / 测试报告 / fake socket 捕获结果。
  2. 额外跑一次相关回归：`pytest broca/tests/session/test_turn_service.py broca/tests/test_runner_monitor.py broca/tests/test_runner_stop_semantics.py` 与 `pnpm --filter @broca/features test -- turns.test.ts chat.test.ts`，确认正常 turn 的 `turn_end` 语义未被破坏。
  3. 任一 G# 不成立 → 回对应任务修复，不得把 AC 改写成「已知问题」。
- **预期产出**：验收记录（每条 G 的实际结果 + 证据路径）。
- **验收标准**：
  - [ ] G1：崩溃后 DB 终态 + 一条补偿 TURN_END + 广播到达 — 验证: 具名测试 2 条 + fake socket 输出 — → G1
  - [ ] G2：主动停止同样收敛 — 验证: `test_session_stopped_broadcasts_turn_end` — → G2
  - [ ] G3：重启后无孤儿 active turn — 验证: `test_restore_finalizes_orphan_turns` — → G3
  - [ ] G4：Web / VS Code / TUI 页面在无广播情况下重连后显示「中断」，活跃 turn 不受影响 — 验证: 3 个前端/TUI 具名测试 — → G4
  - [ ] G5：重复事件不产生重复 TURN_END / 重复广播 — 验证: 2 个幂等具名测试 — → G5

## 风险与应对
| 风险 | 影响 | 应对策略 |
|------|------|----------|
| 心跳超时与 `converge_dead` 都发 `session_crashed` | 重复补偿消息；更糟的是进程仍活时把正在执行的 turn 提前判死 | Task 1.3 只在 `status='dead'` 时收敛；确定性 message_id + 首次写入后返回空列表；前端 `handleTurnEnd` 按 turn_id 幂等 |
| 启动时恢复与新 session 首次 turn 竞态 | 正在开始的 turn 被误终结 | 只在 `_retire_orphan` 的 session 范围内收敛；保持启动恢复先于新 runner 运行；对账前端只终结「后端明确 ended」的 turn |
| runner 记录已先落 `dead`，补偿未完成就再次断电 | `list_active()` 扫不到，孤儿 turn 永久 active | Task 1.2 的扫尾：按 active turn 反查 session，runner 为 dead/不存在才收敛 |
| 广播时客户端已断线 | 卡片仍卡住 | 依赖重连/轮询对账（Task 2.1-2.3）；补偿消息已持久化，不依赖在线 |
| API 分页只返回最近 5/3 条，长会话中活跃 turn 不在首页 | 对账漏判 | 活跃 turn 一定是最近创建的，`skip=0` 足够；对账采用 `max(5, activeCount)` 上限并保留后端缺失时的 `forceTerminal` 兜底 |
| 切会话期间迟到的 API 响应 | 把旧会话终态写到新会话卡片 | 请求前后两次校验 sessionId（Web）与 generation；TUI 对账只按 turn_id 匹配本地卡片 |
| `Turn.status` 词表新增 `aborted` 会让 API 显示 `aborted` 而前端映射为「已完成」 | 文案错误 | 本方案 DB 写 `error`、消息 `data.status` 写 `aborted`；两者映射均已验证为「中断」 |
| 测试访问真实 `~/.broca/` DB / Socket.IO 端口 | 锁冲突或服务崩溃 | 复用 `broca/tests/conftest.py::_isolate_home` 与临时 DB；Web/TUI 测试使用 fake socket / mock api |

## 未解决的问题
- 无（范围与终态文案已与用户确认：全链路修复；孤儿 turn 显示「中断」）。
