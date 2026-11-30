---
name: execute-tasks
version: "1.2.0"
description: "Executes implementation tasks from a plan with dependency-aware, workload-balanced parallel delegation and a baseline-once, targeted-only test discipline (no blind full-suite runs)."
---

# Execute Tasks

Execute tasks that were created by the `create-tasks` skill from a plan document.

## The Complete Workflow

```
create-plan (skill)          → plans/*.md                        (plan document)
create-tasks (skill)         → Task Management                   (actionable task hierarchy)
execute-tasks (skill)        → baseline → implement Phase N → targeted tests
user                         → review report
```

## Core Principles

### Principle 1: Own the Quality

- No missing work items. Never leave TODOs unimplemented.
- No cutting corners. Implement strictly according to the plan.
- Be honest and transparent. If something can't be done, report it.
- Test **precisely** before reporting completion — targeted, evidence-backed runs (see Principle 4), never brute-force full suites.

### Principle 2: Plan Anchoring — The Plan is the Constitution

**The plan document is your sole source of truth. All execution must align with it strictly.**

- Before each phase and each task, **re-read the corresponding section** of the plan document (context may have been compressed).
- If any plan description is unclear, **must use `ask_user` to confirm** — never fill in the blanks yourself.
- If you believe a better approach exists, **propose it via `ask_user`** and get approval before changing course.

### Principle 3: Acceptance Criteria Are the Only Measure of Done

**A task is complete only when ALL its acceptance criteria are satisfied.**

- No lowering the bar to "close" a task.
- No adding unrequested features (scope creep).
- If a technical blocker prevents meeting an AC, **report to the user** — let them decide whether to adjust the standard.

### Principle 4: Precise Testing — Baseline Once, Then Targeted Regression

**Test execution is a budget, not a ritual.** Running the whole suite "to be safe" at every task and every phase burns most of the wall-clock time, hides the signal you actually need, and masks which failure belongs to whom.

- **One baseline, before the first phase.** Run only the tests covering the areas the plan touches; record command + counts + pre-existing failures. That record is the reference for every later comparison.
- **No suite-wide test runs during task execution.** Only the narrowest case that proves an AC.
- **Phase end is the single regular test checkpoint** — affected tests + direct regression scope, chosen by *change → test mapping*, not by "run everything".
- **Full suite is opt-in only**: requires an explicit user request or a plan requirement. Never self-authorize it — `ask_user` first.

The binding selection rules are in **Test Strategy** below.

## Core Methodology

**Work in continuous delivery cycles: one phase at a time, with parallel task execution within a phase.**

```mermaid
flowchart LR
    S["🧪 Baseline<br/>(once, before Phase 1)"] --> A["📌 Phase Anchor<br/>Re-read plan + 并行执行图"]
    A --> B["⚡ Task Execution<br/>(parallel where deps allow)"]
    B --> C["✅ Self-Check +<br/>Targeted Tests"]
    C --> D["📋 Phase Report<br/>+ Review"]
    D -->|"✅ Pass"| A
    D -->|"❌ Issues"| B
```

**Parallelism principle**: Within a phase, tasks whose dependencies are all satisfied can execute **concurrently** (assigned to different agents). This leverages the low-coupling design from `create-plan` to minimize total phase duration. Follow the **Parallel Execution Protocol** below — parallelism is a tool for efficiency, not an end in itself.

## Parallel Execution Protocol

**Parallelism exists to increase efficiency, not to look busy.** Delegation has a real cost: the delegatee must first load the task's context (plan section, code, conventions) before it can produce anything. Delegate only when the time saved by running in parallel clearly exceeds this overhead.

### 1. Build the ready set (dependency gate)

A task is **delegable** only when **all** its dependency task IDs have status `completed`. Verify with `task_management get_children` / `get` immediately before assigning.

- ❌ Never assign a task with any dependency still `pending` / `in_progress` / `blocked`.
- ❌ Never assume a dependency is "effectively done" — check its status explicitly.

### 2. Decide per task whether delegation is worth it

Weigh each ready task's workload against the delegation overhead:

| Workload | Decision |
|----------|----------|
| Substantial (multi-file changes, new modules, real logic) | ✅ Delegate in parallel |
| Small but non-trivial (focused single-file change with real logic) | ⚠️ Delegate only when it helps balance an otherwise idle agent |
| Tiny (one-line fix, rename, trivial edit, status/doc tweak) | ❌ Execute locally yourself — do **not** delegate |

> Rationale: for a tiny task, the delegatee's context-understanding time can exceed the execution time, so delegation is a net loss. Keep such tasks for the orchestrator to do directly.

### 3. Balance the workload

When several tasks are ready at once:

- Distribute work so each agent gets a **roughly equal share** — avoid piling all heavy tasks on one agent while others idle.
- Prefer one substantial task (or a balanced bundle) per agent over dumping many small tasks on a single agent.
- Pair a large task with a smaller one for the same agent only when it improves overall balance.
- Cap concurrent delegatees at what is genuinely useful; more agents is not automatically faster.

### 4. Assign to the right agent, in delegate mode

- Pick the agent by task nature: `assistant` for implementation/general work, `explorer` for search- or investigation-heavy tasks.
- **Always use `communicate` with `mode: "delegate"`** — it is non-blocking, so you can hand off several tasks and continue. Never use `mode: "request"` to assign (it blocks until a reply).

```json
{
  "target": "assistant",
  "mode": "delegate",
  "task_id": "{TASK_ID}",
  "message": "Execute task {N.M}: {name}\nPlan: {plan path} — section for task {N.M}\nGoal: ...\nSteps: ...\nExpected output: ...\nACs: ...\nTesting: implement only. Do NOT run the full test suite or broad regression — the orchestrator runs targeted tests once at phase end. At most run one narrow test case if an AC requires it.\nMark the task completed via task_management only when all ACs pass."
}
```

The tasks should be self contained and your message should be concise.

> ⚠️ **Testing is centralized**: only the orchestrator runs the phase-end targeted regression (L2/L3), and only once per scope. Delegatees must not run suites — otherwise a "parallel" phase secretly runs the same full suite N times.

### 5. Do not duplicate delegated work

**Once a task is assigned, it is off your plate.**

- ❌ Never start implementing a task you just delegated — no "I'll do part of it while they do the rest".
- Mark delegated tasks `in_progress` and track them; only touch them again after the delegatee returns them (completed) or the delegation is cancelled.
- While tasks run, work on non-delegable/tiny tasks, pre-anchor the next phase, and monitor — do not redo delegated work.

### 6. Wait patiently

- After delegating, wait for results. Do **not** repeatedly ping agents with messages.
- Monitor via task status (`task_management get` / `get_children`) and completion notifications, not by nagging.
- Intervene early only with concrete evidence of a blocker the agent cannot resolve on its own.

### 7. Cancel stalled delegations (with notification)

If a delegated task shows **no progress for an extended period** (well beyond a reasonable duration for its scope, or no status change across several checks):

1. **Notify** the assigned agent that the delegation is cancelled and it must stop:
```json
{
  "target": "{assigned_agent}",
  "mode": "notify",
  "message": "Cancellation: stop work on task {N.M} ({TASK_ID}) — no progress detected. Do not continue; the task will be reassigned."
}
```
2. Reset the task (`task_management update` → `status: "pending"`, clear stale in-progress notes).
3. Re-plan: re-delegate (different agent or split the work), or execute it locally if doing it yourself is now faster.

## Test Strategy: Baseline Once, Then Targeted Regression

> **What this prevents**: "run the full suite after every edit / every phase" — slow, repetitive, and it drowns the real signal. The rules below are **binding**, not advisory.

### 1. Establish the baseline (once, before the first phase)

Before starting **Phase 1**, run a **scoped** baseline:

1. Derive the test scope from the plan's **affected modules/files/packages** (file-change list, touched packages, tasks' "expected output").
2. Map each affected source path to its tests (§2), run **only that set**.
3. Record command + counts + pre-existing failures in `plans/reports/execution/{plan-name}-test-baseline.md`:

```markdown
# {Plan} — Test Baseline

- Command: `pytest broca/tests/test_foo.py broca/tests/test_bar.py -q`
- Result: 42 passed, 1 failed, 2 skipped (2.3s)
- Pre-existing failures (NOT caused by this plan): `test_bar.py::test_x` — reason: ...
- Scope rationale: plan touches `broca/foo.py`, `broca/bar.py` → `test_foo.py`, `test_bar.py`
- Full suite: ❌ not run (out of scope; requires user approval)
```

- Baseline failures are **expected state**, not your regressions — list them so later phases don't chase them.
- If no scope can be derived (greenfield module with no tests), record `baseline: none — tests will be created in Phase {N}` and continue.
- **Do not re-run the baseline later** "to re-check".

### 2. Be precise: change → test mapping

Choose the **narrowest scope that can actually fail** because of your change. Escalate only on evidence.

| Level | Scope | When to use |
|:-----:|-------|-------------|
| **L0** | No tests — static checks only (`typecheck` / `lint` / import smoke) | Docs, comments, config, non-executable assets |
| **L1** | Single test case (`pytest path::Class::test`, `vitest run -t "name"`) | Verifying one AC / one bug fix |
| **L2** | Test file(s) of the changed modules | **Default phase-end scope** |
| **L3** | Direct dependents (tests importing the changed module, same-package / contract / integration tests of the touched interface) | Shared util, public API, data schema, or config semantics changed |
| **L4** | Full suite | **Only with explicit user approval** (or the plan mandates it) |

Mapping heuristics — use whichever the repo supports:

- **Path convention**: `a/b/foo.py` → `a/tests/test_foo*.py`; `packages/ui/src/x.ts` → `packages/ui/**/*.test.ts`.
- **Import graph**: `grep -rl "from a.b import foo\|import a.b.foo" --include=*.py .` → the test files that import it.
- **Package filter**: `pnpm --filter {pkg} test`, `pytest {test_dir} -k {keyword}`.

Escalation rules:

- L2 → L3 **only if** the change alters a public interface / shared utility / data schema / default config, **or** a targeted failure's cause is unclear.
- L3 → L4 **only after `ask_user`** and approval. State why L3 was insufficient.

### 3. When tests may run

| Moment | Allowed | Forbidden |
|--------|---------|-----------|
| Before Phase 1 | ✅ Scoped baseline, **once** | ❌ Full suite |
| During task execution | ✅ **L1 only**, when an AC depends on observed runtime behavior | ❌ Suite/package-wide run; ❌ re-running with no code change |
| Phase end (Steps 3–4) | ✅ **L2** (+ L3 if justified), **once per scope** | ❌ Full suite; ❌ repeating the same command |
| After fixing a review issue | ✅ Narrowest test covering the fix (`--lf` / `-k`) | ❌ Restarting the whole ladder |
| Final delivery | ✅ As the user instructs | ❌ Assuming "the end always means full suite" |

Hard rules:

- **One run per scope per phase.** If it passed and nothing changed, do not run it again.
- **No "just in case" runs.** Every invocation must trace to a specific AC, a changed file, or a concrete failure.
- **Diagnose failures, don't brute-force**: reproduce the single failing case → fix → re-run **that file**, not the suite.
- **Keep it fast**: a phase-end targeted run should typically be seconds to a minute. If your "targeted" run takes minutes, the scope is wrong — narrow it.
- **Record the command, not just the verdict.** "All tests pass" without command + counts is unverifiable and will be rejected in review.
- **Newly written tests are automatically in scope at phase end** (they are part of L2). Run them once there — creating regression tests never justifies running the full suite.

> Delegated agents follow the same discipline — see the delegate message template in §4 of the Parallel Execution Protocol.

## Execution Workflow

Each Phase follows a 5-step cycle, preceded by a one-time baseline:

```
┌──────────────────────────────────────────────────┐
│  Step 0: Test Baseline (once, before Phase 1)    │
├──────────────────────────────────────────────────┤
│  Step 1: Phase Anchor (re-read plan)             │
│  Step 2: Task Execution Loop (per task)          │
│  Step 3: Phase Self-Check (targeted tests)       │
│  Step 4: Integration Check (targeted regression) │
│  Step 5: Phase Report + Review                   │
└──────────────────────────────────────────────────┘
```

---

### Step 0: Test Baseline (once)

Run **only before the first phase**, following **Test Strategy §1**. Write `plans/reports/execution/{plan-name}-test-baseline.md` and carry its pre-existing-failure list into every phase report. Skip this step for all later phases.

If execution resumes mid-plan (starting at Phase K > 1), still take the baseline **once** before implementing, scoped to the remaining phases' affected areas. The baseline is a one-time checkpoint — not a per-phase ritual.

---

### Step 1: Phase Anchor

At the start of each phase, **re-read the plan document** for this phase:

- The **phase goal** and **phase acceptance criteria**
- The **并行执行图** (parallelism diagram) — understand which tasks are designed to run concurrently
- Every Task's: **goal**, **dependencies (依赖)**, **steps**, **expected output**, **acceptance criteria**
- Confirm no tasks are missed or misremembered
- Identify the **ready set**: tasks with no dependencies or all deps already completed → these can start immediately (potentially in parallel)

> Why re-read? Context may have been compressed. Re-reading ensures your execution stays anchored in the latest, most complete plan content, including the parallelism structure.

---

### Step 2: Task Execution Loop

#### Discover Tasks

Tasks created by `create-tasks` follow the naming convention `{PlanName} / Phase {N}: {Name}` and `{PlanName} / Task {N.M}: {Name}`. Find them by plan name:

```json
// Search by plan name to discover all tasks for a plan
{ "action": "search", "query": "{PlanName}" }

// Or, if the master task ID is already known, get the full hierarchy
{ "action": "get_children", "task_id": "MASTER_TASK_ID" }
```


#### Select Next Task

Choose the next task(s) based on:

| Criteria         | Rule                                                                      |
| ------------------| ---------------------------------------------------------------------------|
| **Status**       | Must be `pending` (or `blocked` if unblocking)                            |
| **Dependencies** | All dependency task IDs must have status `completed`                      |
| **Priority**     | Higher priority first (high > medium > low)                               |
| **Plan order**   | Tiebreaker only: when multiple tasks are equally ready, prefer lower task number first |

**Parallel execution**: After evaluating all pending tasks, identify the set of **ready tasks** (status `pending` + all deps `completed`). Then apply the **Parallel Execution Protocol** above:

1. Drop tasks with any unmet dependency.
2. Filter out tiny tasks — execute those locally.
3. Balance the remaining workload and choose the right agent per task.
4. Delegate via `communicate` with `mode: "delegate"` (non-blocking) — never `mode: "request"`.
5. Do not re-execute anything you delegated; wait patiently and monitor via task status.

> Check the plan's `并行执行图` (if present) to understand the intended parallelism structure. Tasks shown side-by-side in the diagram are designed to run concurrently — but still apply the cost/benefit and balance rules before delegating.

#### Task Anchor
- Re-read the task's goal, steps, expected output, and **acceptance criteria**
- Be crystal clear on "what counts as done"

#### Implement
- Follow the plan's steps strictly
- **After each logical block, check against ACs**: "Am I moving toward satisfying the criteria?"
- If the plan doesn't cover a situation, **use `ask_user`** — never decide alone
- **No scope creep**: don't add features the plan doesn't ask for

#### Task-Level Verification
- Manually verify each AC against the implementation
- **The task is done only when ALL its ACs are satisfied**
- Testing here is capped at **L1** (Test Strategy §3): only when an AC requires observed runtime behavior — never a suite/package-wide run, never a repeat run without a code change. Baseline + phase-end regression cover the rest.

#### Deviation Detection
After completing the task, ask yourself:
> "Does the implementation match the plan's description?"
- If deviation found: **stop immediately**, use `ask_user` to report the deviation, get instructions before continuing


#### Task Report
```
// Mark task as completed — keep report CONCISE, save details for phase report
{
    "action": "update",
    "task_id": "TASK_ID",
    "status": "completed",
    "report": "Done: {brief summary}. ACs verified: {list}. Tests: {L1 command + counts, or 'none — no runtime AC' / 'deferred to phase end'}."
}
```

> **Task report = concise.** Just a brief summary of what was done and which ACs passed. Detailed analysis, test outputs, and deviations go into the **phase report** (Step 5).
 Do not claim tests you did not run.

**Tips**: Use todo_management to trace the process of task execution.

---

### Step 3: Phase Self-Check

After all tasks in the phase are complete:

- **Verify every phase-level acceptance criterion** — one by one
- **Verify every task-level acceptance criterion** — one by one
- Check for **missing tasks** (compare against the plan's task list)
- Check for **extra functionality** (nothing should exist that the plan didn't ask for)
- **Run the phase-end targeted tests — exactly once**: derive scope from this phase's changed files (L2; escalate to L3 only per Test Strategy §2), run it, diff the result against the baseline. No full suite. No second run "to confirm".
- **Attribute every failure**: new failure → your regression, fix it; failure listed in the baseline → pre-existing, note it and move on.

> The core question: **"Does everything the plan requires for this phase exist, and does it work correctly?"** — answered with a named command and concrete counts, not "looks fine".

---

### Step 4: Integration Check

Integrate the phase's results with existing work:

- Does new code integrate with existing code?
- Are APIs backward-compatible? (If a **public interface changed**, that is the trigger for L3 regression — run the direct dependents, still not the full suite.)
- Do the **affected** existing tests still pass? — "affected" is defined by the change → test mapping, not by "everything". **Reuse the Step 3 run**; only issue an additional command if the L3 scope was newly triggered here.
- Anything touched outside the plan's scope? (Unexpected collateral change is a signal to *widen the analysis*, not to blindly run the full suite — widen the mapping instead.)

---

### Step 5: Phase Report + Review

This is the **detailed report** — in contrast to concise task reports, the phase report captures everything:

1. Write a **detailed phase report** to `plans/reports/execution/{plan-name}-phase-{N}.md`
2. Use the Phase Report Template below — include deviation explanations, AC-by-AC outcomes, and the **Test Evidence** block (command + counts; baseline vs phase end)
3. Present the report:
- For manual review (by default), just provide the report location to the user and inform that `review_execution` command  can be used for report review, then **stop and wait for the user's review decision.** Never be verbose. (Your report contains all details)
- If user specifies to use auto-review, delegate the review to `assistant` via `communicate` with `mode: "delegate"` (message: "review execution report: {report path}. Also verify the Test Evidence block: commands must be scoped/targeted with real counts, and any full-suite run must be user-approved.").

> ⚠️ **Do not auto-proceed to the next phase.** You must wait for the review result. Only if the user explicitly says "proceed" or "continue all phases" should you move on (phase reports are still required).

**Review outcomes:**
- ✅ **Pass (user approves)** → Proceed to the next phase (back to Step 1)
- ❌ **Issues found (user requests fixes)** → Fix each issue → Update report → Re-submit for review
- 🏁 **User says "complete all phases"** → Continue through remaining phases without pausing for review after each (phase reports are still required)

## Deviation Handling

If you discover any inconsistency between the plan and what you're doing, **handle it immediately** — do not proceed and assume it's fine.

```
Deviation Detected
   │
   ├── Minor Ambiguity (plan description is unclear)
   │     └── Use ask_user to confirm: "The plan says XXX, I understand it as YYY, is that correct?"
   │
   ├── Technical Blocker (plan approach is not feasible)
   │     └── Use ask_user to report: "Plan approach XXX hits issue YYY. Suggest A (impact: ...) or B (impact: ...). Please decide."
   │
   └── Optimization Found (plan can be improved)
         └── Use ask_user to propose: "Plan approach XXX can be improved to YYY (benefit: ..., risk: ...). OK to adjust?"
```

> **When in doubt, ask_user. Better to ask before proceeding than to discover the wrong direction after completion.**

## Phase Report Template

**Unlike task reports (which should be concise), phase reports are detailed.** This is where you document everything: test results, deviation explanations, AC-by-AC verification evidence.

Write phase reports to `plans/reports/execution/{plan-name}-phase-{N}.md`.

```markdown
# {Plan Title} — Phase {N}: {Phase Name} — Execution Report

## Overview

| Item | Content |
|------|---------|
| Plan File | {plan file path} |
| Phase | Phase {N}: {Phase Name} |
| Status | ✅ Pass / ⚠️ Partial / ❌ Fail |

## Plan Anchor Confirmation

- [ ] Re-read the plan document section for this phase before starting
- [ ] Acceptance criteria for each task confirmed

## Task Completion

| Task | Status | Plan ACs | Actual Result | Deviation |
|:----:|:------:|----------|---------------|-----------|
| Task {N}.{M}: {Name} | ✅/⚠️/❌ | {list ACs from plan} | {how each AC was met} | {if any} |
| ... | ... | ... | ... | ... |

> ✅ = All ACs met, ⚠️ = Partial (reported), ❌ = Not completed

## Test Evidence

| Item | Content |
|------|---------|
| Baseline file | `plans/reports/execution/{plan-name}-test-baseline.md` |
| Baseline command | `{command}` |
| Baseline result | {N} passed / {M} failed / {K} skipped |
| Phase-end command | `{command}` |
| Phase-end result | {N} passed / {M} failed / {K} skipped |
| Scope level | L0 / L1 / L2 / L3 / L4 (justify L3+) |
| Scope rationale | changed files → mapped tests |
| Delta vs baseline | {new failures fixed / no new failures / regressions introduced & fixed} |
| Pre-existing failures carried over | {list or none} |
| Full suite run | ❌ not run (default) — or ✅ run, reason: {user approval / plan mandate} |

## Deviations

{If any deviation from plan, describe: what, why, and whether user approved}

## Quality Checklist

- [ ] All phase-level ACs satisfied
- [ ] All task-level ACs satisfied
- [ ] No missing tasks (cross-referenced against plan)
- [ ] No extra functionality (only what the plan asked for)
- [ ] Manually verified key behaviors
- [ ] Targeted tests run **once** at phase end; every failure attributed (new vs pre-existing)
- [ ] No full-suite run without explicit approval
- [ ] Code follows project conventions
- [ ] Compatible with existing work
```

## Anti-Patterns

| Don't                                 | Do Instead                                                         |
| ---------------------------------------| --------------------------------------------------------------------|
| Skip reading the plan document        | Always re-read the relevant plan section (including 并行执行图) for context |
| Skip acceptance criteria verification | Verify EVERY acceptance criterion before marking complete          |
| Ignore dependencies                   | Check all dependencies are completed before starting               |
| Repeat failed approaches              | Log failures, try different methods, use 3-Strike Protocol         |
| Serialize all tasks even when parallelism is possible | Check the ready set; execute independent tasks in parallel to save time |
| Execute a task before its dependencies are met | Respect the dependency graph — only start tasks whose deps are all `completed` |
| Delegate a task with unmet dependencies | Verify every dependency is `completed` immediately before assigning |
| Delegate tiny/trivial tasks | Execute locally — context-loading overhead exceeds the work itself |
| Pile all heavy tasks on one agent | Balance workloads; give each agent a roughly equal share |
| Assign via `mode: "request"` (blocks) | Always use `mode: "delegate"` — non-blocking assignment |
| Re-execute a task you already delegated | Hands off once assigned; only touch it after return/cancellation |
| Nag agents for progress updates | Wait patiently; monitor task status instead of pinging |
| Leave a stalled delegation running forever | Notify the agent of cancellation, reset the task, then re-plan |
| Skip progress tracking                | Update status → in_progress → completed with report                |
| Write verbose task-level reports      | Keep task reports concise; put details in the phase report instead |
| Run the full suite at every phase / after every edit | Run the **baseline once before Phase 1**, then targeted L2/L3 regression only at phase end |
| Test defensively "just in case" | Every test run must trace to an AC, a changed file, or a concrete failure |
| Re-run the same passing command | One run per scope per phase; re-run only after code changes (`--lf` / `-k` the fixed case) |
| Let delegatees run suites in parallel | Centralize phase-end testing in the orchestrator; tell delegatees "implement only, no suites" |
| Escalate to a full suite when a targeted test is unclear | Narrow to the failing case first; escalate L2→L3 with justification, and L3→L4 only after `ask_user` |
| Claim "all tests pass" with no evidence | Record the exact command + pass/fail/skip counts (baseline vs phase end) |
