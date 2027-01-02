# Setup and maintenance commands

These commands install Mental, toggle optional features, run Mental Track, and wire hooks or MCP. They also open the dashboard, check health, rebuild the index, and print shell completions. See [CLI commands](../cli.md) for global flags and exit codes.

## install

Install Mental skills, rules, `~/.mental` folders, and global git ignores on this computer. Most commands run home setup automatically after installation or an upgrade. Use `mental install` to repeat it.

<!-- cli:install -->
```text
mental install
```

| Flag | What it does |
| --- | --- |
| `--project` | Write the skill and rule into the current folder only, for a team or a cloud agent |
| `--force` | Copy the skill again even when the version matches |
| `--hooks` | Also turn hooks on |
| `--mcp` | Also turn the MCP server on |
| `--track` | Also turn time tracking on for this project |
| `--claude-dir <value>` | Additional Claude Code profile directory (repeatable; remembered in ~/.mental/claude-profiles.json) |
<!-- /cli -->

```bash
mental install
```

```text
[mental] installed skill + rule (11 paths)
~/.mental skeleton: /home/ada/.mental
git ignores .mental/ everywhere (/home/ada/.config/git/ignore)
optionals (consent required — do not enable unless the user named the feature this turn):
  hooks    off  user    mental option hooks on  [new]
…
```

- `--project` writes skills and rules into the current working directory (not the git root) and ignores `--hooks`, `--mcp`, and `--track`.
- `--hooks` can report hooks enabled even when writing a host file fails. Run [`mental hooks on`](#hooks) to verify host wiring.
- Failed skill or rule writes exit with code `4`. This does not cover failures to configure hooks or MCP.

See [Install and upgrade](../install.md) and [How agents use Mental](../agents.md).

## uninstall

Remove Mental skills, rules, host hooks, and MCP settings from this computer. Also remove the commit trailer hook in the current repository.

<!-- cli:uninstall -->
```text
mental uninstall
```

| Flag | What it does |
| --- | --- |
| `--delete-data` | Also delete ~/.mental with every record (requires `--confirm` DELETE) |
| `--confirm <value>` | Must be DELETE with `--delete-data` |
| `--project` | Remove only the copies in the current folder |
| `--claude-dir <value>` | Additional Claude Code profile directory (repeatable; remembered in ~/.mental/claude-profiles.json) |
<!-- /cli -->

```bash
mental uninstall
```

```text
removed 19 skill/rule path(s)
OKF left in place (~/.mental)
```

- Keeps `~/.mental` records, Mental Track hours, global git ignores, the npm package, host plugins, and `~/.mental/config.json` options. A later `mental install` re-enables hooks or MCP if those options stayed on.
- Removes the commit trailer hook in the current repository only.
- `--delete-data --confirm DELETE` permanently deletes `~/.mental`, not folders outside it. `--project` limits removal to project copies and the repository's trailer hook.
- Run `npm rm -g @balacode/mental` afterward to remove the CLI itself.

See [Install and upgrade](../install.md).

## option

View or toggle Mental's optional features. Every optional feature starts off until you turn it on.

<!-- cli:option -->
```text
mental option [track|mcp|hooks|trailer|failures] on|off
mental option track-billable active|wall
mental option decide [key <KEY> [--provider P]|key -|key clear|provider <P>|url <U>|model <M>|account <ID>|on|off|budget <tokens/day>|personal on|off|fallback <P|off>]
```

| Flag | What it does |
| --- | --- |
| `--all` | Set a project option for every project |
| `--this` | Set a project option for this project only (the default) |
| `--provider <value>` | decide: provider the key/url/model/account applies to (typesafe \| openai \| cloudflare \| custom) |
| `--claude-dir <value>` | Additional Claude Code profile directory (repeatable; remembered in ~/.mental/claude-profiles.json) |
<!-- /cli -->

```bash
mental option
```

```text
optionals (consent required — do not enable unless the user named the feature this turn):
  hooks    off  user    mental option hooks on
         session-start loads mental status --json; while Track is on, activity hooks add prompt/tool/stop events to a running clock; does not clock
  mcp      off  user    mental option mcp on
         PATH mental serve for clients that cannot shell the CLI
  track    off  bundle  mental option track on
         ledger accepts rows; recording starts with mental track start
  trailer  off  bundle  mental option trailer on
         prepare-commit-msg adds a Mental-Decision trailer (id and path only)
  track-billable wall  bundle  mental option track-billable active|wall
         billable time at stop: wall (default) or your own active time when hooks measured it (never unattended agent runtime)
  failures off  user    mental option failures on
         with hooks on, remembers which shell commands fail the same way in several Claude Code sessions, so they can become a note; one redacted error line each, on this computer only
  decide   off  user    mental option decide key <KEY>  [new]
         decision model (TypeSafe Jev, OpenAI Decisions, Cloudflare Clef): fuzzy search, similar-to hints, retag, link suggestions, doctor checks
```

- `hooks`, `mcp`, `failures`, and `decide` apply to this computer. `hooks`, `mcp`, and `failures` reject `--this` with exit code `2`. `decide` ignores it.
- `track`, `track-billable`, and `trailer` apply per project. Run them inside a bound project or pass `--all`.
- `hooks on` and `mcp on` still save the option as on if a corrupt host settings file fails to write.
- `mental option decide personal off` keeps your personal records away from the model in every command.
- Keep secrets out of titles and bodies. Mental removes common credential shapes and `.env` values from each request, but not every secret has a known shape.

See [Settings and variables](../config.md) and [Decision models](../decide.md).

## track

Start, stop, inspect, amend, report, and export optional work clocks in Mental Track. Turn Track on first with `mental option track on`.

<!-- cli:track -->
```text
mental track [glance|start|stop|focus|discard|amend|report|export]
```

| Flag | What it does |
| --- | --- |
| `--title-internal <value>` | Private title |
| `--title-external <value>` | Title for the client |
| `--body-internal <value>` | Private detail |
| `--body-external <value>` | Detail for the client |
| `--project-name <value>` | Name of the client or project in reports and exports |
| `--task <value>` | start: id of the task that the new clock belongs to |
| `--id <value>` | Which clock or entry (from mental track `--json`) |
| `--billable <value>` | h:mm or suggested (last_seen elapsed); defaults to wall |
| `--user <value>` | Alias of `--billable` |
| `--since <value>` | report, export: from this day (YYYY-MM-DD) |
| `--until <value>` | report, export: up to this day (YYYY-MM-DD) |
| `--out <value>` | export: file to write, outside any git worktree |
| `--project <value>` | report, export: only entries with this `--project-name` |
| `--started <value>` | start: an earlier start time in ISO-8601. Interactive terminal only |
| `--format <value>` | export: file format (default csv). One of `csv`, `md`. |
| `--all` | stop: every running clock. report, export: every project |
| `--new` | Start another clock; default start is ensure-running |
| `--history` | Glance: include nested tasks[] history (large; default omits it) |
| `--external` | export: only the columns for the client |
| `--accept-stale` | No-op; kept so non-TTY stop can pass it |
| `--via <value>` | Short client token (cursor, claude-code, copilot, codex, opencode, antigravity, mcp, cli). Not a session id. |
| `--against <value>` | Repo-relative plan path (no ..) |
<!-- /cli -->

```bash
mental track start --title-internal "Investigate double charge" --project-name "acme/shop"
mental track stop
```

```text
[note] started Investigate double charge
[note] stopped Investigate double charge
```

```bash
mental track report
```

```text
wall 0:00  billable 0:00
```

- This example stops within a minute. A `--billable` override cannot exceed wall time.
- You cannot turn Track off while a clock runs in the project, also not when it runs in another clone or in the home copy. The error names the command that stops it.
- Default `mental track` shows at most 7 running clocks and 20 stopped clocks from today.
- `track start` can resume a clock that started today up to 12 hours ago. This includes idle time and ignores `--project-name`, `--against`, and `--via`. Pass `--new` to start a separate clock.
- `track start --started` works only in an interactive terminal without `--json`.
- `track stop` closes a stale clock at its last recorded activity. `track discard` has no undo.
- `track amend --id <id>` refuses `--billable suggested`.
- `track report` counts running clocks in wall time only and counts overlapping clocks separately.
- `track export --external` requires a customer title and body. The title must differ from the internal title. `--out` must point outside any git worktree and overwrites existing files.

See [Track your time](../track.md) and [Time tracking reference](../track-reference.md).

## hooks

Turn host lifecycle hooks on or off for this computer. The installed hooks run `hooks session-start` and `hooks activity`. You do not need them.

<!-- cli:hooks -->
```text
mental hooks on|off
mental hooks session-start [claude-code|cursor]
mental hooks activity <claude-code|cursor|copilot|opencode|antigravity> <prompt|notify|tool|subagent_start|subagent_end|stop>
mental hooks failure claude-code
```

| Flag | What it does |
| --- | --- |
| `--claude-dir <value>` | Additional Claude Code profile directory (repeatable; remembered in ~/.mental/claude-profiles.json) |
<!-- /cli -->

```bash
mental hooks on
```

```text
hooks on: /home/ada/.cursor/hooks.json, /home/ada/.claude/settings.json
```

- `hooks on` and `hooks off` apply to this computer only (no `--this` flag).
- Session-start hooks wire Cursor and Claude Code, cap injected output at 4,000 characters, and omit `later` attention items.
- The failure hook requires hooks and the option `failures`. It works in Claude Code only.
- Activity hooks require both hooks and Mental Track. They support Cursor, Claude Code, Copilot, Antigravity, and OpenCode.

See [Hooks](../agents/hooks.md).

## serve

Start the local stdio MCP server so MCP-capable clients can read and write Mental records without shelling out.

<!-- cli:serve -->
```text
mental serve
```
<!-- /cli -->

```bash
mental serve
```

`mental serve` waits for JSON-RPC messages on `stdin` and writes responses to `stdout`. It prints nothing until an MCP client connects.

- Exposes 18 tools over `stdio` with no resources, no prompts, no network port, and no first-run setup.
- Resolves the active project from the process starting directory.
- `mental option mcp on` configures Cursor and Claude Code. It also configures Codex and T3 Code if their folders exist. Claude Desktop, VS Code, Copilot, OpenCode, and Antigravity need manual configuration.
- Refuses setting decision-model keys and refuses `track start --started` over MCP.

See [MCP server](../agents/mcp.md).

## dashboard

Start the local read-only web dashboard on `127.0.0.1` and open it in your browser.

<!-- cli:dashboard -->
```text
mental dashboard
```

| Flag | What it does |
| --- | --- |
| `--port <value>` | Loopback port (default 3847; busy port falls back unless `--port` is given) |
| `--no-open` | Print the URL; do not open a browser |
| `--idle-exit <value>` | Exit after this many minutes with no requests (for detached launches) |
<!-- /cli -->

```bash
mental dashboard --no-open
```

```text
Mental dashboard http://127.0.0.1:3847/
Ctrl-C to stop.
```

- Read-only. The dashboard never edits project files.
- If port `3847` is busy, Mental picks another open port unless you pass `--port <n>`, in which case a busy port exits with code `1`.
- Pass `--idle-exit <minutes>` for detached launches that stop after idle time.

See [The local dashboard](../dashboard.md).

## doctor

Check your Mental installation, project folders, git ignores, hooks, MCP setup, and optional decision-model health.

<!-- cli:doctor -->
```text
mental doctor [--apply] [--limit N]
```

| Flag | What it does |
| --- | --- |
| `--fix` | Safe repairs only: home install + git excludes. Never `--project` or optionals |
| `--fix-ignore` | Only add the Mental lines to your global git ignore file |
| `--apply` | With a decision model: write the tags and links doctor proposed for historical files (previewed by default) |
| `--limit <value>` | Files to check for links per run (default 10, max 200). Progress carries over between runs |
| `--days <value>` | Stale-residue threshold in days (warn only) |
| `--check-remote` | Opt-in: query api.github.com for PR/issue status on records with `--depends-on` (sends only owner/repo and number; skipped with `--offline`) |
| `--idle` | Fast lock-safe, network-free maintenance pass for scheduled or idle timers (incremental reindex + triage cache refresh) |
| `--offline` | Skip optional network checks (decision model and `--check-remote`; deterministic) |
| `--claude-dir <value>` | Additional Claude Code profile directory (repeatable; remembered in ~/.mental/claude-profiles.json) |
<!-- /cli -->

```bash
mental doctor --offline
```

```text
OK home: /home/ada
OK git: git on PATH
OK where: home /home/ada/.mental/projects/6d454525-790f-4163-8b5c-93fae4d2f7fc
OK index: no sqlite index yet — run mental where or mental reindex
OK bindings: 1 binding(s)
OK skills: skill present in a user agent dir
…
! rule-cursor-project: no project .cursor/rules/mental.mdc — optional for Cloud/CLI; run `mental install --project`
…
[mental] doctor clean
next: mental install --project (optional Cloud/CLI)
…
```

- Exits `0` when clean or when only warnings appear, and `3` when at least one error exists.
- `--fix` repairs home skills, rules, `~/.mental` folders, and global git ignores. It removes old Balakit copies and redacts credential patterns in place. It does not rotate credentials, install project copies, toggle options, update npm packages, or alter host plugins.
- `--offline` skips optional decision-model checks only. The npm version check still runs unless `MENTAL_SKIP_UPDATE_CHECK=1` is set.
- Checks for Claude Code, Codex, and Cursor run even if you do not use those tools.
- `--days` defaults to `14`. `--limit` defaults to `10` (max `200`). Review the model's proposals before using `--apply`. It can add tags and links and mark notes or decisions as superseded.

See [Troubleshooting](../troubleshooting.md).

## reindex

Rebuild the derived local SQLite search index from the project's Markdown files. Run it if search results look stale after manual file edits.

<!-- cli:reindex -->
```text
mental reindex [--idle]
```

| Flag | What it does |
| --- | --- |
| `--idle` | Lock-safe, non-blocking, network-free incremental index, metadata cache, and triage cache refresh |
<!-- /cli -->

```bash
mental reindex
```

```text
[mental] indexed 5 concept(s) → /home/ada/.cache/mental/6d454525-790f-4163-8b5c-93fae4d2f7fc.index-v7.sqlite
```

- `reindex` can create a project binding in a new clone. With `--dir <path>`, it lacks a project UUID and exits with code `1`.

See [Files and format](../files.md) and [Troubleshooting](../troubleshooting.md).

## completion

Print a shell completion script for `bash`, `zsh`, or `fish` on `stdout`.

<!-- cli:completion -->
```text
mental completion bash|zsh|fish
```
<!-- /cli -->

```bash
eval "$(mental completion bash)"
```

```bash
eval "$(mental completion zsh)"
```

```bash
mental completion fish | source
```

- Completes `mental` command names only, not flags.

See [Shell completion](../cli.md#shell-completion).
