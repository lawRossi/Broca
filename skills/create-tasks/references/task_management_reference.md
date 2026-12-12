# Task Management Tool Reference

## Overview

The Task Management Tool provides a comprehensive interface for managing tasks with full CRUD (Create, Read, Update, Delete) operations.

## Features

- **Create Tasks**: Create new tasks with various attributes like priority, assignee, dependencies, etc.
- **Retrieve Tasks**: Get individual tasks, all tasks, or filter by status/assignee
- **Update Tasks**: Modify existing task attributes
- **Delete Tasks**: Remove tasks from the system
- **Task Comments**: Add comments to tasks for collaboration
- **Task Hierarchy**: Support for parent-child task relationships
- **Search**: Search tasks by name or description

## Actions

### 1. Create Task

Creates a new task with the specified attributes.

**Required Parameters:**
- `action`: "create"
- `name`: Task name (string)
- `description`: Task description (string)

**Optional Parameters:**
- `priority`: Task priority ("low", "medium", "high") - defaults to "medium"
- `assignee`: Task assignee (string)
- `parent_id`: Parent task ID (string) - for creating subtasks
- `dependencies`: List of dependency task IDs (array of strings)
- `details`: Detailed task description (string)
- `files`: Related files of the task (array of strings)
- `links`: Related urls of the task (array of strings)
- `notes`: Concise notes that is useful for task execution (string)
- `acceptance_criteria`: List of acceptance criteria (array of strings)

**Example:**
```json
{
    "action": "create",
    "name": "Implement User Authentication",
    "description": "Add login and registration functionality",
    "priority": "high",
    "assignee": "dev_team",
    "acceptance_criteria": [
        "Users can register with email and password",
        "Users can login with existing credentials",
        "Password validation is implemented"
    ]
}
```

### 2. Get Task

Retrieves a specific task by ID.

**Required Parameters:**
- `action`: "get"
- `task_id`: Task ID (string)

**Example:**
```json
{
    "action": "get",
    "task_id": "123e4567-e89b-12d3-a456-426614174000"
}
```

### 3. Get All Tasks

Retrieves all tasks in the system.

**Required Parameters:**
- `action`: "get_all"

**Example:**
```json
{
    "action": "get_all"
}
```

### 4. Get Tasks by Status

Retrieves tasks filtered by their status.

**Required Parameters:**
- `action`: "get_by_status"
- `status`: Task status ("pending", "in_progress", "blocked", "completed")

**Example:**
```json
{
    "action": "get_by_status",
    "status": "in_progress"
}
```

### 5. Get Tasks by Assignee

Retrieves tasks assigned to a specific person.

**Required Parameters:**
- `action`: "get_by_assignee"
- `assignee`: Assignee name (string)

**Example:**
```json
{
    "action": "get_by_assignee",
    "assignee": "john_doe"
}
```

### 6. Update Task

Updates an existing task with new values.

**Required Parameters:**
- `action`: "update"
- `task_id`: Task ID (string)

**Optional Parameters:**
- `name`: New task name (string)
- `description`: New task description (string)
- `status`: New task status ("pending", "in_progress", "blocked", "completed")
- `priority`: New task priority ("low", "medium", "high")
- `assignee`: New task assignee (string)
- `dependencies`: New dependency task IDs (array of strings)
- `details`: New detailed description (string)
- `files`: New related files of the task (array of strings)
- `links`: New related urls of the task (array of strings)
- `notes`: New concise notes that is useful for task execution (string)
- `acceptance_criteria`: New acceptance criteria (array of strings)
- `report`: New report (string)

**Example:**
```json
{
    "action": "update",
    "task_id": "123e4567-e89b-12d3-a456-426614174000",
    "status": "completed",
    "priority": "low"
}
```

### 7. Delete Task

Removes a task from the system.

**Required Parameters:**
- `action`: "delete"
- `task_id`: Task ID (string)

**Example:**
```json
{
    "action": "delete",
    "task_id": "123e4567-e89b-12d3-a456-426614174000"
}
```

### 8. Add Comment

Adds a comment to a task for collaboration.

**Required Parameters:**
- `action`: "add_comment"
- `task_id`: Task ID (string)
- `content`: Comment content (string)

**Example:**
```json
{
    "action": "add_comment",
    "task_id": "123e4567-e89b-12d3-a456-426614174000",
    "content": "This task is almost complete, just need to add tests."
}
```

### 9. Get Child Tasks

Retrieves all child tasks of a parent task.

**Required Parameters:**
- `action`: "get_children"
- `task_id`: Parent task ID (string)

**Example:**
```json
{
    "action": "get_children",
    "task_id": "123e4567-e89b-12d3-a456-426614174000"
}
```

### 10. Search Tasks

Searches for tasks by name or description.

**Required Parameters:**
- `action`: "search"
- `query`: Search query string

**Example:**
```json
{
    "action": "search",
    "query": "authentication"
}
```
---

## Field Conventions for the Plan → Task Pipeline (v3)

This section is the canonical place for *how fields are filled*, not for what the API accepts.
The boundary between the four planning skills lives in `docs/skill-workflow-boundary.md`.

### Subtask hierarchy

| Plan unit | Task Management | `parent_id` |
|---|---|---|
| Plan document | Master Task | — |
| `Phase N` | Phase Task | master `task_id` |
| `Task N.M` (coarse, from the plan) | Plan Task | phase `task_id` |
| `Task N.M.k` (subtask, created by `create-tasks`) | Subtask | plan task `task_id` |

- A subtask that needed no plan task wrapper is created directly under the phase task and named
  `Task {N.M}`.
- Name format: `{PlanName} / Task {N.M}.{k}: {Subtask Name}`. `get_children` on the phase task
  returns all of its plan tasks and, transitively, the subtasks.

### `acceptance_criteria` entry format

One string per AC, four parts in fixed order, separated by ` — `:

```
{可观测结果} — 验证: {command | named case | numbered steps} — 基线: today {…} → after {…} → 不做的后果 {…} — → G{#} [/ F{#}] — L{0–4}
```

Example:

```
Saving the settings form without edits submits a key set equal to the reference implementation's — 验证: pnpm vitest run packages/ui/src/settings/__tests__/field-set.spec.ts -t "field set matches reference" — 基线: today ❌ (the test does not exist; two groups are missing) → after ✅ → 不做的后果: a missing group ships unnoticed — → G2 / F1 — L1
```

Rules that the API cannot enforce, so they are enforced by review:

- `验证` must be exactly one of the three forms — never empty, never a banned word.
- `基线` must have all three parts; `today ✅ → after ✅` is a dormant AC and may not be counted as a
  guard (mark the AC `[enabling]` instead).
- `→ G#` must be copied from the plan; never invent a goal id.
- `L 级` defaults to `L2`; `L4` requires a plan-level mandate.

**Banned `验证` values** (any of these alone ⇒ no task may be created from that AC):
`全量通过`, `lint 通过`, `覆盖率 X%`, `正常工作`, "check whether the page works", "the suite passes".

### `details` skeleton (subtask)

```markdown
## Goal
{the behaviour this subtask unlocks}

## Key decisions (already made in the plan — do not re-decide)
{1–3 choices the executor must respect}

## Output
{artefact: module / endpoint / screen / migration}

## Contract it may rely on
{API shape / data schema / shared type / config key}  ← the only allowed coupling to siblings

## Parallel group
{P1 / P2 …}

## Plan reference
- Task {N.M} in plans/{plan-name}.md (section …)
- Materials: {…}
```

### `notes` vs `details`

- `details` — the execution context above (multi-paragraph, stable).
- `notes` — short, operational hints the executor needs at a glance (parallel group, "the migration
  must run before the API test", "do not touch file X, another subtask owns it").

### Phase task `details` extras

The phase task carries the scheduling decisions that have no per-task home:

```markdown
## Demonstrable state at phase end
{phase ACs from the plan}

## Parallel groups
P1: Task {N}.1, Task {N}.2
P2: Task {N}.3 (after P1)

## Critical path
{Task N.1 → Task N.3}

## Not parallelisable
{reason, or 'n/a — ≥2 subtasks can overlap'}
```
