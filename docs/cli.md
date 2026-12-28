# Mental CLI reference

An AI coding agent is an AI that reads and changes your code in an app such as Claude Code or Cursor. It forgets the work when the chat ends. This page lists every `mental` command, so you and your agent can save where the work stands and find it again.

## The five commands you use every day

After install, your agent runs most of these for you. You usually type only `mental`.

| Command | When to use it |
| --- | --- |
| `mental` | At the start of a session. It prints the [heartbeat](./why.md#heartbeat "A quick read of where this repo stands: next step, last outcome, git, open items.") and exits. |
| `mental park --resume "…"` | When something interrupts you. It saves your place with the exact next step. |
| `mental handoff --title "…" --resume "…"` | At a planned stop. It writes the [journal](./why.md#journal "A dated Markdown file. Each hop adds one section with what changed and the next step.") entry, then prints the heartbeat. |
| `mental attention --title "…" --kind verify --tag <slug>` | When a loose end appears: a concern, a request, or a result nobody checked. |
| `mental search <word>` | When you need an earlier [decision](./why.md#decision "A choice that limits later work, saved with the reason for it."), [note](./why.md#note "A hard-to-find fact about the repo that saves a future investigation.") or [hop](./why.md#hop "One stretch of work on a task, from start to the next stopping point."). |

To [park](./why.md#park "Save your place when something interrupts you.") is to stop in the middle. A [handoff](./why.md#handoff "A planned stop: write the journal entry, then show where things stand.") is a stop you planned. `mental decide` saves a choice and its reason. It is the sixth Daily command.

## How the CLI works

People type `mental`. Agents run `mental <command> --json`. Agents never grep `.mental`, `~/.mental` or YAML headers. They read the JSON.

Every named command is one-shot. It prints or writes, then exits. There is no standing screen.

```bash
mental                   # heartbeat in a terminal; help and exit 2 otherwise
mental -h                # short help: the Daily commands
mental --help            # all commands, grouped
mental <command> --help  # one command, examples first
mental heartbeat --json
mental where --json
mental schema --json
```

With no command, the result depends on where `mental` runs:

- In a terminal (TTY), it prints the heartbeat.
- In a pipe or an agent (non-TTY), it prints help and exits 2.
- `mental --json` with no command prints the heartbeat as JSON.

### Global flags

| Flag | Meaning |
| --- | --- |
| `--json` | Machine output. See [JSON output](#json-output). |
| `--dir <path>` | Use this Mental folder. Same as `MENTAL_DIR`. |
| `-h` | Short help with the Daily commands. |
| `--help` | All commands, grouped. After a command name, that command's help, with examples first. |
| `-v`, `--version` | Print the version. |
| `--plain`, `--no-color` | No emoji and no ANSI colors. |

### JSON output

Every `--json` result uses one envelope:

```json
{ "ok": true, "data": { } }
{ "ok": false, "error": { "code": "usage", "message": "…", "hint": "…" } }
```

`hint` is optional. An unknown flag fails with `error.code` `unknown-flag`, and `error.hint` lists the legal flags. JSON output is always ASCII.

When npm has a newer version, the envelope also has a sibling `update` object with `current`, `latest` and `hint`.

### Environment variables

| Variable | Effect |
| --- | --- |
| `MENTAL_DIR` | Same as `--dir`. |
| `MENTAL_ASCII=1` | Strip emoji from terminal output. |
| `NO_COLOR` (any non-empty value), `TERM=dumb` | Same as `--plain`. |
| `MENTAL_SKIP_UPDATE_CHECK=1` | Skip the npm version check. |
| `MENTAL_SKIP_HOST_PLUGIN_CHECK=1` | Make `doctor` skip the [host](./why.md#host "The app that runs your AI coding agent, such as Claude Code or Cursor.") CLIs. For tests only. |

### Update check

Ordinary commands read the cache file `${XDG_CACHE_HOME:-~/.cache}/mental/npm-latest.json`. They ask npm again only when the cache is old:

- While this CLI matches the cache, the cache lasts 24 hours. A new release shows by the next day.
- While this CLI is already behind, the cache lasts 7 days.
- After a failed `npm view`, Mental waits 15 minutes before it tries again. The failure does not reset the cache age.
- A terminal prints the update hint at most once per day.

`doctor` always checks npm live. `install` recopies skills and does not run `npm view`.

## Command reference

The groups match `mental --help`. Run `mental <command> --help` for the full flag list of one command.

### Daily

| Command | What it does |
| --- | --- |
| `mental heartbeat` | Quick reload of this repo: [resume](./why.md#resume "The exact next step, written so the next chat can start on it at once."), last outcome, git, hops today, [residue](./why.md#residue "Loose ends that are not finished, such as a concern or a result nobody has checked."), unsettled and settled decisions. No notes. `--fields a,b` keeps only the named JSON keys. `--fields` with no value lists the legal names. `--passive` does not refresh the Track `last_seen` ping. See [Heartbeat details](#heartbeat-details). |
| `mental park --resume "…"` | Save your place at an interruption. `--resume` is required. The default title is `Parked`. `--attention "<title>"` with `--kind` (and `--from`) records a loose end at the same time. `--against`, `--via` and `--ref` also work. Then it prints the heartbeat and writes the [pulse](./why.md#pulse "One short row per project, so you see all your repos at once.") watermark. |
| `mental handoff --title "…" --resume "…"` | Planned stop: journal entry, then heartbeat. Both flags are required. JSON is `{ path, heartbeat }`. It writes the pulse watermark. `--share <dir>` also packs this project. See [Identity](#identity). |
| `mental decide --title "…" --body "…"` | Create or update a decision. Create needs `--body` (the reason) and `--tag`. The same `--title` without `--body` updates. `--status` is `open`, `deferred`, `decided`, `superseded` or `obsolete`. `--status decided` closes it by title. `--path` targets one file. |
| `mental attention --title "…" --kind <kind>` | Create or update an [attention item](./why.md#attention-item "One saved loose end, with a kind and a status (open, later or resolved)."). Create needs `--title`, `--kind` and `--tag`. Kinds: `direction`, `concern`, `thread`, `verify`. `--status later` means "come back to this". It is not a note. `--status resolved` closes the item. `--from` names who raised it. `--move-to <project>` does the same as `mental move`. |
| `mental search <q>` | Search notes, journal, decisions and attention. Filters: `--type`, `--status`, `--tag`, `--kind`. `--any` makes the words OR. `--project` or `--all-projects` reads other projects. `--rank` reorders hits with a [decision model](./why.md#decision-model "An optional AI model, with your own key, that improves search and suggestions."). See [Search](#search). |
| `mental brief [--hops N] [--find WORD] [--since park\|handoff]` | Read-only [brief](./why.md#brief "One packet you paste into a new chat so it can continue the work.") for a new agent or chat: resume, last hop, git, capped residue, open decisions, recent hops. It is also an MCP tool. See [brief](#brief). |

#### Heartbeat details

The heartbeat shows the resume line, the last outcome, git, and the hops today. `hopsToday` counts parks since local midnight. Residue shows in three groups: [Needs eyes, In the air and Later](./why.md#needs-eyes-in-the-air-later "Heartbeat groups: items a person must check, other open items, and items saved for later."). `later` and `laterCount` are items with `--status later`.

- Each list (attention items and open decisions) shows at most 7 entries. JSON has the true totals in `attentionCount`, `openDecisionCount` and `laterCount`.
- JSON also has `needYouCount`, `agingCount`, `directionCount` and `freshEyesCount`.
- JSON `stale` lists open or deferred decisions and open or later attention items untouched for 14 days or more. It is oldest first, at most 5 per kind, with a true `count`. The terminal shows this as a `Stale (> 14d)` block.
- The delta since the last pulse is counts only.
- For more items, run `mental list --type Attention --status later` or `mental list --type Decision --status open`.

The heartbeat never writes the pulse watermark. With time tracking on, it updates `last_seen` unless you pass `--passive`. It may write `jev-hint.json` and `npm-latest.json`. When the update cache is old, it may run `npm view` and wait for it, about 5 seconds. This also happens with `--json`. `MENTAL_SKIP_UPDATE_CHECK=1` skips it.

#### brief

- `--hops` sets how many recent hops to list: 1–10, default 3.
- `--find` keeps only hops whose title or resume contains the word.
- `--since park` keeps pauses only. `--since handoff` keeps finished chunks only.
- With a decision-model key, residue is ordered by relevance to the current branch and changes. Items that do not relate are hidden. `--no-rank` skips the model.

### Lookup

| Command | What it does |
| --- | --- |
| `mental why <path\|sha\|path:line>` | Decisions and hops that explain a path or a commit, plus `Mental-Decision` trailers. It reads anchors stored at write time. JSON matches `search`: hits with path, type, title and head. |
| `mental where` | The active [bundle](./why.md#bundle "Your Mental folder for one project, usually ~/.mental/projects/<id>/."): `root`, `id`, `mode`, `reason`, `gitRoot`. Read-only. It does not create an identity. |
| `mental status` | Heartbeat plus notes. It writes `status/current.md` when its content changed. The first write may create the identity. Use it when you need notes, not on every turn. |
| `mental pulse` | One compact row per project from `bindings.json`: id, name, resume, `attentionCount`, `openDecisionCount`. No journal bodies. It writes the watermark for the active bundle. |
| `mental list` | List files by type with no query. Filters: `--type`, `--status`, `--tag`, `--kind`, `--since`, `--on`. Pages of 50 with `--limit`, `--offset` or `--all`. `--project <id\|name>` reads one other project. `--all-projects` reads every one, and rows carry `project`. JSON has `total`, `returned`, `truncated` and `nextOffset`. |
| `mental show <path>` | One [OKF](./why.md#okf "The file format Mental writes: plain Markdown files with a short YAML header.") file, relative to the bundle root, with `backlinks`. With a decision-model key, it also returns `suggestedLinks`, and `flags` for text aimed at agents. Writes may add an advisory `data.guard`. |
| `mental relink [path] [--plan \| --apply]` | Find records that may belong together: one file, or the 5 newest non-journal files. Without a decision-model key, or with `--plan`, it prints a [plan for your agent to judge](./agents.md#let-your-agent-judge). With a key, the model labels each link (`supports`, `supersedes`, `contradicts`, `depends_on`, or plain `related`), and `--apply` adds the high-confidence links to the file. |
| `mental extract <file\|-> [--plan \| --apply --tag <slug>]` | Turn meeting notes or a transcript into actions, decisions and concerns. Without a key, or with `--plan`, it prints a [plan for your agent to judge](./agents.md#let-your-agent-judge). With a key, `--apply` writes the model's proposals and needs `--tag`. Mental never stores the raw text. |
| `mental retag [path] [--plan \| --apply] [--limit N]` | Give untagged files a topic tag. Without a key, or with `--plan`, it prints a [plan for your agent to judge](./agents.md#let-your-agent-judge). With a key, the model proposes one tag for each file, `*` marks a new topic, and `--apply` writes the `tags:` line. |
| `mental failures [clear] [--all]` | List shell commands that failed the same way in two or more Claude Code sessions. Off by default. See [Failure memory](#failure-memory). |
| `mental schema [command]` | Print the command catalog as JSON, with no auth and no network. `mental schema heartbeat --json` prints one command. |

### Write

| Command | What it does |
| --- | --- |
| `mental supersede <path> --by <newer>` | [Supersede](./why.md#supersede "Mark a note or decision as replaced by a newer one.") a note or decision: mark it as replaced by a newer one. See [Stale records](#stale-records). |
| `mental obsolete <path>` | Mark a note or decision [obsolete](./why.md#obsolete "Mark a note or decision as no longer true, with nothing to replace it."): no longer true, with nothing to replace it. |
| `mental correct <path> [--was "<old words>"]` | List the current records and tracked documents that still repeat what this record replaced. It changes nothing. See [Stale records](#stale-records). |
| `mental confirm <path> [--by <name>] [--until <day>] [--undo]` | Record that a person checked a note or decision. Agents run it only when a person tells them to. See [How far you can trust a record](#how-far-you-can-trust-a-record). |
| `mental distill [--since <day>] [--limit N]` | List lasting facts from journal entries and closed attention items of the last 60 days, as a [plan for your agent to judge](./agents.md#let-your-agent-judge). It needs no key. |
| `mental apply <plan.json\|->` | Write the approved items of a plan from `relink`, `retag`, `extract` or `distill`. An item is skipped when its file changed after the plan was made. |
| `mental move <path> --to <project>` | Move one attention item, decision or note into another bound project. It keeps the timestamp, header and body. Mental removes the source after it writes the target. A name clash gets a `-2` suffix. It warns when other files still link to the old path. |
| `mental journal --title "…" --resume "…"` | Append a section to today's journal, one per task boundary. `--resume` is required, as on park and handoff. Optional: `--body`, `--against`, `--via`. |
| `mental note --title "…" --tag <slug>` | Save a lasting, hard-to-find fact about the repo. "Come back to this" is not a note. Use `attention --status later` for that. `--status` is `draft`, `active`, `superseded` or `obsolete`. |

#### Rules for writes

Create for `decide`, `attention` and `note` requires `--tag` with 1–3 comma-separated topic slugs. Omit `--tag` when the same title updates an existing file, so the old tags stay. Do not pass `--tag` on `journal` or `park`.

- **Same title updates.** A write with an existing `--title` updates that decision or attention file. The path is the identity. `--path` targets one file.
- **`--project <id|name>`** files an attention item, decision or note into another bound project from any folder. It never applies to `journal`, `park` or `handoff`.
- **`--via <host>`** records which host wrote the record. This is the [via](./why.md#via "The host that wrote a record, passed as --via.") token. Tokens: `cursor`, `claude-code`, `copilot`, `codex`, `opencode`, `antigravity`, `mcp`, `cli`. Never a session id.
- **`--ref <link>`** stores a link to the full session: an https URL or a repo-relative path. You can repeat it. Mental never fetches it.
- **`--about <path>`** names a repo path that the record explains, for `mental why`. You can repeat it. Without it, Mental uses the changed files.
- **`--until <YYYY-MM-DD>`** on `decide`, `note` and `confirm` is the last day the record holds. `none` takes the date away.
- **`--no-redact`** stores text as given. By default, Mental removes obvious credentials before it writes.

```bash
mental journal --title "What landed" --body "Evidence git cannot see." --resume "Exact next action — open loops: none" --against PLAN.md --via cursor
mental decide --title "Heartbeat only, no standing TUI" --body "Default TTY mental prints a one-shot heartbeat and exits." --status decided --tag continuity --via cursor
mental attention --title "Tom said ship the pointer not the dump" --kind direction --from Tom --tag continuity --via cursor
mental attention --title "Come back to MCP" --kind thread --status later --tag continuity --via cursor
mental attention --title "Resolver tests not reviewed" --kind verify --tag continuity --via cursor
mental attention --title "Tom said ship the pointer not the dump" --status resolved
mental note --title "Identity is a UUID in bindings.json" --tag continuity
mental track start --title-internal "Auth callback" --via cursor
mental park --resume "Exact next action — open loops: none"
mental track report --since 2026-08-01 --until 2026-08-31
```

#### Journal format

Write one section per task, not one per chat turn:

```text
## HH:MM — <outcome>
<what changed, evidence, decisions git cannot explain>

Against: <optional repo-relative plan>
Resume: <one exact next action> — open loops: <none or list>
```

Mental also adds `Via:`, `Head:`, `Paths:` and `Ref:` lines under the heading when it has those values. A park adds `Hop: park`.

#### Stale records

`supersede` and `obsolete` work on notes and decisions only. Mental refuses journals. `--restore` undoes either mark. It makes a decision `decided` again and a note `active` again.

- Only the header changes: `status` and `superseded_by`. The file stays on disk.
- The newer file gets a `supersedes:` link.
- Marked files leave the heartbeat, the brief and the open-decision lists. They rank last in `search`.
- No model is needed. `doctor` can also propose these marks, and `--apply` writes them.

Other records and documents can still repeat what the old record said. `mental correct` lists each such line, and the agent corrects them:

```bash
mental correct decisions/2026-12-27-use-postgres-for-the-ledger.md
mental correct notes/dev-server-port.md --was "port 4100"
```

- Without `--was`, it takes the old claim from the titles of the records that this one replaced. With `--was`, it looks for those exact words.
- It reads current records and the Markdown and text files that git tracks, not source code. It leaves journals, retired records and changelogs alone.
- Documents larger than 1 MB are not read. The output names them.

#### How far you can trust a record

- **A person checked it.** `mental confirm <path> --by <name>` stores that. `show`, `search` and `list` then say so. If the title or the text changes later, they say that it was edited since. Agents must not confirm a record on their own.
- **It holds until a day.** `--until 2027-03-31` suits a freeze or a workaround. After that day, `heartbeat`, `brief`, `search`, `list`, `show` and `doctor` say that the record is past its date. Mental does not hide or change it. If it still holds, run `mental confirm <path> --until <new day>`.

Both use fields of the Open Knowledge Format, `verified` and `stale_after`, so other tools that read this format understand them too.

#### Links and file names

Mental writes a link as a path from the file that holds it, such as `../decisions/2026-12-26-use-sqlite.md`, so it opens in any Markdown viewer. Older versions wrote it without the `../`. Mental still reads those links, and `mental doctor --fix` rewrites them, except in journals.

File names use only ASCII letters, digits and hyphens. A title in another script gets a short code at the end, such as `redis-e5960eac.md`, so two of them never collide. The record keeps the full title.

### Identity

A [binding](./why.md#binding "The link from a git clone to its Mental folder, kept in ~/.mental/bindings.json.") links a git clone to its bundle by a UUID. These commands change that link or move data between machines. Full guide: [Identity](./identity.md).

| Command | What it does |
| --- | --- |
| `mental local [--import \| --move]` | Create a project `./.mental` folder after an ignore check. `--import` and `--move` copy the home data and never overwrite a file that is already there. `--move --delete-home` also removes the home copy, but only when every record has arrived and no other clone uses it. |
| `mental remap [--to <id>]` | List UUID bindings, or point this clone at another UUID. `--from <id>` does the same as `--to`. |
| `mental split [--copy]` | Give this clone a new UUID. `--copy` copies the OKF files, not the hours. `mental new` is an alias. |
| `mental link --to <id>` | Point this clone at an existing UUID. |
| `mental backup --out <dir>` | Pack this machine's OKF files and identities into a folder outside any git worktree, also from `mental local` stores. No SQLite, no hours, no machine paths. It includes the personal bundle by default. |
| `mental import <dir>` | Merge a `handoff --share` folder into the binding with the same git origin. A second import does not duplicate hops. It refuses personal files and hours. `--allow-secrets` merges even if a credential shape is present. |
| `mental restore --from <dir>` | Merge a backup per UUID. Newer hops on this machine stay. Projects that exist only on this machine stay. `--dry-run` previews and writes nothing. `--replace --confirm REPLACE` wipes the packed projects in the home folder only. A `./.mental` store never loses a record: missing records are added to it. Use it only for a disaster. |

**Share one project.** `mental handoff --share <dir>` packs this one project into a folder outside the worktree, with a `HANDOFF.md`. It never packs personal files or hours. `--since YYYY-MM-DD` limits the journal days. `--no-journal` leaves out the journal, also in `HANDOFF.md`. `--allow-secrets` writes the pack even if a credential shape is present. The receiver runs `mental import <dir>`.

### Setup

| Command | What it does |
| --- | --- |
| `mental trailer` | Read-only list of `Mental-Decision` trailers for commits since the last one. The git hook calls it. |
| `mental install` | Copy the skill and rule, create the `~/.mental` skeleton, and put the CLI on PATH. It recopies skills and rules. `--force` recopies even when the versions match. `--project` writes project files only, with no home recopy. It does not upgrade the CLI from npm. `--mcp` registers the MCP server. Pass `--hooks` or `--track` only after the user says yes in the same turn. JSON has `optionals[]` with `needsConsent: true`. |
| `mental uninstall` | Remove the skill, rule, hooks, MCP entry and Mental Track copies that Mental installed. OKF files stay. `--delete-data --confirm DELETE` also wipes `~/.mental`. `--project` removes project copies only. |
| `mental option` | List or set optional features. See [Options](#options). |
| `mental track` | Optional time tracking, off until `mental option track on`. Subcommands: `glance`, `start`, `stop`, `focus`, `discard`, `amend`, `report`, `export`. See [Time tracking](#time-tracking). |
| `mental hooks on\|off` | Optional host hooks, default off: a session-start brief, and prompt, tool, subagent and stop events for a running Track clock. Alias of `mental option hooks`. `mental hooks session-start <host>` and `mental hooks activity <host> <source>` are what the installed hooks run. Both always exit 0. |
| `mental serve` | Optional MCP server over stdio, with the session commands (heartbeat, journal, park and others). Identity and setup commands stay in the CLI. |
| `mental dashboard` | Optional read-only page on `127.0.0.1:3847`. A busy port falls back to another port unless you set `--port`. Views: Today, Attention, Library, Decisions, Map, Sit-downs (with Track on), All projects. `--no-open` prints the URL. `--idle-exit <minutes>` quits after that many idle minutes. Loopback only, GET and HEAD only, no CORS. Agents still use `--json`. Full page: [Dashboard](./dashboard.md). |
| `mental doctor` | Check the install and the data, and print the next command to run. See [doctor](#doctor). |
| `mental reindex` | Rebuild the whole search index from the OKF files. You rarely need it: `search`, `status` and every write update the index for the files that changed. |
| `mental completion bash\|zsh\|fish` | Print a shell completion script. It never writes your shell startup files. |

#### Options

`mental option` lists the features. `mental option <feature> on|off` sets one. Agents never turn a feature on unless you said yes in the same turn.

- `track` and `trailer` apply to this project. `--all` sets the default for all projects. Turning `track` off fails while clocks run.
- `mcp`, `hooks` and `failures` apply to the whole user. `--this` with them is a usage error.
- `mental option trailer on` installs a `prepare-commit-msg` hook. It chains an existing hook, appends `Mental-Decision: <id>/<path>`, and never fails the commit. Default off.
- `mental option track-billable active|wall` sets what one project bills when a clock stops: wall time (default) or your own measured active time, never the agent's unattended runtime. Add `--all` to set the default for every project.

`mental option decide` sets up the optional [decision model](./decide.md): TypeSafe Jev, OpenAI Decisions, Cloudflare Clef, or a custom endpoint. `mental option jev` is an alias. The MCP server never exposes it.

```text
mental option decide [status|on|off|key <KEY>|key -|key clear|provider <P>|url <U>|model <M>|account <ID>|fallback <P|off>|personal on|off|budget <tokens/day>|budget off] [--provider P]
```

- `status` shows the setup and today's usage. `off` mutes the model.
- `key` stores a key in the config file only, with mode 0600. Mental never reads keys from the environment. `key -` reads the key from stdin.
- `provider` picks the active provider. `fallback` picks a second one.
- `personal on|off` allows or blocks notes from the personal bundle.
- `budget` caps the input tokens per day.

#### Failure memory

An agent often meets the same error in chat after chat, because nobody wrote down the fix. Mental can keep count for Claude Code. It is off by default and needs both commands:

```bash
mental option failures on
mental hooks on
```

When a shell command fails the same way in a second session, `mental failures` lists it, the heartbeat mentions it, and `mental distill` offers it as a possible note.

- Mental stores the program name, one error line of up to 240 characters, a count and dates. It does not store the full command or its output.
- Known credential shapes and the values in your `.env*` files become `[REDACTED]`. A password in a normal sentence can still stay.
- The data is one cache file on this computer. It is never backed up or shared. Entries last 60 days.
- `mental failures clear` forgets them. `mental option failures off` removes the hook.

#### Time tracking

Time tracking is off by default. When it is on, agents write private and customer-ready titles and bodies from the current work. They refresh them at park, journal and handoff.

- `track start` makes sure a clock runs, machine-wide. `--new` starts another clock.
- Stop sets the [billable](./why.md#billable "Wall time by default; a project can switch to active time.") time to the [wall time](./why.md#wall-time "Time from the start of a clock to its last activity."). After `mental option track-billable active`, that project bills your own [active time](./why.md#active-time "Your own time on the task. Time the agent runs on its own does not count.") when hooks measured it. `--billable suggested` uses the time since `last_seen`.
- The report includes running clocks. Missing customer copy returns structured `review` JSON.
- Customer export rows contain the date, the work description, wall time and billable time.
- The terminal heartbeat and pulse never show hours.

Full contract: [Optional time tracking](./track.md).

#### doctor

`mental doctor` checks PATH, bindings, the ignore setup, skills, the npm version, and host plugins or skill copies that lag behind this CLI. It also checks the decision budget, stale residue and `optionals[]`. It fails with exit 3 if `time.sqlite` is tracked by git.

- `--fix` recopies the home skills and rules and the git excludes, and repairs links in the older form. It never runs `--project` or optional features.
- `--fix-ignore` repairs the ignore setup only.
- `--days <n>` changes the 14-day stale limit. Stale items are warnings only.
- Exit 3 means an error-level problem. Warnings alone exit 0.
- The terminal marks results ✓ ok, ⚠ warning and ✖ error. The ASCII fallback is `OK`, `!` and `X`.
- The footer `next:` is one portable command, with no `&&`. JSON has it in `data.next`.

With a [decision-model](./decide.md) key, `doctor` also runs content checks that only warn: `jev-stale`, `jev-decisions`, `jev-handoff`, `jev-untagged`, `jev-secrets`, plus a `jev` self-check. It also previews model-proposed tags and links for older files (`jev-repair`).

- `--offline` skips the model checks.
- `--apply` writes the proposed tags and links.
- `--limit N` sets the files per run: default 10, max 200. Progress carries over between runs.
- Mental does not send personal-bundle notes unless `mental option decide personal on`.

## Search

Space-separated words are AND prefixes. `overlay leftover` must match both words. `--any` makes them OR. Quotes only group words for the shell. They do not make a phrase search. After `--`, the rest is the query, so `mental search -- -label` works.

```bash
mental search overlay
mental search leftover overlay --any --json
mental list --type Decision --kind direction
mental show notes/some-fact.md
mental show journal/2026-08-29.md#22:36
```

- **Engine.** Search uses SQLite FTS5 with bm25 when Node's `node:sqlite` includes FTS5. Otherwise it uses SQLite LIKE. If SQLite is missing, it scans the Markdown files. Every engine matches word prefixes.
- **Order.** Hits sort by type, then title weight, then path. Decisions and notes rank above the journal. Title matches rank above body matches. Superseded and obsolete files rank last.
- **Filters.** `--type`, `--status`, `--tag` and `--kind` apply before the page limit.
- **Pages.** 50 hits per page. Use `--limit`, `--offset` or `--all`, plus `--since` and `--on`.
- **Journal hops** appear as `journal/YYYY-MM-DD.md#HH:MM`.
- **Sentences.** When no record has every word, Mental lists the records that have some of them, best first, and says so (`data.partial` in JSON).
- **JSON** includes `tokens` and `op`.
- **Fresh index.** A search rebuilds the index when files changed outside Mental.
- **One idea per query.** Before you propose an approach, search for its name. In MCP, `q` may be an array of strings, and the result is the union.

With a decision-model key, `--rank` reorders hits by relevance. It favors the file type that the question points at: decision, attention or note. It never drops a hit. With zero hits and a key, `search` lets the model read the newest files, and JSON shows `broad: true`.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | OK. |
| 1 | Resolve error, not found, or unknown command. |
| 2 | Usage error (missing or unknown flags), or no command in a non-TTY without `--json`. |
| 3 | `doctor` found an error-level problem, and JSON has `ok: false`. Warnings alone stay `ok: true`. |
| 4 | A file could not be written (for example, read-only or permission denied) under `--json`, or `install` could not write its files. |

## Files

The OKF files live in `~/.mental/projects/<uuid>/`, or in `./.mental` after `mental local`:

```text
journal/YYYY-MM-DD.md
decisions/YYYY-MM-DD-slug.md
attention/YYYY-MM-DD-slug.md
notes/slug.md
status/current.md          # disposable cache, not the source of truth
time.sqlite                # optional hours (off until `mental option track on`; never in git)
```

The Markdown files are the [source of truth](./why.md#source-of-truth "The Markdown files are the record; Mental can rebuild everything else from them."). Mental can rebuild everything else:

- **Search index:** `${XDG_CACHE_HOME:-~/.cache}/mental/<uuid>.index-v7.sqlite`. The number is the index version, so two Mental versions on one machine (for example an old plugin and a new CLI) never rebuild each other's index. Hours are not in the index. They stay in the bundle's `time.sqlite`.
- **Frontmatter cache:** `<key>.meta.v1.json` in the same folder. It holds the titles, statuses and short excerpts that `heartbeat`, `status`, `brief`, `list` and `pulse` show, so a new process reads only the files that changed. A damaged or read-only cache costs time, never a wrong answer.
- **Git cache:** `git-<key>.v1.json` holds the git root and remote URLs of a working folder. It is refreshed when the git config changes, and at least every hour. Each set of `GIT_CONFIG_*` variables has its own file. Their values are not stored.
- **Pulse watermark:** `${XDG_CACHE_HOME:-~/.cache}/mental/<uuid>.pulse.json`, with `{ at: iso }`. Pulse, park and handoff write it after they compute the delta. The heartbeat never writes it.

## Related pages

- [Identity](./identity.md): UUIDs, `mental local` and leftover imports.
- [Mental CLI for agents](./agents.md): the `--json` contract.
- [Dashboard](./dashboard.md): the localhost page.
- [Decision models](./decide.md): the optional model.
- [Optional time tracking](./track.md): what hours can and cannot do.
