---
name: execute-tasks
version: "2.0.0"
description: "Execute the task tree produced by `create-tasks`."
---

# Execute Tasks

Execute the task tree that `create-tasks` built from a plan document.

## Boundary (read this first)

- **I own the only decision of**: **when and how wide to test**, and how evidence is presented — the
  L-level budget, the one-time baseline, the phase-end run, the phase report.
- **My input**: the task tree (IC-3) + the plan. Each AC already carries `验证` / `基线` /
  `L 级范围` / `→ G#`.
- **My output**: implemented work + a phase report (per-AC evidence, test evidence, **验证方法来源 /
  核验结果 / 覆盖的 G#**).
- **I do NOT**: change the plan or an AC; add requirements; design verification methods (I run the ones
  the task layer gave and block when they are unusable); run the full suite on my own initiative.
- **Standards I reference (not redefine)**: the AC field layout and banned-word list (`create-tasks`),
  the goal contract (`create-plan`). Canonical boundaries: `docs/skill-workflow-boundary.md`.


## The Complete Workflow

`create-plan → plans/*.md → create-tasks → task tree → execute-tasks (you): baseline → Phase N →
scoped tests → phase report → user review`.

## Core Principles

### 1. Own the quality — and the test budget

- No missing work items, no TODOs, no shortcuts away from the plan; if something cannot be done,
  report it instead of quietly narrowing it.
- **Testing is a budget, not a ritual.** One baseline, then the narrowest run that can prove an AC,
  then one phase-end run. Running the suite "to be safe" burns the wall clock, hides the signal, and
  masks which failure belongs to whom. The full suite is **opt-in only** (user request or plan
  mandate) — never self-authorized.

### 2. Plan anchoring — the plan and the task tree are the constitution

- Before each phase and each task, **re-read** the corresponding section (context may have been
  compressed away). An unclear description → `ask_user`; never fill in the blanks.
- A better approach → propose via `ask_user` and get approval **before** changing course.

### 3. Acceptance criteria are the only measure of done — verification method included

- A task is done when **all** its ACs are satisfied, each one checked with the method written into it.
- Never lower the bar to close a task. Never replace a named test with "it looks right".
- Blocked by a technical constraint → report; let the user decide whether the standard changes.
- **An AC whose verification method cannot run is not satisfied — it is blocked** (Step 0.5).

### 4. Evidence over assertion

Every claim in a report carries a command and real counts, or an explicit "not run, because…". Never
claim a test you did not run; never report a green you did not see; a red you cannot explain is not
"probably unrelated" — attribute it (Step 3).

## Parallel Execution Protocol

**Parallelism exists to increase efficiency, not to look busy.** Delegation costs the delegatee a
context load — delegate only when the parallel saving clearly exceeds it.

**1. Dependency gate**

A task is delegable only when **all** of its dependency ids are `completed` — verify with
`get_children` / `get` immediately before assigning. Never assign a task whose dependency is
`pending` / `in_progress` / `blocked`; never assume a dependency is "effectively done".

**2. Is delegation worth it?**

| Workload | Decision |
|---|---|
| Substantial (multi-file, new module, real logic) | ✅ delegate in parallel |
| Small but non-trivial (focused single-file change with real logic) | ⚠️ only to balance an otherwise idle agent |
| Tiny (one-line fix, rename, doc/status tweak) | ❌ do it yourself — context load exceeds the work |

**3. Balance the load**

Give each agent (including you) a roughly equal share; never pile the heavy tasks on one agent while
others idle; one substantial task (or a balanced bundle) per agent; cap the delegatees at what is
genuinely useful.

**4. Delegate with the right agent and the non-blocking mode**

Pick by task nature (`explorer` for search/investigation-heavy work). Always `communicate` with
`mode: "delegate"` — never `mode: "request"` (it blocks until the reply).


> **Testing stays centralised**: only the orchestrator runs the phase-end scoped regression (L2/L3),
> once per scope. Delegatees never run suites — otherwise a "parallel" phase silently runs the same
> scope N times.

**5. Don't duplicate; wait, and cancel with notice**

- Once assigned, a task is off your plate — never implement part of it "in parallel". Mark it
  `in_progress`; touch it again only when it returns completed or you cancel it.
- While it runs: do the tiny tasks, pre-anchor the next phase, monitor via task status and completion
  notifications. **Do not ping agents repeatedly**; intervene only with concrete evidence of a blocker
  they cannot solve.
- **Cancel** a delegation that shows no progress well beyond a plausible duration: `notify` the agent
  ("Cancellation: stop work on task {N.M.k} ({TASK_ID}) — do not continue; the task will be
  reassigned."), reset the task to `pending` clearing stale notes, then re-delegate or do it locally.

## Test Strategy

### 1. What to run is given, not invented

**The verification method and the scope of every AC come from the task layer** (`验证` + `L 级范围`,
written by `create-tasks`). This skill decides only *when* and *how wide*. If the task tree does not
tell you what to run for a change, that is a landing-layer defect: use the task's `L 级范围` as given
or block (Step 0.5) — do not re-derive a mapping of your own.

### 2. L-levels

| Level | Scope | When |
|:--:|---|---|
| **L0** | no tests — static checks only (typecheck / lint / import smoke) | docs, comments, config, non-executable assets |
| **L1** | a single case (`pytest path::Class::test`, `vitest run -t "name"`) | proving one AC / one fix |
| **L2** | the changed module's test file(s) | **default phase-end scope** |
| **L3** | direct dependents (tests importing the changed module; contract/integration tests of a changed public interface) | a shared util, public API, schema or config semantic changed |
| **L4** | full suite | **only** with explicit user approval or a plan mandate |

Escalate L2 → L3 only when a public interface / shared util / schema / default config changed, or a
failure's cause is unclear. L3 → L4 only after `ask_user` approval, stating why L3 was insufficient.

### 3. When tests may run

| Moment | Allowed | Forbidden |
|---|---|---|
| Before Phase 1 | ✅ scoped baseline **once** + the Step 0.5 gate | ❌ full suite |
| During task execution | ✅ **L1 only**, when an AC needs observed behaviour | ❌ suite/package-wide runs; ❌ re-running with no code change |
| Phase end (Steps 3–4) | ✅ **L2** (+L3 if justified), once per scope | ❌ full suite; ❌ repeating the same command |
| After fixing a review issue | ✅ the narrowest case covering the fix (`--lf` / `-k`) | ❌ restarting the ladder |
| Final delivery | ✅ as the user instructs | ❌ assuming "the end" means the full suite |

Hard rules: **one run per scope per phase**; every invocation traces to an AC, a changed file or a
concrete failure; no "just in case" runs; diagnose by reproducing the single failing case, fix, re-run
**that file**; a phase-end scoped run should take seconds to a minute (minutes ⇒ the scope is wrong);
**record the command, not just the verdict** — "all tests pass" without command and counts is
unverifiable and will be rejected in review; tests this plan adds are automatically in the phase-end
scope.

## Execution Workflow

| Step | What |
|:--:|---|
| 0 | Baseline (once) — scoped test baseline |
| 0.5 | Verification gate — every AC's method run once, today recorded; unusable → **BLOCK** |
| 1 | Phase anchor — re-read plan + task tree, compute the ready set |
| 2 | Task loop — implement → verify per AC → concise task report |
| 3 | Phase self-check — phase + task ACs, one L2 run, attribute every failure |
| 4 | Integration check — contracts, dependents, collateral change |
| 5 | Phase report + review — detailed report, then wait for approval |

### Step 0: Baseline (once, before Phase 1)

Run **only once**, scoped to the areas this plan touches (derived from the tasks' `L 级范围` and the
affected modules). Write `plans/reports/execution/{plan-name}-test-baseline.md`:

```
# {Plan} — Test Baseline
- Command: `pytest tests/test_foo.py tests/test_bar.py -q`
- Result: 42 passed, 1 failed, 2 skipped (2.3s)
- Pre-existing failures (NOT caused by this plan): `test_bar.py::test_x` — reason: …
- Scope rationale: tasks touch `broca/foo.py` → `test_foo.py`
- Full suite: ❌ not run (out of scope; needs user approval)
```

Baseline failures are **expected state**, not your regressions — carry the list into every phase
report. No derivable scope (greenfield module)? Record `baseline: none — tests are created in Phase {N}`.
Never re-run the baseline "to re-check". Resuming mid-plan (Phase K > 1)? Still take it **once**, scoped
to the remaining phases.

### Step 0.5: Verification-method gate (once, before implementing)

For **every AC in the task tree** (all phases, not just the current one), run its `验证` once on the
baseline and record what it yields **today**. Append the table to the baseline file:

```markdown
## Verification Method Check (Step 0.5)

| AC | 验证方法 | today 结果 | 判定 |
|----|---------|-----------|------|
| Task 2.3.1 AC#2 | `pytest tests/test_export.py::test_xlsx_pagination` | 不存在该用例 | ❌ 引用不存在 → BLOCK |
| Task 3.1.2 AC#4 | 手工 3 步（表单页…） | 可执行，字段组缺失 | ✅ today ❌ → after ✅ |
```

Judgement rules:

| today | after | Verdict |
|:--:|:--:|---|
| ❌ | ✅ | ✅ has discriminating power (the expected shape, including "red before green after") |
| ✅ | ✅ | ❌ **永远绿** — no discriminating power |
| ❌ | ❌ (nothing in the plan turns it green) | ❌ **不可执行 / 不可达** |

Also block on: the command **cannot run** (missing tool, wrong path, permission), and the referenced
artefact **does not exist** (test file / case / screen / endpoint).

**Blocking action — do not proceed past it:**

1. Mark the affected task(s) `blocked` with the category in the note (`永远绿` / `不可执行` / `引用不存在`).
2. Stop implementing that task (the phase may continue with tasks whose methods passed).
3. Report the table rows and two options: **退回 `create-tasks` 补验证方法** or **调整该 AC** — you
   cannot edit the AC yourself.
4. Never weaken the AC to unblock, and never substitute a "reasonable" method of your own.

> This gate is the first real verification of the whole workflow: a plan layer that no longer writes
> commands means this is where an unusable verification method is first caught. Expect it to find
> something on the first few runs.

### Step 1: Phase Anchor

At the start of each phase, **re-read** the plan section and the task tree for this phase:

- the phase goal and its **demonstrable state** (phase ACs);
- each subtask's fields: 目标 / 关键决策 / 产出物 / 依赖 / ACs (`可观测结果` + `验证` + `基线` + `L 级`);
- the phase task's `details`: **parallel groups**, critical path, "not parallelisable" reason;
- the **ready set**: subtasks with no dependencies or all deps completed.

Confirm nothing is missed, and scan once for **plan entities with no task** — a cheap cross-check of the
review's closure list: if you find one, report it, don't build it. Split plans: read the index for `G#`,
this phase's sub-plan in full for task details, and `contracts.md` when a shared type is touched.

### Step 2: Task Execution Loop

**Discover**: tasks are named `{PlanName} / Phase {N}: …` and `{PlanName} / Task {N.M}.{k}: …` —
find them with `{ "action": "search", "query": "{PlanName}" }` or
`{ "action": "get_children", "task_id": "MASTER_TASK_ID" }`.

**Select the next task(s)**: status `pending` → all dependency ids `completed` → higher priority →
lower task number as tiebreaker. Then apply the Parallel Execution Protocol (drop unmet deps, do tiny
tasks locally, balance, delegate non-blocking, never re-do delegated work).

**Anchor**: re-read the task's goal, key decisions, output and ACs. Be crystal clear what "done" means.

**Implement**: follow the plan's key decisions strictly; after each logical block check against the
ACs ("am I moving toward satisfying this criterion?"); a situation the plan does not cover →
`ask_user`, never decide alone; no scope creep.

**Task-level verification**: check **each AC with the method written in it** — the named test, the
command, or the numbered steps with their expected observations. Capped at **L1**; the baseline and the
phase-end run cover the rest. A method that passed Step 0.5 but now cannot run → block and report;
never improvise a replacement.

**Task report** — concise, details go to the phase report:

```json
{
    "action": "update",
    "task_id": "TASK_ID",
    "status": "completed",
    "report": "Done: {summary}. ACs: {each AC → the method used → pass/blocked}. Tests: {L1 command + counts, or 'none — no runtime AC' / 'deferred to phase end'}."
}
```

Never claim a test you did not run. `todo_management` is a good way to trace the loop.

### Step 3: Phase Self-Check

After all tasks in the phase:

- Verify **every phase-level AC** (the demonstrable state) and **every task-level AC**, one by one.
- Check for **missing tasks** (against the plan) and for **extra functionality** (nothing unasked).
- **Run the phase-end scoped test exactly once**: L2 from this phase's changed files (L3 only per
  Test Strategy §2), diff against the baseline. No full suite. No second run "to confirm".
- **Attribute every failure**: new → your regression, fix it; in the baseline list → pre-existing,
  note it and move on.

> The question: *"does everything this phase requires exist, and does it work?"* — answered with a
> named command and counts, not "looks fine".

### Step 4: Integration Check

- Does the new code integrate with the existing code? Are APIs backward compatible? (A **changed
  public interface** triggers L3 — the direct dependents, still not the full suite.)
- Do the **affected** existing tests still pass? "Affected" is the task layer's `L 级范围`; reuse the
  Step 3 run and add a command only if L3 was newly triggered here.
- Anything touched outside the plan's scope? Collateral change means **widen the analysis**, not run
  the full suite.

### Step 5: Phase Report + Review

Write a detailed report to `plans/reports/execution/{plan-name}-phase-{N}.md` using the template below
(deviation notes, AC-by-AC outcomes, the **Test Evidence** block and the **verification provenance**
fields), then present it:

- **Default**: give the user the report path, mention `review_execution` for report review, then **stop
  and wait**. Never be verbose — the report holds the details.
- **Auto-review, only if the user asks**: delegate to `assistant` with `mode: "delegate"` — "review
  execution report: {path}. Also verify the Test Evidence block (scoped commands with real counts;
  every full-suite run must be user-approved) and the Step 0.5 gate results."

> ⚠️ **Do not auto-proceed to the next phase.** Wait for the review result. Proceed only when the user
> says "proceed" / "continue all phases" (phase reports are still required for each).

Outcomes: ✅ pass → next phase (Step 1) · ❌ issues → fix each, update the report, re-submit · 🏁 "complete
all phases" → continue without the per-phase pause.

## Deviation Handling

Any inconsistency between plan and reality is handled immediately, never "assumed fine".

| Deviation | Handling |
|---|---|
| Ambiguity | `ask_user`: "the plan says XXX, I read it as YYY — correct?" |
| Technical blocker | `ask_user`: "XXX hits YYY. A (impact…) or B (impact…)?" |
| Better approach found | `ask_user`: "XXX could be YYY (benefit…, risk…). Adjust?" |
| Verification method unusable (Step 0.5) | block + report `永远绿` / `不可执行` / `引用不存在`; the user chooses 退回 `create-tasks` or 调整 AC |
| **Subtask deviates from the plan** (merged / split further / dropped) | report what changed and why, get confirmation before continuing |

**Subtask deviation is the case easiest to overlook**: merging two subtasks, splitting one further or
dropping one looks "local", but it changes what the plan's AC coverage means. Report it, get
confirmation, record it in the report's Deviations section.

> When in doubt, `ask_user`. Better to ask before moving than to discover the wrong direction after.

## Phase Report Template

```markdown
# {Plan Title} — Phase {N}: {Phase Name} — Execution Report

## Overview
| Item | Content |
|---|---|
| Plan File / Phase | {plan path} · Phase {N}: {Phase Name} |
| Status | ✅ Pass / ⚠️ Partial / ❌ Fail |

## Plan Anchor Confirmation
- [ ] Re-read the plan section and the task tree for this phase before starting
- [ ] Phase demonstrable state and every task AC confirmed

## Task Completion
| Task | Status | ACs (from task tree) | Actual result | 验证方法来源 | 核验结果（Step 0.5） | 覆盖的 G# | Deviation |
|:--:|:--:|---|---|---|---|---|---|
| Task {N}.{M}.{k}: {Name} | ✅/⚠️/❌ | {AC list} | {how each was met, with evidence} | {named case / command / numbered steps, as written in the AC} | {today ❌ → after ✅ / 永远绿 → blocked} | {G1, G2} | {if any} |

> ✅ all ACs met · ⚠️ partial (reported) · ❌ not completed. Every row needs all three provenance
> columns — they are what makes "the goal is covered" checkable after the fact.

## Test Evidence
| Item | Content |
|---|---|
| Baseline file / command | `…/{plan-name}-test-baseline.md` · `{command}` |
| Baseline / phase-end result | {N} passed / {M} failed / {K} skipped → {N} / {M} / {K} |
| Scope level / rationale | L0–L4 (justify L3+) · changed files → the `L 级范围` from the task layer |
| Delta vs baseline | {no new failures / regressions introduced & fixed} |
| Pre-existing failures carried over | {list or none} |
| Full suite run | ❌ not run (default) — or ✅ run, reason: {user approval / plan mandate} |

## Deviations
{per deviation: what, why, user approval; include merged/split/dropped subtasks}

## Quality Checklist
- [ ] All phase ACs satisfied (demonstrable state shown)
- [ ] All task ACs satisfied, each with the verification method written in it
- [ ] Step 0.5 gate run for every AC; nothing left unblocked
- [ ] No missing tasks; no extra functionality
- [ ] Phase-end scoped tests run **once**; every failure attributed; no unapproved full suite
- [ ] Conventions followed; compatible with existing work
```
