---
name: create-plan
version: "3.0.0"
description: "Turn a user goal into a coarse-grained, verifiable plan document. Use this skill when asked to finish a complicated task, such as develop a system from scratch, implementing a significant feature or refactor involving multiple file edition."
---

# Create Plan

Produce a **coarse-grained, verifiable plan document**: what to do, why it is worth it, whether it
can be done, where it is most likely to break, and in which phases.

## Boundary (read this first)

- **I own the only decision of**: the *goal*, the *risk*, the *structure* — what must become true,
  where it breaks, and how the work is split into phases and coarse tasks.
- **My input**: the user's goal, materials they supplied, repository exploration.
- **My output**: a plan document following **IC-1** — goal contract with judgement points, one
  risk / failure-mode table, phases with demonstrable states, coarse tasks with observable ACs.
- **I do NOT**: write verification methods, commands or test-case names; write file-level
  implementation steps; draw a parallelism graph; create tasks; run any verification while writing.
- **Standards I reference (not redefine)**: an AC is **two fields** — observable result + `→ G#`;


## The Failure Modes This Plan Must Prevent

Plans fail in three ways that all look like success.

### FM1 — All green, goal unmet (the ACs measure the edits, not the goal)

> Migrating uploads from local disk to object storage, with these ACs, all green:
> ✅ `app/storage/local.py` deleted · ✅ `grep -r "local_storage" src/` empty · ✅ full suite passes
>
> Not one says "after a user uploads a 20MB file, the content fetched back through the returned link
> is byte-identical". Deleting the local layer and cleaning imports keeps the suite green while
> uploads over 5MB are already broken — multipart, retries, resumable transfer have no AC at all.

The property this skill optimizes for: **if an executor satisfies every AC perfectly, the user's
original sentence becomes true.**

### FM2 — Precise ACs measuring the wrong point (grown on the wiring layer, not on the risk)

Every AC is measurable, yet what it measures is "the wiring happened": stopping at the container
layer ("the job was created", never the content); covering one corner of the declared scope ("CSV /
XLSX / PDF" → only CSV); testing an equivalence class as a single-element round-trip (omitting a
whole group still passes).

### FM3 — Mentioned, but no task / no AC

A whole feature block gets one sentence and no task; a parameter the server always supported is
never sent by the client and neither side is mentioned; the interaction chain stops at "request
sent", nobody verifies the consumer renders it; existing interactions touched by the refactor get
zero regression ACs. Readers assume it is scheduled; the executor has nothing to do.

**Common root**: plans grow out of the implementation structure (which files change) instead of the
goal and its risks (what the user wants → how it breaks → who guards each break).

## ⚠️ Core Constraint

**You may ONLY create the plan document. You must NOT execute any step of the plan.**
- No build, modification, deployment or similar operation.
- No tool call that changes system state or files (except writing the plan document itself).

## Core Principles

**1. Goal attainment, not task completion.** The plan is finished when the user's original sentence
is true, not when the task list is exhausted. "All ACs green" is a *hypothesis*; design so it is
actually tested.

**2. ACs are the goal's instrument — shape is mine, method is not.** Every AC is phrased as an
observable outcome traceable to a goal behaviour. Writing *how* to observe it (command, test name,
manual steps) and *what the baseline is* belongs to `create-tasks`; writing it here pre-empts that
layer and produces ACs that were never re-examined for discriminating power.

**3. Attainable.** For each goal behaviour, name the mechanism that produces it and the biggest
unknown, and push the riskiest unknowns to the front. If something is genuinely out of reach,
renegotiate scope with the user **now** instead of discovering it at task 12.

**4. User-approved.** Unclear requirements, important details and key decisions go to `ask_user`,
one question at a time.

**5. Single Source of Truth.** The same fact — a path, a field list, a UI string, a number, a
cross-phase contract — is defined exactly **one** place; everywhere else references it. Cost when
violated: the executor lands on a second wording and all conclusions derived from it are wrong.

## Steps

### 1. Deep Understanding & Research

- **Explore context**: problem background and current state. Delegate an overview to `explorer`
  when workspace exploration is needed; use `web_search` / `web_fetch` for external facts.
- **Gather materials**: requirement docs, technical proposals, API definitions, existing code
  (`glob` / `grep`), external docs, designs. For "align with X" goals, locate X itself.
- **Analyse goals & constraints**: the user's objective, non-negotiable constraints, trade-offs.
- **Identify risks**: what could make this plan fail (feeds Step 3).

Every **quantitative claim** you intend to write ("4 stores each carry `_clean_error_message`",
"1213 lines") must come from a read-only check you actually performed, and the plan says where the
number came from. A remembered number is a defect the reviewer will find.

### 2. Define the Goal Contract

Convert the user's own words into numbered, observable behaviours.

**Translation technique** — three questions do the work:

- *"Once this is done, which thing can the user do that they cannot do today?"* — cannot answer →
  you do not understand the goal yet; go back to `ask_user`.
- *"If this feature broke, at which step would the user notice?"* — the answer names **who does
  which operation and sees what**, i.e. the judgement point.
- *"Which operation would the person accepting this goal perform by hand?"* — that operation
  sequence is your end-to-end acceptance script.

| Field | Meaning | Counter-example |
|---|---|---|
| **Trigger** | Under which scenario / input it happens | "the system supports upload" |
| **Observable result** | What can be seen from outside the system | "upload works fine" |
| **Judgement point** | **Who performs which operation and sees what** | "the tests pass" |
| **Attainability** | Which task produces it / biggest unknown | "should be straightforward" |

**Count ceiling: ≤5 `G#` by default.** Only genuinely large plans (multiple subsystems, clients,
services) may exceed it, and must justify why the goals cannot be merged.

Signals you are splitting tasks, not distilling goals: one `G#` maps one-to-one to one task; several
`G#`s are different sides of one flow; the `G#` count approaches the task count; one `G#` needs "and"
to join unrelated things. Technique: **group by user scenario, not by feature bullet** — "the user
can complete a full checkout flow" absorbs a dozen sub-behaviours, which then become ACs.

**Also write, in the same section:**

- **Non-goals**: what this plan deliberately does not do. This is what stops scope creep from
  becoming missing requirements. For "align with / port / match X" goals, **enumerate both sides**:
  what IS aligned and what is deliberately NOT (each with a reason) — otherwise "align with X"
  silently means "whatever got implemented".
- **Key assumptions**: about environment, existing code, APIs, user behaviour. Each is a risk; the
  ones that could invalidate the plan must be validated by an early task.
- **Attainability**: per `G#`, the mechanism that produces it plus the biggest unknown and how you
  will find out early. An unreachable goal silently converted into green ACs is the worst outcome.

3–5 lines for a simple task; a short table for a complex one. Scale it, don't skip it.

### 3. Map How Each Goal Breaks

The goal contract says *what must be true*; this step says *how it will go wrong* — and it is the
highest-value content of this skill. For every `G#`, list **≥2 concrete failure modes** (≥3 for
complex plans).

**Be specific**: "export might have problems" ❌ / "exporting 50k rows drops the last 137 rows at the
pagination boundary" ✅. "the config may not be aligned" ❌ / "the reference implementation has 4
'Advanced' sub-items, this plan implements 1" ✅.

**Sweep the seams category by category** (write "not applicable + why" when a category does not
apply; never skip a whole category silently):

| Seam | Question to ask about this goal |
|---|---|
| **Content layer vs container layer** | Does the guard assert "the thing arrived / the artifact was produced", or "the artifact's content is correct"? (An export goal whose guards all sit at "job created / file generated" is unguarded.) |
| **Set completeness** | Is "align with X" stated as **set equivalence** (field / option / branch set == X's set)? A single-element round-trip lets a whole group go missing while staying green. |
| **Entry authenticity** | Does the path run through the real entry point (the command the user types / the HTTP endpoint), or through a constructor that bypasses it? |
| **Scope coverage** | Is every item of the declared scope (all pages / clients / strategies / formats / backends) covered? |
| **Integration seam** | Is A's output really **consumed and effective** in B, or only "A sent it"? |
| **Timing / intermediate state** | In progress, switching, reloading, after undo, interleaved concurrency — covered? |
| **Regression of existing behaviour** | Do the existing interactions / callers touched by this change get regression guards? |
| **Degraded / empty / first-use state** | Upstream unreachable, list empty, config missing, old data never migrated — what does the user see? |

**Every failure mode has exactly three possible destinations**: ① an intercepting AC ② a non-goal
(state why it is not fixed and who inherits it) ③ add a task now. **None of the three = a hole**;
never park it as a "known risk".

**One table goes into the plan document** (`## 风险与失效模式`), with these four columns only:

| `G#` / `F#` | Break path (who, under which operation, sees what wrong) | Intercept point (**phase or `Task N.M`**) | Destination (AC / non-goal / added task) |
|---|---|---|---|

No AC numbers in the intercept column — AC numbering is refined downstream and would drift. This
single table replaces the former separate "risks and mitigations" table: generic engineering risks
that are not tied to a `G#` get `—` in the first column.

`review-plan` re-derives the break paths independently and compares; a break path neither side lists
is a real hole.

### 4. Structure: Phases and Coarse Tasks

**⚠️ Simplicity Rule** — the structure is proportional to the task's complexity; default to the
simplest structure that adequately covers the work:

- **Simple** (bug fix, small feature, single module): **exactly one phase**, 2–5 tasks.
- **Moderate** (multi-module feature, moderate refactor): ≤3 phases, ≤5 tasks each.
- **Complex** (new system, large refactor, multi-service): may exceed, but **justify** why simpler
  is insufficient.

Always prefer **fewer phases with slightly larger tasks** over many small phases.

#### Phase division: one concern, demonstrable end

- **One concern per phase** — if the name needs "and", it is doing too much.
- **Phase goal must be independently demonstrable**: at the end of the phase the system is in a
  coherent, showable state. Write that state as the phase acceptance criteria.
- **Minimise cross-phase coupling**: between phases define a **contract** (schema, API, shared
  types, config keys). Later phases depend on the contract, not on the previous phase's internals.
- **The phase-AC red line**: phase ACs **must not be** the union of the phase's task ACs — a union
  necessarily turns green as the tasks do, so it verifies nothing. A phase AC answers "at the end of
  this phase, which demonstrable state is the system in, and which operation shows it".

#### Task division: coarse, self-sufficient, one concern each

Plan tasks are **coarse on purpose** — the executable granularity is produced by `create-tasks`. A
task is right-sized when it is *one meaningful capability increment*, not one file edit.

Every task has exactly these five fields:

| Field | Content |
|---|---|
| **Goal** | the behaviour the task unlocks (not the files it touches) |
| **Key decisions** | the 1–3 choices the executor must get right (schema shape, API contract, migration order). Not a step-by-step script, no code snippets. |
| **Output** | the concrete artefact (module, endpoint, screen, migration) |
| **Dependencies** | one line, `none` or the task ids whose output this task consumes |
| **Acceptance criteria** | 2–5 observable criteria per Step 5, each `→ G#` (optionally `/ F#`) |

**Self-sufficiency test**: could a competent executor pick up this task and finish it using only its
five fields, the phase contract and the referenced materials? If it needs a sibling task's internal
implementation, the boundary is wrong — move the shared piece into the contract or merge the tasks.

**Back-check against Step 3**: every failure-mode row whose destination is "added task" must now be
a real task with an AC. A failure mode spanning two subsystems is a *task boundary signal*.

### 5. Write Acceptance Criteria

An AC has **two fields**:

```
{observable result — who does which operation, sees what}  — → G{#} [/ F{#}]
```

Nothing else. **2–5 ACs per task.**

Rules:

1. **Observable, decidable.** Someone who has never read the code must be able to say pass/fail
   without judgement. Ban subjective verbs: *works / good / complete / reasonable / correct / usable /
   smooth / clear / effective / elegant / meets requirements*. Replace each with the observation that
   would make you say it: "error handling is complete" → "submitting an empty email shows
   `Email is required` under the email field within 1 second, and no request is sent".
2. **Goal-shaped, not implementation-shaped.** One question settles it: **could this AC pass while
   the goal stays broken?** Two operational tests: the *equivalent-refactor test* (replace the
   implementation with an equivalent one — does the AC still hold?) and the *mutation test* (revert
   the change — does it turn red?).
3. **No verification method.** Commands, test-case names, `grep` fragments, `wc` counts and
   "full suite passes" are **not** allowed in an AC. They are produced by
   `create-tasks`. If you catch yourself writing one, the AC is measuring an edit rather than a
   behaviour; rewrite it as the observation the command was standing in for.
4. **Goal-linked.** Every AC carries `→ G#`; an AC you cannot link is noise (delete) or evidence of
   a missed goal behaviour (add it to the contract). A purely preparatory AC is marked `[enabling]`
   and must name the goal it paves the way for — never let the whole plan be enabling.
5. **Failure-mode annotated** where applicable: `→ G# / F#`.

#### Anti-pattern reference

| ❌ Not acceptable | Why | ✅ Replace with |
|---|---|---|
| "`app/storage/local.py` has been deleted" | measures the edit; the goal can be broken | "A 20MB upload can be downloaded back through the returned link, byte-identical" |
| "the reports page components have been implemented" | container layer | "Open the reports page → click a row → the drawer shows details whose amounts sum to the `total` returned by the detail endpoint" |
| "user registration works" | undecidable | "Submitting a new email + password returns 201 and the session list shows the new account; a duplicate email is rejected with the message `This email is already registered` shown under the field" |
| "the form can edit a field and save it" | single-element round-trip | "Saving without edits keeps the field set equal to the reference implementation's field set — a missing group is visible as a missing section" |
| "the full test suite passes" | green before the change too | drop it, or mark `[enabling]` and name the `G#` it serves |

**Extra requirement for bug fixes and refactors**: such plans target "behaviour unchanged" or "a
specific behaviour fixed", so they must contain a **specifically named** regression AC — naming the
old behaviour to re-verify and stating that it is broken before the fix. "The suite passes" guards
nothing: the tests for the original bug may not cover it.

### 6. Pre-flight Self-Audit 

Run over your own draft **before** reporting. Each check targets FM1/FM2/FM3. Fix the plan; do not explain it.

| # | Check | How | Failing signal |
|:-:|---|---|---|
| 1 | **Perfect-execution inversion** | Assume every task and every AC is completed flawlessly. In one sentence: does the user's opening sentence now hold? | You need qualifiers ("basically, except…") → the breakdown is wrong, not the executor |
| 2 | **Green-but-unmet list** | Actively write **≥3 concrete paths** where every AC is green and the goal still fails: missed interaction, boundary, platform difference, integration seam, migration, concurrency, rollback, empty data. | Not one comes to mind → you have not thought hard enough. Every path gets an AC, a task, or a non-goal |
| 3 | **Clause → task closure, walked backwards** | For each `G#` ask "if it broke, which AC goes red?"; then for **every clause** of every `G#`, point at the task that carries it. | No answer = no guard; a clause with no task = FM3. Add tasks — never reword the goal to close a hole |
| 4 | **Numbers and sources** | Does every number / "N places" / "N files" trace to a read-only check you actually ran, stated in the plan? | One number from memory → verify it or delete the claim |

### 7. Write the Plan Document

Write to `plans/`; filename from the core topic, lowercase English with hyphens and date-created.
("build a blog platform" → `plans/blog-platform-plan-20260708.md`).


#### Document template

````markdown
# {计划标题}

## 概述
- **目标**：{用户的原始目标，尽量保留用户原话，不要美化}
- **背景**：{用户提供的背景信息}
- **约束条件**：{时间、预算、技术栈、架构约束等}
- **非目标**：{本计划明确不做的事 + 为什么不做 + 后来谁继承}

## 目标契约（Goal Contract）
> 每条 `G#` 都必须是可观测的行为；执行完计划后逐条走一遍这里，而不是只对任务清单打勾。默认不超过 5 条。

| # | 触发条件 | 可观测结果 | 判定口（谁做哪个操作、看到什么） | 可达性（靠什么实现 / 最大未知） |
|:-:|---|---|---|---|
| G1 | {在什么场景/输入下} | {从外部能看到什么} | {验收人执行：{操作} → {看到什么}} | {Task N.M 实现；最大未知：…} |
| G2 | ... | ... | ... | ... |

**端到端验收脚本**：{把 G1..Gn 串成一次真实验收的操作序列，以及每一步的预期结果 —— 写操作，不写命令。执行到最后一个 Task 时照此走一遍。}

## 风险与失效模式
> 来自 Step 3。每条破法都必须有去向（AC / 非目标 / 新任务），不许悬空；拦截点只写阶段或 Task N.M。

| `G#` / `F#` | 破法（谁、在哪个操作下、看到什么错） | 拦截点 | 去向 |
|:-:|---|---|---|
| G2 / F1 | {只做了 CSV 分支；XLSX/PDF 的字段对齐与分页未做} | Task 2.3 | AC |
| G3 / F1 | {...} | — | 非目标：{原因} + {谁继承} |

## 相关材料
- {材料1：需求文档 / 链接 / 文件路径（对齐类目标请给到文件 + 行号）}
- {材料2：参考实现 / API 定义 / 设计稿}
> 定量声明的出处：{哪个数字来自 `grep -c` / `wc -l`，何时核的}。

## 总体方案
{技术选型、架构决策、关键设计思路，以及"为什么这个方案能让 G1..Gn 成立"}

## 执行计划

### Phase 1: {阶段名称}
**目标**：{本阶段目标}

**阶段验收标准（阶段结束时可演示的状态，不是任务 AC 的并集）**：
- [ ] {可观测状态1} — → G#
- [ ] {可观测状态2} — → G#

#### Task 1.1: {任务名称}
- **目标**：{这项任务让用户能多做哪件事 / 解锁哪个行为}
- **关键决策**：{执行者必须做对的 1–3 个选择，不写实现脚本}
- **产出物**：{模块 / 端点 / 页面 / 迁移}
- **依赖**：无
- **验收标准（2–5 条可观测结果）**：
  - [ ] {谁做哪个操作、看到什么} — → G1
  - [ ] {…} — → G1 / F1
  - [ ] {铺垫性产出} — `[enabling]` — → G1

#### Task 1.2: {任务名称}
- **目标**：…
- **关键决策**：…
- **产出物**：…
- **依赖**：Task 1.1
- **验收标准**：
  - [ ] {…} — → G2

### Phase N: {阶段名称（简单任务不需要）}
...

### Task {末尾}: 端到端目标验收
> 收尾任务，依赖全部实现任务。它的 AC 就是「目标契约」里的 `G#` —— 不允许改写成任务清单的复述。

- **目标**：证明用户最初的目标真的达成了，而不只是任务都做完了
- **关键决策**：逐条走「端到端验收脚本」，记录每条 `G#` 的实际观测结果与证据
- **产出物**：{验收记录：每条 `G#` 的实际结果 + 证据}
- **依赖**：Task 1.1, 1.2, …, {所有实现任务}
- **验收标准**：
  - [ ] G1 {可观测结果} — → G1
  - [ ] G2 {可观测结果} — → G2

> **简单任务**：不需要单独的验收任务，把 2–3 条 `G#` 作为最后一个任务的 AC 即可，但要保留"这个任务是照着目标验收的"这一性质。

## 执行记录
> 执行期按 Task 追加；本计划引用的"验证点"落在这里时，必须真的在本节出现。

- `### Task {N.M} spike`：{结论 + 依据文件}
- `### Phase {N} Go/No-Go`：{前置 spike 结论 + 本阶段可演示状态；不通过则回计划调整}

## 未解决的问题
- {需要在执行前澄清的问题}
（原则上应为空：所有问题在写计划前与用户确认）
````

### 8. Report to the User

1. **Plan overview**: how many phases and tasks; one file or index + sub-plans (and which split
   trigger was met).
2. **Goal contract**: restate `G1..Gn` in one line each — the most important thing for the user to
   check.
3. **Risks and interception**: per `G#`, the failure mode you designed against and its intercept
   point; which goal might be unreachable under the constraints and how the plan de-risks it.
4. **Clause closure**: every clause of every `G#` has a task carrying it; missing count is 0
   (mention anything turned into a non-goal, with the reason).
5. **Decisions, assumptions, materials**: key decisions, assumptions that could invalidate the plan,
   and a request that the user confirm the cited materials are accurate and complete.
6. **Next step**: say that `review-plan` gates the plan before execution and `create-tasks` produces
   the executable task tree. Ask whether to review, adjust, or proceed.

**Never start executing any plan steps without explicit user confirmation.**
