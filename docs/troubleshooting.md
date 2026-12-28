# Troubleshooting

Find your error message or symptom below, read the cause, and run the fix. For Mental Pro sign-in, sync, or team errors, see [Sync problems](pro/troubleshooting.md).

Start most checks with `mental doctor`. If records appear in the wrong repository, also run `mental where`.

Messages below omit some prefixes and hints. Angle brackets stand for values such as paths and versions. `N` stands for a count.

```mermaid
flowchart LR
  accTitle: Choose the first command for a Mental problem.
  accDescr: Start from your symptom. If mental does not run, check Node and PATH. If it opens the wrong or empty project, run mental where. If you see a sync or team error, open Sync problems. For anything else, run mental doctor.
  A[Your symptom] -->|does not run| B[Check Node and PATH]
  A -->|wrong or empty project| C[Run mental where]
  A -->|sync or team error| D[Open Sync problems]
  A -->|anything else| E[Run mental doctor]
```

## The command is missing

### Node.js is missing or too old

```text
Mental needs Node.js 22.13 or newer with npm. Install Node from https://nodejs.org, then run this again.
Mental needs Node.js 22.13 or newer. This machine has <version>.
```

Mental requires Node.js 22.13 or newer and npm. Install or upgrade Node.js from [nodejs.org](https://nodejs.org), open a new terminal, and run the install command again.

### Git is missing

```text
git missing
```

Mental reads repository boundaries, branches, and commits from Git. Install Git, add it to your `PATH`, and run `mental doctor`.

### Shell cannot find `mental`

```text
npm installed mental into <prefix>/bin, which is not on PATH. Add it to PATH so agents can run mental.
```

Global npm binaries live in a folder that your shell does not search yet. Find the npm prefix and add its `bin` folder (or the prefix folder itself on Windows) to your `PATH`:

```bash
npm prefix -g
```

### PowerShell blocks `.ps1` scripts

PowerShell blocks `npm.ps1` and `mental.ps1` when its execution policy restricts local scripts. Call the `.cmd` wrappers directly instead of changing your execution policy:

```powershell
npm.cmd i -g @balacode/mental
mental.cmd doctor
```

### Old launchers hide the npm install

```text
N legacy launcher(s) can resolve to cli.mjs before npm (<paths>). Run `mental-repair`.
```

A launcher in `~/.local/bin` can hide the npm command. Move the old launchers out of the way and check the install:

<!-- tabs -->

**macOS and Linux**

```bash
mental-repair
mental doctor
```

**Windows**

```bat
mental-repair.cmd
mental doctor
```

<!-- /tabs -->

If `mental doctor` prints `preserving unknown launcher path(s): <paths>`, Mental could not identify the launcher. Inspect the path before removing anything.

For `active npm bin is not on PATH (<path>); nothing changed`, add the folder to `PATH` and run `mental-repair` again. For either message below, fix npm first and rerun `npm i -g @balacode/mental`:

```text
could not read the active global npm prefix; nothing changed
npm's mental launcher failed verification; legacy launchers restored
```

### Windows asks what app should open `.mjs`

Windows can open a file-picker dialog when you execute a `.mjs` file directly. Run `mental` (or `mental.cmd`) instead of calling `cli.mjs`. From a source checkout, run `npm run mental -- doctor`.

## The agent does not use Mental

After installing or upgrading, restart your agent app and open a new chat. Running sessions may still use old skills, rules, or plugins.

### Skill or rule copies are missing or outdated

```text
skill path missing for <host>
skill <old>; CLI <new>. Run `mental install`.
```

One or more agent config folders are missing Mental's skill or hold an older copy. Refresh the home copies:

```bash
mental install
```

### Host plugin lags behind the CLI

```text
Claude plugin <old>; CLI <new>. An old plugin runs its own old CLI. Run `claude plugin marketplace update mental` then `claude plugin update mental@mental` (restart Claude Code). `mental install` does not refresh that cache.
Copilot plugin <old>; CLI <new>. Run `copilot plugin marketplace update` then `copilot plugin update mental`. `mental install` does not refresh that cache.
```

Upgrading the npm package does not refresh a host's plugin cache. Follow the commands for the profile and scope that `mental doctor` lists. For a default user install:

<!-- tabs -->

**Claude Code**

```bash
claude plugin marketplace update mental
claude plugin update mental@mental
```

**GitHub Copilot CLI**

```bash
copilot plugin marketplace update
copilot plugin update mental
```

<!-- /tabs -->

### Claude Code `/mental` panel does not appear

```text
Claude Code <v>; the /mental panel needs 2.1.287+. Run `claude update` (the plugin still works without it).
```

Your Claude Code build is older than 2.1.287. Update Claude Code and restart the session:

```bash
claude update
```

In Claude Desktop, the Code tab bundles its own Claude Code version. Type `/status` inside that tab to check its version.

### Codex ignores `~/.codex/AGENTS.md`

Codex loads a nonempty `~/.codex/AGENTS.override.md` instead of `AGENTS.md`. Copy the managed Mental block from `~/.codex/AGENTS.md` into the override if you use one.

### OpenCode does not load Mental's rule

When `OPENCODE_DISABLE_CLAUDE_CODE` or `OPENCODE_DISABLE_CLAUDE_CODE_PROMPT` is enabled, OpenCode does not fall back to `~/.claude/CLAUDE.md`. Create OpenCode's own file and install Mental into it:

```bash
mkdir -p ~/.config/opencode
touch ~/.config/opencode/AGENTS.md
mental install
```

### Automatic first-run setup did not run

`mental --version` skips setup. Mental also skips setup with `MENTAL_AUTO_SETUP=off` or after `mental uninstall` sets `off` to `true` in `${XDG_CACHE_HOME:-~/.cache}/mental/setup.json`. Clear that variable if set and run:

```bash
mental install
```

### Copilot CLI, Antigravity, VS Code, or Kiro misses Mental

Mental does not write dedicated global rules for these hosts. Ask the agent to use the Mental skill. For hosts that read `.github/skills`, add a repository copy from the repository root:

```bash
mental install --project
```

### `mental doctor` fails on hosts you do not use

Doctor checks Claude Code, Codex and Cursor rules even if you do not use those apps. Run `mental doctor --fix` to refresh the home copies. It also [repairs other files](#every-mental-doctor-check).

## My records are gone or the project looks empty

### New repository has no records yet

```text
No journal yet — start work, then `mental journal` at the task boundary.
no Mental bundle yet (home mode without a UUID)
No project bindings yet — write a journal or park first.
```

`mental where` and `mental heartbeat` do not create a project ID. Run `mental install`, `mental status` or write your first record:

```bash
mental park --resume "Read the checkout code, then reproduce the double charge"
```

### You ran Mental from a parent folder

```text
This folder holds git repositories but is not one. Run Mental from inside one of them so writes reach that project.
```

Mental writes to the personal folder outside a git repository. Change into a repository directory first, then run `mental where`.

### You moved, renamed, or added a worktree without a git remote

Without an `origin` remote or a known `.mental-id`, Mental matches a repository by its folder path. Moving the folder or adding a git worktree can start an empty project. List your existing projects and link this folder to the old id:

```bash
mental remap
mental link --to <full-id>
```

### You ran `mental local`

`mental local` switches this clone to `./.mental/` without copying home records. To switch back, move `./.mental/` to a safe folder outside the repository. Mental does not copy local records back. To bring the home records into the local store, run `mental local --import`. It works at any time and never overwrites a record.

When `mental local --move --delete-home` prints `kept`, the home copy is still there. The line names the records that differ, or the other clone that uses the home copy. See [Repositories and clones](identity.md#put-records-inside-the-repository).

### `MENTAL_DIR` or `--dir` points to a missing folder

```text
MENTAL_DIR / --dir is not a directory: <path>
```

The override path does not exist or is a file. Create the directory, fix the path, or unset `MENTAL_DIR`:

```bash
unset MENTAL_DIR
mental where
```

### `mental restore` printed `skipped-ambiguous`

This computer already held another project with the same git origin. Mental still wrote the restored records as a second project, while keeping your clone linked to the existing one. Find the restored id and switch this clone if you want the restored records:

```bash
mental remap
mental link --to <restored-id>
```

### `mental import` cannot match a shared folder

```text
no binding matches this share's git origin
```

`mental import` matches the first binding with a shared git origin and writes to its home folder. Neither `mental` nor `mental where` creates a binding. Create one inside your clone of that repository, then import again:

```bash
mental status
mental import ~/shop-handoff
```

## The wrong project opens

Run `mental where` to see the active folder, project id, mode (`env`, `local`, `home`, or `personal`), and match reason:

```bash
mental where
```

`--dir` takes precedence over `MENTAL_DIR`. Without an override, Mental checks for a local store, a known `.mental-id`, the git `origin` URL and the folder path. See [Repositories and clones](identity.md) for the full resolution rules.

### Short id rejected by `mental remap`

```text
No binding <short>. Run mental remap to list.
```

`mental remap --to` and `mental link --to` require the full UUID. List all ids and pass the complete UUID:

```bash
mental remap
mental link --to <full-id>
```

### Origin URL uses different letter case

Git host names ignore case, but the owner and repository path are case-sensitive (`github.com/ACME/shop` and `github.com/acme/shop` resolve as two different projects). Match the remote URL case or link this clone explicitly:

```bash
mental link --to <full-id>
```

### Adding an `origin` switched this clone to another project

Without a known `.mental-id`, a matching `origin` takes precedence over the saved path. Your earlier records remain in their folder under `~/.mental/projects/`. Run `mental remap` to inspect bindings, then `mental link --to <id>` to select the old project.

## Two projects match the same repository

```text
Multiple bindings share origin github.com/acme/shop. Run mental remap --to <id>.
```

Two projects on this computer claim the same git origin, such as after `mental split` or a duplicate restore. Neither `.mental-id` nor this clone's path identifies one project. Commands that need a project, including `mental where`, stop.

1. List all projects and find the full UUID you want:

   ```bash
   mental remap
   ```

2. Bind this clone to that project (this writes `.mental-id` at the repository root):

   ```bash
   mental remap --to <full-id>
   ```

## Fork detected

```text
Origin github.com/ada/shop looks like a fork of shop (<id>). Run mental remap --from <id> or mental split.
```

Your `upstream` remote matches an existing project on this computer. Mental stops until you choose whether this fork shares records or uses its own.

To share the records of the original project, use the ID from the error message:

```bash
mental remap --from <id>
```

To give the fork its own project, split it. Add `--copy` to take a copy of the records:

```bash
mental split
```

`mental split --copy` stops with `This computer has no records of shop to copy.` when the original records are not here. Run it without `--copy`, or restore a backup first.

## A write fails

### `HOME` is unset

```text
HOME is unset; Mental will not write. Set HOME or MENTAL_DIR.
```

Mental has no home folder to write into. Set `HOME` (or `USERPROFILE` on Windows), or point `MENTAL_DIR` to an existing directory:

```bash
export HOME=/home/ada
```

### Another process holds the write lock

```text
lock busy: <path>
```

Mental could not acquire the lock within the wait time, normally 5 seconds. Wait a few seconds and retry. Mental tries to remove locks older than 30 seconds.

### Duplicate note or decision title

```text
Note already exists: notes/<slug>.md
Decision already exists: decisions/<date>-<slug>.md
```

Notes cannot be updated by reusing the same title. Write a new note with a new title, then link the replacement:

```bash
mental note --title "The payment sandbox needs TLS 1.3" --body "TLS 1.2 is refused since the sandbox upgrade." --tag payments
mental supersede notes/the-payment-sandbox-needs-tls-1-2.md --by notes/the-payment-sandbox-needs-tls-1-3.md
```

For decisions and attention items, updates require an exact title match including capitalization. A title with different capitalization counts as a new record and collides with the same-day filename. Non-ASCII titles without `a-z` or `0-9` characters also collide as `untitled`. Match the exact title, or update by file path:

```bash
mental decide --path decisions/2026-12-26-use-idempotency-keys-for-payments.md --status decided
```

### Missing required flags or invalid input

| Exact message | Cause | Fix |
| --- | --- | --- |
| `mental park requires --resume` | No next step given | Add `--resume "<next step>"` |
| `mental journal requires --resume` | No next step given | Add `--resume "<next step>"` |
| `mental attention create requires --kind direction\|concern\|thread\|verify` | New attention item needs a kind | Add `--kind verify` (or `direction`, `concern`, `thread`) |
| `mental decide create requires --tag (1–3 topic slugs)` | New record needs 1 to 3 tags | Add `--tag payments,checkout` |
| `tag must be 2–32 characters of [a-z0-9_-]: <tag>` | Tag too short, long, or invalid | Use 2 to 32 characters from `a-z`, `0-9`, `_`, `-` |
| `at most 3 tags` | More than 3 tags passed | Keep 1 to 3 tags |
| `title cannot contain a newline` | Multi-line title passed | Put details in `--body` instead of `--title` |
| `--against must be a repo-relative path (no ..)` | Absolute path or `..` | Pass a repository-relative path without `..` |
| `--ref rejects file:// URLs` | Local `file://` URL passed | Pass an `http(s)` URL or repository path |

### Local `.mental/` folder is not gitignored

```text
./.mental/ is not gitignored. Run `mental doctor --fix-ignore`, then retry. Mental will not create a project-local bundle that git would track.
```

Mental refuses to create a local store that Git could commit. Add the global git ignore lines and retry:

```bash
mental doctor --fix-ignore
mental local --import
```

### Credential-shaped text blocks `handoff --share`

```text
refusing to share: credential-shaped text (<kind>). Pass --allow-secrets to write it anyway.
```

A record in the project matches a credential pattern. Rotate any real secret at its source, redact stored records, and check again:

```bash
mental doctor --fix
```

Pass `--allow-secrets` only when you verified that the match is harmless. `handoff --share` writes the journal entry before checking for secrets. Retrying adds another entry. Review the entire folder before you send it, including private records.

### Permission denied or sandboxed agent

```text
install failed N dest(s)
```

Check `error.code` and `error.path` in `mental install --json`. For `eacces`, check write permissions on the reported path. Retry from a terminal with access:

```bash
mental install
```

### Damaged `bindings.json` or cloud sync conflict

```text
conflict copy of bindings.json (<files>); live folder sync is unsupported — use mental backup / mental restore
```

Live folder sync can damage `bindings.json`. Stop syncing `~/.mental` and keep copies of the conflicting files. A [backup](backup.md) contains project identities, not `bindings.json` itself. Recover a working bindings file before restoring a backup. See [How sync works](pro/sync.md) to sync across computers.

### Damaged `config.json`

```text
config.json is corrupt; optional features stay off
```

Mental could not read `~/.mental/config.json` as a settings object. Check file permissions and fix the JSON syntax. Keep a secure copy before replacing the file, because it can contain provider keys.

### Command requires a decision model

```text
relink needs a decision model, which is optional and not configured.
```

Only `--apply` on `mental relink`, `mental retag`, and `mental extract` requires a decision model. Run the command without `--apply` to get a plan, approve the right items, and write them with [`mental apply`](cli/write.md#apply). To let a model judge the items, add a provider key as shown in [Decision models](decide.md).

## The dashboard does not open or cannot edit

### Requested port is already in use

```text
port 3850 is in use
```

Another process listens on the port you passed with `--port`. Free that port or let Mental choose an open port:

```bash
mental dashboard --port 0
```

Without `--port`, Mental tries port 3847 and falls back to a free port automatically.

### Invalid `--idle-exit` value

```text
mental dashboard --idle-exit must be a positive number of minutes
```

Pass a positive number of minutes, such as `mental dashboard --idle-exit 30`.

### Dashboard cannot edit records

The local dashboard is read-only by design. Write or update records with the `mental` CLI or through your agent.

### Cursor sidebar says the dashboard did not start

```text
The Mental dashboard didn't start. Check that `mental` is installed (`npm i -g @balacode/mental`), then retry.
```

Cursor could not launch `mental dashboard` from its environment. Check that `mental` is on your login `PATH`, then run `mental dashboard` in a terminal to read the exact error.

## Hooks do not run or fail to enable

### Invalid JSON in a host settings file

```text
Could not parse <file>
MCP: config write failed (Could not parse <file>) — add `mental serve` manually
```

The host configuration file contains invalid JSON, so Mental did not edit it. Fix the JSON syntax in that file, then run the setup command again:

```bash
mental hooks on
```

For MCP, run `mental option mcp on` after fixing the file. Both `mental option hooks on` and `mental option mcp on` save the option before writing host files. A failure can leave the option on. Mental skips an invalid T3 Code settings file instead.

### Hooks or MCP entries are out of date or missing

```text
hooks are on but out of date (Track activity hooks do not match Track, or an old session-start entry). Run `mental hooks on` to rewrite them in place.
MCP is on but missing from <files>. Run `mental option mcp on` to sync every profile.
```

A host file lacks the current hook or MCP entries even though the option is on. Run only the command for the feature you use:

```bash
mental hooks on
mental option mcp on
```

### `--this` rejected on hooks or MCP

```text
mental option hooks is user-global; --this is usage
mental option mcp is user-global; --this is usage
Unknown flag: --this
```

Hooks and MCP apply to your user account across projects. Run the command without `--this`:

```bash
mental hooks on
```

### New chat has no Mental summary

Session-start hooks exist only for Claude Code and Cursor. Check that `mental` is on the `PATH` your app inherits. Run `mental hooks on` and restart the app. Doctor reports a missing entry, but it cannot test whether a host executes a hook.

## Time tracking errors

### Track is off or the repository has no project yet

```text
Time tracking is off for this project.
Time tracking needs a project bundle (git repo after a write, or mental local).
mental option track on|off needs a project UUID (run from a git repo after a write). --this before identity exists is usage.
```

Track is off by default. To turn it on for one repository, initialize the project ID first:

```bash
mental install
mental option track on
```

### `time.sqlite` is tracked or not ignored by Git

```text
time.sqlite is git-tracked (<file>). Hours must never be in git.
leftover <path>/time.sqlite is not gitignored — will not copy hours into a tracked folder
```

For a tracked file, remove it from the Git index and commit the removal. This does not erase earlier commits. For an untracked file under `.mental/`, run only the second command:

```bash
git rm --cached <file>
mental doctor --fix-ignore
```

### Stale running clock or unclocked work

```text
N stale running interval(s) idle h:mm since last heartbeat
track on; work today with no clock row (ledger accepts rows; agents call mental track start)
```

A stale clock went idle for more than 2 hours or ran past 12 hours. Run `mental track` to find the clock ID. Stop that clock:

```bash
mental track stop --id <id>
```

To discard an accidental clock instead, run `mental track discard --id <id>`. This action has no undo. Joining a stale clock from today with `mental track start` can add idle hours to wall time.

The second warning means Mental found a park or journal entry today but no running clock or clock stopped today. Start a clock with `mental track start` for your next task.

### Export or stop command fails

| Exact message | Cause | Fix |
| --- | --- | --- |
| `--out must be outside the git worktree (hours must never land in git)` | Export path sits inside the repository | Pass `--out` outside the repository, such as `~/invoices/acme.csv` |
| `2 time entries need customer-ready copy` | Customer title or body missing, or title matches internal title | Run `mental track amend --id <id> --title-external "…" --body-external "…"` for each entry |
| `a single customer CSV requires --project <name>; without it print per-UUID banners and do not emit one mixed invoice` | `--all --external` CSV needs one project name | Add `--project Acme` |
| `stop without --id hits the focused interval only; none is focused. Pass --id or --all.` | No single focused clock | Run `mental track --json` for ids, then pass `--id <id>` or `--all` |
| `billable must be <= wall` | Billable duration exceeds wall time | Pass a smaller `--billable` value |
| `--billable must be h:mm (minutes 00–59) or suggested` | Invalid duration format | Write `1:30`, not `1.5` or `90m` |
| `interval is not running` | Command targets a stopped clock | Use `mental track amend --id <id>` |
| `--started is TTY-only (agents cannot backfill a clock)` | Agent tried to pass `--started` | Run `mental track start --started <ISO>` yourself in a terminal |

### Active time is empty

Active time relies on hook activity events. Turn on hooks with `mental hooks on`. Mental does not install activity hooks for Codex, VS Code, Kiro or Claude Desktop Chat.

## Updates and version mismatches

```text
CLI <old>; npm <new>. Run `npm i -g @balacode/mental`, then `mental doctor`. Existing Windows installs from Mental 0.8.1 or older run `mental-repair.cmd` once after npm updates.
```

A newer version is on npm. Upgrade the global package and verify:

```bash
npm i -g @balacode/mental
mental doctor
```

If `mental doctor` reports `Claude plugin` or `Copilot plugin` behind the CLI after upgrading, update the host plugin as shown in [Host plugin lags behind the CLI](#host-plugin-lags-behind-the-cli). An old plugin keeps running its own older CLI copy.

If you want `mental doctor` to skip the live npm check, set `MENTAL_SKIP_UPDATE_CHECK=1`. Passing `--offline` skips decision-model network calls only, not the npm version check.

## Every `mental doctor` check

`mental doctor` exits `0` for success or warnings alone and `3` for failed error checks. A passing check can show `✓` with `level: "warn"` in JSON. With `--plain`, `OK`, `!` and `X` replace `✓`, `⚠` and `✖`.

Useful flags:

- `mental doctor --fix` updates global git ignores, refreshes home skills and rules, and creates `~/.mental`. It can remove old Balakit files in your home and current folders and redact credential patterns and rewrite old links in the active store. It does not install project copies, enable optional features, upgrade packages or run `mental-repair`.
- `mental doctor --fix-ignore` requests only the global git ignore repair.
- `mental doctor --apply` can add tags and links and mark records as superseded. Review the decision model's proposals with `mental doctor` first.
- `mental doctor --days <N>` sets the stale threshold (default 14 days). `--limit <N>` caps the model's link scan at 1 to 200 files (default 10).
- `mental doctor --offline` skips decision-model requests.
- `mental doctor --json` prints `data.checks[]` and `data.optionals[]`.

Doctor queries the Claude Code and Copilot CLIs but cannot prove that a host loads the skill or executes a hook. The plugin and panel checks appear only when the host reports an enabled Mental plugin. Doctor has no checks for VS Code, Kiro, T3 Code, Copilot rules or Antigravity rules.

| Check | Level | Cause | Fix |
| --- | --- | --- | --- |
| `home` | Error | No home directory available | Set `HOME` or `USERPROFILE` |
| `git` | Error | Git is not on `PATH` | Install Git |
| `fix-ignore` | Error | Global git ignore write failed | Check Git and `core.excludesfile` |
| `where` | Error | Project resolution failed | Follow the printed message |
| `local-ignore` | Error | Local `.mental/` is not gitignored | `mental doctor --fix-ignore` |
| `index` | Warn (passes) | Search index not built yet | Nothing, or `mental reindex` |
| `bindings` | Error | Cannot load `~/.mental/bindings.json` | Check permissions and repair the file |
| `bindings-conflict` | Warn | Cloud sync conflict copy of `bindings.json` | Stop folder sync on `~/.mental` |
| `config` | Warn | Cannot read `~/.mental/config.json` as a settings object | Check permissions and syntax |
| `legacy-import` | Warn (passes) | Old `./.mental/` awaits or finished import | Keep the original until you verify all records |
| `store-local` | Warn (passes) | Clone uses an opted-in `./.mental/` | Information only |
| `mental-dir` | Warn (passes) | `MENTAL_DIR` or `--dir` active | Information only |
| `cli-shadow` | Error or Warn | Legacy launcher in `~/.local/bin`; error if it can resolve to `cli.mjs` | `mental-repair` (`mental-repair.cmd`) |
| `cli-shadow-unknown` | Warn (passes) | Unrecognized launcher in `~/.local/bin` | Inspect path yourself |
| `update` | Warn | Newer CLI version on npm | `npm i -g @balacode/mental` |
| `skills-version` | Warn | Installed skill copy is older than CLI | `mental install` |
| `claude-plugin` | Warn | Claude Code plugin lags behind CLI | Update plugin in Claude Code |
| `claude-panel` | Warn | Claude Code version below 2.1.287 | `claude update` |
| `copilot-plugin` | Warn | Copilot plugin lags behind CLI | Update plugin in Copilot CLI |
| `skills` | Error | No Mental skill copy in any user folder | `mental install` |
| `rule-claude-md` | Error | Missing block in `~/.claude/CLAUDE.md` | `mental doctor --fix` |
| `rule-claude-rules` | Error | Missing or invalid `~/.claude/rules/mental.md` | `mental doctor --fix` |
| `rule-claude-profile` | Error | Extra Claude profile lacks skill, rule or managed block | `mental doctor --fix` |
| `rule-codex` | Error | Missing block in `~/.codex/AGENTS.md` | `mental doctor --fix` |
| `rule-codex-override` | Warn | `~/.codex/AGENTS.override.md` exists, even if empty | Copy block if you use the override |
| `rule-opencode` | Error or Warn | Error if `AGENTS.md` lacks the block; warning if using the Claude fallback instead | `mental doctor --fix` if the block is missing |
| `rule-opencode-fallback` | Warn | Claude fallback disabled, no OpenCode `AGENTS.md` | Create `AGENTS.md`, run `mental install` |
| `rule-cursor-global` | Error or Warn | Error if neither rule works; warning if both plugin and home rules exist | `mental doctor --fix` |
| `rule-cursor-project` | Warn | No `.cursor/rules/mental.mdc` in repository | `mental install --project` (optional) |
| `legacy-balakit` | Warn | Old Balakit copies of Mental present | `mental install` or `mental doctor --fix` |
| `hosts` | Warn | No skill in any checked path for a detected host | `mental install` |
| `track-skill-drift` | Warn (passes) | Track skill present in some but not all target folders | `mental install` |
| `track-skill-version` | Warn (passes) | Track skill copy is older than CLI | `mental install` |
| `hooks` | Warn | Enabled hooks are out of date; a missing Cursor hook can escape detection | `mental hooks on` |
| `mcp` | Warn | Enabled MCP entry missing from Cursor or Claude | `mental option mcp on` |
| `trailer` | Warn | Enabled commit trailer hook missing | `mental option trailer on` |
| `stale-attention` | Warn | Open or later attention item at least `--days` old | Resolve or update item |
| `stale-decision` | Warn | Open or deferred decision at least `--days` old | Decide or update decision |
| `untagged` | Warn | Record has no topic tag | Update decisions or attention with `--tag`; use [`mental retag`](cli/lookup.md#retag) for notes |
| `decision-budget` | Warn | More than 7 open or deferred decisions | Close settled decisions |
| `expired` | Warn | A note or decision is past its `--until` date | Extend the date, or mark the record with `supersede` or `obsolete` |
| `links` | Warn | Links between records in the old form, which only Mental can open | `mental doctor --fix` |
| `secrets` | Warn | Record matches a credential shape | Rotate secret, then `mental doctor --fix` |
| `jev` | Warn or Info | Model request failed, or status of model checks | Follow the reported reason |
| `jev-stale` | Warn | Stale items may be resolved or obsolete | Review before closing |
| `jev-decisions` | Warn | Decisions may conflict or overlap | Compare the pair |
| `jev-handoff` | Warn | Missing or unclear resume step | Write a precise next step |
| `jev-secrets` | Warn | Model flagged possible secrets or private data | Review the files and rotate exposed keys |
| `jev-repair` | Warn or Info | Tag, link or supersede proposals, repair status or invalid options | Review proposals before `mental doctor --apply` |
| `time-git` | Error | Git tracks `time.sqlite`, `time.sqlite-wal` or `time.sqlite-shm` | Remove each from the index and fix ignores |
| `time-leftover` | Error | An unmarked `.mental/` contains `time.sqlite` and Git does not ignore the folder | `mental doctor --fix-ignore` |
| `time-running` | Warn or Info | Warning for stale clocks, information for other running clocks | `mental track stop --id <id>` if stale |
| `time-unclocked` | Warn | Track on, journal activity today, no running clock or clock stopped today | Start a clock for future work |
| `time-orphan` | Warn (passes) | Orphan `projects/*/time.sqlite` leftover | Information only |
| `network` | Info | Lists features allowed to contact network | Information only |
| `sync` | Warn | Sync paused, changes held, quota exceeded, repeated failures or an error that needs your help | See [Sync problems](pro/troubleshooting.md) |
