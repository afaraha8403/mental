<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.png">
    <img src="assets/logo.png" alt="Mental CLI" width="160" height="160">
  </picture>
</p>

<h1 align="center">Mental CLI</h1>

<p align="center"><strong>Never reconstruct where you left off.</strong></p>

<p align="center">
  Git remembers <em>what</em> changed. Mental remembers <em>where you stopped</em>, <em>why you decided</em>, and <em>what is still open</em>.<br>
  Your coding agents write it. You type <code>mental</code> to read it.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@balacode/mental"><img src="https://img.shields.io/npm/v/@balacode/mental.svg" alt="npm version"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
  <a href="./package.json"><img src="https://img.shields.io/badge/deps-0-brightgreen.svg" alt="zero runtime dependencies"></a>
  <a href="https://agent-plugins.org/specification"><img src="https://img.shields.io/badge/Agent%20Plugins-1.0.0-111111.svg" alt="Agent Plugins 1.0.0"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#everyday-commands">Commands</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="docs/README.md">Docs</a> ·
  <a href="https://getmental.dev">getmental.dev</a>
</p>

---

## The problem

You open a new chat, switch repos, or come back on Monday. Before you can work, you must find out where things stand: what the last agent did, what you decided, and what was left half done. Git history and old chats do not tell you.

Mental keeps that answer in one place, on your machine. Your agents update it as they work. One command shows it:

```text
$ mental
🧠 Ship the pointer, not the dump — open loops: none
Against PLAN.md

Now     Resolver landed  (today)
Git     main (dirty)
        feat: UUID bindings survive a repo move
Hops    2
Needs eyes
  [verify] Resolver tests not reviewed
In the air
  [direction] Tom said ship the pointer
Later
  [thread] Come back to MCP
Unsettled
  [open] Heartbeat only, no standing TUI
Settled
  UUID bindings survive a repo move
```

It prints, then exits. It is not a menu, a chat bot, or a to-do app.

## Install

You need [Node.js](https://nodejs.org) 22.13 or newer. Pick one line:

| Platform | Command |
| --- | --- |
| macOS · Linux | `curl -fsSL https://getmental.dev/install.sh \| sh` |
| Windows (PowerShell) | `irm https://getmental.dev/install.ps1 \| iex` |
| Any platform, with npm | `npm i -g @balacode/mental` |

That is all. The first `mental` command sets up your machine: it copies the skill and rule to your agents, creates `~/.mental`, and tells git to ignore `.mental/` folders. The install scripts also run `mental doctor`, which checks the result. On the npm route, run `mental doctor` yourself.

Then open a repository and type `mental`.

> [!NOTE]
> Install **`@balacode/mental`**. The unscoped npm package `mental` is a different project.

<details>
<summary><strong>Windows notes</strong></summary>

- If PowerShell blocks npm scripts, use `npm.cmd` and `mental.cmd`. Do not change the execution policy.
- Upgrading from Mental 0.8.1 or older? Run `mental-repair.cmd` once after `npm i -g`. It removes old Mental launchers that hide the npm one. Your data stays.

</details>

### Paste this into your agent

Your agent can install Mental for you. This prompt works in Cursor, Claude Code, Copilot, Codex, and any agent with a shell.

<details>
<summary><strong>Show the prompt</strong></summary>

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

Each host also has a plugin route: [Install as a plugin](docs/install.md#install-as-a-plugin-you-this-host).

</details>

**Upgrade** with the same command you used to install. The first `mental` command on the new version refreshes the skill and rule. Your data stays. [More on upgrades](docs/install.md#upgrade-already-installed).

## How it works

```mermaid
flowchart LR
  A["You work with your agent"] --> B["The agent records<br>a resume line, decisions,<br>and open items"]
  B --> C["~/.mental<br>(Markdown on your machine)"]
  C --> D["Next chat, next agent,<br>or you: mental"]
  D --> A
```

1. **Install once.** The skill and a small rule tell your agents when to use Mental.
2. **Work as usual.** At real task boundaries, your agent writes a short journal entry with an exact resume line. It records decisions that git cannot explain, and items that are still open ("Tom said ship the pointer", "tests not reviewed"). It does not write on every chat turn.
3. **Pick up anywhere.** A new chat, a different agent, or you on Monday: `mental` shows where things stand in about 50 ms.

At the end of a turn that used Mental, your agent shows a receipt, so you always know what it wrote:

```text
🧠 Mental
- 📓 Journal › recorded › Resolver landed
- 🚦 Attention › recorded › Tom said ship
```

### What Mental keeps

| Record | What it holds | Example |
| --- | --- | --- |
| **Journal** | What got done and the exact next step | "Resolver landed. Resume: run the remap tests." |
| **Decision** | A choice and the reason for it | "Bindings use a UUID, not the folder path, so a moved repo keeps its history." |
| **Attention** | Something still open: a concern, a check, a "for later" | "[verify] Resolver tests not reviewed" |
| **Note** | A durable fact about the repository | "The bench script never writes to the real `~/.mental`." |

Everything is plain Markdown in `~/.mental`. A SQLite index speeds up search, but you can delete it and lose nothing.

### Works with your agents

| Host | How Mental connects |
| --- | --- |
| Claude Code | Skill + rule, optional plugin and [mod](docs/agents/claude-code.md) |
| Cursor | Skill + rule, optional plugin and [sidebar](docs/agents/cursor.md) |
| GitHub Copilot | Skill, optional plugin |
| Codex | Skill + rule, optional plugin |
| OpenCode | Skill + rule |
| T3 Code | Reads thread links and projects, no plugin needed ([details](docs/agents/t3-code.md)) |
| Agents with no shell | `mental serve` (MCP over stdio, off by default) |

## Everyday commands

Most of the time your agents run these for you. You only need the first one.

| Command | What it does |
| --- | --- |
| `mental` | Shows where this repository stands |
| `mental brief` | One paste-ready summary for a new chat or a different agent |
| `mental pulse` | One line per project, across all your repositories |
| `mental search <words>` | Searches journals, decisions, open items and notes |
| `mental why <path>` | Shows the decisions and journal entries behind a file or commit |
| `mental doctor` | Checks the install; `--fix` repairs what it safely can |
| `mental dashboard` | Opens a read-only page on `localhost` over the same files |
| `mental backup --out <dir>` | Copies your data to move it to another computer (`mental restore --from <dir>`) |

Full list: [CLI reference](docs/cli.md). Agent contract (`--json`, MCP, receipts): [Mental for agents](docs/agents.md).

## Optional extras

Every extra is **off** until you turn it on.

| Extra | What you get | Turn it on |
| --- | --- | --- |
| [Decision model](docs/decide.md) | Better search when nothing matches, warnings about near-duplicates, link and tag suggestions, stale-item checks in `doctor` | `mental option decide key <KEY>` (Cloudflare Clef has a free tier) |
| [Time tracking](docs/track.md) | Wall and billable hours with private and client-ready descriptions, and a dated client export | `mental option track on` |
| Session hooks | A new chat loads the Mental status by itself, and Track can tell your time from the agent's | `mental option hooks on` |
| MCP server | Mental as tools, for agents that cannot run a shell | `mental option mcp on` |

While no decision-model key is set, `mental install` and `mental doctor` show a box with the setup commands. `mental option decide off` hides it.

## Privacy

Free Mental has **no account, no telemetry, and no Mental server**. Your data stays on your machine unless you turn on one of the rows below.

| Feature | What leaves your machine | Turn it off |
| --- | --- | --- |
| Core CLI, skill, rule, hooks, dashboard, MCP | Nothing | — |
| Time tracking | Nothing (local SQLite, never git) | `mental option track off` |
| Update check | The package name, to `npm view` | `MENTAL_SKIP_UPDATE_CHECK=1` |
| Decision model | Text from your records, only after you set a key ([what exactly](docs/decide.md)) | `mental option decide off` |
| Remote evidence check | GitHub `owner/repo` and PR/issue number to `api.github.com` (never record text), only with `mental doctor --check-remote` | Omit `--check-remote` (or pass `--offline`) |
| Mental Pro (preview) | Records of the projects you link, only after `mental login` | `mental logout` |

- Never commit `~/.mental`. A project-level `.mental/` folder is opt-in and git ignores it.
- Mental redacts credential-like text before it writes to disk (`[REDACTED:kind]`).
- API keys live only in `~/.mental/config.json` (owner-only permissions). Mental never reads them from environment variables and never prints them.
- `mental uninstall` removes the skill and rule. It deletes your data only if you type `DELETE`.

`mental doctor --json` lists these rows as `network`.

## Mental Pro (preview)

Mental Pro is an optional preview that syncs your records across your computers and shares new notes with teammates when you join a team sync. Free Mental never needs it and never turns it on.

```bash
mental login     # pair this computer; approve the code at app.getmental.dev
mental sync      # link this repository and sync it
```

Start here: [Set up sync](docs/pro/start.md). For a team: [Share with your team](docs/pro/team.md). What Pro sends and never sends: [Privacy and security](docs/pro/privacy.md).

## Why this exists

Reconstructing intent from chat logs and `git log` is a hidden tax, and it grows with every agent you add. Research shows it:

- Experienced developers using AI tools believed they were **20% faster** and were **19% slower** ([METR 2025](https://arxiv.org/abs/2507.09089)).
- Productivity ratings held while flow and cognitive load got worse ([Vella and Blincoe 2026](https://arxiv.org/abs/2605.23135)).
- AI users switched windows more over two years, and **74% did not notice** ([ICSE 2026](https://doi.org/10.1145/3744916.3787811)).

Mental is the cue that gets you back on track. Sources and what we do not claim: [The research](docs/research.md).

## By the numbers

| | |
| ---: | --- |
| **0** | runtime dependencies (Node.js `>=22.13` is all you need) |
| **~50 ms** | `mental heartbeat --json`, fresh process (p50) |
| **~6 ms** | the same pulse in-process, through MCP |
| **~72 ms** | search over 2,000 notes |
| **970+** | automated tests on Linux, macOS, and Windows |

Method and hardware: [Benchmarks](docs/benchmarks.md). Run them yourself with `npm run bench`.

## FAQ

**Do I have to write anything myself?**
No. Your agents write the records. You type `mental` when you want to see them.

**Is this chat memory or a vector store?**
No. Mental is project continuity, not conversation memory. Markdown files are the source of truth. There are no embeddings.

**Does it replace git, issues, or `PLAN.md`?**
No. Git still records what changed. A journal entry can point at your plan with `--against PLAN.md`. Mental keeps only what those tools cannot see.

**What if Mental is not installed?**
Agents continue the coding task and tell you how to install it. Mental never blocks work.

**Where is my data?**
In `~/.mental`. Each repository is tied to a UUID, not to its folder path, so moving a repository keeps its history. [Identity](docs/identity.md).

**How do I move to another computer?**
Run `mental backup --out ~/mental-backup`, copy the folder, then run `mental restore --from ~/mental-backup` on the other computer. Add `--dry-run` to see what would change first. Do not sync `~/.mental` with Dropbox or Syncthing. All steps: [Back up and move](docs/backup.md).

**How do I turn off the first-run setup?**
Set `MENTAL_AUTO_SETUP=off`, for example in a CI image. `mental uninstall` also turns it off until you run `mental install` again.

## Documentation

Read them at [getmental.dev/docs](https://getmental.dev/docs), with search, or here:

| Guide | Topic |
| --- | --- |
| [Quickstart](docs/quickstart.md) | From nothing to a chat that knows where you left off |
| [How Mental works](docs/concepts.md) | The records, where they live, and who writes them |
| [Install and upgrade](docs/install.md) | Install scripts, npm, plugins, upgrade, uninstall |
| [A working day](docs/daily.md) | Start, interruption, decision, handoff, next morning |
| [Back up and move](docs/backup.md) | Backup, restore, a new computer, one project for somebody else |
| [Agents](docs/agents.md) | What agents read and write, and a page for each app |
| [Mental Pro](docs/pro.md) | Sync between computers, team sync, the web app |
| [Command reference](docs/cli.md) | Every command and flag |
| [Troubleshooting](docs/troubleshooting.md) | Symptoms, causes and fixes |
| [Why Mental](docs/why.md) | The reasons behind the design |
| [The research](docs/research.md), [Benchmarks](docs/benchmarks.md) | The studies behind the product, and its speed |
| [Skill](skill/mental/SKILL.md) | The procedure your agents follow |

## Contributing

```bash
git clone https://github.com/afaraha8403/mental
cd mental
npm test                    # the full test suite, no network
npm run mental -- doctor    # run the CLI from this checkout
```

Releases go through GitHub Actions. `package.json` holds the version. `node scripts/bump-version.mjs X.Y.Z` sets it, and the tag is `vX.Y.Z`. A release is done only when `npm view @balacode/mental version` shows the same string. Details: [`.cursor/rules/mental-release.mdc`](.cursor/rules/mental-release.mdc).

---

<p align="center">
  <a href="https://www.npmjs.com/package/@balacode/mental">npm</a> ·
  <a href="https://github.com/afaraha8403/mental">GitHub</a> ·
  <a href="https://getmental.dev">getmental.dev</a> ·
  <a href="./LICENSE">MIT license</a>
</p>
