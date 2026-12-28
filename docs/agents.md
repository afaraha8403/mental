# Mental CLI for agents

An AI coding agent is an AI that reads and changes your code in an app such as Claude Code or Cursor. Your agent keeps the Mental record for you, so you do not have to write it yourself. This page is the contract the agent follows, for you when you set it up and for the agent itself.

## Quick start

At the start of real work, the agent runs two commands:

```bash
mental where --json
mental heartbeat --json
```

`where` names the active [bundle](./why.md#bundle "Your Mental folder for one project, usually ~/.mental/projects/<id>/."). The [heartbeat](./why.md#heartbeat "A quick read of where this repo stands: next step, last outcome, git, open items.") shows the next step, the last outcome, git and the open items. Then the agent picks one command for each moment:

| When | Command |
| --- | --- |
| Quick reload, or other agents may have written | `mental heartbeat --json` |
| New chat, or a switch to another tool | `mental brief --json` |
| Interrupted in the middle of a [hop](./why.md#hop "One stretch of work on a task, from start to the next stopping point."), or switching context | `mental park --resume "…" --json` |
| "Come back to this" or "note that for later" | `mental attention --title "…" --kind thread --status later --json` |
| Planned task boundary ([journal](./why.md#journal "A dated Markdown file. Each hop adds one section with what changed and the next step."), then heartbeat) | `mental handoff --title "…" --resume "…" --json` |
| Overview of all projects | `mental pulse --json` |

You, the person, type `mental` to see the heartbeat.

## Let your agent judge

Some upkeep needs judgement: which records belong together, which topic a record has, which sentence of a meeting matters. Your agent can judge that, so these commands work without a decision-model key. Mental lists the candidates, the agent decides, and Mental writes only what the agent approved.

```bash
mental retag --json > plan.json
mental apply plan.json --via claude-code
```

Between the two commands, the agent opens `plan.json`, reads the excerpts, corrects the items and sets `"approved": true` on the right ones.

| Command | What the plan lists |
| --- | --- |
| `mental relink` | Pairs of records that may belong together |
| `mental retag` | Records without a topic tag |
| `mental extract` | Sentences of a meeting transcript or a text file |
| `mental distill` | Lasting facts in journal entries and closed attention items |

A plan writes nothing. Each item starts as not approved. If a record changes after the plan was made, `mental apply` skips that item and says so. An item marked `"rejected": true` does not come back.

## How it works

The CLI is the contract. People type `mental`. Agents call `mental … --json`. Agents never grep `.mental`, `~/.mental` or YAML headers.

After install, two files tell the agent what to do: the skill and an always-on rule. They say when to write the journal, when to record a [decision](./why.md#decision "A choice that limits later work, saved with the reason for it."), and when to record [residue](./why.md#residue "Loose ends that are not finished, such as a concern or a result nobody has checked."). See [Skill and rule](#skill-and-rule).

### When the agent writes

Mental is not a hidden hook, and it does not write on every chat turn. Hooks stay off until the user asks for them. The agent writes at three moments:

- At a task boundary.
- When a decision limits future work.
- The moment residue appears.

If the Mental CLI is missing, the agent continues the coding task. This is called [fail open](./why.md#fail-open "If Mental is missing or breaks, your coding work still continues.").

### Mid-chat, not just at start and finish

- **Before you propose an approach, flag, crate or env var**, run `mental search <that name> --json` as its own query. Space-separated words are AND. `--any` makes them OR. Also run `mental list --type Decision --json`, which lists all statuses. If `id` is null, the repo is not bound and those lists are empty by design. Use `pulse` for other repos.
- **When residue appears, record an [attention item](./why.md#attention-item "One saved loose end, with a kind and a status (open, later or resolved).") at once.** "Come back to this" or "for later" is `--status later`, never a `note`.
- **Settled facts are not residue.** A title such as "DONE …" or "CORRECTION …" belongs in a `note` or the journal, or it resolves the original item. `attention` warns on such titles.
- **[Park](./why.md#park "Save your place when something interrupts you.") when interrupted** in the middle of a hop. Use a [handoff](./why.md#handoff "A planned stop: write the journal entry, then show where things stand.") only at a planned stop.
- **Re-run `mental heartbeat --json`** whenever other agents may have written. It reads git live. On this repo's bench machine, a CLI heartbeat takes **51 ms** (p50). In-process (MCP) it takes **11 ms**. See [benchmarks](./benchmarks.md).
- **Use `pulse` to coordinate several repos.** Do not dump it on every turn.
- **Before you change code you did not write**, run `mental why <file>`.
- **When the host shows a session link**, pass it as `--ref`: an https URL or a repo-relative path. Mental stores it and never fetches it.

### What not to store

Mental CLI is not a todo app. Do not store transcripts. Do not copy `PLAN.md`. Create a decision only when it limits future work. A rejected approach counts too: title it with the words a later agent will search for. An attention item is residue, not a backlog.

### Park, handoff, heartbeat and pulse

- `park` saves your place at an interruption. The default title is `"Parked"`. `--attention` with `--kind` records a loose end at the same time.
- `handoff` is a short form of `journal` followed by `heartbeat`. It needs both `--title` and `--resume`.
- `pulse` returns one compact row per project from the bindings: id, name, [resume](./why.md#resume "The exact next step, written so the next chat can start on it at once."), counts. It has no journal bodies and no merged dump.
- The heartbeat never writes the [pulse](./why.md#pulse "One short row per project, so you see all your repos at once.") watermark. Park, handoff and pulse write it after they count the changes since the last pulse.

### Heartbeat contents

The heartbeat shows the resume, the last outcome, git, hops today, residue, and unsettled and settled decisions. Residue comes in three groups: [Needs eyes, In the air and Later](./why.md#needs-eyes-in-the-air-later "Heartbeat groups: items a person must check, other open items, and items saved for later.").

- Each list shows at most 7 entries.
- JSON counts: `attentionCount`, `needYouCount`, `agingCount`, `directionCount`, `freshEyesCount`, `openDecisionCount`, `needsEyesCount`, `laterCount`, `guardrailCount`, `hopsToday`.
- `stale` lists decisions and attention items untouched for 14 days or more.
- JSON also includes `id` and `mode`.
- `--fields` keeps only the named keys.

Use `mental status --json` when you also need notes. Do not call `pulse` on every turn.

### Flag rules

- To learn the flags, run `mental <cmd> --help` or `mental schema --json`.
- Unknown flags fail with `error.code` `unknown-flag`. `error.hint` lists the legal flags.
- `journal` requires `--resume`, as `park` and `handoff` do.
- Create for `decide` requires `--body`. The same `--title` without `--body` updates.
- Create for `decide`, `attention` and `note` also requires `--tag` with 1–3 topic slugs. Omit `--tag` on update. Do not pass `--tag` on `park` or `journal`.

### The --via token

Pass your [host](./why.md#host "The app that runs your AI coding agent, such as Claude Code or Cursor.")'s token as [via](./why.md#via "The host that wrote a record, passed as --via."): `claude-code`, `cursor`, `codex`, `copilot`, `opencode` or `antigravity`. The rule that `mental install` writes for each host names its token. The CLI also accepts `mcp` and `cli`. Never pass a session id.

```bash
mental park --resume "…" --via <host> --json
mental handoff --title "…" --resume "…" --via <host> --json
mental pulse --json
mental journal --title "…" --body "…" --resume "…" --against PLAN.md --via <host> --json
mental attention --title "…" --kind concern --status open --via <host> --json
mental attention --title "…" --kind thread --status later --via <host> --json
mental attention --title "…" --kind verify --status open --via <host> --json
mental decide --title "…" --body "…" --status open --via <host> --json
mental decide --title "…" --status decided --json
mental search overlay --json
mental list --type Decision --kind direction --json
mental show notes/some-fact.md --json
mental status --json
```

These short examples leave out `--tag`. Add `--tag` when the command creates a new file.

### Updates and a missing CLI

When `mental` is on PATH, the agent follows the Mental skill that the first `mental` command copies. It does not follow the plugin bootstrap skill (`skills/mental-setup`).

If JSON includes `update`, or the user asks to upgrade:

1. Tell the user to run `npm i -g @balacode/mental`.
2. Tell the user to run `mental doctor`.

npm owns the executable. The first command on the new version recopies the skill and rule. It does not turn on optional features, and it does not refresh the host plugin cache.

- Existing Windows installs from Mental 0.8.1 or older run `mental-repair.cmd` once after npm updates.
- If PowerShell blocks the `.ps1` launchers that npm makes, use `npm.cmd` and `mental.cmd`. Never change the execution policy for the user.
- If the CLI is missing, continue the coding task and mention the install block.
- Never run a `.mjs` file directly.
- The plugin does not start MCP.

### Optional features need consent

After `mental install` or `mental doctor`, ask about each optional feature in one line. JSON marks them with `needsConsent: true`:

- **Hooks:** a status message at session start.
- **MCP:** `mental serve`, for clients that cannot run shell commands. Check whether MCP is needed at all.
- **Time tracking:** a per-project [sit-down](./why.md#interval "One run of the Track clock, from start to stop.") clock.

Never run `mental option … on` or `mental install --hooks|--mcp|--track` until the user says yes in the same turn.

If JSON includes `data.track.enabled`, follow the Mental Track skill. Run `track start --via <host>` when `runningCount` is 0. A second start joins the running clock. If tracking is off, do not turn it on.

## Mental receipt

A turn that ran `mental` ends with `🧠 **Mental**` and then a Markdown bullet list. Each bullet is `- emoji **Kind** › *action* › title`, with the action in lowercase italics. A read with no title leaves out the third part: `- 🔍 **Read** › *heartbeat*`. Do not wrap the receipt in `────────`. Do not print `</br>`.

```text
🧠 **Mental**
- 📓 **Journal** › *recorded* › Resolver landed
- 🚦 **Attention** › *recorded* › Tom said ship
```

The skill has the full table and the read-only shape.

## Skill and rule

The first `mental` command, or `mental install`, copies two things:

- **The skill:** the procedure. It says when to write the journal, the CLI contract and the privacy rules. The model can call it, and the user can type `/mental`.
- **A small always-on rule:** a pointer, not the full procedure. It has one source, [rules/mental.mdc](../rules/mental.mdc). Its form follows the destination: `.mdc` with a YAML header, or a plain `.md` body.

| Host | Path | Form |
| --- | --- | --- |
| Claude Code | `~/.claude/rules/mental.md` | body, no `paths:` (loads every session) |
| Claude Code | `~/.claude/CLAUDE.md` managed block | body (kept for older Claude Code and the OpenCode fallback) |
| Cursor | `~/.cursor/rules/mental.mdc` | `.mdc` with `alwaysApply: true`. `doctor` fails if this file is missing, unless the Cursor plugin already ships the rule. If both exist, `doctor` warns that Cursor loads the rule twice, and `mental install` drops the home copy. |
| Cursor | `.cursor/rules/mental.mdc` | the same `.mdc`, only with `mental install --project`. Project only, with no home recopy. It is for Cloud, the Cursor CLI, or a rule shared in git. `doctor` warns when it is missing. |
| Codex | `~/.codex/AGENTS.md` managed block | body |
| OpenCode | `~/.config/opencode/AGENTS.md` managed block | body, **only if that file already exists** (creating it would turn off the CLAUDE.md fallback) |
| Convention | `~/.agents/AGENTS.md` + `~/.agents/rules/mental.md` | body |

- `mental uninstall` removes each of these. It also removes an AGENTS.md or CLAUDE.md that is empty after Mental strips its managed block.
- `mental doctor` fails when a host file that must load is missing.
- `mental doctor --fix` recopies the home files and the git excludes. It does not write the project Cursor rule.

Source: [skill/mental/SKILL.md](../skill/mental/SKILL.md) and [rules/mental.mdc](../rules/mental.mdc).

### Hosts that read `.agents/skills`

`mental doctor --json` lists the hosts it finds under `hosts`, each with a `path` and `ok` or `missing`. CI checks the skill's YAML header. CI does not launch Cursor, Claude, Codex, Copilot, OpenCode, Antigravity, Windsurf or Cline.

| Host | User-level | Project-level | `/mental` | Rule |
| --- | --- | --- | --- | --- |
| Cursor | `~/.agents/skills/mental` | `<repo>/.agents/skills/mental` | yes | `~/.cursor/rules/mental.mdc` |
| Claude Code | `~/.agents/skills/mental` | `<repo>/.agents/skills/mental` | yes | `~/.claude/rules/mental.md` |
| Codex | `~/.agents/skills/mental` | `<repo>/.agents/skills/mental` | yes | `~/.codex/AGENTS.md` block |
| Copilot | `~/.agents/skills/mental` | `<repo>/.agents/skills/mental` | yes | host rule from install |
| OpenCode | `~/.agents/skills/mental` | `<repo>/.agents/skills/mental` | yes | AGENTS.md block if the file exists |
| Antigravity | `~/.gemini/config/skills/mental` (legacy `~/.gemini/antigravity/skills/mental` is also read) | `<repo>/.agents/skills/mental` | yes | none (skill only; Mental does not edit `~/.gemini/GEMINI.md`) |
| Windsurf | `~/.agents/skills/mental` | `<repo>/.agents/skills/mental` | yes | host rule from install |
| Cline | `~/.agents/skills/mental` | `<repo>/.agents/skills/mental` | yes | host rule from install |

`node scripts/sync-project-skills.mjs --emit <project>` copies `skill/mental` to `<project>/.agents/skills/mental` and prints gitignore guidance. It does not edit `.gitignore`.

Before you check a host by hand:

1. Confirm `name: mental` in the skill header.
2. Confirm the description has at most 1024 characters.
3. Confirm `compatibility` names Node `>=22.13`.
4. Write down the CLI version and the date.

CI verifies the layout only. It does not launch any host UI.

## Agent Plugins 1.0.0

The repo root **is** the plugin root ([spec](https://agent-plugins.org/specification)):

- `plugin.json`: the closed manifest.
- `skills/mental-setup/`: the bootstrap skill that installs the CLI. It is an immediate child of `skills/`.
- `skill/mental/`: the full procedure. `mental install` copies it. Plugin discovery does not find it.

Compatible clients load the same folder: Cursor, VS Code, GitHub Copilot, ChatGPT/Codex, OpenCode and Kiro. The native plugin does **not** start MCP. Rules and hooks stay specific to each client and install through `mental install` or `mental hooks on`. Optional MCP comes only from `mental serve` or `mental install --mcp`.

When you **release this repo**, the git tag `vX.Y.Z`, `package.json` and `npm view @balacode/mental version` must show the same string. Follow [`.cursor/rules/mental-release.mdc`](../.cursor/rules/mental-release.mdc). The [README](../README.md#contributing) says the same. The agent install paste does not.

## In-session panel (Claude Desktop)

The plugin ships `claude-mod/`, a Claude Code **mod**. A mod is an ES module that draws UI inside the host. It uses a host UI API, not MCP, and it only reads. It runs these commands:

- `mental heartbeat --json --passive`.
- `mental brief --json --hops 8`, when the Desktop pane is open.
- `mental list --json` and `mental show <path> --json`.

The surface decides the look. `desktop` gets rich cards and a footer button. The terminal gets the plain text pane. `mobile` stays unchanged. Park and Hand off send a prompt, so the agent writes through the skill. Hide removes a concern from the footer only. User steps: [Host UIs](./hosts.md). The localhost page: [Dashboard](./dashboard.md).

Details for editing the mod are in [`.cursor/rules/claude-mod.mdc`](../.cursor/rules/claude-mod.mdc). Validate it with `claude plugin validate . --strict`. Codex and DeepSeek panels are separate work for later, one host at a time.

## Optional MCP

MCP is off by default. The skill and rule are enough for agents that can run shell commands.

```bash
mental serve            # stdio: heartbeat, pulse, where, status, search, list, show, park, handoff, journal, attention, decide, note, why, brief, move, option, track
mental install --mcp    # register in ~/.cursor/mcp.json + ~/.claude.json (+ ~/.codex/config.toml if ~/.codex exists, + T3 Code settings if T3 Code has run)
```

MCP is for agents that only have tools, such as parallel sessions and orchestrators. They use it to reload and record in the middle of a chat.

- The tools wrap the same handlers as the CLI.
- `search` and `list` accept `type`, `status`, `tag` and `kind`.
- Tool JSON is compact.
- `option` is a tool, but it refuses [decision model](./why.md#decision-model "An optional AI model, with your own key, that improves search and suggestions.") keys. The user sets those in a terminal. Contract: [Decision models](./decide.md).
- `mental uninstall` removes only Mental's own MCP entry.

## Optional hooks

```bash
mental hooks on         # session-start + Track activity hooks for Cursor and Claude Code
mental hooks off
```

The session-start hook runs `mental hooks session-start <host>`. That command prints a short summary of the project as the session's added context. It only reads. It does not update the search index or `status/current.md`, and it does not create a project in a new repository. The first write or `mental status` does.

The activity hooks run `mental hooks activity <host> <source>` on a prompt, a tool call, a subagent start or end, and a stop. They add an event to a Track clock that already runs, so Track can tell your own time from the agent's unattended runtime. Mental writes them only while Track is on for some project; `mental option track on|off` adds or removes them when hooks are on. See [What time tracking can and cannot do](./track.md). Claude Code, Cursor, Copilot, Antigravity and OpenCode get them; the last three only when they are installed. They print nothing for Claude Code. They do nothing when Track is off.

- Claude Code gets `SessionStart` only. It also fires after compaction. `mental hooks on` removes old Mental `PreCompact` entries.
- Cursor imports Claude Code hooks by default. Inside Cursor, the imported Claude Code copy prints nothing, because Cursor's own entry already adds the context.
- A hook always exits 0, so it never blocks a session from starting or an action from running.
- A session-start-only install from an older version is out of date. `mental doctor` warns, and `mental hooks on` (or `mental install`, when hooks are on) rewrites the entries in place. Your own hooks stay.

Mental never journals automatically when a session stops. The skill and rule stay the real contract, because Cursor can drop `additional_context`. Hooks do **not** start or stop a timer.

## Optional time tracking

Time tracking is off by default. If heartbeat JSON includes `data.track.enabled`, follow the Mental Track skill.

1. When `runningCount` is 0, start a clock with short AI-generated internal and customer-ready titles and bodies. A second start is safe: a second session joins the running clock.
2. At park, handoff or journal, write new customer copy from the finished work on that same command.

Stop sets the [billable](./why.md#billable "Wall time by default; a project can switch to active time.") time to the [wall time](./why.md#wall-time "Time from the start of a clock to its last activity."). A project that ran `mental option track-billable active` bills your own [active time](./why.md#active-time "Your own time on the task. Time the agent runs on its own does not count.") when hooks measured it, not the agent's unattended runtime. `stop --billable suggested` uses the time since `last_seen`. `--accept-stale` does nothing.

Ask the user only when the client, the billable treatment or safe customer wording is truly unclear. A question that every host can show has:

- One plain-text draft prompt.
- 2–3 short `{ id, label }` options, with `(Recommended)` in the first label.
- `allow_multiple: false`.

Use the host's structured question tool, or a numbered text list if it has none. Never invent a start time or a smaller billable duration.

```text
mental track start --title-internal "Auth retry" --body-internal "Tracing retry state." --title-external "Login reliability" --body-external "Improving login retry behavior." --via <host> --json
mental handoff --title "Auth retry fixed" --body "Original error is preserved." --title-external "Improved login reliability" --body-external "Corrected retry handling for consistent login results." --resume "Commit when asked — open loops: none" --via <host> --json
```

Time tracking **cannot**:

- Rebuild hours from git.
- Fill in a missed `start` from the chat.
- Invent a smaller billable duration.
- Print hours on the terminal heartbeat or pulse.

Missing customer copy returns structured `review` JSON. Write the copy and amend it before export. The usage message "Time tracking is off" is not permission to run `mental option track on`.

Human contract: [What time tracking can and cannot do](./track.md). Agent procedure: [optional/mental-track/SKILL.md](../optional/mental-track/SKILL.md).

## JSON envelope

The envelope is stable:

```json
{ "ok": true, "data": { } }
```

```json
{ "ok": false, "error": { "code": "usage", "message": "…" } }
```

When this CLI is behind npm, Mental adds a sibling `update`. It is absent when the CLI is current or the check is skipped:

```json
{ "ok": true, "data": { }, "update": { "current": "0.4.0", "latest": "0.5.0", "hint": "CLI 0.4.0; npm 0.5.0. Run `npm i -g @balacode/mental`, then `mental doctor`. Existing Windows installs from Mental 0.8.1 or older run `mental-repair.cmd` once after npm updates." } }
```

If `update` is present, tell the user **once per session**. Suggest `npm i -g @balacode/mental`, then `mental doctor`. Do not block work. Do not put it in the Mental receipt.

`mental doctor` may also warn that a Claude Code or Copilot plugin, or a copied skill, is behind this CLI. That is a second channel: `mental install` does not refresh native plugin caches. Suggest the host's plugin update command. Do not block work.

`where` data is `{ root, id, mode, reason, gitRoot }`. Write commands may include `imported` and `indexed` when Mental took in a leftover `./.mental/` folder.
