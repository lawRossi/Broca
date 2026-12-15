---
name: create-tasks
version: "3.0.0"
description: "Turn a plan document into an executable task tree: refine coarse tasks into subtasks, add the verification method and baseline triple to every acceptance criterion, derive the DAG, parallel groups and critical path, and enforce regression coverage. Use AFTER `create-plan`, in a loop with `execute-tasks`."
---

# Create Tasks from a Plan Document

Read a plan document and create the executable task hierarchy in the Task Management Tool, **one
phase at a time**. This skill is where "how do I check it" and "what can run in parallel" are
decided — the plan deliberately leaves them open.

## Boundary (read this first)

- **I own the only decision of**: **granularity, verifiability and parallelisability** — how the work
  splits into executable units, how each acceptance criterion is actually checked and what its
  baseline is, who must run before whom, and what runs concurrently.
- **My input**: a `create-plan` plan document
- **My output**: a task tree — subtasks, per-AC `验证` (verification) + `基线` (baseline) +
  `L 级范围` (scope level), DAG / parallel groups / critical path, regression checklist.
- **I do NOT**: rewrite the goal or the approach; add entities the plan does not contain; weaken an
  AC; implement anything; build a compatibility path for historical plans.
- **Standards I reference (not redefine)**: AC shape and `→ G#` come from `create-plan`; the L0–L4
  test budget belongs to `execute-tasks`.


## The Complete Workflow

```
create-plan (skill)          → plans/*.md              
                               │
create-tasks (skill)         → create Master Task      (once)
                               │
             ┌──────────────────┴──────────────────┐
             ▼  per phase, in a loop              │
create-tasks │  → refine + create Phase N tasks     │
execute-tasks│  → implement Phase N                 │
             │    ⏸️ user review & approval          │
             └──────────────────┬──────────────────┘
                                ▼  next phase (after approval)...
```

## ⚠️ Core Rule: One Phase at a Time

**Never create tasks for all phases at once.** Per phase: create-tasks → execute-tasks →
⏸️ review → (user approves) → next phase. After presenting a phase's review report you must wait for
approval, unless the user explicitly said "continue without pausing" / "complete all phases".

## Core Principles

### 1. Traceable decomposition

Plan tasks are **coarse on purpose**. Your job is to make every AC verifiable and to order the work.
Split the plan task into sub tasks if necessary.

- `Task N.M` in the plan may be split into `Task N.M.1`, `Task N.M.2`, … (field: parent = the plan
  task's task).
- **Every AC of the plan task must be carried by at least one subtask — but one subtask routinely
  carries several ACs.** AC→subtask is many-to-many, never one-to-one. Narrowing an AC into several
  concrete assertions does **not** mean several subtasks. Carry the observable result **in its own
  words** — never paraphrase it into something weaker.
- **Never invent an entity the plan does not contain.** If a subtask needs a capability the plan does
  not mention, that is a plan defect → see §6, do not build it.
- **Cross-task dependencies from the plan may not be overturned**; you may only reorder *inside* a
  coarse task. A conflict between the plan's phase order and your DAG → write back to `create-plan`.

### 2. Refinement rules (what makes a good subtask)

**The unit is a coherent work session, not an assertion.** A subtask is what one person sits down,
finishes in one continuous stretch, self-tests and can report on.

- **Criterion**: one subtask = **one coherent change with one verifiable end state** (e.g. "`stores/`
  is split so that every file is ≤500 lines, and all 64 existing store assertions still pass"). That
  sentence may name **several files and several ACs** — normal, not a reason to split.
- **Legal seams**:
  1. **A genuinely separate failure surface** — the two parts each have their own criterion that can
     be demonstrated on its own or turned red on its own, and delivering one of them first already
     has value.
  2. **A real artefact-parallelism opportunity** — the two sets of files/modules do not overlap, and
     running them in parallel genuinely shortens the feedback loop (not "parallelisable in theory").
  3. **Asymmetric dependency** — A cannot start before B is done, and A alone is a deliverable
     milestone.
- **Illegal seams (hit one → merge, do not split)**:
  - The mechanical "one AC → one subtask" mapping; a high AC count is not a reason for more tasks.
  - "One file at a time" (splitting 3 oversized files ≠ 3 tasks).
  - A static micro-change under ~2h — one line of copy, one constant, a moved config value, a
    docs-only entry → fold it into the change it serves.
  - Chopping tasks up "so the parallel groups look good" or "so the critical-path ratio hits the
    target".
- **Counts (upper limits)**: one plan `Task N.M` splits into **≤5 subtasks** (default 1; 2–5 only when
  there is a genuine horizontal division of labour); a phase should have **≤20 executable subtasks**
  in principle. Exceeding a limit means **the plan's phase is not cut finely enough** — prefer writing
  back to `create-plan` to split the phase rather than cutting the task tree finer.
- **High cohesion**: a subtask touches **one concern**. Changing a schema and changing the UI that
  consumes it are different subtasks only if they meet a legal seam (usually seam 3) — otherwise one
  task that does both in order is better.
- **Low coupling**: subtasks interact **only through the contract the plan names** (API shape, data
  schema, shared type, config key, file path convention). A subtask may never rely on a sibling's
  internal implementation or on "the function Task 1.2.3 happened to write".

### 3. AC two-part form + the verification gate (hard gate)

Two layers own the two halves: the plan supplied `可观测结果` (observable result) + `→ G#`; this layer
adds `验证` (verification) and `基线` (baseline). In the task tree each AC becomes **one line with four
parts**, in this fixed order and with these fixed field names:

```
{可观测结果（照抄计划的表述，不放宽）} — 验证: {方法} — 基线: today {…} → after {…} → 不做的后果 {…} — → G{#} [/ F{#}] — L{0–4}
```

Reading the template: `可观测结果` = the observable result, copied from the plan without loosening it ·
`验证` = the verification method · `基线` = the baseline triple (today's state → the required state
after the change → the consequence of not making it) · `L{0–4}` = the test scope level.

- **`验证` — exactly one of three forms**:
  1. a **copy-pasteable command** (`pytest path::Class::test_x -q`, `curl -s … | jq .status`)
  2. a **named test case**, down to `::test_name` (a directory-level "the suite passes" is rejected)
  3. **numbered manual steps** with concrete inputs and the expected screen state
- **`基线` triple**: today's actual state → the state required after the change → what happens if the
  change is not made. `today ✅ → after ✅` is a **dormant AC** (no discriminating power): change the
  assertion, name a test case, or downgrade the AC to `[enabling]` and stop counting it as a guard.
- **Banned words** — if `验证` contains only these, the AC is not verifiable and **no task may be
  created from it**: `全量通过` / `lint 通过` / `覆盖率 X%` / `正常工作` (full suite passes / lint
  passes / coverage X% / works normally). Same for "check whether the page works".
- **The gate**: a plan AC that cannot be made verifiable means **stop and write back** (§6). Never
  create a task whose AC's `验证` is empty or a banned word.
- **`L 级范围`** (scope level) is a hint for the executor: `L0` static only · `L1` single case · `L2` the
  changed module's test file(s) · `L3` direct dependents · `L4` full suite (needs user approval). Default
  `L2`; use `L1` for a single-AC probe; only a plan-level mandate justifies `L4`. The meaning of the
  levels is owned by `execute-tasks`.

### 4. DAG, parallel groups, critical path

Derive the graph from **artefact read/write conflicts**, not from intuition:

1. List every subtask's **outputs** (files/modules/schema/config keys/interfaces it creates or
   changes) and its **inputs** (what it must read or consume).
2. Draw an edge `A → B` whenever B reads/consumes anything A writes, or both write the same artefact,
   or B's AC needs A's output to be observable.
3. Group subtasks with no path between them into **parallel groups** (`P1`, `P2`, … by topological
   order). Record the group in each subtask's `notes`/`details` and the group list in the phase parent
   task's `details`.
4. Compute the **critical path** (longest chain).
5. **Rules**:
   - **Parallelism is discovered, not manufactured.** Draw the edges first, then record whatever
     parallel groups fall out. A single import graph / one schema migration / one sequential migration
     script is **legitimately serial** — write the one-line reason into the phase `details` and stop.
     Never cut a task into pieces just to produce a parallel group.
   - **Do not chase a critical-path ratio.** Only revisit the cut if the critical path is long *and*
     you can name a real, unused artefact seam. Cutting finer to make the number look better is a
     defect, not a fix.
   - Dependencies are recorded as real `task_id`s, never as "the previous task".

### 5. Regression checklist (bug fixes and refactors)

Plans of type `bugfix` or `refactor` must produce, as tasks:

- a subtask whose output is a **specifically named regression test** for the behaviour being fixed or
  preserved, and
- that AC's `基线` must state **red before, green after** (`today ❌ (fails) → after ✅`, plus what
  happens if not fixed: the original defect returns silently).

A plan without such an AC → plan defect, write back (§6). "The full suite still passes" is not a
regression guard.

### 6. Plan-defect write-back (do not create tasks)

If any of the following is found, **create nothing for that item** and report back:

| Defect | Where it goes back | What you must say |
|---|---|---|
| An AC is undecidable (subjective, or unobservable from outside) | `create-plan` via the review list | which `Task N.M` / AC, and the observable rephrasing you suggest |
| An entity is mentioned in the plan but has no task | `create-plan` (IC-2 ①) | the entity, its source (goal clause / defect / material), and the task you suggest |
| The approach is infeasible as written | `create-plan` | the blocker, and whether it is a scope or a design problem |

**Forbidden**: rewriting a goal, adding a scope item, relaxing an AC threshold, or deciding a design
question yourself. You may propose — the user disposes.

## Task Naming Convention

```
{PlanName} / Phase {N}: {Phase Name}
{PlanName} / Task {N.M}: {Plan Task Name}
{PlanName} / Task {N.M}.{k}: {Subtask Name}
```

Examples: `blog-platform / Phase 1: Data Layer`, `blog-platform / Task 1.2: Schema & Migration`,
`blog-platform / Task 1.2.1: Write the posts table migration`.

## Workflow

### Phase 0: Read and Evaluate the Plan (once)

Locate the plan (`plans/{plan-name}.md` unless the user says otherwise) and read it **in full**.

**Required blocks (IC-1)** — if one is missing, do not improvise: report the missing block and ask
whether to continue with a reconstruction:

| Block | What you take from it |
|---|---|
| `概述` (overview) | goal, non-goals (each needs a task or an explicit inheritance note) |
| `目标契约` (goal contract) | `G1..Gn` + the end-to-end acceptance script |
| `风险与失效模式` (risks & failure modes) | each break path's intercept point and destination |
| `执行计划` (execution plan) | phases, phase demonstrable states, coarse tasks with 5 fields, `→ G#` ACs |
| `相关材料` / `总体方案` (materials / overall approach) | context for `details` |

**Split plans**: read the index **and the current phase's sub-plan in full** **and** `contracts.md`
when the phase touches a shared type/schema. Task fields live in the sub-plan — creating tasks from
the index alone means creating tasks from one-line summaries.

#### Critical evaluation (before creating anything)

- **Feasibility**: technically possible with the stated constraints?
- **Completeness**: does every `G#` clause and every non-goal have a carrier? 
- **Verifiability**: can every AC be given a `验证` + `基线` without changing its meaning?
- **Dependency honesty**: does any coarse task's dependency line contradict the phase order?

> Any issue that could lead to wrong tasks → resolve with the user (`ask_user`) or write back. Never
> create tasks from a plan you believe is broken.

### Step 1: Create the Master Task (once)

```json
{
    "action": "create",
    "name": "{PlanName}: {Plan Goal}",
    "description": "Master task for plan: plans/{plan-name}.md",
    "priority": "high",
    "details": "Plan: plans/{plan-name}.md\nGoals: {G1..Gn in one line each}\nPhases: {list}",
    "files": ["plans/{plan-name}.md"],
    "acceptance_criteria": [
        "Every G# is carried by at least one task AC and observable in the end-to-end acceptance task",
        "Every phase's demonstrable state was shown and approved",
        "No task was closed with an unmet, relaxed or empty verification method"
    ]
}
```

Save the returned `task_id` — it is the `parent_id` of all phase tasks.

### Step 2: Determine the Current Phase

```json
{ "action": "get_children", "task_id": "MASTER_TASK_ID" }
```

No phase tasks yet → Phase 1. Phase N `completed` → Phase N+1. User named a phase → that one.

### Step 3: Create This Phase's Parent Task

One parent per phase, carrying the phase's demonstrable state and the parallel-group plan:

```json
{
    "action": "create",
    "name": "{PlanName} / Phase {N}: {Phase Name}",
    "description": "Phase {N} of plan: plans/{plan-name}.md",
    "priority": "high",
    "parent_id": "MASTER_TASK_ID",
    "dependencies": ["PREVIOUS_PHASE_TASK_ID"],
    "details": "## Phase goal\n{…}\n\n## Demonstrable state at phase end\n{phase ACs from the plan}\n\n## Parallel groups\nP1: Task {N}.1, Task {N}.2\nP2: Task {N}.3 (after P1)\n\n## Critical path\n{chain}\n\n## Not parallelisable\n{reason, or 'n/a — ≥2 subtasks can overlap'}",
    "files": ["plans/{plan-name}.md"],
    "acceptance_criteria": ["{phase AC #1 from the plan}", "{phase AC #2}"]
}
```

### Step 4: Refine and Create This Phase's Subtasks

For each coarse `Task N.M` of the current phase: apply **§1–§3**, decide the subtask cut, then create
one task per subtask **in dependency order** (so real ids exist for `dependencies`).

```json
{
    "action": "create",
    "name": "{PlanName} / Task {N.M}.{k}: {Subtask Name}",
    "description": "Subtask {N.M}.{k} of Task {N.M} in Phase {N}; plan: plans/{plan-name}.md",
    "priority": "high",
    "parent_id": "PLAN_TASK_ID",
    "dependencies": ["SUBTASK_IDS_IT_MUST_WAIT_FOR"],
    "details": "## Goal\n{behaviour unlocked}\n\n## Key decisions (already made in the plan — do not re-decide)\n{…}\n\n## Output\n{artefact}\n\n## Contract it may rely on\n{API / schema / type / config key}\n\n## Parallel group\n{P{n}}\n\n## Plan reference\n- Task {N.M} in plans/{plan-name}.md (section: …)\n- Materials: {…}",
    "files": ["plans/{plan-name}.md", "{files it will touch, from the plan}"],
    "acceptance_criteria": [
        "{可观测结果} — 验证: {command / named case / numbered steps} — 基线: today {…} → after {…} → 不做的后果 {…} — → G1 / F1 — L2",
        "{可观测结果} — 验证: {…} — 基线: today {…} → after {…} → 不做的后果 {…} — → G2 — L1"
    ]
}
```

If the plan's coarse task needed no split, create it as `Task {N.M}` with the same field set and
`parent_id` = phase task. **This is the expected outcome for most coarse tasks.**

### Step 5: Verify This Phase's Completeness

```json
{ "action": "get_children", "task_id": "PHASE_TASK_ID" }
```

Cross-check against the plan, and fix before proceeding:

| Check | Pass condition |
|---|---|
| Traceability | every plan AC of this phase is carried by ≥1 subtask (several ACs per subtask is normal); no plan AC lost, none silently weakened |
| Task count | each plan `Task N.M` has **≤5** subtasks and the phase has **≤15** executable subtasks (soft — a written reason suffices to exceed); beyond that, prefer writing back to `create-plan` over cutting finer |
| No new entities | every subtask traces back to a plan task/AC — nothing invented |
| Verification gate | **no** AC has an empty `验证`, a banned word, or `today ✅ → after ✅` |
| Baseline triple | all three parts present on every AC |
| Dependencies | every dependency is a real `task_id`; no declared-but-unused dependency |
| Parallel groups | the phase's group list is in the phase `details`, or a one-line "inherently serial" reason for a single-artefact refactor |
| Critical path | recorded as information, not as a target |
| Regression | for `bugfix` / `refactor`: a named regression test subtask with red→green baseline |
| Naming | `{PlanName} / Task {N.M}.{k}` and correct `parent_id` |

Report the counts (subtasks created, plan ACs carried, parallel groups, critical-path length). Then
hand off to `execute-tasks` for this phase. **Do not create the next phase's tasks.**

## Handle Special Cases

- **Single-phase plan**: Steps 2–5 run once.
- **Coarse task that must not be split** (one atomic change): create it as one task; say in the phase
  details why its granularity is already minimal.
- **Coarse task whose work is one coherent stretch** (the common case): keep it as one task and carry
  all of its ACs on it. Do not split to "make the ACs line up".
- **A phase that would need >15 subtasks**: the *phase* is too coarse → write back to `create-plan`
  and ask for a phase split. Never produce a 20–30 task tree for one phase.
- **Parallel tasks with no dependency**: `"dependencies": []` plus the same parallel group label.
- **Re-creating a phase's tasks after the plan changed**: get the existing children, diff against the
  new plan, then ask the user — rebuild, merge, or skip. Never silently orphan subtasks.
- **Phase whose plan ACs cannot be verified**: write back (§6) and create nothing for that AC.

## Anti-Patterns

| Don't | Do instead |
|---|---|
| Copy plan ACs verbatim and call it done | Add `验证` + `基线` + `L 级` to each AC |
| Split a plan task into 6+ subtasks | ≤5 subtasks; if the work is one stretch, keep it as one task with all its ACs |
| One subtask per AC | Many-to-many: one subtask covering 3–5 ACs is normal |
| One subtask per file ("split the 3 oversized files" → 3 tasks) | One task that splits all three, verified by one ≤500-line gate |
| Give a one-line doc/CLI text/constant change its own task | Fold it into the change it serves |
| Cut tasks finer to manufacture a parallel group or hit a critical-path ratio | Record reality: serial is fine when there is one artefact seam |
| Create all phases at once | One phase, then execute, then come back |
| Write `验证: 全量通过` / `正常工作` | Name a command, a `::test`, or numbered steps — or write back |
| Invent subtasks the plan never implied | Trace every subtask to a plan task/AC, or write back |
| Re-decide the design while splitting | Splitting, verifying and sequencing are yours; design is not |
| Serialise a phase because it is easier | Derive edges from artefact conflicts; a 3+ subtask phase needs ≥2 parallel or a stated reason |
| Declare dependencies as "the previous task" | Real `task_id`s, checked with `get_children` / `get` |
| Skip the verification pass because it looks right | `get_children` + the Step 5 table, every phase |

Tool parameters (all actions and fields): `references/task_management_reference.md`.
