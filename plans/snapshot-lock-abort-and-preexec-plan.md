# 快照锁可中断性 & 子进程跨平台启动 修复计划

## 概述
- **目标**：bash 工具执行时快照锁“有时死锁”，且等待锁时无法被 abort。修复为：锁等待可被 abort 打断、abort/超时都不泄漏 `.snapshot.lock`；同时把 bash 工具与 ProcessManager 里有多线程 fork 死锁风险的 `preexec_fn=os.setsid` 换成跨平台安全的 `start_new_session` / `creationflags`。
- **背景**：`SnapshotHook.on_step_start` 在 worker 线程用阻塞 `flock` 获取跨进程 `.snapshot.lock`；`agent.abort()` 会 `task.cancel()`，`CancelledError` 是 `BaseException`，绕过 `except Exception`，且延迟释放回调只在 `TimeoutError` 分支挂载 → abort 时后台线程拿到锁后无人释放，锁被永久泄漏，同 workspace 其它会话全部卡死。
- **约束条件**：不动 `FileLock` 的 re-entrant 设计；不做“缩短持锁窗口”（用户明确排除）；pdeathsig（Linux-only）先移除并留 TODO。
- **非目标**：
  - 不缩短 step 级持锁窗口（`on_step_start`→`on_step_end` 的持锁时长保持不变）。
  - 不为 Windows/macOS 实现 pdeathsig 等价物。
  - 不改 `GitManager`/`FileLock` 的 flock 实现与 fallback 逻辑。

## 目标契约（Goal Contract）

| # | 触发条件 | 可观测结果 | 判定方式 | 可达性（靠什么实现 / 最大未知） |
|:-:|---|---|---|---|
| G1 | 在快照锁等待期间用户点“停止”（`agent.abort()` → `task.cancel()`），或 `abort_event` 被置位 | turn 在 ≤1 个轮询周期（~50ms，最迟 <1s）内结束；`.snapshot.lock` 不被任何进程泄漏，随后同 workspace 的其它会话仍能正常获取锁拍快照 | 具名测试：`test_cancel_during_lock_wait_does_not_leak` / `test_abort_event_interrupts_lock_wait` 通过；回退改动后这两条必须变红 | Task 1.1：`_acquire_lock` 改为非阻塞 `flock` 轮询 + 放弃标记 + 恒挂 done-callback；风险：legacy manager 不支持 `blocking` kwarg（降级为阻塞 acquire + 回调兜底） |
| G2 | 通过 bash 工具执行命令，或 ProcessManager 启动后台进程 | 子进程在 POSIX 用 `start_new_session=True`、Windows 用 `CREATE_NEW_PROCESS_GROUP` 建立独立进程组，`create_subprocess_shell` 的 kwargs 里**不再出现 `preexec_fn`**；命令仍正常完成、超时/stop 仍能杀整棵进程树 | 具名测试：`test_bash_uses_start_new_session` / `test_process_manager_uses_start_new_session`；`test_short_command_completes` 仍绿 | Task 1.2：照 `launcher.py` 分支替换；风险：Windows 杀树能力依赖 `taskkill /T` |

**端到端验收脚本**（执行到 Task 1.3 时照此跑一遍）：
1. 用一个真实 `FileLock` 持有 tmp 锁 → 让 `SnapshotHook` 在另一个 task 里等待 → cancel 该 task → 断言 hook 快速返回且 `_lock_held is False`；释放 holder → 全新 contender `acquire(False)` 必须成功（证明无泄漏）。
2. monkeypatch `asyncio.create_subprocess_shell` 捕获 kwargs → 跑 `Bash()._run_code_async("true")` 与 `ProcessManager().start_process("echo hi")` → 断言 kwargs 不含 `preexec_fn` 且（POSIX）`start_new_session is True`。
3. `pytest broca/tests/test_process_manager.py::test_short_command_completes` 通过（行为不变）。

## 目标覆盖矩阵

| G# | 守护它的 AC（任务#） | 反演：若这条 G 坏了，哪条 AC 会变红 |
|:-:|---|---|
| G1 | Task 1.1 AC#1,2,4；Task 1.3 AC#1 | `test_cancel_during_lock_wait_does_not_leak`、`test_abort_event_interrupts_lock_wait` |
| G2 | Task 1.2 AC#1,2,4；Task 1.3 AC#2 | `test_bash_uses_start_new_session`、`test_process_manager_uses_start_new_session` |

**未被覆盖的 G**：无。

## 相关材料
- `broca/loop_engine/hooks/snapshot_hook.py`（`_acquire_lock` / `_try_acquire_blocking` / `_release_late_acquire`）
- `broca/loop_engine/engine.py`（`__init__` 设 `abort_event`；`_do_initialize` 设 `_hooks`；`_execute_step` 的 `on_step_start/end` 调度）
- `broca/agent.py:882-899`（`abort()` → `execution_engine.abort()` + `task.cancel()`）
- `broca/snapshot/git_manager.py`（`FileLock.acquire(blocking=False)` 语义）
- `broca/tools/bash.py:300-336`（`preexec_fn=os.setsid`）
- `broca/process_manager.py:59-78`（`_preexec`）、`:150-170`（`start_process`）
- 参考正确写法：`broca/session_runner/process/launcher.py:105-112`、`broca/tests/test_runner_launcher.py:143-162`

## 总体方案
1. **A｜锁等待可中断 + 不泄漏**：`SnapshotHook._acquire_lock` 不再一次性阻塞 `flock`，改为在 worker 线程里用 `acquire(blocking=False)` + 50ms 轮询，循环中检查“放弃标记”与可选 `abort_event`；未来在**创建时立刻**挂 `done_callback`，仅当“放弃标记已置位且实际拿到锁”时才释放（覆盖 timeout/cancel 与竞态晚到）；`CancelledError` 显式捕获→置放弃标记→重抛。engine 在 `_do_initialize` 把 `abort_event` 绑定到 hook（`bind_abort_event`）。
2. **C｜子进程跨平台启动**：`bash.py` 与 `process_manager.py` 去掉 `preexec_fn`，POSIX 用 `start_new_session=True`、Windows 用 `CREATE_NEW_PROCESS_GROUP`；`process_manager._preexec` 删除，pdeathsig 留 TODO；Windows `stop_process/cleanup` 用 `taskkill /T` 杀树。
3. **D｜回归测试**：新增 `test_snapshot_lock_abort.py`（cancel/abort 不泄漏）与 `test_subprocess_launch_cross_platform.py`（无 preexec_fn + start_new_session），并保证既有快照锁/进程管理测试仍绿。

## 执行计划

### Phase 1: 修复快照锁可中断性与子进程跨平台启动
**目标**：abort 不再泄漏锁，bash/ProcessManager 子进程启动跨平台安全。

**阶段验收标准**（描述阶段结束时的可演示状态，而非任务 AC 并集）：
- [ ] 一条复现脚本证明：cancel 一个正在等锁的 `on_step_start` 后，另一起进程仍能立刻拿到同一把锁 — 验证: 编号脚本 — → G1
- [ ] `create_subprocess_shell` 捕获到的 kwargs 在 bash 与 ProcessManager 两条路径都不含 `preexec_fn` — 验证: 具名测试 — → G2

**并行执行图**：
```
Task 1.1 (snapshot lock) ──┐
                           ├─→ Task 1.3 (端到端验收)
Task 1.2 (preexec→session) ┘
```
> Task 1.1 与 1.2 无互相依赖，可并行；Task 1.3 依赖二者。

#### Task 1.1: 快照锁等待可中断且不泄漏
- **目标**：abort / abort_event 能快速打断锁等待，且任何被放弃的等待都不会把 `.snapshot.lock` 泄漏给其他进程。
- **依赖**：无
- **步骤**：
  1. `snapshot_hook.py`：用 `_poll_acquire(abandoned)` 替换 `_try_acquire_blocking`：`acquire(blocking=False)` + `time.sleep(0.05)` 轮询，检查 `abandoned.is_set()` 与 `self._abort_event`；到 `_lock_timeout` 截止返回 False；manager 不支持 `blocking` kwarg 时降级为旧阻塞 acquire。
  2. `_acquire_lock`：创建 future 后**立即** `add_done_callback(_release_if_abandoned)`；`except TimeoutError`/`except Exception` 置 `abandoned`；新增 `except asyncio.CancelledError: abandoned.set(); raise`。
  3. 新增 `bind_abort_event(evt)`；`engine._do_initialize` 在 `self._hooks = list(...)` 后，对具备 `bind_abort_event` 的 hook 注入 `self.abort_event`。
- **预期产出**：`snapshot_hook.py`、`engine.py` 修改；新增 `broca/tests/test_snapshot_lock_abort.py`。
- **验收标准**：
  - [ ] cancel 正在等锁的 `on_step_start` → 任务在 <1s 内结束、`_lock_held is False`，且 released 后新 contender `acquire(False)` 成功（无泄漏） — 验证: `pytest broca/tests/test_snapshot_lock_abort.py::test_cancel_during_lock_wait_does_not_leak` — → G1
  - [ ] 设置 `abort_event` 后等待被中断并在 ~1 个轮询周期内返回 — 验证: `...::test_abort_event_interrupts_lock_wait` — → G1
  - [ ] 超时路径仍会释放“晚到”的 acquire（既有行为不回退） — 验证: `pytest broca/tests/test_readonly_tools_and_snapshot_lock.py::TestSnapshotLockNonBlocking::test_acquire_timeout_degrades_gracefully` — → G1
  - [ ] 回退本任务改动后，上述新增用例必须变红（撤销测试） — 验证: 临时回退 + 运行 — → G1
  - [ ] `[enabling]` 持有的锁在 step 结束仍按既有逻辑释放 — 验证: `...::test_write_step_still_snapshots` — → G1

#### Task 1.2: 子进程跨平台启动（去掉 preexec_fn）
- **目标**：bash 与 ProcessManager 启动子进程不再走多线程不安全的 `preexec_fn`，进程组隔离在 POSIX/Windows 都成立。
- **依赖**：无
- **步骤**：
  1. `bash.py:_run_code_async`：win32 保留 `creationflags=0x00000200`，else `start_new_session=True`；删除 `preexec_fn=os.setsid`。
  2. `process_manager.py`：删除 `_preexec`；`start_process` 用平台分支传 `creationflags`/`start_new_session`；Windows `stop_process`/`cleanup` 改 `taskkill /T`；模块/函数 docstring 更新，pdeathsig 留 TODO。
- **预期产出**：`bash.py`、`process_manager.py` 修改；新增 `broca/tests/test_subprocess_launch_cross_platform.py`。
- **验收标准**：
  - [ ] `Bash()._run_code_async` 调用 `create_subprocess_shell` 的 kwargs 不含 `preexec_fn`，POSIX 下 `start_new_session is True` — 验证: `pytest broca/tests/test_subprocess_launch_cross_platform.py::test_bash_uses_start_new_session` — → G2
  - [ ] `ProcessManager.start_process` 同上 — 验证: `...::test_process_manager_uses_start_new_session` — → G2
  - [ ] 源码不再引用 `_preexec`/`preexec_fn` — 验证: `grep -rn "_preexec\|preexec_fn" broca/process_manager.py broca/tools/bash.py` 返回空 — `[enabling]` — → G2
  - [ ] `echo hello_world` 经新启动方式仍 COMPLETED — 验证: `pytest broca/tests/test_process_manager.py::test_short_command_completes` — → G2

#### Task 1.3: 端到端目标验收
- **目标**：证明两个 bug 真的被修复，而不只是代码改了。
- **依赖**：Task 1.1, Task 1.2
- **步骤**：
  1. 按「端到端验收脚本」逐条执行并记录观测。
  2. 跑 `pytest broca/tests/test_snapshot_lock_abort.py broca/tests/test_readonly_tools_and_snapshot_lock.py broca/tests/test_subprocess_launch_cross_platform.py broca/tests/test_process_manager.py broca/tests/test_process_manager_cleanup.py broca/tests/test_runner_launcher.py`。
  3. 任一 G# 不成立 → 回对应任务修复，不得改 AC 措辞。
- **验收标准**：
  - [ ] G1：cancel 等锁后无泄漏（编号脚本 1 成功） — 验证: 脚本输出 — → G1
  - [ ] G2：bash/ProcessManager kwargs 无 preexec_fn 且 start_new_session=True（编号脚本 2 成功） — 验证: 脚本输出 — → G2

## 风险与应对
| 风险 | 影响 | 应对策略 |
|------|------|----------|
| 轮询把 manager 的“不可用=False”误当“忙”而等满 timeout | 单一 step 变慢 | 保留既有语义测试并调整：不可用场景用短 `_lock_timeout`；真实 manager busy 才轮询 |
| legacy manager 无 `blocking` kwarg | 无法轮询 | 降级为阻塞 acquire，靠 done-callback 兜底不泄漏（仅损失“可中断”） |
| Windows 无 `start_new_session` | 启动失败 | 走 `creationflags=CREATE_NEW_PROCESS_GROUP`；与 launcher 一致 |
| `taskkill` 不存在/权限 | 杀不掉树 | 捕获异常降级 `process.terminate()` |

## 未解决的问题
- 无（B 缩短持锁窗口已按用户要求排除）。
