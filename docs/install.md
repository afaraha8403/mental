# Install Mental

Install the `mental` command with one line. Run `mental doctor` to set up Mental for your AI coding agents and check the install.

You need [Node.js](https://nodejs.org) `>= 22.13` with npm, and Git on your `PATH`. Mental has no runtime npm dependencies.

<!-- tabs -->

**macOS and Linux**

```bash
curl -fsSL https://getmental.dev/install.sh | sh
```

Read [install.sh](https://getmental.dev/install.sh) before running it. The script checks Node.js `>= 22.13`, runs `npm i -g @balacode/mental`, and runs `mental doctor`. Set `MENTAL_PACKAGE` to install another npm spec, such as `@balacode/mental@0.15.0`.

**Windows**

```powershell
irm https://getmental.dev/install.ps1 | iex
```

Read [install.ps1](https://getmental.dev/install.ps1) before running it. The script calls `npm.cmd` and `mental.cmd`, runs `mental-repair.cmd` if present, and runs `mental doctor`.

**npm**

```bash
npm i -g @balacode/mental
mental doctor
```

This works in PowerShell, Command Prompt, Windows Terminal, Git Bash, macOS, and Linux. If PowerShell blocks `.ps1` launchers, type `npm.cmd` and `mental.cmd` instead.

<!-- /tabs -->

> [!NOTE]
> Install `@balacode/mental`. The unscoped [`mental`](https://www.npmjs.com/package/mental) package on npm is a different project.

Check that Mental works:

```bash
mental --version
mental doctor
```

```text
0.17.3
OK home: /home/ada
OK git: git on PATH
…
OK skills: skill present in a user agent dir
…
[mental] doctor clean
…
```

Inside a repository without `.cursor/rules/mental.mdc`, `mental doctor` shows one optional warning for `rule-cursor-project`. That warning is normal unless you want repository copies for a team. If any check fails, see [Troubleshooting](troubleshooting.md).

To verify your agent, restart the app, open a new chat in a repository, and ask "Where did I leave off?". The agent runs `mental heartbeat` and ends its reply with a Mental receipt.

The npm package does not include Mental Pro yet. Install the preview with `npm i -g github:afaraha8403/mental` and see [Set up sync](pro/start.md).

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

## What the first run writes and how to control it

Installing `@balacode/mental` puts `mental` in npm's global command folder without running an install script. That folder must be on your `PATH`. The first eligible `mental` command on each CLI version runs automatic setup before executing your command.

```mermaid
flowchart LR
  accTitle: What npm installs and what the first mental command sets up.
  accDescr: Installing @balacode/mental adds the command. Running mental doctor then writes agent skills and rules, creates the ~/.mental folder, and updates global git ignores.
  A[Install npm package] --> B[Run mental doctor]
  B --> C[Write skills and rules]
  B --> D[Create ~/.mental folder]
  B --> E[Set global git ignore]
```

Automatic setup skips `install`, `uninstall`, `serve`, `completion`, `schema`, `help`, `--help`, and `--version`. It never stops a command from succeeding, and it writes all home copies whether or not every app is installed.

| Host | Paths written | `--via` token |
| --- | --- | --- |
| Claude Code | `~/.claude/skills/mental/`, `~/.claude/rules/mental.md`, block in `~/.claude/CLAUDE.md` | `claude-code` |
| Extra Claude profiles | Same files in `CLAUDE_CONFIG_DIR`, `--claude-dir`, and detected profiles under `~/.claude-profiles/` and `~/.claude-*` | `claude-code` |
| Cursor | `~/.cursor/skills/mental/`, `~/.cursor/rules/mental.mdc` | `cursor` |
| Codex | Managed block in `~/.codex/AGENTS.md` | `codex` |
| OpenCode | `~/.config/opencode/skills/mental/`, block in `~/.config/opencode/AGENTS.md` if present | `opencode` |
| Antigravity | `~/.gemini/config/skills/mental/` | `antigravity` |
| Shared across hosts | `~/.agents/skills/mental/`, `~/.agents/rules/mental.md`, `~/.agents/AGENTS.md` | `<host>` |

First-run setup also creates `~/.mental/index.md` and `~/.mental/status/current.md`, adds `.mental/` and `.mental-id` to your global git ignore file, and writes a version stamp to `${XDG_CACHE_HOME:-~/.cache}/mental/setup.json`. If git has no global `core.excludesfile`, Mental sets it to `${XDG_CONFIG_HOME:-~/.config}/git/ignore`.

Inside `CLAUDE.md` and `AGENTS.md`, Mental edits only text between `<!-- BEGIN mental ... -->` and `<!-- END mental -->`. Everything you write outside those markers stays untouched.

Two host rules work differently:

- **Cursor plugin:** when the Cursor plugin is installed, `mental install` and `mental doctor --fix` remove `~/.cursor/rules/mental.mdc` so Cursor does not load the rule twice.
- **OpenCode `AGENTS.md`:** Mental never creates `~/.config/opencode/AGENTS.md`, because creating it stops OpenCode from reading `~/.claude/CLAUDE.md`. Create that file yourself and run `mental install` if you want a separate OpenCode block.

### Control automatic setup and optional features

Use `mental install` to run setup on demand or register the current repository as a project. It also repairs some missing hooks and MCP entries for enabled features and removes old Balakit copies:

```bash
mental install
```

- Pass `--force` to rewrite skill and rule copies that already match this version.
- Pass `--claude-dir <path>` to register an extra Claude Code profile folder.
- Set `MENTAL_AUTO_SETUP=off` to skip automatic first-run setup in a shell or CI image.
- After `mental uninstall`, automatic setup stays off until you run `mental install`.

Optional features stay off until you turn them on. View their state with `mental option`:

- **Hooks:** run `mental hooks on` to inject Mental status at session start in Claude Code and Cursor. Prefer `mental hooks on` over `mental install --hooks`, because `mental hooks on` reports JSON syntax errors in host files. See [Hooks](agents/hooks.md).
- **MCP server:** run `mental option mcp on` (or `mental install --mcp`) only for clients that cannot run shell commands. See [MCP server](agents/mcp.md).
- **Time tracking:** run `mental option track on` (or `mental install --track`) inside a repository. See [Track your time](track.md).
- **Decision model prompt:** run `mental option decide off` to hide the setup box when you do not want a decision model. See [Decision models](decide.md).

See [Setup and maintenance commands](cli/setup.md) and [Files and format](files.md) for every flag and path.

## Install for a team in a repository

To check Mental instructions into a shared repository for teammates or cloud agents, run this command from the repository root:

```bash
mental install --project
```

This writes `.github/skills/mental` and `.cursor/rules/mental.mdc` inside your current directory. Always run it from the repository root, because `--project` writes to the current folder rather than searching upward for the git root.

`mental install --project` ignores `--hooks`, `--mcp`, and `--track`. Commit the two generated paths if you want every clone to receive them.

## Install as a plugin (you, this host)

The npm package owns the `mental` command and the full skill. A host plugin adds marketplace discovery and, in Claude Code, the in-session `/mental` panel.

Do not paste every host's plugin commands into an agent, because it may run commands for the wrong app. Run only the steps for the app you use, then keep the CLI up to date with npm.

### Claude Code

Inside a Claude Code session, run:

```text
/plugin marketplace add afaraha8403/mental
/plugin install mental@mental
```

From a terminal, run:

```bash
claude plugin marketplace add afaraha8403/mental
claude plugin install mental@mental
```

After a CLI release, update the plugin and restart Claude Code:

```bash
claude plugin marketplace update mental
claude plugin update mental@mental
```

See [Claude Code and Desktop](agents/claude-code.md) for the `/mental` panel, Claude Desktop Code tab, and multiple profiles.

### Cursor

Open [Customize](https://cursor.com/docs/plugins), select **Plugins**, choose **+ Add** (install from source), and enter `https://github.com/afaraha8403/mental`. To load a local checkout instead, create a symlink and reload the window:

```bash
mkdir -p ~/.cursor/plugins/local
ln -sfn /path/to/mental ~/.cursor/plugins/local/mental
```

See [Cursor](agents/cursor.md) for the Cursor sidebar extension and workspace rules.

### VS Code

Open the Command Palette, run **Chat: Install Plugin from Source**, and enter `https://github.com/afaraha8403/mental`.

### GitHub Copilot CLI

```bash
copilot plugin marketplace add afaraha8403/mental
copilot plugin install mental@mental
```

After a CLI release, run:

```bash
copilot plugin marketplace update
copilot plugin update mental
```

See [Copilot and VS Code](agents/copilot.md). For apps that read the CLI skill directly without a plugin, see [Codex](agents/codex.md) and [OpenCode and others](agents/opencode.md).

## Upgrade (already installed)

Upgrading preserves your journals, decisions, attention items, notes, bindings, and time records.

```bash
npm i -g @balacode/mental
mental doctor
mental --version
```

With automatic setup on, the first eligible command on the new version refreshes the copied skills and rules. `mental --version` skips setup. The search index rebuilds when needed. Compare `mental --version` against `npm view @balacode/mental version` to confirm you run the latest release.

Run `mental install` after upgrading to remove old Balakit copies. To refresh enabled hooks or MCP entries, run `mental hooks on` or `mental option mcp on`, respectively. Upgrading the npm package does not update host plugins, so update your Claude Code or Copilot plugin after each release.

To stop background npm update checks, set `MENTAL_SKIP_UPDATE_CHECK=1`.

### Old Windows installs (0.8.1 or older)

Mental 0.8.1 and older installed standalone launchers that can shadow the npm command on Windows. Run this one-time migration:

```bat
npm i -g @balacode/mental
mental-repair.cmd
mental doctor
```

If PowerShell blocks `.ps1` scripts, type `npm.cmd` and `mental.cmd` for the first and third lines. On macOS and Linux, the repair command is `mental-repair`.

`mental-repair` moves old Mental launchers into `~/.mental/migrations/cli-shims/`, verifies the npm `mental` command, restores the old launchers if verification fails, and leaves unknown files alone.

## Uninstall

Remove Mental's skills, rules, hooks, and MCP entries while keeping your records:

```bash
mental uninstall
```

```text
removed 11 skill/rule path(s)
OKF left in place (~/.mental)
```

Then run `npm rm -g @balacode/mental` to remove the command.

| Removed by `mental uninstall` | Kept on disk |
| --- | --- |
| Skill copies, rule files, and Track skill copies | `~/.mental` with all journals, decisions, notes, and hours |
| Managed Mental blocks in `CLAUDE.md` and `AGENTS.md` | Global git ignore lines and `core.excludesfile` |
| Empty `CLAUDE.md` or `AGENTS.md` left after block removal | Saved options in `~/.mental/config.json` |
| Mental hook entries and MCP entries in host files | Empty JSON shells such as `{"mcpServers":{}}` in host files |
| Commit trailer hook in the current repository | Trailer hooks in other repositories |
| Automatic first-run setup (marked off in `setup.json`) | Host plugins, Cursor extension, `.mental/`, and `MENTAL_DIR` folders |

Because `~/.mental/config.json` keeps your saved options, a later `mental install` restores enabled hooks and MCP entries automatically. Run `mental hooks off` and `mental option mcp off` before uninstalling if you do not want that.

To remove only repository copies (`.github/skills/mental`, `.cursor/rules/mental.mdc`, and this repository's trailer hook), run from the repository root:

```bash
mental uninstall --project
```

### Delete your records too

> [!WARNING]
> This permanently deletes all journals, decisions, attention items, notes, and time records in `~/.mental`. There is no undo.

```bash
mental uninstall --delete-data --confirm DELETE
npm rm -g @balacode/mental
```

Passing `--delete-data` without `--confirm DELETE` fails and removes nothing. This command does not delete project-local `.mental/` folders created with `mental local` or custom `MENTAL_DIR` folders.

## Work from a git checkout

Use this only when developing Mental from a local clone. Agents should install from npm, not from a git clone.

```bash
cd /path/to/mental
npm run mental -- install --json
```

`npm run mental -- install` without `--json` also works. Use `npm run mental` in a source checkout. Opening a `.mjs` file directly on Windows can show a file picker instead of running Node.
