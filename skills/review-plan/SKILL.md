---
name: review-plan
version: "2.0.0"
description: "Review a plan before execution. Use this skill when asked to review a plan."
---

# Review Plan

Review a plan **before execution begins** — would executing it actually deliver the user's goal, and is anything it mentions still unowned?

## ⚠️ Core Constraint

**You only review the plan. You must NOT execute any plan step or modify any implementation file.**
- Do not create tests, or edit project files
- Do not change system state
- Your sole output is a review report

Reading files, running `grep` / `wc` / `git`-read-only commands, and running `pytest --collect-only` **to verify a plan's claims** is required, not forbidden — see Step 2.

## Core Principles

### 1. Pre-Execution Review

```
User Input → create-plan → plans/*.md (+ plans/{topic}/phase-*.md) → review-plan (you are here) → create-tasks → execute-tasks
```

Catching issues here saves an entire execution cycle, so look hard rather than fast.

### 2. 10-Dimension Framework (0–9)

**Dimension 0 is numbered zero on purpose: it is checked first and can veto a plan on its own; Dimension 9 runs second, because a plan can be perfectly goal-shaped and still silently drop half of what it mentioned.**

| # | Dimension | Core Question |
|:-:|-----------|---------------|
| 0 | 🏁 **Goal Attainment** | If every AC turns green, will the user's problem actually be solved? Or can they all pass while the goal stays unmet? |
| 9 | 🕳️ **Coverage Closure** | Everything the plan *mentions* (goal clauses, "must fix" defects, script steps, reference-implementation features, coding rules) — does each have a task and an AC, or an explicit non-goal? |
| 1 | 📋 **Completeness** | All required sections present, including dependencies and parallelism annotations? |
| 2 | 🔍 **Clarity** | Unambiguous to whoever executes it? |
| 3 | 🎯 **AC Quality** | Is each AC decidable and discriminating — is the ruler itself accurate, and does it measure something today? |
| 4 | 🏗️ **Feasibility** | Technically achievable with the stated constraints and resources? |
| 5 | 🔗 **Cohesion & Coupling** | One concern per phase, tasks self-contained, graph optimized for parallelism? |
| 6 | ⚠️ **Risk Identification** | Risks named with actionable mitigations, and does each risk have an owner task? |
| 7 | ⚖️ **Proportionality** | Detail level matches complexity; file layout matches plan size (single file unless genuinely huge)? |
| 8 | ✅ **Internal Consistency** | No contradictions; dependencies match the parallelism diagram; split plans have no cross-file drift? |

**Run order: 0 → 9 → 1–8.** Dimensions 0 and 9 are the two that catch "the plan looks complete but isn't"; the other eight only judge craft.

### 3. Constructive, Actionable Feedback

Every issue needs **Location** (phase/task/section), **Severity** (Critical / Major / Minor), **Evidence** (the command + output, or `path:line` + quote that proves it), and **Suggestion** (how to fix it). A finding the user can't act on is noise; a finding without evidence is a guess.

### 4. Review Discipline: Miss No Defect, Raise No False Alarm (Evidence & Coverage)

Two failure modes of the reviewer itself:

| Failure | Symptom | Discipline |
|---|---|---|
| **Missed finding** | Only layout and wording problems were reported; nobody found "a whole block of functionality has no owner", "the fields don't match the reference implementation", "the defect listed as must-fix was only half fixed" — these are not "is the plan written well" but "does anyone do it" | You must run the **Dimension 9 entity enumeration** first (mechanical scan, not inspiration), then judge subjectively. Stopping after 3 findings = the enumeration was never run |
| **False alarm** | Asserting from memory that "the same anti-pattern exists elsewhere" without looking; the suggestion itself is infeasible (e.g. asking a static gate to verify runtime behavior); the previous round's reviewer was wrong and the plan author was right | Every Critical/Major must carry **a verification command you actually ran and its output**; anything uncertain is marked `⚠️ Unverified` and may never be written up as Critical |

Two more hard rules:

- **Never assume something is "already verified"**: the plan says "verified that `App.register_theme` exists" — you still spot-check it (at least 15 `path:line` references, and **all** quantitative claims).
- **Never trust the author's self-assessment**: on Round 2, re-verify each previous finding's fix independently, and **specifically re-check whether the revision introduced new contradictions**.

## Input

The plan file path (e.g. `plans/my-plan.md`); if absent, search `plans/`. If the file is an **index** (it links to `plans/{topic}/phase-*.md`), the input is the whole set: index + every sub-plan + any `contracts.md`.

## Workflow

### Step 1: Read and Parse

```markdown
# {Plan Title}
## 概述               → goal, context, constraints, non-goals
## 目标契约           → G1..Gn observable behaviors + end-to-end acceptance script
## 目标覆盖矩阵       → G# → guarding AC (bidirectional)
## 重点与失效模式     → per-G failure modes + intercepting AC   (create-plan v2+)
## 交付闭环表         → entity → task → AC                     (create-plan v2+)
## 相关材料 / 总体方案
## 执行计划
  ### Phase N        → phase goal + phase ACs + 并行执行图
    #### Task N.M    → 目标, 依赖, 步骤, 预期产出, 验收标准
  ### Task {末尾}    → end-to-end goal acceptance (ACs = G#)
## 风险与应对 / 执行记录 / 未解决的问题
```

- `并行执行图` is optional when a phase has ≤2 tasks.
- `目标契约` / `覆盖矩阵` / `重点与失效模式` / `交付闭环表` come from `create-plan` v2+. If a section is absent, don't fail immediately — **reconstruct it yourself** (goal contract from the overview + the user's original ask; failure-mode ledger from your own Dimension 0f list; closure table from your own Dimension 9 enumeration), run those dimensions against your reconstruction, and report the missing section as a finding.
- **Split plans**: read the index **and every sub-plan and `contracts.md`**, in full. Reading only the index is the single most common way a review turns into a missed finding — task steps and phase ACs live in the sub-plans.
- **Declare your read inventory** at the top of the report: files read + line counts (`wc -l`). If you skipped anything (e.g. a 1000-line appendix), say so — an undeclared skip is indistinguishable from an oversight.

### Step 2: Mandatory Verification Runs

Do this **before** forming opinions.

| # | What to verify | How to run it | Record |
|:-:|---|---|---|
| 1 | The baseline of every **command / grep / test**-type AC | Execute it exactly as written | Two columns `today → required after the change`. Green already today = **no discriminating power** (Dim 3 Major); never green no matter what = **unreachable** (Dim 3 Major) |
| 2 | **All** quantitative claims (line counts, file counts, hit counts, field counts, component counts) | `wc -l` / `grep -c` / `ls` | Any mismatch is recorded as Major on the spot (material credibility) |
| 3 | ≥15 `path:line` references (sampled, covering every phase) | Open the file and locate | Missing or wrong line number → Major |
| 4 | Whether the **verification location** each AC claims actually exists (e.g. the section referenced by "see the execution log", the named test file / case) | `ls` / `grep -n` / `pytest --collect-only -q \| grep name` | Doesn't exist → Major (an unverifiable AC is equivalent to no AC) |
| 5 | Factual APIs / endpoints / dependency versions the plan cites | Read the source / `grep` | Doesn't exist → Critical (Dim 4) |
| 6 | Dim 9 entity enumeration (see that dimension) | See below | Produce the three columns "entity → task → AC" |

> Rule: **every Critical / Major in the report needs an Evidence column** holding the real output of one of the rows above (command + key fragment). A finding you cannot back with evidence is downgraded to `⚠️ Unverified` rather than Critical.

### Step 3: Evaluate Each Dimension

#### Dimension 0: 🏁 Goal Attainment

**This is the gate.** Every other dimension asks "is this plan well made?" This one asks what the user cares about: **"once it is executed, has the user's problem gone away?"**

A plan can score 5 stars on Dimensions 1–9 and still fail here; do not let good formatting talk you out of this check.

##### 0a. Is the goal contract observable?

Does the goal appear as numbered `G#` behaviors, each with trigger condition + observable result + judgement method?

| Situation | Severity |
|------|:------:|
| The goal is only a restatement of the user's own words (e.g. "implement the file-storage migration") → nothing downstream can verify it | **Critical** |
| `G#`s exist but are described with adjectives instead of observable results | **Major** |
| The scope is vague and there are no non-goals | **Minor** |

**Goal count**: **≤5 `G#` by default**; only genuinely large plans (multiple subsystems, multiple clients, cross-service) may exceed it, and must justify why.

- `G#` count approaching task count → **Major**: the goals are a paraphrase of the task list, the coverage matrix degenerates into "one task, one goal", and neither the deliverable nor the holes are visible
- Several `G#`s that can obviously be merged (different sides of one user flow) → **Minor**; suggest merging and re-checking coverage
- A huge plan (5 services, 3 clients) with 6–8 `G#`s that each have their own acceptance scenario → reasonable; do not force-merge just to hit a number

##### 0b. AC shape audit (implementation-shaped vs goal-shaped)

Every AC gets one question: **could this AC pass while the goal stays broken?** If yes, it is implementation-shaped no matter how precise it reads.

> Signal words (in the plan's own language): `已删除` / `已新增` / `已创建` / `已实现` / `存在` / `返回空` / `无 import` / `无引用` / `已注册` / `全量通过` / `lint 通过` / `覆盖率 X%` — i.e. deleted / added / created / implemented / exists / returns nothing / no imports / no references / registered / full suite passes / lint passes / coverage X%.

Implementation-shaped ACs are fine as **enablers** if labeled and if goal-shaped ACs exist elsewhere. They are not acceptable as the *only* evidence of goal attainment: a plan whose entire AC set is implementation-shaped → **Critical**, even if all 40 are precise.

Worked example (migrating file uploads from local disk to object storage):

| AC | Verdict |
|---|---|
| `app/storage/local.py` has been deleted | implementation-shaped — passes the moment `rm -rf` runs |
| `grep -r "local_storage" src/` returns nothing | implementation-shaped — verifies cleanup, not capability |
| The full test suite passes | implementation-shaped — it was green before the change too, so no discriminating power |
| *(missing)* after a 20MB upload, the content can be fetched back byte-identical | goal-shaped — the only AC that could catch the failure |

Report it as: **"All N ACs are implementation-shaped: deleting the entire implementation layer still passes, while the goal (large uploads still work) has no guard."**

##### 0c. Bidirectional coverage: G# ↔ AC

- **Every `G#` is guarded by at least one AC**, otherwise it is a "silently dropped requirement" (not built, or built and never verified)
- **Every AC traces back to some `G#`**, otherwise it is an "orphan AC" (verifying something unrelated to the goal)

No coverage matrix? Build it yourself. Then run the **inversion**: for each `G#`, name the AC that would go red if that behavior broke. Can't name one → **Critical**.

##### 0d. Is there an end-to-end acceptance?

Is there a final task whose ACs *are* the goal behaviors and which depends on all implementation tasks?

| Situation | Severity |
|------|:------:|
| No end-to-end acceptance at all → "done" only means "the task list is empty" | **Major** (**Critical** for multi-phase / cross-component plans) |
| It exists, but its ACs are only a restatement of task ACs → no added discriminating power | **Major** |
| Its ACs *are* the `G#`s and it really walks the user scenario | ✅ |

##### 0e. Green-but-unmet red team (the core check)

Actively construct failure paths: **"list every concrete path where all ACs go green but the goal still fails."** Then ask whether any AC catches each one. The seams ACs habitually miss:

| Seam | Typical miss |
|---|---|
| Integration | Every part's ACs are green, but A's output is never really consumed by B |
| Platform differences | Verified on web only; desktop / mobile / CLI wiring unverified |
| Boundaries / empty data | Only the happy path; first use, empty list, over-long input unverified |
| Behavioral equivalence | After the refactor "all the symbols are there", but the behavior changed |
| Migration / existing data | The new logic is right, but old data was never migrated or is unreadable after migration |
| Concurrency / timing | Single path correct, wrong when interleaved |
| Rollback | The success path is verified; the intermediate state of a failed rollback is not |
| User-visible interaction | The data is right, but clicking the button does nothing / the copy is wrong |

**Constructing one concrete path with no intercepting AC is one Critical** — and you must name the AC that is missing, not merely describe the gap.

**Quota**: ≥3 for simple plans; ≥5 for multi-phase / cross-component / refactor-containing plans. **If you cannot construct a single one you must explain why** (e.g. "single function + a complete existing regression suite"), and the explanation must be concrete; "looks fine" is not accepted.

##### 0f. Risk-coverage audit (do the ACs guard the risky part?)

0e asks "could everything go green while the goal fails"; 0f asks a more upstream question: **did the plan grow its ACs on the three-to-five places where this goal breaks most easily?** This is the defect class reviewers most easily let through: each AC looks fine on its own.

**Method (do not reuse the plan's own list)**: for each `G#`, **independently** write down the 2–3 paths you believe are most likely to break (method: open the real code and look at which layers this goal's implementation spans — content layer / wiring layer / scope / entry point / timing / degradation / existing interactions), **then** open the plan and see whether its ACs cover them. Then compare with the plan's own `## 重点与失效模式` table (if present).

| Check | Criterion | Severity |
|------|------|:------:|
| Content layer vs container layer | For rendering / interaction goals, do all ACs stop at "message arrived, component created, event emitted"? | **Critical** (the goal is guarded for "arrival" only; the content can be largely unimplemented and still go green) |
| Set completeness | For "align with / equivalent to X" goals, is the AC **set equivalence** rather than "edit one element and round-trip it"? | **Critical** (omitting a whole group of fields/panels also passes) |
| Entry authenticity | Do all ACs bypass the real entry point (constructor calls / `python -m` / calling the handler directly)? | **Major** (green even when the entry point was never wired) |
| Scope coverage | Is every item of the goal's declared scope (all pages / all clients / all strategies / all formats) covered by some AC? | **Major** (the goal says "three formats", the ACs run one) |
| Timing / intermediate state | Are there ACs for streaming, switching, reloading, after-undo? | **Major** |
| Regression of existing interactions | Do the existing interactions touched by this change have regression ACs (not "the full test suite passes")? | **Major** |
| Degradation / empty state | Are there ACs for backend unreachable, empty list, first use? | **Minor–Major** |

**The plan has no `## 重点与失效模式` table** → **Major**: it means the ACs grew out of the implementation structure, not out of risk.

**Output**: the report must contain a table "goal → the most fatal failure mode I listed → does the plan's AC intercept it / which one is missing". **That table is the most valuable part of this review.**

##### 0g. Independence of phase ACs

Is a phase AC equal to the union of its task ACs? If so it necessarily turns green with the tasks, which means it verifies nothing → **Major**. A phase AC should describe a *demonstrable state* ("at the end of Phase 2, `POST /api/orders` creates an order and returns 201, reproducible with this curl").

##### Boundary with Dimension 3

Dimension 0 asks **"is this ruler measuring the right thing"**; Dimension 3 asks **"is the ruler itself accurate"**. Report each issue in only one of the two places to avoid double counting.

#### Dimension 9: 🕳️ Coverage Closure (missed-item audit)

**This is the dimension reviewers most easily miss, because it does not rely on inspiration — it relies on mechanical enumeration.** Its findings are not "is the plan written well" but "does anyone do it": mentioned in the body, yet with no task or no AC (two config panels, a list-filter parameter the server had always supported, dialogs left without regression ACs, a "must fix" defect only half fixed). Run the scan before judging subjectively.

##### Enumeration algorithm (run every row; none may be skipped)

| # | Scan source | What to extract | If missed |
|:-:|---|---|:--:|
| 1 | The user's own words in the overview's goal | **Every** demand clause of the user ("modularize" counts as one too, even if it is a "non-functional" goal) | **Critical** |
| 2 | **Every clause** of every `G#` | "CSV / XLSX / PDF" = 3 entities; "list + start/stop + error report" = 3 behaviors; "(left / middle / right)" = 3 regions | **Critical** |
| 3 | "Defects, inconsistencies, must fix as well, differs from X" in background / constraints | Each defect = one entity; check whether the task **really fixes it completely** (not half of it) | **Critical** |
| 4 | Every step of the end-to-end acceptance script | Every step must be carried by some `G#` AC | **Major** |
| 5 | The reference implementation in the materials | "Align with X" → X's list of fields / panels / interactions / empty states / error states, checked item by item | **Critical** (user-visible) / Minor (internal) |
| 6 | Every non-goal | Does it have a reason, does it have an inheritance plan | **Minor** |
| 7 | Every coding rule / architectural convention | Has a gate, or is explicitly marked "checked manually" | **Major** (claiming a gate that does not exist) |
| 8 | The "response" of every risk row | Is there a task that carries it | **Minor** (Major for high-impact risks) |
| 9 | Reverse check of task ACs | Does each AC serve some entity (an orphan AC = noise or a missed goal) | **Minor** |

##### Criteria

- If the plan says **"must / also needs fixing / align / equivalent / consistent with X"** and the corresponding task column is empty → **Critical**: this is a broken "mentioning is committing" contract; readers take it as already scheduled.
- **Do not let a "non-goal" gloss over it**: for anything claimed out of scope, check whether it is actually a real user demand (present in the user's own words yet written as a non-goal → **Critical**); it only qualifies when the reason is concrete and the scope explicit.
- When the plan ships its own closure table: **rebuild it independently and compare row by row**. The author's table says ✅ while the task does not exist, or a status is wrong → **Major** (the "distorted self-certification" case from Dim 8).

##### Output (must be in the report)

| Entity | Source | Task in the plan | AC in the plan | Review conclusion |
|---|---|---|:-:|---|
| {…} | G1 clause / background defect ③ / script step 7 / material X | Task 2.8 / **none** | AC#1–3 / — | ✅ / ❌ Missing / ⚠️ Only the main path |

One `❌ Missing` row is one Critical or Major — and it goes straight into the Issue Summary at that severity, not just into the body text.

**Scoring**: per the general rule (Critical −2 / Major −1 / Minor −0.5, floor 1 star). With ≥2 Critical misses it is 1 star outright and triggers a veto.

#### Dimension 1: 📋 Completeness

| Section / element | Must contain | If missing |
|-------------|----------|:------:|
| Overview | goal, background, constraints, non-goals | Major |
| Goal contract | `G#` (trigger + observable result + judgement method), end-to-end acceptance script | Major (fall back to the Dimension 0 reconstruction) |
| Goal coverage matrix | the ACs guarding each `G#`, no dangling G, no orphan AC | Major |
| Failure-mode ledger | ≥2 failure modes per `G#` + interception destination | Major (see 0f: the ACs may have grown out of the implementation structure) |
| Delivery closure table | entity → task → AC, missing count 0 | Major (see Dimension 9) |
| End-to-end acceptance task | depends on all implementation tasks, ACs come from `G#` | Major |
| Materials | locatable references (file path / link / mockup); quantitative claims carry verification commands | Minor–Major (by complexity) |
| Overall approach | technology choices, key decisions, why they make the goal attainable | Major |
| Execution plan | at least one phase with tasks, the phase has ACs | Critical |
| Task fields | goal, steps, expected output, **dependencies**, ACs | Major |
| Parallel execution graph | required whenever a phase has 3+ tasks | Minor–Major |
| Execution log | must exist whenever any AC says "see the execution log"; spike conclusions / Go-No-Go have a landing spot | Major (a non-existent verification location = an unverifiable AC) |
| Risks & mitigations / open questions | the tables exist (the latter ideally empty) | Minor |
| **Multi-file plans** | the index holds the only `G#` definition + coverage matrix + task index table + sub-plan links; each sub-plan holds all fields of its phase's tasks; `contracts.md` exists (when cross-phase contracts exist) | Critical (a missing sub-plan = that phase is not executable) / Major (index missing the task index table) |

#### Dimension 2: 🔍 Clarity

| Check | Failing signal |
|------|-----------|
| Phase goal nameable | the name needs "and" ("data layer and API") |
| Steps followable | the executor has to guess "which file / which endpoint" |
| No vague wording | "appropriate / reasonable / as needed / complete" appears with no definition |
| References concrete | "the relevant module" with no path, function name or endpoint |
| Dependencies unambiguous | "the previous task" instead of a precise task ID |
| Two people reproduce the same result | two descriptions contradict each other |

#### Dimension 3: 🎯 AC Quality

> Whether it measures *the right target* is Dimension 0's job; here we only judge whether the AC itself is well written. **Do not repeat Dimension 0's findings here.**

| Check | Criterion | Failing |
|------|------|--------|
| **S**pecific | the concrete behavior and boundary to verify is defined | "registration works" |
| **M**easurable | objectively measurable (numbers, status codes, fields) | "performance is good" |
| **A**chievable | matches resources / time | a two-week project demanding "supports a billion users" |
| **R**elevant | points straight at the behavior this task delivers | a Python backend task demanding "all code is TS" |
| **T**estable | executable / observable, no subjective judgement | "the experience is smooth" |

**Additional per-AC checks:**

- **Verification method stated**: `— Verify: …` must be a copy-pasteable command, a *named* test case (down to `::test_name`; a directory-level "everything passes" is not accepted), or numbered manual steps. "Check whether the page works" is not a verification method.
- **Mutation check / discriminating power**: does it go red when this change is reverted? **And** — per the Step 2 baseline runs — is it already green today? Green today + green after = **dormant AC** (Major). Typical shape: the grep literal does not exist today (the tests build paths by concatenating segments while the AC greps the whole path literal → zero hits).
- **Reachability**: according to the plan's steps, will it really turn green? Unreachable (still red after the work) → **Major**. Typical shape: the AC asserts "no X remains anywhere in the repo" while another copy of the same anti-pattern survives elsewhere with no task handling it.
- **Verification location exists**: the AC says "see the execution log / see `test_x.py::test_y` / see `docs/x.md`" — do those locations exist? (Step 2 row 4 ran this.) Not existing → **Major**; this is the laziest fake-AC shape.
- **The criterion must be an observable**: `code review`, `confirmed correct`, `manually compared for consistency` are not verification methods; manual steps must specify "which page to open / what to input / what is expected (with concrete copy, colors, numbers)".
- **Gate ≠ evidence**: "the full test suite passes / lint passes / coverage ≥N%" counts as evidence only when the plan states which `G#` it covers; if it is the only closing criterion → **Major**.
- **Untestable "visual consistency"**: if a CSS / layout refactor only says "visually identical to before (manual screen-by-screen comparison)", record **Minor–Major** and give an executable substitute (screenshot baselines + geometric assertions on key regions).

#### Dimension 4: 🏗️ Feasibility

| Aspect | Check | Failing signal |
|------|------|-----------|
| Technology | dependencies available, versions compatible, no circular prerequisites | cites a non-existent API / missing prerequisite |
| Order | no missing preconditions between steps | "migrate first, then create the table" |
| Environment | dependency install, initialization, permissions are in the steps | assumes the environment is ready but nobody sets it up |
| Scope | phase / task count matches the implied effort | no phase boundary leaves a stoppable state |
| Resources | does it need unprovided keys, paid services, external coordination | assumes production data access |
| Assumptions | does the most fragile assumption have an upfront validation task | a key unknown only discovered at the end |

#### Dimension 5: 🔗 Cohesion & Coupling

| Sub-dimension | Check | Failing signal |
|--------|------|-----------|
| Phase cohesion | the phase is nameable with a single noun | the name contains "and" |
| Phase boundary | at the end of the phase the system is in a demonstrable, testable state | the phase AC depends on the next phase's internal state |
| Phase order | phases form a natural progression | Phase N is meaningless without Phase N+1 (reverse dependency) |
| Cross-phase contract | depends on **explicitly defined interfaces** (API / schema / shared types) | directly references the previous phase's internal functions or files |
| Task self-sufficiency | a task needs no sibling task's internal implementation | a step says "use that helper from Task B" |
| Dependency legitimacy | every declared dependency is actually used | a dependency is declared but its output never consumed |
| Transferability | one executor can finish using task steps + phase contract + materials | it needs "Task X's context" and that is not written into a shared artifact |
| Wide beats deep | the dependency graph has reasonable width instead of a long chain | 5 tasks form a pure chain 1→2→3→4→5 |
| Critical path | the longest chain is short relative to the task count | the critical path covers >70% of the tasks |
| Graph matches dependencies | the parallel graph agrees with the declared dependencies | the graph shows parallel while dependencies say serial (or vice versa) |

Scale the checks down for small plans: skip cross-phase items for single-phase plans, skip graph-related items when there are ≤2 tasks.

#### Dimension 6: ⚠️ Risk Identification

| Check | Failing signal |
|------|-----------|
| Risks specific and relevant | universally true platitudes ("there may be bugs") |
| Mitigations executable | non-actionable advice like "pay attention to testing" |
| **High-impact risks have an owner** | the risk is in the table but **no task carries it** → Minor (Major for high impact / involving migration rollback); a mitigation that is only "keep an eye on it" also counts as unowned |
| Obvious risks missing | domain-common risks absent: migration / compatibility / rollback / permissions / concurrency / platform differences |
| Parallel risks | two parallel tasks writing the same file or contending for the same resource, unmentioned |
| Entry / packaging / scaffolding | entry-point migration, packaging manifests, code-generator templates not updated — CI usually cannot catch these, and the pitfall lands straight on the user |
| User-visible degradation | nobody says what the UI looks like when a dependency is unavailable / data is missing |

When the risk table is missing entirely: **Minor** for simple plans, **Major** for multi-phase complex plans, and list 2–3 risks that should have been recorded on the author's behalf.

#### Dimension 7: ⚖️ Proportionality

| Task complexity | Reasonable | Unreasonable |
|-----------|------|--------|
| Simple (single-file bug / small feature) | one phase, 1–5 tasks; straightforward ACs; parallel graph may be omitted | three phases, 15 tasks → over-engineering |
| Complex (new system / large refactor) | multiple phases; detailed ACs per task; full risk table; parallel graph for 3+ task phases | one phase with 2 vague tasks → seriously insufficient |

**Is the file layout proportional** (applies from create-plan v2): by default it should be **a single file**.

| Plan size | Reasonable layout | Unreasonable |
|---|---|---|
| ≤4 phases **and** ≤20 tasks | single file | split into sub-plans that reference each other → **Major** ("cannot finish reading" becomes "cannot read it all") |
| phases ≥5 and tasks ≥20 / >600 lines / ≥3 independent subsystems each with its own `G#` / multiple cross-week handoffs — ≥2 of these hold | index + per-phase sub-plans + `contracts.md` | still crammed into one file → **Minor–Major** (beyond the read budget, executors work from the summary) |
| split too finely (sub-plan <50 lines, a task needs 3 files to be understood) | — | **Major** |

#### Dimension 8: ✅ Internal Consistency

| Consistency | Check |
|--------|------|
| Vertical | task ACs compose to satisfy the phase AC; each task's output points at the phase goal (whether the phase AC achieves the user goal is Dimension 0's job) |
| Horizontal | the technology approach is uniform across phases (no unjustified stack changes); naming is consistent; no contradictions between tasks |
| Parallel | declared dependencies match the parallel execution graph ("dependencies: none" yet an arrow is drawn → inconsistent) |
| Materials | cited files / links really exist and support the approach |
| **Single source of truth** | Is each fact (file path, field list, UI copy, number, cross-phase contract) defined in exactly **one** place? `grep` a keyword across the document for a second wording → the executor may land somewhere else, and the acceptance script's "clean environment" step stops working. Two wordings found → **Major** |
| **Distorted self-certification** | Does the plan's self-claimed coverage match reality ("uncovered G: none" / closure table all ✅ / "all rules are grep-checkable" / "defect X fixed")? Spot-check each; distortion → **Major** (more dangerous than a plain miss, because it makes the reader stop doubting) |
| **New contradictions introduced by the revision** (Round 2+) | Does the revised part conflict with unrevised parts (AC contradicts step, dependency contradicts graph, a new `G#` missing from the matrix, stale numbers not synced) → one finding per case |

**Six extra checks for multi-file plans (index + sub-plans + contracts)**

| Check | Failing signal |
|------|-----------|
| `G#` defined once | a sub-plan adds or rewords a `G#`, or copies the goal contract table → **Critical** (one goal with two wordings = two goals) |
| Single coverage matrix | each sub-plan carries its own matrix, or the index matrix disagrees with the aggregation of sub-plan AC `→ G#` annotations → **Major** |
| Consistent numbering | the index's task table disagrees with the sub-plan tasks (count / numbering / dependencies / names) → **Major**: `create-tasks` builds from the index, so exactly the sub-plan details get lost |
| Contract single point | a cross-phase shared type / field / config key is restated outside `contracts.md`, and worded differently → **Major** |
| Sub-plan self-sufficiency | can a sub-plan be executed on its own? (are materials, contracts, dependency outputs reachable) → no → **Major** |
| Links valid | do the index's sub-plan links / anchors exist → broken link → **Minor–Major** |

### Step 4: Calculate Scores

| Score | Meaning |
|:-----:|---------|
| ⭐⭐⭐⭐⭐ | Excellent — no issues |
| ⭐⭐⭐⭐ | Good — minor issues |
| ⭐⭐⭐ | Fair — moderate issues, should improve |
| ⭐⭐ | Poor — significant issues, needs revision |
| ⭐ | Critical — not usable as-is |

Start at 5; Critical −2, Major −1, Minor −0.5; floor at 1. Every star must correspond to a concrete issue recorded above — no stars by feeling.

**Dimension 0 veto rule**: any Critical in Dimension 0 makes the overall verdict **❌ Needs Revision, regardless of the other dimensions' scores**. Say it plainly (phrasing: Step 6 items 2–3).

**Dimension 9 veto rule**: **≥2 Critical misses** in Dimension 9 (or 1 that hits a demand from the user's own words) likewise makes it **❌ Needs Revision** — a dropped requirement is not in the task list the executor receives, so it cannot be recovered later.

**Scores only order the improvement priorities; they never offset these two veto lines.**

### Step 5: Write the Report

Write to `reports/review/{plan-name}-review.md`:

````markdown
# {Plan Title} — Plan Review Report

## Overview
| Item | Content |
|------|---------|
| Plan File | {path}（多文件计划列出索引 + 全部子计划 + contracts） |
| Plan Size | {单文件行数 / 或 索引行数 + 各子计划行数} |
| Reviewed At | {timestamp} |
| Read Inventory | {读了哪些文件 / 多少行；明确声明未读的部分} |
| Overall Score | ⭐/5 |
| Verdict | ✅ Pass / ⚠️ Conditional Pass / ❌ Needs Revision |

### Dimension Scores
| # | Dimension | Score | Key Finding |
|:-:|-----------|:-----:|-------------|
| 0 | 🏁 Goal Attainment | ⭐/5 | {一句话} |
| 9 | 🕳️ Coverage Closure | ⭐/5 | {一句话：漏了几项、最严重是哪项} |
| 1 | 📋 Completeness | ⭐/5 | {一句话} |
| 2 | 🔍 Clarity | ⭐/5 | {一句话} |
| 3 | 🎯 AC Quality | ⭐/5 | {一句话} |
| 4 | 🏗️ Feasibility | ⭐/5 | {一句话} |
| 5 | 🔗 Cohesion & Coupling | ⭐/5 | {一句话} |
| 6 | ⚠️ Risk Identification | ⭐/5 | {一句话} |
| 7 | ⚖️ Proportionality | ⭐/5 | {一句话} |
| 8 | ✅ Internal Consistency | ⭐/5 | {一句话} |
| | **Overall** | **⭐/5** | **{总评}** |

### Verification Log（Step 2 实跑记录，报告必须含此节）
| # | 核验对象 | 命令 | 结果 | 结论 |
|:-:|---|---|---|---|
| 1 | Task 2.3 AC#3 | `grep -rn 'legacy_module' src/` vs 计划写的 `grep -rn "src/legacy/module.py"` | 前者多处命中；后者 0 命中 | 空转 AC → Major |
| 2 | 定量："`exporter.py` 1213 行" | `wc -l src/export/exporter.py` | 1213 | ✅ |
| 3 | 验证位置"执行记录" | `grep -n "## 执行记录" plans/x.md` | 无该章节 | 不存在 → Major |
| … | | | | |

## Detailed Findings

### 0. 🏁 Goal Attainment — {score}

**Summary**: {能否出现"AC 全绿但目标未达成"？一句话结论}

**目标契约**：目标是否写成可观测 `G#`？有非目标？有端到端脚本？{✅/❌ + 说明}

**G# 覆盖情况**：
| G# | 目标行为 | 守护它的 AC | 若 G 坏了哪条 AC 会红 | 状态 |
|:-:|---|---|---|---|
| G1 | {行为} | Task {N.M} AC#{k} | {AC 或 —} | ✅ 已守护 / ❌ 无守护 / ⚠️ 仅 enabling |

**AC 形状审计**（只列实现形状的 AC，无则写"无"）：
| # | 位置 | AC 原文 | 可否在目标已坏时仍通过 |
|:-:|------|---------|----------------------|
| 1 | Task {N.M} | "{AC text}" | 是 → Critical / 否 |

**重点覆盖（0f — 本维度最有价值产出）**：
| G# | 我独立列出的最致命失效模式 | 计划是否覆盖 | 缺的 AC（可直接抄进计划） |
|:-:|---|:---:|---|
| G2 | {…} | ❌ 只覆盖 CSV，XLSX / PDF 分支无人验 | "{AC 原文} — 验证: {命令} — → G2" |

**绿而不达路径**（≥3 条；多阶段/含重构目标 ≥5 条；一条都构造不出要说明具体原因）：
| # | 路径（所有 AC 绿但目标失败的场景） | 有无 AC 拦截 | 建议补的 AC |
|:-:|-----------------------------------|:------------:|-------------|
| 1 | {例如：各部分 AC 均绿，但下游消费方从未真正调用新接口} | ❌ 无 | "{AC 文本 + 验证方式 + → G#}" |

**端到端验收任务**：{✅ 存在且 AC 来自 G# / Major：缺失或只是任务 AC 复述}
**阶段 AC 独立性**：{是否等于任务 AC 并集}

### 9. 🕳️ Coverage Closure — {score}

**Summary**: {扫出 N 个实体，其中 M 个无任务 / K 个无 AC}

| 实体 | 出处 | 计划里的任务 | 计划里的 AC | 结论 |
|---|---|---|:-:|---|
| {…} | G1 分句 / 背景缺陷③ / 脚本 step 7 / 材料"对齐 X" | Task 2.8 / 无 | AC#1–3 / — | ✅ / ❌ 漏项 / ⚠️ 只做了主干 |

**计划自带闭环表是否可信**：{独立重建后比对结果；失真处逐条列出}
**结论**：{用户要的是 {X}，而 {Y} 无人验证。}

### 1–8. 其余维度

每个维度统一用这张表；**≥4 星且无问题时直接写 "No issues found"，不必填表**：

| # | Severity | Location | Issue | Evidence（命令 + 关键输出 / path:line 原话） | Suggestion |
|:-:|:--------:|----------|-------|------------------------------------------|------------|
| 1 | {Critical/Major/Minor} | {Phase/Task} | {issue} | {`grep -c …` → 6 命中} | {fix} |

- **Evidence 列不可空**（规则见 Step 2）。
- **Dim 3** 额外在 Issue 里带出 `AC`（原文），并在表格后列 2–3 条"写得好的 AC"及理由。
- **Dim 5** 额外在 Issue 前标注 `子维度`（阶段内聚 / 跨阶段契约 / 依赖正当性 / 并行设计 …）。

### 8b. 多文件计划一致性（仅索引 + 子计划时）

| 检查 | 结论 | 证据 |
|---|---|---|
| `G#` 唯一定义（子计划无新增/改写） | ✅/❌ | {grep 结果} |
| 矩阵 ↔ 子计划 `→ G#` 聚合一致 | ✅/❌ | {差异清单} |
| 索引任务索引表 ↔ 子计划任务一致（编号/依赖/名称） | ✅/❌ | {差异清单} |
| 契约单点真相（无跨文件重述） | ✅/❌ | {重复定义位置} |
| 子计划自足 + 链接有效 | ✅/❌ | {断链/缺口} |

## Issue Summary

| Severity | Count | Description |
|:--------:|:-----:|-------------|
| 🔴 Critical | {N} | 必须在执行前修复 |
| 🟡 Major | {N} | 应修复以保证质量 |
| 🟢 Minor | {N} | 可选优化 |

> 只给计数；问题明细已在上面按维度列出，不要重复罗列。

## Verdict

**Overall Score**: {X}/5 ⭐ — ✅ Pass / ⚠️ Conditional Pass / ❌ Needs Revision

| Verdict | Condition |
|---------|-----------|
| ✅ **Pass** | 无 Critical、所有维度 ≥3 星、**且 Dimension 0 / 9 均无 Critical** |
| ⚠️ **Conditional Pass** | 仅有轻微 Critical，或部分维度 <3 星（Dimension 0 与 9 至少 3 星） |
| ❌ **Needs Revision** | 存在 Critical，或总分 <3 星，**或 Dimension 0 有任一 Critical（否决项）**，**或 Dimension 9 有 ≥2 条 Critical 漏项（否决项）** |

**Recommendation**：{按优先级说明改什么、改完是否需要复评}
**Summary**：{2–3 句总体评价}
````

### Step 6: Report to User

Keep the summary tight — details live in the report file.

1. **Verdict**
2. **Goal-attainment finding** (most important — say it first): one sentence answering "does all-green equal goal attainment". If not, give the **most fatal green-but-unmet path** you found plus the AC that should be added. Say it first; don't bury it behind formatting issues. Example: *"All 3 ACs are implementation-shaped: deleting the whole layer still passes; and 'a file over 10MB comes back truncated' has no AC that turns red. Suggest adding: {AC text} — Verify: {command/case} — → G1."*
3. **Coverage finding** (second most important): *"I scanned N entities; M of them have no task: the two config panels, the sidebar info, the list filter. They are not under-specified — nobody is doing them, so all-green will not deliver what you asked for."* Give numbers and names; never just "there are a few omissions".
5. **Evidence highlights, strengths, parallelism, recommendation**: 2–3 of the most critical actual runs (dormant AC / unreachable AC / wrong quantitative claim / missing verification location) one sentence each; then what was done well, naming the specific items; then the parallelism insight (e.g. "Phase 2 has 4 tasks, 2 of which can run in parallel"); then what to fix first and the report path

## Handle Special Cases

| Situation | Handling |
|------|------|
| The plan file doesn't exist | Search `plans/*.md`, list them for the user to choose; if there are none, tell them to run `create-plan` first |
| Single phase, few tasks | Normal case: skip cross-phase coupling checks; the parallel graph is not required with ≤2 tasks; focus on Dimensions 0 / 9 and AC quality; evaluate Cohesion at the task level only. **But Dimension 9's enumeration and Step 2's actual runs are not optional** (small plans also drop entities and also contain dormant ACs) |
| Over-long plan (>600 lines / >50KB single file) | Read it in segments (split at `### Phase`), write a one-page note after each segment before moving on; declare how many segments you read and what you skipped. **Never score after reading only the overview + goal contract** |
| Round 2+ re-review | First produce a **line-by-line disposition table** for the previous round's findings (never trust the author's self-assessment — re-run each item); then specifically re-check "new contradictions introduced by the revision" (AC↔step conflict, a new `G#` missing from the matrix, stale numbers not synced); only then evaluate the new content |
| The goal is simply unreachable under the constraints | Dimension 0 **Critical**: name the concrete blocker and recommend renegotiating scope with `ask_user`. Quietly shrinking the goal to what the ACs can cover is the worst outcome — perfect on paper, zero delivered |
| The plan is written in another language | Evaluate all 10 dimensions; judge by content, not by language |
| The user asks to review only certain phases | Review only that scope; mark cross-phase items as "Partial review" |
