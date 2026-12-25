# Install Mental CLI

Install Mental CLI once on each computer. After that, your AI coding agents write down where you left off, and you type `mental` to read it.

An AI coding agent is an assistant, in an app such as Claude Code or Cursor, that reads and changes the code in your repo. This page calls that app the [host](./why.md#host "The app that runs your AI coding agent, such as Claude Code or Cursor.").

Before you start:

- Mental CLI is `@balacode/mental` on npm. The command is `mental`.
- The unscoped package [`mental`](https://www.npmjs.com/package/mental) is a **different project**. Do not install that one.
- You need Node.js **>= 22.13**. Mental has zero runtime npm dependencies.

## Fast path

Run one command. The script checks for Node.js 22.13 or newer. Then it runs `npm i -g @balacode/mental` and `mental doctor`.

macOS and Linux:

```text
curl -fsSL https://getmental.dev/install.sh | sh
```

Windows (PowerShell):

```text
irm https://getmental.dev/install.ps1 | iex
```

Read a script before you pipe it to a shell: [install.sh](https://getmental.dev/install.sh), [install.ps1](https://getmental.dev/install.ps1). They run npm and `mental` only. To install another npm spec, set `MENTAL_PACKAGE`, for example `@balacode/mental@0.15.0`. On Windows, the script also runs `mental-repair.cmd`. It is safe to run that again.

Or install with npm. This works in PowerShell, cmd.exe, Windows Terminal, Git Bash, macOS and Linux:

```text
npm i -g @balacode/mental
mental doctor
```

Under a PowerShell policy that blocks npm-generated `.ps1` launchers, type `npm.cmd` and `mental.cmd` instead.

## What the first run sets up

npm puts `mental` on your PATH. The first `mental` command sets up this machine. Each new CLI version runs the setup once more. The setup does not reinstall or rewrite the CLI. It does three things:

1. It tells git to ignore `.mental/` and `.mental-id` in every repo.
2. It copies the Mental skill and a tiny always-on rule into the documented path of each host.
3. It creates a `~/.mental` skeleton.

The skill is what makes agents write the [journal](./why.md#journal "A dated Markdown file. Each hop adds one section with what changed and the next step."), record each [decision](./why.md#decision "A choice that limits later work, saved with the reason for it.") and save [residue](./why.md#residue "Loose ends that are not finished, such as a concern or a result nobody has checked.") **for you**. You do not keep the log by hand. The setup does **not** turn on hooks or MCP, and it does not delete journals.

Each copy names the [via](./why.md#via "The host that wrote a record, passed as --via.") token of its host. A copy that several hosts share says `--via <host>`.

| Host | What the setup writes | `--via` |
| --- | --- | --- |
| Claude Code | Skill in `~/.claude/skills/mental`, rule in `~/.claude/rules/mental.md`, a managed block in `~/.claude/CLAUDE.md` | `claude-code` |
| Claude Code secondary profiles (`CLAUDE_CONFIG_DIR`, `--claude-dir`, `~/.claude-profiles/*`, or `~/.claude-*` with Claude markers) | The same skill, rule, managed `CLAUDE.md` block, `settings.json` hooks, and `<profile>/.claude.json` MCP entry (remembered in `~/.mental/claude-profiles.json`) | `claude-code` |
| Cursor | Skill in `~/.cursor/skills/mental`, rule in `~/.cursor/rules/mental.mdc` | `cursor` |
| Codex | A managed block in `~/.codex/AGENTS.md` | `codex` |
| OpenCode | Skill in `~/.config/opencode/skills/mental`, and a block in `~/.config/opencode/AGENTS.md` only when that file already exists | `opencode` |
| Antigravity | Skill in `~/.gemini/config/skills/mental` | `antigravity` |
| Shared by several hosts | `~/.agents/skills/mental`, `~/.agents/rules/mental.md`, `~/.agents/AGENTS.md` | `<host>` |
| One repo (`mental install --project`) | Skill in `.github/skills/mental` and rule in `.cursor/rules/mental.mdc` only | `<host>` (skill), `cursor` (rule) |

Two special cases:

- **Cursor plugin.** The Cursor plugin already ships the rule. When the plugin is installed, `install` skips `~/.cursor/rules/mental.mdc` and removes an old copy, so Cursor does not load the rule twice.
- **OpenCode `AGENTS.md`.** `install` never creates `~/.config/opencode/AGENTS.md`. While that file is absent, OpenCode reads `~/.claude/CLAUDE.md`. If Mental created the file, OpenCode would stop reading whatever else is in `CLAUDE.md`. To get a separate OpenCode block, create the file yourself and run `mental install`.

### Control the setup

`mental install` runs the same setup on demand. It accepts `--force`, `--project` and the optional flags in [What `mental install` does](#what-mental-install-does).

- After `mental uninstall`, the first-run setup stays off until you run `mental install` again.
- To turn the setup off for one shell, set `MENTAL_AUTO_SETUP=off`. A shared CI image is one example.
- The setup stamp is `${XDG_CACHE_HOME:-~/.cache}/mental/setup.json`. It is outside `~/.mental`, so a restored backup does not mark a new machine as set up.

While no key is set, `mental install` and `mental doctor` show a box about the [decision model](./why.md#decision-model "An optional AI model, with your own key, that improves search and suggestions."). The box says what the model adds, and it gives the commands for the free Cloudflare tier. JSON output never shows the box. `mental option decide off` hides it. See [Decision models](./decide.md).

## Upgrade (already installed)

An upgrade keeps your journals, decisions, notes, identity and time data.

**Existing Windows installs from Mental 0.8.1 or older** run the repair once:

```bat
npm i -g @balacode/mental
mental-repair.cmd
mental doctor
```

`mental-repair.cmd` has its own npm bin name, so the old `mental` launcher cannot hide it. The repair does these steps:

1. It fingerprints old launchers that Mental wrote under `~/.local/bin`.
2. It moves them to quarantine under `~/.mental/migrations/cli-shims`.
3. It verifies the current npm launcher.
4. If the verification fails, it puts the old launchers back.

The repair keeps files that it does not recognize. If PowerShell blocks `.ps1`, type `npm.cmd` and `mental.cmd` for the other lines.

**macOS, Linux, Git Bash and Windows installs that are already migrated:**

```bash
npm i -g @balacode/mental
mental doctor
mental --version
```

For a published install, `mental --version` must match `npm view @balacode/mental version` (no leading `v`).

What the upgrade does:

1. `npm i -g` updates the executable and launchers that npm owns.
2. Existing Windows users run `mental-repair.cmd` once. It removes the second launcher source from Mental 0.7 and 0.8.
3. The first `mental` command on the new version copies the skill and the always-on rule again, so agents match this CLI. `mental install` does the same on demand.
4. The derived search index (`${XDG_CACHE_HOME:-~/.cache}/mental/<uuid>.index-v7.sqlite`) rebuilds at the next search or write when the index version changes. `mental reindex` is optional.
5. `mental doctor` reports PATH problems, and an npm, copied skill or host plugin that is behind the CLI.

Step 3 does **not** update the executable itself. It does not turn on hooks, MCP or time tracking, and it does not refresh the host plugin cache.

To upgrade from a git checkout, see [From a git checkout](#from-a-git-checkout).

**What agents see after this upgrade:**

- To create a decision, `mental decide --title` requires `--body`.
- Search JSON includes `tokens` and `op`.
- Journal [hops](./why.md#hop "One stretch of work on a task, from start to the next stopping point.") may appear as `journal/YYYY-MM-DD.md#HH:MM`.
- The [heartbeat](./why.md#heartbeat "A quick read of where this repo stands: next step, last outcome, git, open items.") lists [Later](./why.md#needs-eyes-in-the-air-later "Heartbeat groups: items a person must check, other open items, and items saved for later.") for residue saved with `--status later`.
- Decision files that are already on disk do not change.

**Plugin:** after a release, also update the host plugin. Use the marketplace update in Claude or Copilot, or reload Cursor. `mental install` does not refresh that cache. `mental doctor` lists every copy of the Claude Code plugin (each scope and each profile) and gives the update command for an old one. An old plugin keeps running its own old CLI, whatever version is installed globally.

## Paste this into your agent

Copy the block into Cursor, Claude Code, Copilot, Codex, or any other coding agent:

```text
Install Mental CLI with npm. Do not clone the GitHub repo to install. Do not install from a git clone or plugin cache. Never run a .mjs file — Windows will ask what to open it with.

Fresh install (PowerShell, cmd, Windows Terminal, Git Bash, macOS, Linux):
  npm i -g @balacode/mental
  mental doctor

Existing Windows install from Mental 0.8.1 or older (one-time migration):
  npm i -g @balacode/mental
  mental-repair.cmd
  mental doctor
  (If PowerShell blocks scripts, use npm.cmd and mental.cmd explicitly.)

Mental CLI is a local-first continuity layer. Git records what changed; Mental records where we left off, why a decision was made, and what is still in the air. After install, you write it on my behalf — I do not journal by hand.

The repo is an Agent Plugins 1.0.0 package (https://agent-plugins.org/specification): plugin.json at the repo root, skills-only. Hosts load skills/mental-setup (install the CLI). The full procedure lives in skill/mental. The first `mental` command copies it — it is not plugin-discovered. Native plugin does not start MCP. Do not start a plugin MCP server.

If this client has a native plugin install, use only that host's flow (do not run other hosts' `/plugin`, `copilot plugin`, or Command Palette steps from this session). npm owns the executable; the first `mental` command (or `mental install`) only refreshes the copied skill/rule/config. Run the fresh-install block, or the Windows migration block for an existing 0.8.1-or-older install.

The plugin is discovery. npm is the source of truth for the executable; the install command is the source of truth for the copied procedure. After doctor, re-run `mental doctor --json`. If anything is not ok that `--fix` can repair, run `mental doctor --fix --json` once (home skills/rules + git excludes only — never `--project` or optionals). Then tell me remaining checks. Follow the Mental skill copied by install — not the plugin bootstrap.

Missing Mental must not block my coding task (fail open): continue the task, then tell me to run the fresh-install block. Never execute the package's .mjs file directly.

After doctor, ask whether I want optional hooks or time tracking, and whether MCP is needed for this client. Give a one-liner for each, then wait — never run `mental option … on` until I say yes this turn.

- hooks: session-start snippets so a new chat loads Mental status (default off)
- MCP: register `mental serve` for tool-only agents that cannot shell the CLI (skip if this client can run `mental`)
- time tracking: optional automated project record — wall/billable, private + customer-ready descriptions, dated client export (default off)
```

## Install as a plugin (you, this host)

These steps are for a **person in that host**. Do not paste this whole list into an agent, because the agent will run the commands for the wrong host. The agent paste above stays limited to this host only, then `mental doctor`.

A plugin install loads the setup skill from a git clone that the host caches. It does **not** start MCP. Install the CLI with npm, then run `mental doctor`. The first run puts the full procedure and the tiny always-on rule on this machine.

An upgrade of the CLI does **not** refresh the plugin cache. After a release, update the plugin in the host. `mental doctor` warns when a host plugin or a copied skill is behind the CLI.

### Cursor

Open [Customize](https://cursor.com/docs/plugins) → Plugins → install. To install from GitHub today, use **+ Add** (install from source) with `https://github.com/afaraha8403/mental`. To load a local copy, make a symlink:

```bash
mkdir -p ~/.cursor/plugins/local
ln -sfn /path/to/mental ~/.cursor/plugins/local/mental
```

Then reload the window.

- `/add-plugin mental` is the marketplace slash command. It works only **after** Mental CLI is listed on [cursor.com/marketplace](https://cursor.com/marketplace). It does not install from a GitHub URL.
- Cursor CLI has no marketplace install. It has `--plugin-dir` only.
- Teams and Enterprise: Dashboard → Plugins → Import from Repo.

### Claude Code

In a session, type these commands. The first one opens the plugin panel:

```text
/plugin marketplace add afaraha8403/mental
/plugin install mental@mental
```

From a terminal, with no TUI (use this in scripts):

```bash
claude plugin marketplace add afaraha8403/mental
claude plugin install mental@mental
```

After a release, run `claude plugin marketplace update mental`, then `claude plugin update mental@mental`, then restart.

### In-session panel (Claude Desktop and Claude Code 2.1.287+)

The Claude plugin also ships a [Claude Code mod](https://code.claude.com/docs/en/plugins/mods) that shows Mental inside the session. In the Claude Desktop app, it works in the **Code** tab for local sessions. It does not work in WSL or cloud sessions. To check the version, type `/status`.

- **Band** (terminal). Two rows above the prompt. They show the [resume](./why.md#resume "The exact next step, written so the next chat can start on it at once.") point and a live status while the agent works. They also show the number of open attention items and decisions, and a short receipt each time Mental writes ([park](./why.md#park "Save your place when something interrupts you."), [handoff](./why.md#handoff "A planned stop: write the journal entry, then show where things stand."), decision, attention). The band steps aside while a survey shows. It drops to one row when the prompt area is short.
- **Claude Desktop.** A **Mental** button with the brain logo sits in the prompt footer. It shows the status: Idle, Working, or how many items need you. Click it, or type `/mental`, to open the side panel. The panel shows:
  - The resume point.
  - This session's elapsed time, turns, files and context.
  - The [attention items](./why.md#attention-item "One saved loose end, with a kind and a status (open, later or resolved).") that need you.
  - The files that this session touched.
  - What Mental recorded.
  - Recent guardrail decisions.

  **Park**, **Hand off**, **Ask Claude** and **Refresh** send a real message to Claude. The Dashboard card opens the full dashboard in your browser.

  The panel updates itself about every 20 seconds while it is open, and about every minute while it is closed. It slows down when the session is quiet: after 5 minutes without a turn, and again after 30. A new turn, a Mental write or opening the panel refreshes it at once. When the plugin is older than the released version, the panel says so and shows the update command. Cards animate in when the panel opens. Their order follows the session: what needs you first, the way out near the context limit, and live numbers while Claude works. The panel opens again if you left it open.

  A **Browse** row opens your Journals, Decisions, Notes, Threads or the last hand-off as a list. Click an item to read it. **Back** steps out, as in the dashboard. A concern in the footer has a **Hide** button. It hides the concern in the footer only. The concern stays in the panel and in Mental.
- **`/mental`** (terminal). This command opens or closes a pane with five tabs:
  - **Now** (`n`)
  - **Residue** (`r`)
  - **Decisions** (`d`)
  - **Session** (`s`): files touched, turns and context
  - **Time** (`t`): Track [intervals](./why.md#interval "One run of the Track clock, from start to stop."), when Track is on

  **Park** (`p`) and **Handoff** (`h`) put the request in the prompt, so the agent records it through the skill. The panel itself never writes. In Claude Desktop, it docks as a side panel beside the chat. In a terminal, it docks in fullscreen at 110 or more columns, and it opens as a dialog otherwise.

The panel reads `mental heartbeat --json --passive`. `--passive` does not ping a running Track timer. Older Claude builds ignore the mod, and the rest of the plugin still works. `mental doctor` reports `claude-panel` with the Claude Code version that it found on PATH. Claude Desktop bundles its own version, so type `/status` there.

To try the panel from a checkout:

- In a terminal, run `claude --plugin-dir /path/to/mental`.
- In Claude Desktop, add `"env": { "CLAUDE_CODE_PLUGIN_DIRS": "/path/to/mental" }` to `~/.claude/settings.json`, then restart the app.

Then type `/mental`.

For the panel contract and the Cursor sidebar, see [Host UIs](./hosts.md). For the localhost page, see [Dashboard](./dashboard.md). For decision-model keys, see [Decision models](./decide.md).

### VS Code

Open the Command Palette → **Chat: Install Plugin From Source**. Then enter `https://github.com/afaraha8403/mental`.

### GitHub Copilot CLI

```bash
copilot plugin marketplace add afaraha8403/mental
copilot plugin install mental@mental
```

After a release, run `copilot plugin marketplace update`, then `copilot plugin update mental`.

### Plugin format

Mental CLI is packaged as a portable [Agent Plugins 1.0.0](https://agent-plugins.org/specification) plugin. That is the vendor-neutral format from Amazon, Cursor, Microsoft, OpenAI and Vercel. Compatible hosts load the same directory.

| Piece | Where | Role |
| --- | --- | --- |
| `plugin.json` | repo root | Manifest (`$schema` + `name`). The portable schema has no icon field. |
| `skills/mental-setup/` | Agent Skills | Bootstrap: install the CLI |
| `skill/mental/` | first `mental` command, or `mental install` | Full procedure (not plugin-discovered) |

Cursor extras live in `.cursor-plugin/plugin.json` (the logo). Claude Code extras live in `.claude-plugin/plugin.json` (`displayName: Mental`) and `.claude-plugin/marketplace.json`. Rules and hooks are **not** portable v1 components. They still come from `mental install` and `mental hooks on`.

## From a git checkout

Use this for unpublished commits on this tree (for developers). Agents must use `npm i -g @balacode/mental`, not a clone.

```bash
cd /path/to/mental
npm run mental -- install --json
```

`npm run mental -- install` without `--json` also works. `npm run mental` always launches Node. Never run a `.mjs` file as a command. Windows ignores the shebang and asks "how do you want to open this file?".

The checkout is the source of truth until you publish. A checkout install uses that tree. It does not replace it with an older build from the npm registry.

## What `mental install` does

npm owns and upgrades the global `mental` executable. `mental install` never installs or updates the executable. It refreshes the procedure, the rule and the config. It also **removes old Balakit copies of the Mental skill and rule**. Those copies point to `npx balakit doctor` and conflict with the new rule. If Mental is already installed, see [Upgrade](#upgrade-already-installed).

Optional commands:

```bash
mental install --mcp    # register `mental serve` in ~/.cursor/mcp.json + ~/.claude.json (+ ~/.codex/config.toml if present)
mental hooks on         # session-start and Track activity hooks (Cursor + Claude Code); default off
mental option track on  # per-UUID sit-down clock; never from install paste unless the user asked
mental doctor           # PATH, bindings, ignore, skills, npm update, host plugin lag, optionals[]
mental doctor --fix     # safe repairs: home install + git excludes, and redacts credential shapes in bundle Markdown (never --project)
mental doctor --fix-ignore   # add .mental/ and .mental-id to your global git excludes
```

Notes on these commands:

- `mental install --mcp` also writes the T3 Code MCP config when T3 Code has run on this machine. It writes `~/.codex/config.toml` only when `~/.codex` exists.
- `mental doctor --fix` redacts credential shapes in every Markdown file of the project [bundle](./why.md#bundle "Your Mental folder for one project, usually ~/.mental/projects/<id>/."), except `status/`.

### Hooks

`mental hooks on` writes a session-start command for each host. While Track is on for at least one project, it also writes a set of activity commands:

| Host | File | Session-start command | Activity commands |
| --- | --- | --- | --- |
| Cursor | `~/.cursor/hooks.json` | `mental hooks session-start cursor` | `mental hooks activity cursor <prompt\|tool\|subagent_end\|stop>` |
| Claude Code | `~/.claude/settings.json` | `mental hooks session-start claude-code` | `mental hooks activity claude-code <prompt\|tool\|subagent_start\|subagent_end\|stop>` |
| Copilot | `~/.copilot/hooks/mental-track.json` | none | `mental hooks activity copilot <prompt\|tool\|subagent_start\|subagent_end\|stop>` |
| Antigravity | `~/.gemini/config/hooks.json` (entry `mental-track`) | none | `mental hooks activity antigravity <tool\|stop>` |
| OpenCode | `~/.config/opencode/plugins/mental-track.js` (a plugin) | none | `mental hooks activity opencode <source>` |

The activity commands add events to a running Track clock. Each one starts a short `mental` process on every prompt or tool call, so Mental writes them only while Track is on somewhere. `mental option track on` adds them when hooks are on, and `mental option track off` removes them once Track is off for every project. Track never writes a hook file on its own. See [What time tracking can and cannot do](./track.md#hooks-and-activity-events).

On Windows, the command starts with `mental.cmd`. The command resolves through PATH, so it still works after a Node reinstall. It prints the shape that each host injects: `additional_context` for Cursor and `hookSpecificOutput.additionalContext` for Claude Code. The output is valid JSON of at most 4,000 characters.

Hooks from 0.12.1 and older point to an absolute `hooks/session-start.sh`. That script still works. When the activity commands do not match Track (missing while Track is on, or left behind while Track is off everywhere), `mental doctor` warns. When hooks are on, `mental install` rewrites both kinds of old entry, and `mental hooks on` does the same. Your own hooks stay.

### Optional features need consent

Install and doctor JSON include `optionals[]` (`id`, `enabled`, `scope`, `command`, `isNew`, `needsConsent: true`). An agent follows these steps:

1. After doctor, run `mental doctor --json` again.
2. If `--fix` can repair the remaining errors, run `mental doctor --fix --json` once.
3. Ask about hooks and time tracking, and whether MCP is needed, with one line each.
4. Do not pass `--hooks`, `--mcp` or `--track` until the user says yes in this turn.

### Time tracking

Time tracking is off by default. When you turn it on, agents do the work below:

- They write private and customer-ready descriptions from the current work.
- They clock [wall time](./why.md#wall-time "Time from the start of a clock to its last activity.") and [billable](./why.md#billable "Wall time by default; a project can switch to active time.") time.
- They refresh the record at park, journal or handoff.

Billable time defaults to the wall time. A project can bill your own active time instead with `mental option track-billable active`. That setting never bills the agent's unattended runtime. When the right choice is unclear, the agent asks one plain-text draft question with short single-select options. It uses the host's own question UI, or the same choices as a numbered text list. `--new` starts another clock.

Customer exports contain dated work descriptions and hours, never private detail. Track does **not** rebuild hours from git, guess a duration or print hours in the terminal heartbeat. Hours live in `time.sqlite` in the bundle, never in git. The track skill comes from `optional/mental-track/`, and Mental copies it only when Track is on, not from the plugin `skills/`. For the full contract, see [What time tracking can and cannot do](./track.md).

## Uninstall

```bash
mental uninstall
mental uninstall --delete-data --confirm DELETE
```

`mental uninstall` removes the skill, rule, hooks, MCP and mental-track copies. `~/.mental` stays unless you type `DELETE`. `time.sqlite` stays with the [OKF](./why.md#okf "The file format Mental writes: plain Markdown files with a short YAML header.") files.
