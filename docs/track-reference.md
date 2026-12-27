# Time tracking reference

Exact rules for Mental Track clocks, duration math, hooks, customer copy, JSON fields, export columns, and errors. For a guided working day, start with [Track your time](track.md).

## Clock states

```mermaid
stateDiagram-v2
  accTitle: Mental Track clock states and transitions
  accDescr: A clock starts running in an active state, turns stale after 2 hours idle or 12 hours open, and ends as stopped or discarded.
  direction LR
  [*] --> Running: track start
  state Running {
    direction TB
    Stale --> Active: refresh today within 12h
    Active --> Stale: 2h idle or 12h open
  }
  Running --> Stopped: stop or handoff
  Running --> Discarded: track discard
  Stopped --> Discarded: track discard
  Stopped --> [*]
  Discarded --> [*]
```

| State | Condition | What happens |
| --- | --- | --- |
| `never-started` | Started less than 2 minutes ago | False-start label in `mental track`. Can stop or discard. |
| `running` | At least 2 minutes old, at most 12 hours old, and active within 2 hours | Counts in report `wall`, not `billable`. |
| `stale` | More than 2 hours since last activity, or more than 12 hours since start | `stop` sets `stale_stop: true`. The usual 5-minute closing rule still applies. |
| Cannot continue | Started on another calendar day, or more than 12 hours ago | Next `start` closes it at last activity and opens a new interval. |
| `stopped` | Closed by `stop`, `park`, `handoff`, `journal`, or rollover | Cannot restart. Edit wording or billable time with `amend`. |
| `discarded` | Closed by `track discard` | Times become `0:00`. Hidden from lists, reports, and exports. No undo. |

Two subtle rules often surprise readers:

- **Stale clock from today.** A clock that started today at most 12 hours ago can still continue. A new `start`, heartbeat, or hook can add the quiet hours to wall time. For example, a clock started 3 hours ago and idle for 2.5 hours shows `3:00` after `start` then `stop`. Run `mental track stop` first.
- **Live time vs stopped time.** While a clock runs, `mental track` prints live start-to-now time. After a long idle period, `stopped` records the last activity and `closed_at` records when you ran `stop`.

## What starts, refreshes, and stops a clock

Clocks belong to the project, not to one chat or one editor. Every editor and terminal shares the same project clock.

When you run `mental track start` without `--new`, Mental looks for a clock to continue:

1. Close every running clock that cannot continue at its last activity.
2. Prefer the focused clock. With `--task <id>`, consider only clocks for that task.
3. If none qualifies, start a new clock and return `ensured: false`.
4. Otherwise, close extra clocks on that task, refresh `last_seen_at`, update supplied wording, and return `ensured: true`.

> [!NOTE]
> Joining an existing clock ignores `--project-name`, `--against`, and `--via`. You can change the project name with `stop` or `amend`. Set `--against` and `--via` when you open the clock.

To open a second clock on a new task and focus it, run `mental track start --new`. To backdate a clock you forgot to start, pass `--started <ISO>`. Backdating works only in an interactive terminal without `--json`, and rejects future timestamps.

| Command or event | Refreshes `last_seen_at` |
| --- | --- |
| `mental heartbeat`, bare `mental` in a terminal, activity hooks | Yes, for a focused clock that can continue |
| Joining `track start`, `mental track focus --id <id>` | Yes |
| `mental heartbeat --passive`, `mental track`, `mental track report`, dashboard | No |

Four commands stop a clock:

- `mental track stop` stops the focused clock, one clock named with `--id <id>`, or every running clock with `--all`. Without `--id` or `--all`, it fails if no clock has focus.
- `mental park`, `mental handoff`, and `mental journal` stop the focused clock, or the sole running clock if none has focus. When two or more unfocused clocks run, they stop none.

On `park`, `handoff`, and `journal`, Mental tries to stop the clock before it writes the journal entry. If an invalid `--billable` value prevents the stop, the clock keeps running. The journal write can still succeed with `data.timer_stop_failed: true`. By default, `handoff` and `journal` copy their title and body into the clock's private fields. `park` copies its body only.

## How wall, active, and agent-busy time work

Mental stores raw activity events in `time.sqlite` and computes wall, active, and agent-busy time in whole seconds. Billable time uses whole minutes. Display strings (`h:mm`) truncate seconds, so 59 seconds prints as `0:00`. Intervals closed before schema 3 store whole minutes only and carry `precision: "minute"`.

| Duration | Meaning |
| --- | --- |
| Wall | Start to effective end (last activity). |
| Active | Estimated time at the keyboard from prompts, short turns, and nearby stops. `null` without hook events. |
| Agent-busy | Time the agent ran in turns, tools, or subagents, attended or not. `null` without hook events. |
| Billable | Equals wall time by default, or active time when `mental option track-billable active` is set and hooks recorded events. |

**Where wall time ends.** Wall time ends at the last activity (hook event, `heartbeat`, `start`, or `focus`). A closing `stop` counts if it arrives within 5 minutes of that activity. It also counts if the clock has no hook events and is not stale.

**How active time counts.** Mental counts the clock start, human prompts, and stops of human-initiated turns. It treats the first turn as human-initiated unless it sees a background notification. A closing stop can also count within 5 minutes of the last activity. Between two adjacent points:

- A gap of 5 minutes or less counts in full.
- A gap over 5 minutes that ends in a human prompt counts as 5 minutes (reading or thinking before typing).
- Any other gap over 5 minutes counts as 0.

Tool calls, subagent events, and recognized background notifications do not count as human activity. They cannot tell Mental whether you watched the agent. A 4-minute turn from a human prompt to a stop adds 4 minutes of active time. A 6-minute turn without another prompt adds 0.

### Worked examples

| Case | Timeline (minutes from start) | Wall (min:sec) | Active (min:sec) | Agent-busy (min:sec) |
| --- | --- | --- | --- | --- |
| A. Back and forth | Prompts 0, 6, 12; turns end 3, 9, 15 | `15:00` | `15:00` | `9:00` |
| B. Agent alone | Prompt 1; agent and subagents run until 46; stop 47 | `47:00` | `2:00` | `45:00` |
| C. Step away and return | Prompt 0, stop 4; away 20m; prompt 24, stop 26 | `26:00` | `11:00` | `6:00` |
| D. No hooks, stopped on time | Start 0, stop 50 (no hooks) | `50:00` | `null` | `null` |
| D2. No hooks, forgotten | Start 0, heartbeat 40, stop 180 (stale) | `40:00` | `null` | `null` |
| E. Left open after finish | Prompt 0, stop 4; you close clock at 34 | `4:00` | `4:00` | `4:00` |
| F. Background job later | Prompt 0, stop 2; notification 20, agent finishes 25; close clock 26 | `26:00` | `2:00` | `7:00` |
| G. Six-minute turn | Prompt 0, agent finishes at 6 | `6:00` | `0:00` | `6:00` |
| H. Four-minute turn | Prompt 0, agent finishes at 4 | `4:00` | `4:00` | `4:00` |

With `mental option track-billable active`, case B bills `0:02`, case C bills `0:11`, case G bills `0:00`, and case D still bills `0:50` because active time is unknown.

## Hooks and agent coverage

Mental installs activity hooks when hooks and Track are both on for at least one project. Turning Track on updates hook files only if hooks are already on. Turning Track off for the last project removes activity hooks.

| Host | Activity hooks | Where hooks live |
| --- | --- | --- |
| Cursor | Prompts, tools, subagent end, stops | `~/.cursor/hooks.json` (CLI `agent -p` sends tools only) |
| Claude Code | Prompts, tools, subagents, stops | `settings.json` per Claude profile |
| GitHub Copilot CLI | Prompts, tools, subagents, stops | `hooks/mental-track.json` under `$COPILOT_HOME` or `~/.copilot` (when the folder exists) |
| Antigravity | Tools and stops only (no prompt event) | `~/.gemini/config/hooks.json` (`mental-track` entry) |
| OpenCode | Prompts, notifications, tools, subagents, stops | `~/.config/opencode/plugins/mental-track.js` (when installed) |
| Codex, VS Code, Kiro, Claude Desktop Chat | None (active time stays `null`) | None |

Activity hooks record timestamps, event kinds, and available tool or subagent timing and IDs, never prompt text or tool output. They limit bursts of tool events to one every 20 seconds and wait up to 250 ms on a busy SQLite file. They never start or stop a clock and exit `0` even on failure. Mental skips Claude Code hooks that Cursor imports. Hooks can fire in other repositories but record nothing where Track is off. See [Hooks](agents/hooks.md).

## Customer copy and review prompts

Every interval keeps private text (`title_internal`, `body_internal`) separate from customer text (`title_external`, `body_external`). A stopped entry needs customer copy if either customer field is empty or its customer title matches the private title.

When a completed entry needs customer copy, `stop`, `amend`, `park`, `handoff`, and `journal` return `data.review` in JSON. `report --external` includes the review and skips those entries. `export --external` fails with `error.review` instead:

```json
{
  "kind": "customer-copy",
  "interval_ids": ["25e42fb7-c308-40d5-8d54-c927a715271b"],
  "questions": [
    {
      "id": "customer-copy-action",
      "prompt": "How should these time entries be prepared for the customer export?",
      "options": [
        { "id": "generate", "label": "Generate and save copy (Recommended)" },
        { "id": "review", "label": "Show generated copy before saving" },
        { "id": "custom", "label": "Enter custom wording" }
      ],
      "allow_multiple": false
    }
  ]
}
```

The CLI never asks interactively. Agents read `review` to decide whether to write customer copy or ask you first.

## Report and export formats

`mental track report` accepts `--since YYYY-MM-DD`, `--until YYYY-MM-DD`, `--project <name>` (exact match), and `--all` (projects with Track on). Dates filter the start of each interval. Running clocks count in `wall` totals unless you pass `--external`. They never count in `billable`. Overlapping intervals both count and appear in `overlap`. `unclockedCommitDays` lists commit dates in the current repository when no interval started.

> [!WARNING]
> Before billing with `--all`, look for `skipped` lines (`skipped` in JSON). They name a project whose hours Mental cannot read, and a second clone that keeps its own hours in `./.mental/`. Run the report in that clone too.

`mental track export` writes CSV (default) or Markdown (`--format md`) to `--out <path>`. Choose a path outside all repositories. Mental checks the current worktree and rejects paths containing a `.git` directory. Export overwrites an existing file without asking. CSV prefixes cells starting with `=`, `+`, `-`, `@`, or tab with `'`. A single-project export with no matches still includes the header.

| Export mode | Columns (in order) | Includes running clocks |
| --- | --- | --- |
| `--external` (customer) | `date`, `title_external`, `body_external`, `project_name`, `started`, `stopped`, `wall`, `billable` | No |
| Default (internal, private) | `id`, `task_id`, `title_internal`, `body_internal`, `project_name`, `started`, `stopped`, `wall`, `billable`, `against`, `via`, `stale_stop`, `needs_external` | Yes |

> [!WARNING]
> Export omits rates, currencies, total rows, and PDF output by design. Review every external file before sending it to a client.

## JSON fields

`mental track --json` returns `running`, `stoppedToday`, `overlap`, `taskCount`, `intervalCount`, `runningCount`, `focusedId`, and `truncated`. It shows up to 7 running clocks and 20 stopped today. Add `--history` to include nested `tasks` (active tasks only while a clock runs).

Use `mental track report --json` for full interval fields in `data.rows`. `--id` takes the full `id` or the eight characters in plain output.

| Interval field | Meaning |
| --- | --- |
| `id`, `task_id`, `status` | Interval ID, parent task ID, and state (`running` or `stopped`). Discarded intervals are hidden. |
| `focused`, `stale`, `neverStarted`, `stale_stop` | Focus flag, staleness flags, and stale-stop marker. |
| `started`, `stopped`, `last_seen_at`, `closed_at` | Start, effective end, last activity, and real stop timestamps. |
| `first_active_at`, `last_active_at` | Timestamps of the first and last recorded activity points. |
| `wall`, `billable`, `live_wall`, `suggested_billable` | Formatted `h:mm` durations (seconds truncated). |
| `wall_hms`, `active_hms`, `agent_busy_hms` | Formatted `hh:mm:ss` durations (`human_active_hms` aliases `active_hms`). |
| `wall_seconds`, `active_seconds`, `agent_busy_seconds` | Exact seconds (`active_seconds` and `agent_busy_seconds` are `null` without hooks; `human_active_seconds` aliases `active_seconds`). |
| `precision` | `"second"`, or `"minute"` for intervals stopped before schema 3. |
| `needs_external` | `true` when a stopped entry needs customer copy. |
| `title_internal`, `title_external`, `body_internal`, `body_external`, `project_name` | Private copy, customer copy, and project label. |

While Track is on for a project, `mental heartbeat --json` adds `data.track` with no titles or hours:

| `data.track` field | Meaning |
| --- | --- |
| `enabled` | `true` when Track is on for this project. |
| `runningCount`, `staleCount`, `focusedId` | Counts of running and stale clocks, plus focused clock ID. |
| `running` | Up to 7 rows of `{ id, started, stale }`. Marks clocks under 2 minutes old as `stale: true` (while `mental track` labels them `never-started`). |
| `unclocked` | `true` when today has a park or journal entry, no running clock, and no stopped clock today. |
| `error` | If the database is busy or unreadable, Track can return only `enabled`, `error`, and `unclocked: false`. |

## Storage and boundaries

Mental stores intervals and activity events in `~/.mental/projects/<id>/time.sqlite` (schema 3) by default. With `mental local`, Track uses `./.mental/time.sqlite` and refuses to run unless git ignores `./.mental/`.

Mental excludes time data from the search index, `mental backup`, and Mental Pro sync. Keep exports out of git. `mental option track off --all` refuses while a clock runs in any project, and names the projects.

## Errors and fixes

| Error message | Exit | Fix |
| --- | --- | --- |
| `Time tracking is off for this project.` | 2 | Run `mental option track on` in the repository. |
| `Time tracking needs a project bundle (git repo after a write, or mental local).` | 2 | Run inside a git repository after `mental install` or one Mental write. |
| `Time tracking has N running interval(s). Stop or discard them before option track off.` | 2 | Run `mental track stop --all` or `mental track discard --id <id>`, then turn Track off. |
| `stop without --id hits the focused interval only; none is focused. Pass --id or --all.` | 1 | Use the ID that `mental track` prints, pass `--all`, or run `mental track focus --id <id>`. |
| `no interval <id>` | 1 | Check IDs with `mental track --json`. Discarded entries also return this error. |
| `interval is not running` / `focus requires a running interval` | 1 | Run `mental track` to list clocks that are still running. |
| `billable must be <= wall` | 1 | Pass a `--billable` value less than or equal to wall time. On a running interval, stop the clock first before amending `--billable`. |
| `--billable must be h:mm (minutes 00–59) or suggested` | 1 | Format `--billable` as `h:mm` (such as `0:15` or `1:30`), or `suggested` on `stop`. |
| `project_name must not start with =` / `project_name max 80 characters` | 1 | Shorten `--project-name` to at most 80 characters and remove any leading `=`. |
| `1 time entry needs customer-ready copy` / `N time entries need customer-ready copy` | 1 | Run `mental track amend --id <id> --title-external "..." --body-external "..."` on each listed ID. |
| `--started is TTY-only (agents cannot backfill a clock)` | 2 | Run `mental track start --started <ISO>` directly in a terminal without `--json`. |
| `--started must be ISO-8601` / `--started cannot be in the future` | 1 | Pass a past ISO-8601 timestamp with timezone offset, such as `2026-12-26T09:00:00-05:00`. |
| `mental track export requires --out <path> outside the git worktree` / `--out must be outside the git worktree (hours must never land in git)` / `--out must not write into .git` | 1 | Pass an `--out` path outside the repository, such as `~/invoices/acme-shop.csv`. |
| `a single customer CSV requires --project <name>; without it print per-UUID banners and do not emit one mixed invoice` | 2 | Pass `--project <name>` when exporting one customer CSV across projects, or use `--format md`. |
| `node:sqlite is required for time tracking (no in-memory fallback).` | 1 | Upgrade Node.js to 22.13 or newer. |

## Where to go next

- [Track your time](track.md): guided setup, working day, and client export.
- [Hooks](agents/hooks.md): hook setup and troubleshooting across editors.
- [JSON and exit codes](json.md): common JSON envelope and exit codes.
