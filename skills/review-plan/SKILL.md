---
name: review-plan
version: "3.0.0"
description: "Review a plan before execution. Use this skill when asked to review a plan."
---

# Review Plan

Review a plan **before execution begins** — would executing it actually deliver the user's goal, and
is anything it mentions still unowned?

## Boundary (read this first)

- **I own the only decision of**: **whether the plan delivers** — does executing it make the user's
  problem disappear, and is anything it mentions unowned.
- **My input**: a `create-plan` plan document + read-only repository exploration.
- **My output**: a review report — verdict + two handoff lists (**① missing entities
  ② unguarded failure modes + per-dimension findings.
- **I do NOT**: change the plan or supply an implementation; demand verification commands from the
  plan; create tasks; judge DAG quality, parallel groups or critical path (the landing layer's job).
- **Standards I reference (not redefine)**: the `G#` contract and AC shape (`create-plan`), the
  banned-word list and the `验证 / 基线` form (`create-tasks`) — quoted **by name with a one-line
  summary**, never re-specified.


## ⚠️ Core Constraint

**You only review. Never execute a plan step or modify an implementation file** — no new tests, no
project edits, no state changes. Your sole output is a review report.


## Core Principles

### 1. Pre-execution review

`create-plan → plans/*.md → review-plan (you are here) → create-tasks → execute-tasks`, with
handoff lists ①② going back up. Catching a problem here saves an execution cycle. Look hard, not fast.

### 2. Two methods, then seven dimensions

The **methods** are mechanical procedures — run them before forming any opinion. The seven
**dimensions** judge craft and consume their output.

| Order | Method | What it produces |
|:-:|---|---|
| **M1** | **Failure-mode recomputation** (Step 3) | per `G#`, 2–3 fatal break paths derived *independently*, diffed against the plan's table → the unguarded ones are handoff list ②  |
| **M2** | **Delivery-closure enumeration** (Step 4) | every entity the plan mentions, mechanically enumerated → entity / source / task / status → empty task column = handoff list ① |
| then | 7 dimensions (Step 5) | `D1` goal decidability · `D2` goal guards · `D3` coverage closure (= M2) · `D4` failure-mode interception (= M1) · `D5` structure & executability · `D6` feasibility & risk · `D7` consistency |

**Why M1/M2 come first**: they do not depend on inspiration. A reviewer who starts by judging wording
reports layout problems and misses "a whole block has no owner". Three findings means the enumeration
never ran.


### 3. Constructive, actionable feedback

Every issue carries **Location**, **Severity** (Critical / Major / Minor), **Evidence** (command +
output, or `path:line` + quote) and **Suggestion**. A finding the user cannot act on is noise; one
without evidence is a guess.

### 4. Evidence discipline: miss no defect, raise no false alarm

| Failure | Symptom | Discipline |
|---|---|---|
| **Missed finding** | only layout / wording reported; nobody noticed "a whole block has no owner" | Run M1 and M2 **before** the dimensions. Three findings is not a review |
| **False alarm** | "the same anti-pattern exists elsewhere" from memory; an infeasible suggestion; contradicting a correct plan | Every Critical/Major carries output you actually produced; anything uncertain is `⚠️ Unverified`, never Critical |

- **Never assume something is "already verified"** because the plan says so — spot-check ≥15
  `path:line` references and **all** quantitative claims. **Never trust the author's
  self-assessment** (including their closure claims): on Round 2 re-verify every previous finding and
  look for contradictions the revision introduced.
- **A cited range is read in full, or it is not read.** Writing `path:553-646 ✓` after reading 13 lines
  of it is a false claim of verification, and the defect you most need is usually the line you skipped.
  Report the exact sub-range you actually read (`:553-560`) or mark the rest `⚠️ Unverified`.

### 5. The plan's claims are not evidence — verify the claim, not the sentence

The most dangerous sentences in a plan are the ones that **stop you doubting**. Each claim type has one
cheap mechanical check; skipping it turns the author's blind spot into yours.

| The plan claims | Do not read it — **run** it | If it fails |
|---|---|---|
| 「门禁测试扫 X」/ "a lint / test / scan gates this" | Apply the **predicate itself** to the real artifact and count what it cannot see (e.g. the gate regex catches hex literals, while the file hides 7 non-literal declarations of the same variable) | **Critical** — a gate that reports green over a real defect is worse than no gate |
| 「`path:line` 已核对」 | Read the whole range (see above) | `⚠️ Unverified` until read |
| 「与 X 一致」/ "aligned with X — X does *not* support Y" | Open X yourself. The plan's **materials list is the author's blind spot, not the reference set** — enumerate X's surfaces independently | **Critical** if X actually has the behaviour being written off |
| 「无未覆盖项 / 缺陷已修 / 全部规则可机械检查」 | Recompute the closure table from scratch | **Major** — a distorted self-certification is worse than a plain miss, because it suppresses the reader's doubt |

**Severity consequence**: a claim contradicted by reality is never Minor. A silently omitted
requirement leaves a hole the executor might still notice; **certifying it as handled removes that
chance.**

## Workflow

### Step 1: Read and Parse

**Input**: the plan path (`plans/my-plan.md`); if absent, search `plans/`. 

Note what is present, reconstruct what is not — the block list, not
a form to fill: 概述 (goal in the user's words, background, constraints, non-goals) · 目标契约
(`G1..Gn` = trigger / observable / judgement point / attainability, plus the end-to-end script) ·
风险与失效模式 (per-`G#` break paths, intercept point, destination) · 相关材料 / 总体方案 ·
执行计划 (`### Phase N` = goal + demonstrable state; `#### Task N.M` = 目标 / 关键决策 / 产出物 /
依赖 / 2–5 可观测 AC + `→ G#`; `### Task {末尾}` = end-to-end acceptance whose ACs are the `G#`s) ·
执行记录 / 未解决的问题.

- `风险与失效模式` is what M1 diffs against. Missing → **Major** (the ACs grew out of the
  implementation structure, not out of risk) — supply your own list as handoff list ②. `目标契约`
  missing → **Critical**: reconstruct it from the user's words, judge against the reconstruction, and
  report the absence.
- **Declare your read inventory** at the top of the report (files + line counts). An undeclared skip is
  indistinguishable from an oversight.

### Step 2: M1 — Failure-Mode Recomputation (method #1)

**In**: the goal contract. **Out**: handoff list ② + `D4`.

**Procedure — follow it, do not improvise:**

1. **Enumerate per `G#`** — the goal's clauses one at a time, never the plan's own list.
2. **Independently write 2–3 fatal break paths per `G#`**, each phrased as *who, under which
   operation, sees what wrong*. Sweep the **8 seams** so you don't stop at the obvious: content layer
   vs container layer · set completeness · entry authenticity · scope coverage · integration seam ·
   timing / intermediate state · regression of existing behaviour · degraded / empty / first use.
3. **Derive from the code, not the prose**: look at which layers each `G#` must span, then pick where
   a layer can be silently skipped.
4. **Open the plan and diff** your list against its `风险与失效模式` table: which of yours are absent,
   which of the plan's are not real break paths.
5. **For every difference name what is missing** — a missing AC (state its **observable result
   wording**, no command) or a missing task. "Think about this more" is not a finding.
6. **Classify** the gaps for handoff list ②.

**Quota**: ≥3 break paths for a simple plan, ≥5 for multi-phase / cross-component / refactor plans.
If you cannot construct one, explain concretely why ("one pure function with a complete regression
suite") — "looks fine" is not accepted.

**Severity of the classic shapes**:

| Shape | Severity |
|---|---|
| Every guard stops at the container layer ("arrived / was created", never "content is correct") | Critical |
| An "align with X" goal guarded by a single-element round-trip instead of set equivalence | Critical |
| Guards bypass the real entry point (constructor / direct handler call) | Major |
| The declared scope only partly covered · no guard for reload / undo / in-flight state · no regression guard for touched existing interactions | Major |
| No guard for upstream-down / empty list / first use | Minor–Major |

### Step 3: M2 — Delivery-Closure Enumeration (method #2)

**In**: the whole plan. **Out**: handoff list ① + `D3`.

**Enumeration sources — run every row, none may be skipped:**

| # | Source | Extract | If missed |
|:-:|---|---|:--:|
| 1 | The user's own words (概述 → 目标) | **every** demand clause — "modularise it" counts too | Critical |
| 2 | **Every clause** of every `G#` | "CSV / XLSX / PDF" = 3 entities; "list + start/stop + error report" = 3 behaviours | Critical |
| 3 | "defect / inconsistent / must also fix / differs from X" in background, constraints, materials | each defect = one entity, and does the task **really fix it fully** (half-fixed passes a half-AC) | Critical |
| 4 | **Every step** of the end-to-end script | carried by some `G#` AC | Major |
| 5 | The reference implementation in the materials | "align with X" → X's fields / **panels** / interactions / empty and error states, **item by item**. The reference set is defined by the **goal's wording**, not by the plan's materials list: enumerate X's own top-level surfaces (settings tabs, dialogs, input affordances) and diff them against what the plan cites — a surface the plan never cites is a **candidate omission**, not an out-of-scope area | Critical (user-visible) / Minor (internal) |
| 6 | Every non-goal | reason? inheritance note? a real user demand written off? | Minor (Critical if it is the user's own) |
| 7 | **Every** coding rule / convention | a gate, or explicitly "checked by hand" | Major |
| 8 | The destination of every 风险与失效模式 row | is a task carrying it? | Minor (Major for high impact) |
| 9 | Reverse check: every task AC | does it serve some entity? (an orphan = noise or a missed goal) | Minor |

**Then build the table — in your report, not in the plan** (that 4-column table is the whole point of
this method; the plan no longer carries one):

| Entity | Source | Task in the plan | Status |
|---|---|:-:|---|

`Status` ∈ `✅` (task + AC present) / `⚠️` (only the main path) / `❌ Missing` / `non-goal (reason)`.
**The empty task column must be driven to zero**; every `❌ Missing` row is one Critical or Major and
enters the Issue Summary at that severity.

**Anti-self-certification**: when the plan claims coverage itself ("no uncovered G", "defect ③ fixed",
"all 7 rules are grep-checkable"), spot-check each claim. A distorted claim is **Major** — worse than
a plain miss, because it stops the reader doubting.

### Step 4: The Seven Dimensions

Report each issue in exactly **one** dimension — no double counting.

#### `D1` — 🎯 Goal decidability

The goal contract is checkable and each AC is a *decidable* observation.

| Check | Severity |
|---|---|
| The goal merely restates the user's words → nothing downstream can verify it | Critical |
| **A demand clause in the user's own words has no `G#`** — it survives only inside a cleanup / enabling task's ACs (e.g. 「模块化组件化更好、更符合编码规范」→ "the largest file shrinks noticeably") | Critical |
| That clause's only AC passes **before the work starts** (`grep` shows 0 violations today), so it can at best catch a future regression and never certifies this delivery | Critical when it is the clause's only guard |
| A plan whose **entire** AC set is implementation-shaped (however precise) | Critical |
| `G#` described with adjectives instead of observable results · an AC needing judgement ("works", "reasonable") · `G#` count approaching the task count (a paraphrase of the task list) | Major |
| Vague scope, no non-goals · mergeable `G#`s (different sides of one flow) → suggest merging, then re-check coverage | Minor |
| A large plan with 6–8 `G#`s each with its own acceptance scenario | acceptable — never force-merge to hit a number |

**Goal count ceiling** (≤5 by default, more only if justified) is a `create-plan` standard — quote it.

**Text-level decidability — the only test here, since there are no commands to run:**

- **Equivalent-implementation test**: would the AC still hold if an equivalent implementation produced
  the same observable? No → it measures the implementation.
- **Broken-goal test**: would the AC go red if the goal broke? No → it guards nothing.

Implementation-shaped ACs are acceptable as `[enabling]` markers **only if** goal-shaped ACs exist
elsewhere.

#### `D2` — 🛡️ Goal guards

Does every goal behaviour have a guard, and is there an end-to-end proof?

- **Every `G#` has at least one AC** — otherwise it is a silently dropped requirement. **Every AC
  traces to a `G#`** — otherwise it is an orphan. *Re-derive the mapping from the ACs' `→ G#`
  annotations* (no matrix in the plan), then run the **inversion**: per `G#`, name the AC that would go
  red if that behaviour broke. Cannot name one → **Critical**.
- **The join: demand clause → `G#` → red-able AC.** Inversion alone only covers the `G#`s that already
  exist, so a demand with no `G#` is never tested — and it usually hides behind a task that "cleans up"
  that area, which makes the coverage table look full. Build the three columns from the user's own
  words: every clause → the `G#` carrying it → the AC that goes red. An empty middle column →
  **Critical**.
- **An AC annotated to a semantically unrelated `G#` is worse than an orphan.** The presence of `→ G#`
  is not the validity of it: 「依赖方向可机械验证」tagged `→ G1` (a landing-page goal) hides the fact that
  the clause has no goal of its own, and every downstream check then passes. Verify that the `G#` an AC
  points at is the behaviour that AC observes → otherwise **Major** here, plus the missing `G#` above →
  **Critical**.
- **"Already green" is not a guard.** Ask of each goal-shaped AC: *what is red today?* If the whole AC
  set for a clause would pass on the untouched code, that clause has no delivery guard — it cannot fail,
  so it cannot certify anything → **Critical** when it is the only guard for a user-visible demand.
- **End-to-end acceptance task**: a final task whose ACs *are* the `G#`s, depending on all
  implementation tasks. Missing → **Major** (Critical for multi-phase / cross-component); its ACs being
  a restatement of task ACs → **Major**.

#### `D3` — 🕳️ Coverage closure

Score of **M2** (Step 4). Report the table, plus: an entity marked "must / also needs fixing / align /
equivalent" with an empty task column → **Critical** (the "mentioning is committing" contract broken);
a non-goal hiding a real user demand → **Critical**; and one summary line *"the user asked for X; Y has
no owner and no guard."*

#### `D4` — 🧨 Failure-mode interception

Score of **M1** (Step 3). Report the diff table (`G# / break path / covered? / missing AC or task`) and
the classified gaps in handoff list ②.

#### `D5` — 🏗️ Structure & executability

| Check | Severity |
|---|---|
| Required blocks present (overview with non-goals · goal contract · risk & failure-mode table · phases with demonstrable states · task fields · end-to-end task · materials · approach · open questions) | Major each (Critical if no executable phase) |
| Task fields complete: 目标 / 关键决策 / 产出物 / 依赖 / 2–5 ACs | Major |
| **Phase AC independence** — a phase AC equal to the union of its task ACs verifies nothing | Major |
| Phase cohesion (one concern; "and" in the name fails), each phase ends demonstrable, later phases depend on contracts not internals; no reverse phase dependency | Major (Minor for small plans) |
| Task self-sufficiency (no step needs a sibling's internals) · dependency legitimacy (declared ⇒ consumed) | Minor–Major |
| **Clarity**: followable steps, concrete references, no "as needed", dependencies by task id, two executors would reproduce the same result | Minor–Major |
| **One sentence only on parallelism**: is the dependency intent *realisable* downstream (no task secretly needs a later task's output)? The DAG, groups, critical path are **not** your call | Major if contradictory |
| **Proportionality**: simple → 1 phase / 1–5 tasks; complex → several phases with real ACs and a risk table | Major when mismatched |
| **File layout**: ≤4 phases **and** ≤20 tasks → single file; splitting needs ≥2 triggers (≥5 phases & ≥20 tasks / >600 lines or 50KB / ≥3 subsystems / cross-week handoffs); a sub-plan <50 lines is over-split | Major (both directions) |
| Execution log exists whenever something references it | Major (a non-existent location = an unverifiable AC) |

#### `D6` — 🧭 Feasibility & risk

| Aspect | Check |
|---|---|
| Technology | dependencies available, versions compatible, no circular prerequisite; a cited API / endpoint / version that does not exist → **Critical** |
| Order / environment | no missing precondition between tasks; install / init / permissions are inside the plan, not assumed |
| Scope vs effort / resources | phase and task counts match the implied work, each phase leaves a stoppable state, no unprovided key, paid service or external coordination |
| Assumptions | the most fragile one has an upfront validation task (a key unknown found at the end → **Major**) |
| Risk table quality | risks specific, mitigations executable, **each high-impact risk has an owner task** ("keep an eye on it" counts as unowned) |
| Missing risks | migration / compatibility / rollback / permissions / concurrency / platform differences / entry & packaging / user-visible degradation |
| Two tasks contending for one file or resource, unmentioned | Minor (Major if it breaks the phase) |

A missing risk table: **Minor** for a simple plan, **Major** for a multi-phase one — and list 2–3 risks
on the author's behalf.

#### `D7` — 🔗 Consistency

| Check | Severity |
|---|---|
| Vertical: task ACs compose into the phase AC and each task's output points at the phase goal | Major |
| Horizontal: uniform approach, consistent naming, no contradiction between tasks | Major |
| Materials: cited files / links exist and support the approach | Major |
| **Single source of truth**: each fact (path, field list, copy string, number, contract) defined once — `grep` for a second wording | Major |
| **Distorted self-certification**: do the plan's own claims match reality? Reading the claim is not checking it — run the claimed gate on the real artifact (Core Principle 5) | **Critical** when the plan certifies a mechanism that does not work (a gate that passes over a real defect); Major otherwise |
| **Contradictions introduced by the revision** (Round 2+) | one finding each |
| Multi-file: `G#` defined once; task index table matches the sub-plans (count / numbering / dependencies / names); contract facts not restated outside `contracts.md`; each sub-plan self-sufficient; index links valid | Critical (a `G#` reworded in a sub-plan) / Major (the rest) |

### Step 6: Scores and Vetoes

Start at 5: Critical −2, Major −1, Minor −0.5, floor 1. Every star maps to a recorded issue — no stars
by feeling. `⭐⭐⭐⭐⭐` no issues · `⭐⭐⭐⭐` minor · `⭐⭐⭐` moderate, should improve · `⭐⭐`
significant, needs revision · `⭐` not usable.

**Veto rules** (scores never offset them):
- any **Critical in `D1` / `D2` / `D4`** (the goal line) → **❌ Needs Revision**, whatever the rest says;
- **≥2 Critical misses in `D3`** (or 1 hitting a demand in the user's own words) → **❌ Needs
  Revision** — a dropped requirement never reaches the executor's task list and cannot be recovered.

### Step 7: Write the Report

Write to `reports/review/{plan-name}-review.md`:

````markdown
# {Plan Title} — Plan Review Report

## Overview
| Item | Content |
|------|---------|
| Plan File | {path}（多文件：索引 + 子计划 + contracts） |
| Size / Reviewed At | {行数} / {timestamp} |
| Read Inventory | {读了哪些文件、多少行；声明未读部分} |
| Overall Score / Verdict | ⭐/5 · ✅ Pass / ⚠️ Conditional Pass / ❌ Needs Revision |

### Dimension Scores
| # | Dimension | Score | Key Finding |
|:-:|---|:--:|---|
| D1 | 🎯 目标可判定性 | ⭐/5 | {一句话} |
| D2 | 🛡️ 目标守卫 | ⭐/5 | {一句话} |
| D3 | 🕳️ 覆盖闭环（= M2） | ⭐/5 | {扫出 N 个实体，M 个无任务} |
| D4 | 🧨 失效模式拦截（= M1） | ⭐/5 | {每 G# 列 N 条破法，K 条未拦截} |
| D5–D7 | 🏗️ 结构 / 🧭 可行性 / 🔗 一致性 | ⭐/5 | {各一句话} |
| | **Overall** | **⭐/5** | **{总评}** |

## Handoff Lists

### ① 漏项清单 → `create-plan`
| 实体 | 出处 | 建议归属 | 严重级 |
|---|---|---|:--:|
| {…} | {G2 分句"CSV / XLSX / PDF"} | 补任务（Task 2.x） | Critical |
| {…} | {背景"已知缺陷②"} | 转非目标（原因…） | Minor |

### ② 缺守卫的失效模式 → `create-plan`
> 只给"可观测结果"的表述，**不写命令**（验证方法由 `create-tasks` 补）。

| `G#` / `F#` | 破法（谁、在哪个操作下、看到什么错） | 计划覆盖 | 建议 AC 的可观测结果 |
|:-:|---|:--:|---|
| G2 / 新 F | {只做了 CSV 分支，XLSX 分页字段错位} | ❌ | {XLSX 列数与类型同 CSV，50k 行不丢行} |

### ③  结论
{Verdict + 否决项；按优先级说明先改什么、改完是否需要复评}

## Findings by Dimension

每个维度统一用这张表；**≥4 星且无问题时写 "No issues found"，不必填表**：

| # | Severity | Location | Issue | Evidence（命令 + 输出 / `path:line` 原话） | Suggestion |
|:-:|:--:|---|---|---|---|
| 1 | {Critical/Major/Minor} | {Phase/Task} | {issue} | {`grep -c …` → 6 命中} | {fix} |

- **Evidence 列不可空**（Step 2）。`D1` 带出 AC 原文并在表后列 2–3 条"写得好的 AC"；`D5` 在 Issue
  前标注子维度；`D3` 放 M2 实体表、`D4` 放 M1 破法 diff 表（明细在维度里，交接清单只写条目）。

## Issue Summary
| Severity | Count | Description |
|:--:|:--:|---|
| 🔴 Critical | {N} | 必须在执行前修复 |
| 🟡 Major | {N} | 应修复以保证质量 |
| 🟢 Minor | {N} | 可选优化 |

## Verdict

**Overall Score**: {X}/5 ⭐ — ✅ Pass / ⚠️ Conditional Pass / ❌ Needs Revision

| Verdict | Condition |
|---|---|
| ✅ **Pass** | 无 Critical、各维度 ≥3 星、D3 无 Critical 漏项 |
| ⚠️ **Conditional Pass** | 仅有轻微 Critical，或部分维度 <3 星（D1/D2/D4 至少 3 星） |
| ❌ **Needs Revision** | 有 Critical、总分 <3 星、D1/D2/D4 任一 Critical、或 D3 ≥2 条 Critical 漏项 |

````

### Step 8: Report to the User

Keep the summary tight — details live in the report file.

1. **Verdict**.
2. **Goal-attainment finding first** — one sentence answering "does all-green equal goal attainment";
   if not, the **most fatal unguarded break path** you derived plus the AC to add (observable wording
   only). Never bury it behind formatting issues.
3. **Coverage finding second** — *"I enumerated N entities; M have no task: the two config panels, the
   sidebar info, the list filter. They are not under-specified — nobody is doing them."* Numbers and
   names, never "there are a few omissions".
4. **Evidence highlights, strengths, next step**: 2–3 of the most critical runs (wrong quantitative
   claim, missing verification location, unreachable proposed test), what was done well, then what to
   fix first and the report path. Note the plan carries no commands **by design** — `execute-tasks`
   Step 0.5 gates verification once `create-tasks` adds it.

## Handle Special Cases

| Situation | Handling |
|---|---|
| The plan file does not exist | Search `plans/*.md`, list them; none → tell the user to run `create-plan` |
| Single phase, few tasks | Normal: skip cross-phase coupling, judge cohesion at task level. **M1, M2 and Step 2 are not optional** — small plans also drop entities and carry inflated numbers |
| Over-long plan (>600 lines / >50KB) | Read in segments (split at `### Phase`), declare what you read and skipped. **Never score after reading only the overview** |
| The goal is unreachable under the constraints | `D1`/`D6` Critical: name the blocker, recommend renegotiating scope via `ask_user` — quietly shrinking the goal to what the ACs can cover is the worst outcome |