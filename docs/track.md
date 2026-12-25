# Optional time tracking

You bill a client for your time, or you want to know where your hours went. Mental Track keeps an honest clock next to your project notes, so you do not have to rebuild a timesheet from memory.

Track is off by default. Nothing in it runs until you turn it on for a project.

## Quick start

Turn Track on for the current project:

```bash
mental option track on
```

Then work as usual. Your AI coding agent (the assistant that edits code in your editor or terminal) starts the clock and stops it for you. The same commands also work from a terminal:

```bash
mental track start --title-internal "Auth retry handling" --body-internal "Tracing retry state and error propagation." --title-external "Login reliability improvements" --body-external "Improved login retry behavior and error consistency." --project-name Acme
# work — Cursor, Claude Code, OpenCode, or the TTY; start again is safe
mental handoff --title "Auth retry fixed" --body "Retry preserves the original error." --title-external "Improved login reliability" --body-external "Corrected retry handling so failed login attempts return consistent results." --project-name Acme --resume "Exact next action — open loops: none"
mental track report --since 2026-08-01 --until 2026-08-31
mental track export --external --project Acme --out /tmp/invoice.csv
```

You do not need to type `mental track stop` at the end of a [hop](./why.md#hop "One stretch of work on a task, from start to the next stopping point."). A [park](./why.md#park "Save your place when something interrupts you."), a [handoff](./why.md#handoff "A planned stop: write the journal entry, then show where things stand.") or a [journal](./why.md#journal "A dated Markdown file. Each hop adds one section with what changed and the next step.") entry stops the focused clock.

Turn Track on only when you want it. An agent must not turn it on because of a usage error, or because an install or `mental doctor` ran.

## How it works

### One clock per project

Each run of the clock is one [interval](./why.md#interval "One run of the Track clock, from start to stop."). Older pages and the dashboard call an interval a sit-down.

The clock is machine-wide. Each project [bundle](./why.md#bundle "Your Mental folder for one project, usually ~/.mental/projects/<id>/.") has one shared clock, not one clock per chat or per [host](./why.md#host "The app that runs your AI coding agent, such as Claude Code or Cursor."). A new chat, or a different host such as Cursor, Claude Code or OpenCode, joins the clock that runs. It does not start a second one.

`mental track start` is ensure-running. If a clock started today and less than 12 hours ago, start only refreshes its `last_seen` time. So it is safe to call start twice. The title stays with the session that started first, unless the new call passes `--title-internal`. Then start changes the title.

Hours live in `time.sqlite` in the bundle. That file is never in git and never in the search index. Every host and the terminal share the same file: Cursor, Claude Code, Copilot, Codex, OpenCode, MCP and the TTY. `--via` names the host with a short token, never a session id. A later start with a different `--via` does not split the clock.

### Several clocks at once

`mental track start --new` opens a second clock on a new task and focuses it. Park, handoff and journal stop only the focused clock. Other clocks keep running.

Ensure-running keeps one clock that can continue, the focused one. When start runs, it also closes these clocks at their last activity:

- Extra running clocks on the same task as the focused one.
- Clocks that cannot continue, because a new calendar day started or 12 hours passed since the start.

Other clocks that can continue stay open.

### Wall, active and billable time

Track records three times for each interval, in exact seconds:

- [Wall time](./why.md#wall-time "Time from the start of a clock to its last activity.") runs from the start to the end of the clock.
- [Active time](./why.md#active-time "Your own time on the task. Time the agent runs on its own does not count.") is the time that you were there. Your prompts, the agent's `stop` events, the clock start, and a stop or park within 5 minutes of the last `stop` are the points that count. Two such points that are 300 seconds (5 minutes) or less apart add the time between them. A longer gap that ends in your prompt adds 5 minutes: you came back and typed, so you were likely reading or thinking, but the rest of the gap is not proven. Any other longer gap adds nothing, however busy the agent was inside it. A tool call or a subagent event never fills a gap.
- Agent-busy time is the time the agent was in a turn, a tool run or a subagent run, whether or not you were there.

The three times answer three questions. Wall time is how long the task was open. Agent-busy time is how long the AI worked. Active time is how long you worked. A prompt, then 45 minutes of an agent and its subagents working alone, then a `stop`, gives about 45 minutes of wall time, 45 minutes of agent-busy time and almost no active time. A session in which you send a prompt every 2 to 3 minutes gives active time for its whole length. For an agent turn, the idle limit is a cliff: a turn of 4 minutes counts, because you are assumed to be there, and a turn of 6 minutes does not, unless a prompt or a `stop` falls inside it. For the time between a reply and your next prompt, it is a cap: 4 minutes of reading counts as 4, and 20 minutes counts as 5. A permission click or other steering inside a long turn is not an event that Mental can see, so it is not counted.

[Billable](./why.md#billable "Wall time by default; a project can switch to active time.") time is set when the clock stops. By default it is the wall time. Mental does not ask.

To bill your own active time for one project, run `mental option track-billable active` in that repo. It never bills agent-busy time that you did not attend. To go back, run `mental option track-billable wall`. Add `--all` to set the default for every project. When no hook events measured active time, Mental bills the wall time.

Only host hook events (prompt, tool, subagent and stop events) make active time measurable. A start, a focus or a [heartbeat](./why.md#heartbeat "A quick read of where this repo stands: next step, last outcome, git, open items.") call counts as activity for wall time, but these calls are too far apart to measure active time. Without hook events, active and agent-busy time are null, and billable is the wall time.

You can record a smaller billable time with `--billable h:mm` on stop. It must be less than or equal to the wall time.

### Hooks and activity events

When hooks are on and Track is on for at least one project, Mental writes these events next to the session-start hook:

| Host | Event | Recorded as |
| --- | --- | --- |
| Claude Code | `UserPromptSubmit` | `prompt` |
| Claude Code | `PostToolUse` | `tool` |
| Claude Code | `SubagentStart`, `SubagentStop` | `subagent_start`, `subagent_end` |
| Claude Code | `Stop` | `stop` |
| Cursor | `beforeSubmitPrompt` | `prompt` |
| Cursor | `postToolUse` | `tool` |
| Cursor | `subagentStop` | `subagent_end`, with the run's length |
| Cursor | `stop` | `stop` |
| Copilot | `userPromptSubmitted` | `prompt` |
| Copilot | `postToolUse` | `tool` |
| Copilot | `subagentStart`, `subagentStop` | `subagent_start`, `subagent_end` |
| Copilot | `agentStop` | `stop` |
| Antigravity | `PostToolUse` | `tool` |
| Antigravity | `Stop` | `stop` |
| OpenCode | a typed prompt (`session.inbox.enqueued`, item `user`) | `prompt` |
| OpenCode | a background result (`session.inbox.enqueued`, other items) | `notify` |
| OpenCode | `session.tool.success`, `session.tool.failed` | `tool` |
| OpenCode | a subagent session starts or ends | `subagent_start`, `subagent_end` |
| OpenCode | `session.execution.succeeded`, `failed` or `interrupted` | `stop` |

Each entry runs `mental hooks activity <host> <source>`. The command only adds an event to the clock that is running and focused. It never starts, stops or reopens a clock, so a clock from another day stays closed. It does nothing when Track is off for the project, when no clock runs, or when the database is locked, and it always exits 0, so it cannot block your session. A `tool` event within 20 seconds of the last event is dropped, because a burst of tool calls is one burst of work. A recorded event also refreshes `last_seen`, so a long unattended run does not look stale. Claude Code runs the prompt, tool and subagent-start events in the background.

When background work ends (a subagent or a shell task that the agent started in the background), Claude Code sends the result to the agent as a prompt that starts with `<task-notification>`. No person typed it, so Mental records it as `notify`. A `notify` starts a busy turn like a prompt does, but neither it nor the `stop` that ends its turn counts as your time.

Mental also records these prompts as `notify`:

- A message that another agent sends into a T3 Code thread. It starts with `[T3 Code: the agent in T3 thread "…" sent this message, not the user.]`.
- A prompt that Claude Code sends by itself, such as a scheduled (cron) prompt or a loop wakeup. Its hook payload looks the same as a typed prompt. The Claude Code transcript marks it with `promptSource: "system"`, but Claude Code writes the prompt to the transcript only after the prompt hook runs. So the `stop` hook reads the end of the transcript, and when the turn's opening prompt came from Claude Code, Mental changes that turn's `prompt` event to `notify`. If the transcript cannot be read, nothing changes.

Mental writes the Copilot, Antigravity and OpenCode hooks only when that host is installed:

- Copilot: Mental owns `~/.copilot/hooks/mental-track.json` (or `$COPILOT_HOME/hooks/`). The file has a `bash` and a `powershell` command for each event. A subagent's own prompt and stop carry its `agentId`, so they count as agent time.
- Antigravity: Mental owns the `mental-track` entry in `~/.gemini/config/hooks.json`, and leaves your other entries alone. Antigravity documents no prompt event (`PreInvocation` fires before every model call), so Mental records only tools and stops there. Your active time in Antigravity comes from the clock start and its `Stop` events. Hooks run with the folder of `hooks.json` as their working directory, so Mental reads the project from the payload's `cwd`. A subagent runs in its own conversation, and its events carry a `conversationId` that differs from `rootConversationId`. Mental stores that `conversationId` as the subagent id, so a subagent's `Stop` counts as agent time, not as the end of your turn. A test with the `agy` CLI 1.6.1 confirmed these fields.
- OpenCode has no hook files. Mental writes a plugin, `~/.config/opencode/plugins/mental-track.js`, that watches OpenCode's event stream and starts `mental hooks activity opencode <source>` without waiting for it. OpenCode loads plugins when its background service starts, so restart OpenCode after `mental hooks on`.

Cursor's command-line agent (`agent`, also `cursor-agent`) runs fewer hooks than the Cursor app. Tests with version 2026.12.02 showed this:

- In an interactive session it ran `sessionStart`, `beforeSubmitPrompt`, `postToolUse` and `stop`, so Track records your prompts and the agent's stops.
- It did not run `subagentStop`. A subagent's end arrives only as the `postToolUse` of its `Task` tool call. The prompt-to-stop turn already covers the subagent's run, so busy time still counts it.
- In headless mode (`agent -p`) it ran only `postToolUse`, so a headless run records tool events but no prompts or stops.
- It also runs the Claude Code hooks that it imports from `~/.claude/settings.json`. Mental ignores those copies inside Cursor, so no event counts twice.

Two Cursor hooks are left out on purpose:

- `subagentStart`. It is a permission hook: if its output is wrong, Cursor blocks the subagent. Mental uses `subagentStop` instead. Its `duration_ms` gives the start of the run, so the one event records the whole subagent.
- `afterAgentResponse`. It fires once for each assistant message, not once for each agent loop. If Mental read it as `stop`, a long unattended run that writes a message every few minutes would count as your active time, and the busy turn would end at the first message. Cursor's `stop` already marks the end of the loop.

Activity hooks start a short `mental` process on every prompt and tool call, so they exist only while Track is on somewhere. `mental option track on` adds them if hooks are on, and `mental option track off` removes them once Track is off for every project. Track never turns hooks on for you: with hooks off, Track has no events, and active time stays empty.

If the activity hooks do not match Track (for example, you turned hooks on before activity hooks existed), `mental doctor` shows a `hooks` warning. Run `mental hooks on` to rewrite the entries in place. Your own hooks stay, and `mental hooks off` removes only Mental's entries.

### Where wall time ends

Wall time ends at the last activity. An idle night or weekend does not count as wall time.

A stop counts as the last activity in two cases:

- You stop a clock that is not stale, and the clock has no hook events.
- The stop comes within 5 minutes of the last activity.

In every other case, wall time ends at the last activity before the stop. This includes a stale clock: its wall time ends at its last activity, not at the moment you close it.

A running clock is stale when its last activity is more than 2 hours old, or when it started more than 12 hours ago. A stop on a stale clock sets the `stale_stop` flag. `closed_at` keeps the time the stop really ran. `mental doctor` warns about a stale running clock.

### Customer copy

Each interval holds two descriptions:

- A private title and body, for your own records.
- A customer-ready title and body, for the invoice export.

The agent writes both from the task when the clock starts. When it parks, journals or hands off, it writes the customer copy again from the real outcome. It needs no extra model call and no extra CLI process. You can change or replace any of the wording.

Each interval also has a `project_name`. It defaults to the repository name. The agent uses a client or project name that is already in the conversation. It asks only when the customer label matters and it cannot tell the name.

### Questions

Normally Track asks nothing. The agent asks one focused question only when one of these is not clear: the client, how to bill the time, or safe wording for the customer.

A question has a renderer-safe shape. It has one `questions[]` item with an `id`, a plain-text `prompt`, short `{ id, label }` options and `allow_multiple: false`. The first label contains `(Recommended)`. No host has to read custom metadata, Markdown, tables or rich controls.

```json
{
  "kind": "customer-copy",
  "interval_ids": ["…"],
  "questions": [{
    "id": "customer-copy-action",
    "prompt": "How should these time entries be prepared for the customer export?",
    "options": [
      { "id": "generate", "label": "Generate and save copy (Recommended)" },
      { "id": "review", "label": "Show generated copy before saving" },
      { "id": "custom", "label": "Enter custom wording" }
    ],
    "allow_multiple": false
  }]
}
```

To show a draft, the agent puts the copy in one plain-text prompt: `Customer copy: "<title>" — <body> Use it?`. The choices stay short: use the copy, edit it, or write a shorter one. A host with no question tool shows the same prompt with numbered choices.

A customer export with missing copy fails with `needs-customer-copy`. It does not write a partial file. The agent usually takes the recommended action (generate and save) by itself. It shows the question only when the wording is not clear, or when you ask to review the draft.

### What Track cannot do

- **Rebuild hours from git.** `unclockedCommitDays` lists commit dates with no clock. It does not turn commits into hours.
- **Guess a start time or a duration.** If an agent says "I will start the clock" but runs no `mental track start`, that time stays a gap. `--started` works only in a terminal (TTY). Agents must not invent it.
- **Invent a smaller billable time.** The agent changes billable time only from evidence in the conversation, or when you tell it to.
- **Backfill old rows.** Mental does not quietly rewrite old intervals that have `needs_user` set.
- **Run one clock for weeks.** A park, a new calendar day, or 12 hours since the start begins a new interval. A missed start stays a gap.
- **Start or stop a clock from hooks.** `mental hooks on` shows a short project summary when a session starts, and its activity hooks add events to a clock that already runs. Neither starts or stops a clock.
- **Show hours in the continuity views.** The terminal heartbeat and the [pulse](./why.md#pulse "One short row per project, so you see all your repos at once.") never print hours. Use `mental track` or `mental track report`.
- **Live in git.** Never `git add` `time.sqlite` or a timesheet export. `mental doctor` exits 3 when `time.sqlite` is tracked by git. `--out` inside the git worktree is a usage error.
- **Replace Mental.** Continuity is the product: the [resume](./why.md#resume "The exact next step, written so the next chat can start on it at once.") point, decisions and [residue](./why.md#residue "Loose ends that are not finished, such as a concern or a result nobody has checked."). Track is a separate add-on. When Track is off, agents do nothing with it and do not suggest turning it on.

## Reference

### Turn it on and off

| Command | What it does |
| --- | --- |
| `mental option track on` | Turns Track on for this project (by project UUID). Copies the Track skill from `optional/mental-track/`, not from the plugin `skills/` folder. |
| `mental option track on --all` | Sets the default for new bindings. |
| `mental option track off` | Turns Track off. It refuses while a clock runs. Stop or discard the clock first. |

### Commands

```bash
mental track --json                          # glance: running + today (not a focus ping)
mental track focus --id <id> --json          # make that running clock the focused one
mental track discard --json                  # drop the focused clock (wall and billable become 0:00)
mental track --history --json                # nested tasks[] history (large)
mental track report --since YYYY-MM-DD --until YYYY-MM-DD --json
mental track export --external --project Acme --out /tmp/invoice.csv --json
```

| Subcommand | What it does |
| --- | --- |
| `glance` (default) | Shows running clocks and today's intervals. It does not refresh a clock. `--history` adds the full nested `tasks[]` history. |
| `start` | Ensure-running start. `--new` opens another clock. The title is optional and defaults to `Session`. |
| `stop` | Stops the focused clock. `--id` stops one clock. `--all` stops all running clocks. Without `--id`, it fails when no clock is focused. |
| `focus --id <id>` | Makes a running clock the focused one. Take the id from glance. |
| `discard` | Drops the focused clock, or the clock you name with `--id`. Wall and billable become `0:00`. Discarded time is not billed. |
| `amend --id <id>` | Changes titles, bodies, `--project-name` or `--billable` after the fact. |
| `report` | Totals for a date range. |
| `export` | Writes a CSV (or `--format md`) to `--out`. |

### Flags

| Flag | What it does |
| --- | --- |
| `--title-internal`, `--body-internal` | Private title and detail. |
| `--title-external`, `--body-external` | Customer-ready title and detail. |
| `--project-name` | Client or project label. At most 80 characters. It must not start with `=`. |
| `--billable <h:mm>` | A billable time less than or equal to the wall time. `--user` is an alias for compatibility. |
| `--billable suggested` | Bills the time from the start to the last `last_seen` refresh, capped at the wall time. A cleanup can stop a clock without reading glance first. |
| `--accept-stale` | Does nothing. Stop works without a TTY, and JSON callers may pass it without an error. |
| `--new` | Starts another clock on a new task. |
| `--task <id>` | Attaches start to an existing task. The id must already exist. If a clock on that task can continue, start refreshes it. Otherwise start opens a new interval on that task. `--new` ignores `--task`. |
| `--id <id>` | The interval for `stop`, `focus`, `discard` or `amend`. |
| `--since`, `--until` | Date range (`YYYY-MM-DD`) for report and export. `--from` and `--to` belong to remap and attention. They are not dates. |
| `--project <name>` | Report or export only this project name. |
| `--external` | Customer export: customer copy only, no open clocks. |
| `--all` | On report and export, covers every bound project that has Track on. A single customer CSV with `--all` needs `--project`. |
| `--out <path>` | Export file. It must be outside the git worktree and not inside `.git`. |
| `--format csv\|md` | Export format. Default `csv`. |
| `--started <iso>` | Start time for a clock you forgot to start. TTY only. |
| `--via <token>` | Short host token, such as `cursor` or `claude-code`. Never a session id. |
| `--against <path>` | Repository-relative plan path, with no `..`. |

Park, handoff and journal accept the same `--title-internal`, `--body-internal`, `--title-external`, `--body-external`, `--billable` and `--project-name` flags. They pass them to the stop of the focused clock.

### Clock lifecycle

| Moment | What happens |
| --- | --- |
| Hop begins (Track on) | `mental track start`. If a clock already runs, start only refreshes it (`ensured: true`). |
| Another clock | `mental track start --new` starts a separate clock and focuses it. |
| Heartbeat | `mental heartbeat` refreshes `last_seen` on the focused clock when it can continue. `--passive` skips this, for panels that poll. Glance, report and the dashboard never refresh a clock. Heartbeat never starts a clock. |
| Hop ends | Park, handoff or journal stops the focused clock. With no focused clock, it stops the only running clock. With two or more unfocused clocks, it stops none. |
| New start, same day, under 12 hours | Same interval. The title may change. `--via` keeps the host that opened it. Other clocks stay. |
| New start, new day or 12 hours since the start | The old interval closes at its last activity. Then a new interval starts. |
| Explicit stop on a stale clock | Wall time ends at the last activity. `closed_at` is the stop time. `stale_stop` is set. |
| Customer copy | The agent writes `--title-external` and `--body-external` at start, then writes them again on park, journal or handoff. |
| `timer_stop_failed` in JSON | The clock still runs. Tell the user. The journal entry is still written. |

A clock younger than 2 minutes is a false start. Glance tags it `never-started`, and it is never stale.

### JSON fields

Stop, glance and report rows include these fields:

| Field | Meaning |
| --- | --- |
| `wall_seconds`, `wall_hms` | Wall time, in seconds and as `HH:MM:SS`. |
| `active_seconds`, `active_hms` | Active time: your own time, not the agent's unattended runtime. Null when no hook events measured it. |
| `human_active_seconds`, `human_active_hms` | The same values as `active_seconds` and `active_hms`, under their explicit names. |
| `agent_busy_seconds`, `agent_busy_hms` | Agent-busy time: how long the agent worked, attended or not. Null when no hook events measured it. |
| `wall`, `billable` | Whole minutes as `h:mm`. Seconds round down, so an interval under 60 seconds shows `0:00`. |
| `user` | Old name for `billable`, kept for compatibility. |
| `precision` | `second`, or `minute` for intervals stopped before schema 3. |
| `first_active_at`, `last_active_at`, `closed_at` | First activity, effective end, and the time the stop really ran. |
| `stale_stop` | The stop ran on a stale clock. |

The raw activity events in `time.sqlite` are the record for all times. Mental computes the seconds from them, and the `h:mm` minutes from the seconds. Mental moves an old `time.sqlite` to schema 3 in place. Intervals stopped before schema 3 keep their minutes and report `precision: "minute"`. Older databases move their user-time values into billable.

### Report and export

Report includes running clocks, with live wall time and `status: running`, so an open clock is never a silent zero. Totals always include `wall_minutes`, `running` (a count) and `running_minutes`. Report also lists overlapping intervals in `overlap`.

`--external` export leaves open clocks out of the invoice rows. The JSON still carries `running`, so you can see the gap.

Each customer CSV row has the date, the customer title and body, the project name, the start and stop times, wall time and billable time.

### Gaps and checks

Track shows a gap instead of invented minutes:

- Heartbeat JSON sets `track.unclocked` when a hop happened today but no clock ran today.
- `mental doctor` warns `time-unclocked` in the same case.
- Report lists `unclockedCommitDays`: git commit dates with no clocked interval.

Heartbeat `data.track` stays compact when Track is on: ids, stale flags and `unclocked`. It carries no titles, bodies or hours.

### Workspace caveat

Hours attach to the bundle that `mental where` finds from the git worktree. A multi-root editor can run commands in a folder that is not that repository. Then glance shows nothing, even when another folder in the workspace has a running clock. Run track commands from the project root, or pass `--dir`.

### For agents

When `mental heartbeat --json` includes `data.track.enabled`, follow the Mental Track skill:

1. If `runningCount` is 0, or the clock is stale or from another day, start a clock. Write a short private and customer-ready title and body.
2. Start twice is safe.
3. At park, handoff or journal, write the customer copy again on that same command.
4. Let billable default to the wall time. A project that ran `mental option track-billable active` bills the user's measured active time, not the agent's unattended runtime. Never change that setting unless the user asks, and never invent a smaller duration.
5. `stop --billable suggested` uses the `last_seen` time. `--accept-stale` does nothing.
6. Ask only when something is not clear. Prefer the host's question tool.

Glance and report are reads (`glanced`, `reported`), not Time › exported. JSON `ensured: true` is Time › *ensured*. A new row is Time › *started*.

Source: [optional/mental-track/SKILL.md](../optional/mental-track/SKILL.md).
