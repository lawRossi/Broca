# Broca TUI

Terminal User Interface for the Broca Agent Framework, built with [Textual](https://textual.textualize.io/).

## Features

- **Landing on chat**: bare `broca` opens the most recent session's chat page; `--session <id>` jumps straight there
- **Three-panel layout** with breakpoints: wide (3 columns) → medium (right hidden) → narrow (single column),
  re-laying out live on resize and staying pinned to the newest message
- **Two display modes**: concise (one card per turn) / detail (message by message), remembered across restarts;
  two undo levels (turn boundary / single message); switching mid-stream never drops or duplicates text
- **Themes**: follow-terminal / light / dark, from a single token source; follows the terminal live (OSC 11 / mode 2031)
- **Settings screen** (`Ctrl+,`): 6 panels mirroring the Web app (general / LLM / tool permission / MCP / client / extensions);
  the 4 server panels can be read, edited, saved and reopened with the new value, merging over the latest server config
  so fields the TUI does not display are never wiped; unreachable backend shows a per-panel "无法加载<面板>" instead of fake defaults.
  Field-level parity with the Web panels (blocks, cards, dialogs, enum options, empty states) is guarded by
  `tests/test_settings_web_parity.py`; the field tables live in `broca_tui/core/settings_{general,llm,mcp,validate}.py`
- **Extensions** (same on/off state as Web, `configs/extensions.json`): message stats card in the right sidebar and
  voice input in the chat input box — enabled/disabled at runtime without restarting
- **Input attachments**: paste a file path (drag & drop in the terminal) or press `Ctrl+V` to grab an image
  straight from the system clipboard (pasted screenshots are named `pasted-<ms>.png`); `!` opens the same file
  completion as `#` but **uploads** the selected file instead of inserting its path. Same backend path as the
  Web 📎 (`POST /api/files/upload` → message `data.files` → `ref://` media ref → real multimodal input).
  Uploads in flight or failed block sending (clear with `Ctrl+O`); types outside the backend whitelist fall back
  to inserting the path so the agent can `read_file` it
- **Crew Execution**: Submit and monitor orchestration executions
- **Real-time Updates**: Socket.IO integration for live message streaming

## Installation

```bash
# From the broca-tui directory
pip install -e .

# Or as part of main broca installation
cd /path/to/broca && pip install -e broca-tui/
```

## Usage

```bash
# Start the TUI
broca-tui

# Or via broca CLI
broca tui

# Open a specific session directly
broca tui --session <session_id>
```

## Configuration

Configuration is loaded from the same chain as the core (`broca/configs.py`): the project
`configs/configs.json` first, then `~/.broca/configs/configs.json`. LLM/agent config lives next to it.
No environment variables are read for endpoints — edit `configs.json` instead.

### Where the logs go

The TUI owns the whole terminal (Textual raw mode), so **logs never go to the screen** —
otherwise they get printed on top of the UI (this used to happen: `Unclosed client session`
lines landed in the middle of the chat page). `BrocaTUIApp.run()` wraps `App.run()` with
`broca_tui.core.terminal_logs.terminal_output_guard()`, which mutes the loguru stderr sink and
redirects `sys.stderr` for the duration of the app:

| File | Content |
|------|---------|
| `~/.broca/logs/agent.log` | full application log (rotating, same as the rest of Broca) |
| `~/.broca/logs/tui-stderr.log` | anything written straight to `sys.stderr` while the TUI runs |

Use `tail -f ~/.broca/logs/agent.log` in another pane to watch what the TUI is doing.
See `docs/tui-coding-standards.md` §4.1 for the rules (no `print`, close self-built `APIClient`s).


## Key Bindings

| Key | Action |
|-----|--------|
| `Ctrl+C` | Exit application |
| `Ctrl+S` | Return to session list |
| `?` | Show help |
| `Ctrl+N` | New session |
| `Ctrl+F` | Search sessions |
| `Ctrl+L` | Toggle left sidebar |
| `Ctrl+R` | Toggle right sidebar |
| `Ctrl+E` | Jump to crew management |
| `Ctrl+,` | Settings screen (6 panels; client panel: theme mode + display mode) |
| `Esc` | Back one screen (task/job lists & details) |
| `Ctrl+N` / `Ctrl+R` | New task / refresh, on the task list screen |

Task & scheduled-job management (mirrors the Web screens):

- **Entry point** — the right sidebar `Agent Task` / `后台Job` rows (clickable, scoped to
  the current session), exactly like the Web `ChatInfoSidebar` nav buttons; there is no
  other entry (same as Web, which only adds a Home-page card that the TUI does not have).
- **Lists** — search (Enter to apply) / status / priority / type filters, session-filter
  chip, paged results, and per-card quick actions (cycle status, pause/resume, execute,
  delete with confirmation).
- **Details** — a *full screen* pushed on top of the list (not a drawer/overlay, which the
  terminal has no room for); content and interactions match the Web drawer: inline edit of
  name/description/details, status/priority/assignee, acceptance criteria, context
  files/links/notes, report, dependencies, children, comments (add + expand all).

## Architecture

```
broca-tui/
├── broca_tui/
│   ├── app.py               # Composition root: theme runtime + extension host + screens
│   ├── config.py            # TUI config (endpoints) + preferences
│   ├── screens/             # session_list / chat / settings / crew_executions /
│   │                        #   task_list + task_detail / job_list + job_detail
│   ├── widgets/
│   │   ├── layout/          # header, agent sidebar, info sidebar (+ runner section / slots)
│   │   ├── message/         # message list, turn cards, streamed rendering
│   │   ├── input/           # chat_input (send / abort / plugin-provided mic)
│   │   ├── common/          # shared primitives (stat_row, slot containers, formatting, ids)
│   │   └── dialogs/         # permission, agent query, agent config, settings panels
│   ├── stores/              # session / chat / agent / crew state
│   ├── core/                # UI-free logic (decisions, preferences, field maps)
│   ├── api/                 # REST clients (no Textual imports)
│   ├── plugins/             # extension host: discovery, sync, lifecycle, slots, components,
│   │                        #   scope (session/runner/refresh), paths, notify, http
│   └── theme/               # tokens (single source), manager, detect, follow, runtime, app.tcss
├── tests/                   # pytest suite (FakeBackend + isolated HOME)
├── pyproject.toml
└── README.md
```

Layer rule: `screens/widgets → stores → api → core`. `core/` and `api/` must not import Textual,
and `plugins/` must not import `api/` (it gets an HTTP factory injected) — both are enforced by
`tests/test_architecture.py`. The extension host never branches on a specific extension id.

## Extensions

The TUI is a first-class host (`hosts: ["web", "vscode", "tui"]`). An extension ships
`tui/extension.py` with an `activate(context)` function; the host provides:

- `context.contributions.slot(...)` / `.component(...)` — contribute UI (right-sidebar widgets, input-box widgets)
- `context.scope` — session id / runner alive / refresh tick, readable and subscribable
- `context.http_request(...)`, `context.api_base_url`, `context.auth_token` — data access, plugin owns the endpoint
- `context.notify(...)`, `context.on_dispose(...)`

Shipped TUI plugins:

| Extension | Where it shows up | Notes |
|---|---|---|
| `message-stats` | right sidebar card | four counters from `GET /api/session/{id}/stats`; polls only while the runner is alive; escalation color for tool errors comes from `widgets/common/stat_row.py` |
| `voice-input` | mic button in the chat input | capability probe (`sounddevice` / `ffmpeg` / `arecord` / `sox`, all-zero frames = unusable) → mic only when usable; `final` text appended to the draft, `partial` only echoed in the status line; recording stopped synchronously when leaving the page. See `docs/tui-voice-input.md` |

## Acceptance & standards

```bash
PYTHONPATH=broca-tui python -m pytest broca-tui/tests -q      # full suite
ruff check broca-tui                                          # lint gate (EXIT 0)
python scripts/tui-acceptance-check.py                        # end-to-end, real backend, isolated HOME
```

- Goal-by-goal evidence: `reports/tui-refactor-acceptance-20261212.md`
- Coding standards: `docs/tui-coding-standards.md`
├── pyproject.toml
└── README.md
```
