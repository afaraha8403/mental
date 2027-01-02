# Glossary

Mental uses a small set of names for daily work, saved records, storage, time tracking, and team sync. Each entry below gives a short definition, an example from the `acme/shop` repository, and a link to the page that owns the topic.

## Daily work

### Hop

One stretch of work on a task, from when you start until you park or hand off. Each hop appends one timestamped section to that day's journal file, and `mental heartbeat` counts parks (`mental park`) in its `Hops` line.

Example: Ada investigates the double-charge bug in `acme/shop` for an hour, then saves the hop before lunch. See [A working day](daily.md).

### Journal

A dated Markdown file (`journal/YYYY-MM-DD.md`) that stores every hop from that day. Each section holds what changed, the outcome, and the exact next step.

Example: Ada's checkout work in `acme/shop` appends a section to `journal/2026-12-26.md`. See [A working day](daily.md).

### Resume

The exact next step saved on a hop so the next chat can start without re-reading the repository. Every `mental park`, `mental journal`, and `mental handoff` write requires a resume line.

Example: "Add the idempotency key to `POST /charges`, then run the checkout tests." See [A working day](daily.md).

### Park

A quick save when something interrupts you mid-task. Running `mental park` appends a hop with your resume line and prints the heartbeat.

Example: Ben asks a question mid-debug, so Ada runs `mental park` on `acme/shop` to save the `POST /charges` step. See [A working day](daily.md).

### Handoff

A planned stopping point at the end of a task or session. Running `mental handoff` appends a titled journal entry with your resume line and prints the heartbeat.

Example: After fixing the checkout handler in `acme/shop`, Ada runs `mental handoff` before closing the editor. See [A working day](daily.md).

### Heartbeat

A fast summary of where one repository stands right now. Running `mental` prints the resume line, last outcome, git state, hops today, loose ends, and open decisions.

Example: When Ada opens `acme/shop` the next morning, the heartbeat puts the `POST /charges` resume line at the top. See [A working day](daily.md).

### Brief

A read-only handoff packet you generate for a fresh chat or another agent. Running `mental brief` bundles the resume line, recent hops, git state, loose ends, and open decisions into one output.

Example: Ada switches from Claude Code to Cursor on `acme/shop` and passes `mental brief` to the new chat. See [Find what you wrote](search.md).

### Pulse

A cross-repository summary that prints one short row per bound repository with its name, resume line, and open counts. Running `mental pulse` also saves a timestamp marker that later heartbeats use to report recent changes in JSON and the dashboard.

Example: On Monday morning, Ada runs `mental pulse` to check `acme/shop` alongside three other repositories. See [Find what you wrote](search.md).

## Records and loose ends

### Decision

A saved choice that constrains future work, stored with its reason under `decisions/`. A decision carries one status: `open`, `deferred`, `decided`, `superseded`, or `obsolete`.

Example: Ada records "Use idempotency keys for payments" in `acme/shop` so retries stop double-charging customers. See [Decisions, notes, loose ends](records.md).

### Note

A durable, hard-to-find fact about a repository, stored under `notes/`. Notes keep constraints and discoveries instead of tasks or choices.

Example: Ada saves "The payment sandbox needs TLS 1.2" in `acme/shop` so later chats skip the handshake mystery. See [Decisions, notes, loose ends](records.md).

### Residue

Unfinished loose ends left behind by work, such as a concern, an open question, or a result nobody checked. Mental saves residue as attention items so it survives when a chat closes.

Example: While fixing checkout in `acme/shop`, Ada spots an unanswered question about refund webhooks and saves it as residue. See [Decisions, notes, loose ends](records.md).

### Attention item

One saved loose end under `attention/`, with a kind (`direction`, `concern`, `thread`, or `verify`) and a status (`open`, `later`, or `resolved`). Use attention items for active follow-ups rather than a general backlog.

Example: Ada saves "Ask Ben who owns the refund webhook" in `acme/shop` with kind `thread` and status `open`. See [Decisions, notes, loose ends](records.md).

### Needs eyes

The top group of loose ends on the heartbeat. It shows attention items of kind `verify`, also when you set them to `later`. Other open items appear under "In the air", and other deferred items under "Later".

Example: After adding idempotency keys in `acme/shop`, Ada logs a `verify` item to confirm duplicate charges stopped in staging. See [Decisions, notes, loose ends](records.md).

### Supersede

Replace an older decision or note with a newer one and keep both files. The older file gets the status `superseded` and a link to the newer one.

Example: If `acme/shop` later switches from idempotency keys to a payment-intent queue, Ada supersedes the older payment decision instead of deleting it. See [Decisions, notes, loose ends](records.md).

### Obsolete

Mark a decision or note as no longer true when nothing replaces it. The file stays, gets the status `obsolete`, and no longer counts as current.

Example: If `acme/shop` removes its custom checkout endpoint altogether, Ada marks the idempotency-key decision as obsolete. See [Decisions, notes, loose ends](records.md).

## Storage and reliability

### Bundle

The directory that holds all Mental data for one repository or for your personal notes. A project bundle lives under `~/.mental/projects/<id>/` by default, or in `./.mental/` after you run `mental local`.

Example: Both clones of `acme/shop` on Ada's laptop share one bundle under `~/.mental/projects/<id>/`. See [Repositories and clones](identity.md).

### Binding

The mapping that connects a repository to its project bundle. Mental assigns a project UUID and records the normalized git `origin` URL and folder path in `~/.mental/bindings.json` (plus optional `.mental-id` pins).

Example: Because `acme/shop` has a git `origin`, Mental binds Ada's main checkout and every git worktree to the same project ID automatically. See [Repositories and clones](identity.md).

### OKF

Open Knowledge Format, the plain Markdown convention with YAML frontmatter that Mental uses for journal days, decisions, notes, and attention items. Any text editor or search tool can read OKF files without Mental installed.

Example: Ada opens `decisions/2026-12-26-use-idempotency-keys-for-payments.md` in an editor and reads its YAML header and rationale directly. See [Files and format](files.md).

### Source of truth

The primary copy of your records on disk. For continuity records, the Markdown files are the source of truth. Mental rebuilds its search cache from them. Tracked hours live only in `time.sqlite`, and settings live in `config.json`.

Example: If Ada deletes Mental's cache folder on their laptop, `acme/shop` keeps every journal hop, decision, note, and attention item intact. See [Files and format](files.md).

### Fail open

The design rule that a broken or missing Mental installation never blocks your coding work. Hooks and corrupt optional settings fall back cleanly instead of halting an editor or agent turn.

Example: If `~/.mental/config.json` has invalid JSON, Mental treats optional features as off and lets Ada's agent keep editing `acme/shop`. See [Why Mental](why.md).

## Agents and optional tools

### Host

The coding tool or editor running your agent, such as Claude Code, Cursor, GitHub Copilot, Codex, OpenCode, or T3 Code. Mental writes its skill and rules for the known hosts, also for those that you have not installed. Hooks and MCP stay off until you turn them on.

Example: Ada uses Claude Code and Cursor for `acme/shop` on one laptop, and both hosts read the same records. See [How agents use Mental](agents.md).

### Via

The provenance label passed with `--via <name>` to record which host or agent wrote a Mental entry. Mental stores the value in the entry metadata so you can tell which tool left a hop or decision.

Example: Ada's Cursor agent runs `mental park` with `--via cursor` on `acme/shop`, tagging that hop with `cursor`. See [How agents use Mental](agents.md).

### Decision model

An optional AI model you configure with your own API key. It helps with search, similar-record checks, write checks, `brief`, and `doctor`, and it can judge `retag`, `relink`, and `extract` in place of your agent. Mental never calls a decision model unless you configure a provider key with `mental option decide`.

Example: Ada adds an API key in `mental option decide` so `mental search` can recover matches on `acme/shop` when exact keywords miss. See [Decision models](decide.md).

## Time tracking

### Interval

One recorded span of time in `time.sqlite`, with a start timestamp, an internal title, and optional stop time. Each interval keeps raw activity pings so Mental can compute wall, active, and agent-busy durations without migration.

Example: Ada starts a time interval while debugging the `acme/shop` double-charge bug and stops it after the tests pass. See [Track your time](track.md).

### Wall time

Total elapsed clock time from when an interval starts until its last activity or stop time. Wall time includes pauses and unattended agent runs.

Example: Ada starts an `acme/shop` interval at 10:00, steps away for 20 minutes, and stops at 11:00. Wall time is `1:00`. See [Track your time](track.md).

### Active time

An estimate of your own time at the keyboard. Mental computes it from your prompts and the ends of agent turns that hooks report. Long agent turns without a new prompt do not count. A turn of up to 5 minutes counts in full.

Example: During Ada's one-hour `acme/shop` interval, active time counts only the 35 minutes Ada spent prompting and reviewing changes. See [Track your time](track.md).

### Agent-busy time

Time the agent spent running turns, tools, or subagents inside an interval, whether or not a human watched. Mental computes this duration from turn and tool spans in `time.sqlite`.

Example: While Ada's agent runs the `acme/shop` test suite for 8 minutes, those 8 minutes count as agent-busy time. See [Track your time](track.md).

### Billable

The time that you charge for an interval: `wall` (default) or `active` when hooks measured it. Switch it with `mental option track-billable`. `--billable` sets a lower value for one interval.

Example: Ada switches `acme/shop` to `active` so customer time exports exclude the 20-minute break. See [Track your time](track.md).

## Mental Pro and team sync

### Team sync

The Mental Pro feature that shares repository records with teammates who joined, through the Mental server. Records marked `private` and your personal notes never go to the team.

Example: Ada and Ben both join team sync for `acme/shop`, so Ada's "Use idempotency keys for payments" decision reaches Ben on the next sync. See [Share with your team](pro/team.md).

### Plan

What turns Mental Pro sync on. An account plan covers your own sync in every repository. A repository plan covers team sync in one GitHub repository, for everyone with write access.

Example: Ada has an account plan to sync `acme/shop` between laptop and desktop. When Ben joins, the repository needs a repository plan. See [Plans and limits](pro/plans.md).

### Device

One computer that is signed in to your Mental Pro account. Each computer has its own login in `~/.mental/pro.json`. Never copy that file to another computer.

Example: Ada signs in on their laptop and desktop, and both appear on the **Devices** page of the web app. See [Computers and profiles](pro/devices.md).

### Profile

A named Mental Pro login stored in `~/.mental/pro.json` so you can keep separate accounts on one computer, such as `personal` and `work`. You list, switch, and rename profiles with `mental profile`.

Example: Ada keeps a `work` profile for `acme/shop` and a `personal` profile for side repositories on the same laptop. See [Computers and profiles](pro/devices.md).

### Held back

A record that `mental sync` did not send, because its text looks like a secret or shows a home folder path. The record stays on your computer. Large deletes are also held back until you confirm them.

Example: Ada accidentally pastes a test API key into a checkout note in `acme/shop`, so Mental holds that file back while syncing the rest. See [How sync works](pro/sync.md).

### Conflict copy

A file saved under `conflicts/` when two of your computers change the same decision, attention item or note before syncing. Journal entries merge instead. The version that arrived on the server first stays at the original path. Your local copy moves into `conflicts/`, and Mental opens a `Sync conflict` attention item.

Example: Ada edits the TLS 1.2 note offline on their laptop and desktop. Mental keeps both copies until Ada merges them. See [How sync works](pro/sync.md).

### Focus

The task, files, or tags you declare when starting work with `mental focus`. With team sync on, focus stays active for 3 days before falling back to your last shared resume. Without Pro, passing `--path` lists recent commits by others on those files, if you ran `git fetch` and set `user.email`.

Example: Ada runs `mental focus` on `acme/shop` before editing `POST /charges` so Ben sees the checkout work in progress. See [See what teammates do](pro/awareness.md).

### Presence

Team awareness signals showing active teammates, their branch, and their current focus (`fresh`, `stale`, or `dormant` in `mental team show`). `mental heartbeat` prints only the teammate count, age, and up to three overlapping files, never names or text.

Example: When Ben opens `acme/shop`, Ben's heartbeat flags overlap on `src/checkout.js`, and `mental team show` shows Ada's focus. See [See what teammates do](pro/awareness.md).
