---
name: create-plan
version: "2.0.0"
description: "Generate a detailed, verifiable plan based on user input. Always use this skill when asked to perform any complex task — building a system from scratch, creating a significant feature, refactoring, migrations, or any multi-step engineering work."
---

# Create Plan

Produce a **complete, verifiable plan document**.

## The Failure Modes This Plan Must Prevent

Plans fail in three ways that all look like success on the surface.

### Failure Mode 1 — All Green, Goal Unmet (the ACs measure the edits, not the goal)

The mechanism is always the same: the ACs measured *the edits the executor made* rather than *the behavior the user wanted*.

> Classic example — a plan to migrate file uploads from local disk to object storage declares these ACs, and all of them go green:
>
> - ✅ `app/storage/local.py` has been deleted
> - ✅ `grep -r "local_storage" src/` returns nothing
> - ✅ The full test suite passes
>
> Not one of them says "after a user uploads a 20MB file, the content fetched back through the returned download link is byte-identical to the original". Delete the local implementation, clean up the imports, the tests still go green — while upload may already be broken for anything over 5MB. Multipart upload, retries, resumable transfer — the places where this actually breaks — have no AC touching them at all.
>
> The ACs were **implementation-shaped** ("did the edit happen?"), not **goal-shaped** ("does the user's problem go away?").

So the single property this skill optimizes for: **if an executor satisfies every AC perfectly, the user's original sentence must become true.**

### Failure Mode 2 — Precise ACs That Measure the Wrong Point (ACs grown on the wiring layer, not on the risk)

Every AC is measurable and reproducible, yet what it measures is "the wiring happened" rather than "the part of this goal that breaks most easily is intact". Three recurring shapes:

- **Stopping at the container layer**: the goal is "the user can export a report", and the ACs only assert "the export job was created" / "the file was generated", never that the file's content matches the source data item by item.
- **Verifying only one corner of the declared scope**: the goal says "support CSV / XLSX / PDF", the ACs only exercise CSV.
- **Equivalence classes tested as a single-element round-trip**: the goal is "field alignment with the reference implementation", and the ACs only check "one field can be edited and saved", so **omitting an entire group of fields still goes green** ("absent" also satisfies "the other fields are unchanged").

Fix: Step 3 first enumerates how each goal breaks, and Gate 5 in Step 5 forces every break path to have an intercepting AC.

### Failure Mode 3 — Mentioned, But No Task / No AC

The plan body writes "the config panel", "the sidebar info", "the defects that must be fixed along the way", "equivalent to X"; readers assume it is scheduled, and the executor has nothing to do. Typical misses:

- an **entire feature block** (a whole panel / a whole page / a whole format branch) gets one sentence and no task;
- a parameter the server **has supported all along** is never sent by the client, and the plan mentions neither side;
- the interaction chain stops at "the request was sent", and nobody verifies that the consumer actually processes and renders it;
- **existing interactions** touched by the refactor get zero regression ACs, so breaking them can only be discovered by luck;

Fix: the delivery closure table in Step 6.

### The Common Root

Plans grow **out of the implementation structure** (which files/modules must change) instead of being derived **from the goal and its risks** (what the user wants → how it breaks → who guards each break).

## ⚠️ Core Constraint

**You may ONLY create the plan document. You must NOT execute any concrete steps of the plan.**
- Do not run any build, modification, deployment, or similar operations
- Do not call any tool that changes system state or files (except writing the plan document itself)
- Your sole output is a plan document (Markdown by default)

## Core Principles

**1. Goal attainment, not task completion.** The plan is finished when the user's original sentence is true — not when the task list is exhausted. Treat "all ACs green" as a *hypothesis* about goal attainment, and design the plan so the hypothesis is actually tested.

**2. ACs are the goal's measuring instrument.** A precise AC that doesn't measure the goal is worse than a vague one that does, because it manufactures false confidence. Every AC must be traceable to a goal behavior, and must be phrased as an observable outcome rather than as an edit. See Step 5.

**3. Attainable.** Prove reachability: name the mechanism behind each goal behavior, push the riskiest unknowns to the front as explicit validation tasks, and if something is genuinely out of reach, renegotiate scope with the user *now* rather than discovering it at task 12.

**4. User-approved.** Unclear requirements, important details, and key decisions must all be clearly communicated with the user using `ask_user`. Ask only one question at a time to avoid information overload.

**5. Single Source of Truth.** The same fact — a file path, a field list, a UI copy string, a numeric claim, a cross-phase contract — is defined in exactly **one** place; everywhere else references it. Cost when violated: one fact stated three ways makes the acceptance script's "clean environment" step clean the wrong path, and every conclusion derived from it is wrong. For split plans this is a correctness requirement (Step 7).

## Steps

### 1. Deep Understanding & Research

- **Explore context**: Understand the problem background and current state. If workspace exploration is needed, assign `explorer` to provide an overview; if external information is needed, use `web_search` and `web_fetch`.
- **Gather materials**: Proactively search and list relevant reference materials:
  - Requirements docs, technical proposals, API definitions
  - Existing code references (use `glob` / `grep` to find key files)
  - External documentation links (official docs, technical blogs)
  - Design mockups or prototype links
- **Analyze goals & constraints**: Understand the user's objectives, requirements, and constraints
- **Evaluate trade-offs & confirm**: Consider possible approaches, evaluate trade-offs, give constructive recommendations at key decision points
- **Identify risks**: Identify potential risks and challenges, propose mitigation strategies

### 2. Define the Goal Contract

Before designing any task, pin the goal down in a form that can be *checked*.

**Translation technique.** Take the user's own words and convert them into numbered, observable behaviors. Three questions reliably do the work:

- **"Once this is done, which thing can the user do that they cannot do today?"** — if you can't answer this, you don't yet understand the goal; go back to `ask_user`.
- **"If this feature broke, at which step would the user notice?"** — the answer names the observation point, which becomes the AC's verification method.
- **"Which operation would the person accepting this goal perform by hand?"** — write that operation down; it is your end-to-end acceptance script.

Each goal behavior `G#` must have all three of:

| Field | Meaning | Counter-example |
|------|------|------|
| **Trigger** | Under which scenario/input it happens | "The system supports file upload" |
| **Observable result** | What can be seen/measured from outside the system | "Upload works fine" |
| **Judgement method** | Who judges it happened, with which operation/command | "The tests pass" |

**Count ceiling: ≤5 `G#` by default.** Only genuinely large plans (multiple subsystems, multiple clients, cross-service) may exceed it, and must explain why the goals cannot be merged.

These signals mean you are splitting tasks, not distilling goals:

- one `G#` maps exactly to one task → it is a task goal or an AC; demote it
- several `G#`s describe different sides of the same scenario ("can upload" and "can delete" within one flow) → merge them into "the user can complete the X flow" and push the details down into ACs
- the number of `G#`s approaches the number of tasks → you wrote a task list
- one `G#` needs "and" to join two unrelated things → either split it into two, or cut the secondary one

Distillation technique: **group by user scenario, not by feature bullet**. A single "the user can complete a full checkout flow" usually absorbs a dozen sub-behaviors (payment, inventory, notification) — those become ACs beneath it instead of `G#`s of their own.

**Also write down, in the same section:**

- **Non-goals**: what this plan deliberately does *not* do. This is what stops scope creep from turning into missing requirements later. **For "align with / port / match X" style goals, the alignment scope must be enumerated on both sides**: a list of what IS aligned (pages / panels / interactions / fields), and a list of what is deliberately NOT — each with a reason. Without the second list, "align with X" silently means "whatever got implemented", and neither the executor nor the reviewer can tell a miss from a deliberate mismatch.
- **Key assumptions**: what you are assuming about the environment, existing code, APIs, user behavior. Each assumption is a risk; the ones that could invalidate the whole plan must be verified by an early task (see Attainability below).
- **Attainability**: for each `G#`, name the concrete mechanism/task that will produce it, plus the biggest unknown and how you will find out early. If a `G#` cannot be reached within the stated constraints, **stop and renegotiate with the user** — an unreachable goal silently converted into green ACs is the worst possible outcome.

For a simple task, this section is 3–5 lines. For a complex one it may be a short table. Scale it, don't skip it.

### 3. Map How Each Goal Breaks

The goal contract says *what must be true*. This step says *how it will go wrong*.

For every `G#`, list **≥2 concrete failure modes (≥3 for complex plans)**, plus who intercepts each one:

| G# | F# | Failure mode (who, under which operation, sees what wrong) | At which step the user notices | The AC / non-goal / added task that intercepts it |
|:-:|:-:|---|---|---|
| G2 | F1 | Only the CSV branch was built; field alignment and pagination for XLSX / PDF were not | Export an XLSX → column count and types differ from CSV | Task 2.3 AC#2 (parameterized over 3 formats) |
| G2 | F2 | Export "succeeds" but content is truncated (pagination boundary) | Export 50k rows, open the file, find only 10k | Task 2.4 AC#1 (assert row count == source row count) |
| G5 | F1 | Only the main form fields implemented; a whole group of sub-settings missing (the AC only checks a single-field round-trip, still green) | Open the form, the "Advanced" group is missing | Task 3.1 AC#4 (field-set equivalence) |

**Writing requirements**

- **Be specific**: "export might have problems" ❌ / "exporting 50k rows drops the last 137 rows at the pagination boundary" ✅; "the config may not be aligned" ❌ / "the reference implementation has 4 'Advanced' sub-items, this plan implements 1" ✅
- **Sweep the seams, category by category** (where a category does not apply, write "not applicable" and the reason; never skip a whole category):

| Seam | Question to ask about this goal | Observed miss |
|---|---|---|
| **Content layer vs container layer** | Does my AC assert "the thing arrived / the artifact was produced", or "the artifact's content is correct"? | All 6 ACs of an export goal sit at the "job created / file generated" layer; not one checks the file content against the source data |
| **Set completeness** | Is "align with X" written as **set equivalence** (field / option / branch set == X's set)? When you only verify "edit one element and round-trip it", "a whole group missing" is also green | The form only checks one field's round-trip + "the other fields are unchanged" → a whole group is missed ("absent" also satisfies "unchanged") |
| **Entry authenticity** | Does the AC go through the real entry point (the command the user types / the HTTP endpoint), or through a constructor call that bypasses it? | The unit test's constructor happily takes the parameter and everything is green, but the real entry point never passes it down (the defect survives untouched) |
| **Scope coverage** | Is every item of the declared scope (all pages / all clients / all strategies / all formats / all storage backends) verified? | The goal says "three formats / four clients", the ACs cover one |
| **Integration seam** | Is A's output really **consumed and effective** in B, or did you only verify "A sent it"? | Only asserts the event / request was sent, never that the consumer finished processing and reflected the result in user-visible state |
| **Timing / intermediate state** | In progress, switching, reloading, after undo, interleaved concurrency — verified? | The merge logic is tested on first load only; the "reload after undo" seam is unguarded |
| **Regression of existing behavior** | Do the existing interactions / existing callers touched by this change have regression ACs? | During the refactor several existing interactions were broken and nobody noticed (only the new feature had ACs) |
| **Degraded / empty / first-use state** | What does it look like when upstream is unreachable, the list is empty, config is missing, or old data was never migrated? | — |

- **Every failure mode has exactly three possible destinations**: ① an intercepting AC (write `Task N.M AC#k`) ② a non-goal (state why it is not fixed and who inherits it) ③ add a task now. **None of the three = a hole in the plan**; never leave it as a "known risk".
- This table **goes into the plan document** (`## 重点与失效模式`): the Step 8 self-audit and `review-plan` both reconcile against it, and the reviewer **re-lists it independently** and compares — a break path that neither side lists is a real hole.

### 4. Structure the Plan Hierarchically

Organize the plan into a clear hierarchy. **Every element must be verifiable.**

**⚠️ Simplicity Rule** (determine structure before defining details): The plan's structure must be proportional to the task's complexity. **Default to the simplest structure that adequately covers the work.**

- **Simple tasks** (bug fixes, small features, single-module changes): Use **exactly one phase** with 2-5 focused tasks. Do NOT split into multiple phases just to follow the template.
- **Moderate tasks** (multi-module features, moderate refactoring): Use at most **3 phases**, each with at most **5 tasks**.
- **Complex tasks** (new systems, large-scale refactoring, multi-service coordination): May exceed 3 phases or 5 tasks per phase, but **must justify** why simpler structure is insufficient.

In all cases: **prefer fewer phases with slightly larger tasks over many small phases.**

Also proportional: a simple plan needs 2–3 `G#`s, a coverage matrix that's 2 rows, and an end-to-end check folded into the last task. Never multiply sections for a one-file change.

---

#### Phase Division: High Cohesion

When deciding **where to draw phase boundaries**, apply the cohesion principle:

- **One concern per phase**: A phase should represent a single, self-contained capability or milestone (e.g., "the data layer", "the API layer", "the UI layer"). If a phase name needs "and" (e.g., "data and API"), it's doing too much.
- **Phase goal must be independently demonstrable**: At the end of a phase, the system should be in a coherent, *showable* state. Describe that state as the phase AC — not as a list of files that now exist.
- **Minimize cross-phase coupling**: Between phases, define a **clear contract** (data schema, API interface, shared type definitions). Later phases should depend on the *contract*, not on internal implementation details.
  - ✅ Good: "Phase 2 consumes the REST API endpoints defined in Phase 1"
  - ❌ Bad: "Phase 2 needs to modify the internal helper functions created in Phase 1"

**The phase-AC red line**: phase acceptance criteria **must not be** the union of the phase's task ACs. If it is a union, it necessarily turns green as the tasks turn green, which means it verifies nothing. A phase AC should answer "at the end of this phase, which demonstrable state is the system in, and which operation shows it".

#### Task Division: Low Coupling + Parallelism

Each phase contains concrete tasks. When dividing tasks within a phase, optimize for **independent executability**:

- **Self-contained tasks**: Each task should be completable without needing the *internal details* of sibling tasks. If Task A needs an output artifact from Task B, that's a **dependency** — minimize such edges.
- **Prefer wide over deep**: Aim for **more tasks with fewer dependencies** (wide graph) over **fewer tasks with long sequential chains** (deep graph). More parallelism = faster completion.
- **Identify the critical path**: Some tasks must be sequential (e.g., schema → migration → model). Keep the critical path as **short as possible**; everything off it branches out in parallel.
- **Parallelism annotation**: For each phase, explicitly mark which tasks can run in parallel and which must be sequential. This feeds `create-tasks` dependency setup and `execute-tasks` scheduling.

Every task must include:
- **Goal**: What the task aims to achieve (in terms of the behavior it unlocks, not the files it touches)
- **Steps**: Specific, executable step descriptions
- **Expected output**: What concrete artifacts result (files, APIs, passing tests, etc.)
- **Dependencies**: Which other tasks (by task ID) must complete first. Use `none` or `[]` for none.
- **Acceptance Criteria (AC)**: **Must** list 2-5 criteria, phrased per Step 5, each with a verification method, a `→ G#` link, and the failure mode it intercepts (`F#`, when goal-shaped).

#### Coupling & Cohesion Checklist

Before finalizing the structure, verify each item:

| Check | Question |
|-------|----------|
| **Parallelism** | In each phase with 3+ tasks, can at least 2 tasks run concurrently? If all tasks are strictly sequential, reconsider the phase boundary. |
| **Independence** | Could a single executor pick up any task and complete it using only: that task's steps + the phase's shared contract + the referenced materials? |

**Back-check against Step 3**: every row of the failure-mode ledger whose interception column says "an added task" must now be a real task with ACs. If a failure mode spans two subsystems, that is a *task boundary signal*, not a risk to note.

### 5. Write ACs That Actually Guard the Goal

This is where failure modes 1 and 2 from the top of this document get closed. Every AC must pass **six gates (0–5)** — Gate 0 refuses dormant ACs, Gate 5 refuses ACs that guard the wiring instead of the risk.

#### Gate 0 — Measure the Baseline (no dormant ACs)

Every AC expressed as a command / grep / test must be **run once while writing the plan**, and recorded as a triple: what it yields today → what it must yield after the change → what happens if the change is not made:

| State | Meaning | Action |
|---|---|---|
| ❌ today → ✅ after | Has discriminating power; a genuine guard | Keep |
| ✅ today → ✅ after | **Dormant AC** (no discriminating power); typical when the `grep` literal does not even exist today, or when "the full test suite passes" was already green before the change | Change the assertion (use a pattern **that matches today** — e.g. tests build paths by concatenating segments, so the AC should grep a fragment such a pattern can hit, not the whole path literal), or turn it into a named test case, or downgrade it to `[enabling]` and stop counting it as a guard |
| ❌ today → still ❌ after | **Unreachable AC**: no step in the plan turns it green (e.g. another copy of the same anti-pattern survives elsewhere and no task handles it) | Add the missing step to a task, or narrow the AC's scope to what this task really covers |

#### Gate 1 — Goal-shaped, not implementation-shaped

**The question that settles it: could this AC pass while the goal stays broken?** If yes, it's implementation-shaped, no matter how precise and measurable it looks.

Two operational tests:

- **Equivalent-refactor test**: if I replace the corresponding implementation with an equivalent one (rename the file, change the internal structure, split it into two functions), does this AC still hold? If it fails, it measures the implementation, not the goal.
- **Mutation check**: if I revert this change, does the AC turn red? If not, it guards nothing.

Implementation-shaped ACs aren't forbidden — they're just **enablers**, not goal evidence. Mark them `[enabling]` and make sure the plan still has goal-shaped ACs.

#### Gate 2 — Decidable

Someone who never read this plan's code must be able to say pass/fail without judgment. Ban subjective verbs:

> works / good / complete / reasonable / correct / usable / smooth / clear / effective / elegant / meets requirements

Replace each with the observation that would make you say it. "Error handling is complete" → "submitting an empty email shows `Email is required` under the email field within 1 second, and no request is sent (Network panel shows no POST)".

#### Gate 3 — Name the verification method

Every AC ends with `— Verify: {method}`. Only three forms are acceptable:

1. **A copy-pasteable command** — `curl -s localhost:9000/api/health | jq .status` → `"ok"`
2. **A named test case** — `pytest tests/test_uploader.py::test_resume_after_connection_drop` passes (named down to the case; a directory-level "everything passes" is not accepted)
3. **Numbered manual steps** — with concrete inputs and expected screen state

"The full test suite passes", "lint passes", "coverage ≥70%" are **gates**, not goal evidence — unless you can show which `G#` they cover, mark them `[enabling]`.

#### Gate 4 — Goal-linked

Every AC is annotated `→ G#` or `[enabling] → G#`. An AC you cannot link to any goal behavior is either noise (delete it) or evidence that you missed a goal behavior (add it to the goal contract).

An enabling AC must say which goal it paves the way for. A task that is *entirely* enabling (dependency upgrades, scaffolding, standalone utility functions) is legitimate — mark it, but **never let the whole plan be enabling**, because then nothing guards the goal.

#### Gate 5 — Intercepts a failure mode

Every AC additionally names the failure mode it intercepts from Step 3, written `→ G# / F#` (F# = that goal's failure-mode index). An AC that intercepts nothing is decoration: delete it, or admit it's `[enabling]`.

Three requirements per `G#`:

| Requirement | Criterion | Counter-example |
|---|---|---|
| **The risk is covered** | In the Step 3 table, every failure mode of that goal has an AC (or a non-goal) in its interception column | The goal listed "three export formats" as a failure mode, the ACs cover one |
| **At least one content-layer / real-entry AC** | At least one AC asserts **user-visible output** and passes through the **real entry point** (the command the user runs, that HTTP endpoint), rather than a constructor that bypasses it or a direct call to an internal function | All ACs sit at the "job was created / component exists" layer |
| **Equivalence written as set equivalence** | For "align with X / equivalent to X" goals, the AC asserts **set equality** (field set == X's field set), not a single-element round-trip | "one field can be edited and saved" — half the fields missing still passes |

#### AC Anti-Pattern Reference Table

| ❌ Implementation-shaped / undecidable | ✅ Goal-shaped / verifiable |
|---|---|
| `grep -r "local_storage" src/` returns nothing | `[enabling]` only cleans up leftover references; it cannot serve as goal evidence — → G1 |
| The three components on the reports page have been implemented | Open the reports page → click a row → the drawer shows the details, and the detail amounts sum to the `total` returned by `GET /api/reports/{id}` — Verify: numbered steps 1–5 — → G2 |
| User registration works | Submitting a new email + password returns 201 with a body containing `id/email/created_at`; a duplicate email returns 409 with `This email is already registered` — Verify: two `curl -X POST ...` commands — → G3 |
| The form can edit a field and save it | Saving without edits submits a key set == the reference implementation's field-path set (set equivalence); one missing key fails — Verify: `pytest tests/test_form.py::test_field_set_matches_reference` — → G5 / F1 |
| `grep -rn "src/legacy/module.py" tests` prints nothing | Switch to a pattern **that really matches today** (tests usually build paths by concatenating segments, so grep the fragment rather than the whole path literal), and document the mutation check: reverting to the old implementation must turn it red — → G6 / F3 |

**Generality requirement**: the table above and every example in this document are domain-neutral illustrations; replace them with the user's own scenario when writing a plan. Do not copy the sample paths, commands or terminology.

**Extra requirement for bug fixes and refactors**: such plans target "behavior unchanged" or "a specific behavior fixed", so they must contain a **specifically named** regression AC — naming the old behavior to re-verify, and stating that the new test is red before the fix. Writing only "the full test suite passes" guards nothing: the tests for the original bug may not cover it at all.

### 6. Close the Mention → Task → AC Loop

Failure mode 3 is the cheapest to prevent and the most expensive to discover (see above).

**Enumeration sources (not one of them may be skipped)**

| Source | What to extract | Observed miss |
|---|---|---|
| **Every clause** of every `G#` | "supports CSV / XLSX / PDF" = 3 entities; "list + start/stop + error report" = 3 behaviors; "(left list / middle content / right detail)" = 3 regions | The goal named three formats; the XLSX branch has no task |
| "Defects, inconsistencies, must fix, differs from X" in the overview / background | Each defect = one entity | A defect was listed under "must fix as well"; the task did half of it → fake fix (the ACs verified only that half, still green) |
| Every non-goal | Must answer "why not fix it" and "what inherits it later" | Something the user actually wants is written up as a non-goal, hiding a miss |
| **Every step** of the acceptance script | Every step must be carried by some `G#` AC | The script has a step checking the field list, yet no `G#` AC carries it → it can be skipped at acceptance |
| The reference implementation in the materials | "Align with X" → X's list of fields / panels / interactions / empty states / error handling | Only the main path is aligned; X's secondary interactions and empty states are all dropped |
| **Every** coding rule / architectural convention | Each needs a gate, or an explicit "checked manually" note that the review then checks by hand | Claiming "all 7 rules are grep-checkable" when only 4 actually have gates |
| The "response" of every risk row | Is there a task that carries the response? | The risk is written down, but nobody owns it in the tasks |

**Produce the delivery closure table (written into the plan document as `## 交付闭环表`)**

| Entity | Source | Task | AC | Status |
|---|---|---|:-:|---|
| XLSX branch (field alignment + pagination) | G2 clause "CSV / XLSX / PDF" | Task 2.3 | AC#2–#3 | ✅ |
| The parameter pass-through defect listed as "must fix" | Background "known defect ②" | Task 1.1 step 3 | AC#5 | ✅ |
| The "bulk operations" entry in the reference implementation | Materials: reference checklist | — | — | Non-goal (reason + inheritance stated) |

- Status takes exactly four values: `✅` (task + AC present) / `Non-goal` (reason stated) / `enabling` (has a task, guarded by some goal's gate) / `❌ Missing` (must be driven to zero).
- **An empty task column → add the task. Never turn the table green by rephrasing the `G#`** (deleting a format branch from the goal upgrades "missed work" into "broken promise").
- One more hard rule: **every assertion in the plan must be verifiable**. If you write "severe duplication in built-ins: 4 stores each carry a `_clean_error_message`, 3 places carry `_sanitize_id`", attach the `grep -c` command; if you write "1213 lines", attach `wc -l`.

### 7. Write the Plan Document

Write the complete plan to a Markdown file under `plans/`.

**File naming**: Generate the filename from the core topic of the user's input, lowercase English with hyphens:
- "build a blog platform" → `plans/blog-platform-plan.md`
- "refactor payment module" → `plans/payment-module-refactor-plan.md`

#### 7a. Single file or split into sub-plans? Default: single file

**Default: one plan = one file** — up to 4 phases / ~20 tasks can still be read in a single file. The only reason to split is that **readability has become a correctness problem**: when the file is too long for anyone to read in one sitting, executors start working from the summary, reviewers skip sections, and skipped sections = missed items.

**Split only when ≥2 of the following hold** (with just 1, try compressing first: drop restatements, turn the materials list into references, merge small tasks):

| Trigger | Why it breaks the single file |
|---|---|
| phases ≥ 5 **and** tasks ≥ 20 | a single file can no longer support the "task ↔ goal ↔ AC" mental model |
| projected length > 600 lines / > 50KB | beyond one-read budget, so readers will necessarily skim |
| spans ≥ 3 independent subsystems, each with its own `G#` and end-to-end script | three acceptance narratives drown each other in one file |
| needs multiple execution batches, delivered over weeks, with a batch handed off mid-way | a sub-plan = an independently transferable unit |

If none hold, **do not split**. Splitting too finely (a 50-line file, tasks cross-referencing each other across files, the `G#`s copied four times) is worse than a long file.

**When you do split, use this layout** (index + per-phase sub-plans + contract file):

```text
plans/{topic}-plan.md                    # index (target ≤250 lines)
plans/{topic}/phase-1-{slug}.md          # sub-plan: everything this phase needs to be executed independently
plans/{topic}/phase-2-{slug}.md
plans/{topic}/contracts.md               # single source of truth for cross-phase contracts (types/schema/API/config keys)
```

| File | Must contain | Must NOT contain |
|---|---|---|
| **Index** | overview, goal contract `G#` (**the only definition**), end-to-end acceptance script, goal coverage matrix, failure-mode ledger, **task index table** (`Task N.M / name / dependencies / G#`), phase map (one line per phase: goal + sub-plan link), global risks, delivery closure table, execution log | task step details, the body of phase ACs (a link + a one-line summary only) |
| **Sub-plan** | this phase's goal, phase ACs, parallel execution graph, all fields of this phase's tasks (goal / steps / expected output / dependencies / ACs), the material entries this phase uses, this phase's risks | adding or rewording `G#` (references only), the coverage matrix (there is only one, in the index), redefining cross-phase contracts |
| **contracts.md** | cross-phase shared types / data schemas / API fields / config keys / path constants, each annotated "who produces, who consumes" | any task step or AC |

**Two iron rules for multi-file plans**

1. **`G#` is defined exactly once, in the index, and there is only one coverage matrix** (also in the index), produced by reverse-aggregating the `→ G#` annotations of the sub-plan ACs. To change a goal → change the index, then recompute the matrix. One goal with two wordings = two goals.
2. **Numbering is unchanged**: still `Phase N` / `Task N.M`, and the index's task table matches the sub-plans one to one. That way `create-tasks` / `execute-tasks` need no rework — they just "read the index + read the current phase's sub-plan".

**Document template** (single file; for a split plan the same template is distributed — overview / goal contract / matrix / failure-mode ledger / closure table / risks go in the index, phases and tasks go in the sub-plans):

````markdown
# {计划标题}

## 概述
- **目标**：{用户的原始目标，尽量保留用户原话，不要美化}
- **背景**：{用户提供的背景信息}
- **约束条件**：{时间、预算、技术栈、架构约束等}
- **非目标**：{本计划明确不做的事，防止范围蔓延}

## 目标契约（Goal Contract）
> 每条 `G#` 都必须是可观测的行为；执行完计划后逐条走一遍这里，而不是只对任务清单打勾。默认不超过 5 条。

| # | 触发条件 | 可观测结果 | 判定方式 | 可达性（靠什么实现 / 最大未知） |
|:-:|---|---|---|---|
| G1 | {在什么场景/输入下} | {从外部能看到什么} | {命令 / 具名测试 / 编号操作步骤} | {Task N.M 实现；风险：…} |
| G2 | ... | ... | ... | ... |

**端到端验收脚本**：{把 G1..Gn 串成一次真实验收 —— 具体操作序列，以及每一步的预期结果。执行到 Task {最后一个} 时照此脚本跑一遍。}

## 目标覆盖矩阵
> 双向检查：每条 G 有没有 AC 守护它？每条 AC 是不是在为某条 G 服务？

| G# | 守护它的 AC（任务#） | 反演：若这条 G 坏了，哪条 AC 会变红 |
|:-:|---|---|
| G1 | Task 1.1 AC#2, Task 3.2 AC#1 | `test_cross_turn_recall_after_compression` |
| G2 | ... | ... |

**未被覆盖的 G**：{必须为空。若不为空，说明缺任务 —— 补任务，不要靠改 AC 措辞掩盖。}

## 重点与失效模式
> 来自 Step 3。每条失效模式都必须有去向（AC / 非目标 / 新任务），不许悬空。

| G# | F# | 失效模式（谁、在哪个操作下、看到什么错） | 用户如何察觉 | 拦截它的 AC / 非目标 |
|:-:|:-:|---|---|---|
| G3 | F1 | {…} | {…} | Task 1.4 AC#4 |

## 交付闭环表
> 来自 Step 6。任务列为空 = 漏项，必须清零。

| 实体 | 出处（G#分句/背景缺陷/脚本 step/材料/规范条） | 任务 | AC | 状态 |
|---|---|---|:-:|---|
| {…} | {…} | Task {N.M} | AC#{k} | ✅ / 非目标 / enabling |

## 相关材料
{为执行此计划需要参考的材料清单，帮助执行者快速建立上下文}
- {材料1: 需求文档 / 链接 / 文件路径（对齐类目标请给到文件+行号）}
- {材料2: 参考实现 / API 定义 / 设计稿}
> 任何定量声明都附核实命令（见 Step 6）：`{cmd}` → {预期输出}。

## 总体方案
{技术选型、架构决策、关键设计思路，以及"为什么这个方案能让 G1..Gn 成立"}

## 执行计划

### Phase 1: {阶段名称}
**目标**：{本阶段目标}

**阶段验收标准**（独立于任务 AC 的并集：描述本阶段结束时系统处于哪个可演示状态，用什么操作能看到）：
- [ ] {标准1} — 验证: {方式} — → G#
- [ ] {标准2}

**并行执行图**：
```
Task 1.1 ──┐
            ├─→ Task 1.3 ──→ Task 1.4
Task 1.2 ──┘
```
> Task 1.1 和 1.2 无互相依赖，可并行。Task 1.3 依赖二者产出。

#### Task 1.1: {任务名称}
- **目标**：{这项任务让用户能多做哪件事 / 解锁哪个行为}
- **依赖**：无
- **步骤**：
  1. {步骤1}
  2. {步骤2}
- **预期产出**：{产出描述}
- **验收标准**：
  - [ ] {可观测结果} — 验证: {命令 / 具名测试 / 编号步骤} — → G1 / F1
  - [ ] {可观测结果} — 验证: {方式} — → G1 / F2
  - [ ] {实现约束} — `[enabling]` — → G1

#### Task 1.2: {任务名称}
...
#### Task 1.3: {任务名称}
- **依赖**：Task 1.1, Task 1.2
...

### Phase N: {阶段名称（简单任务不需要）}
...

### Task {末尾}: 端到端目标验收
> 这是本计划的收尾任务，依赖全部实现任务。它的 AC 就是「目标契约」里的 G# —— 不允许改写成任务清单的复述。

- **目标**：证明用户最初的目标真的达成了，而不只是任务都做完了
- **依赖**：Task 1.1, 1.2, …, {所有实现任务}
- **步骤**：
  1. 按「端到端验收脚本」逐条执行
  2. 记录每条 G# 的实际观测结果（贴命令输出 / 截图 / 测试报告）
  3. 任何一条 G# 不成立 → 回到对应任务修复，不得在此处把 AC 改成"已知问题"
- **预期产出**：{验收记录：每条 G# 的实际结果 + 证据}
- **验收标准**：
  - [ ] G1 {可观测结果} — 验证: {方式} — → G1
  - [ ] G2 {可观测结果} — 验证: {方式} — → G2

> **简单任务**：不需要单独的验收任务，把上面 2–3 条 G# 作为最后一个任务的 AC 即可，但要保留"这个任务是照着目标验收的"这一性质。

## 风险与应对
| 风险 | 影响 | 应对策略 |
|------|------|----------|
| ... | ... | ... |

## 执行记录
> 计划里任何 AC 写"验证: 见执行记录"时，以本节为准（不要引用不存在的章节）。执行期按 Task 追加。

- `### Task {N.M} spike`：{结论 + 依据文件/命令}
- `### Phase {N} Go/No-Go`：{高风险计划在此设检查点：前置 spike 结论 + 本阶段可演示状态 + 测试基线是否绿；不通过则回到计划调整，而不是继续推进}

## 未解决的问题
- {需要在执行前澄清的问题}
- {需要在执行中确认的决策点}
（原则上该章节应为空，因为所有问题在写计划前要和用户确认，除非用户不能及时回应）
````

### 8. Pre-flight Self-Audit

Run this over your own draft **before** reporting to the user. Each check targets one of the three failure modes: an all-green board with an unmet goal (1/3), ACs that guard the wiring instead of the risk (2), and items that were mentioned but never tasked (5). Fix the plan, don't explain the plan.

| # | Check | How to do it | Failing signal |
|:-:|------|------|--------------|
| 1 | **Perfect-execution inversion** | Assume the executor scrupulously completes every task and every AC goes green. Answer in one sentence: "does the user's opening sentence now hold?" | You need qualifiers to say "it holds" ("basically usable, except…") → the problem is in the task or AC breakdown, not the executor |
| 2 | **Green-but-unmet list** | Actively list **≥3 concrete paths** where "every AC turns green but the goal still fails": missed interactions, boundary conditions, platform differences, integration seams, data migration, concurrency, rollback, empty data / first use | Not one comes to mind → you have not thought hard enough, not that none exist. Every path either gets an AC or gets a task |
| 3 | **Coverage matrix, walked backwards** | For each `G#` answer: "if it broke, which AC would go red?" | No answer = this goal has no guard → add a goal-shaped AC |
| 4 | **AC wording sweep** | Search the whole document for `已删除` `已新增` `已实现` `已创建` `存在` `返回空` `无 import` `全量通过` `正常工作` `完善` (deleted / added / implemented / created / exists / returns nothing / no imports / full suite passes / works / complete) — a single `grep -nE` does it | Each hit: does it measure the implementation or the goal? Mark `[enabling]` or rewrite |
| 5 | **Closure back-check** | Is the number of rows with an empty task column in the delivery closure table zero? Is every step of the acceptance script carried by some `G#` AC? | Any "no" → add tasks, don't reword the goals |
| 6 | **Numbers and baselines actually ran** | Does every number / "N places" / "N files" carry a verification command you actually ran? Was every command / grep / test AC run at the moment of writing, with dormant (already green today) and unreachable (never green) both at zero? | One not run → do not ship |

### 9. Report to the User

After generating the plan document, summarize:

1. **Plan overview**: how many phases and tasks; one file or index + sub-plans (and which split trigger was met)
2. **Goal contract**: restate `G1..Gn` in one line each and confirm these are what the user actually wants — the most important thing for the user to check
3. **Risks and interception**: for each `G#`, the top failure mode you designed against and the AC that intercepts it; plus which goal might be unreachable under the constraints and how the plan de-risks it
4. **Closure result**: how many entities were enumerated, and confirm the missing count is 0 (mention any that became non-goals, with the reason)
5. **Parallelism**: which tasks can run in parallel; describe the critical path
6. **Decisions, assumptions, materials**: key decisions made, assumptions that could invalidate the plan, and a request that the user verify the cited materials are accurate and complete
7. **Next step**: ask if they want to execute or adjust. Mention that **review-plan** can gate the plan before execution, and **execute-tasks** runs it

**Never start executing any plan steps without explicit user confirmation.**
