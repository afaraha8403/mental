# Configuration and environment variables

Mental runs with every optional feature turned off until you turn it on. This page documents `mental option`, `~/.mental/config.json`, environment variables, and global flags.

## Turn optional features on and off

Run `mental option` to see each feature and its state for the current project. Before setup, the output looks like this:

```bash
mental option
```

```text
optionals (consent required — do not enable unless the user named the feature this turn):
  hooks    off  user    mental option hooks on  [new]
         session-start loads mental status --json; while Track is on, activity hooks add prompt/tool/stop events to a running clock; does not clock
  mcp      off  user    mental option mcp on  [new]
         PATH mental serve for clients that cannot shell the CLI
  track    off  bundle  mental option track on  [new]
         ledger accepts rows; recording starts with mental track start
  trailer  off  bundle  mental option trailer on  [new]
         prepare-commit-msg adds a Mental-Decision trailer (id and path only)
  track-billable wall  bundle  mental option track-billable active|wall
         billable time at stop: wall (default) or your own active time when hooks measured it (never unattended agent runtime)
  failures off  user    mental option failures on  [new]
         with hooks on, remembers which shell commands fail the same way in several Claude Code sessions, so they can become a note; one redacted error line each, on this computer only
  decide   off  user    mental option decide key <KEY>  [new]
         decision model (TypeSafe Jev, OpenAI Decisions, Cloudflare Clef): fuzzy search, similar-to hints, retag, link suggestions, doctor checks
```

| Feature | Scope | Enable command | What it enables |
| --- | --- | --- | --- |
| `hooks` | User | `mental option hooks on` | Session-start summary and Track activity hooks in supported hosts |
| `mcp` | User | `mental option mcp on` | Registers `mental serve` in MCP-only hosts |
| `track` | Project | `mental option track on` | Turns on `time.sqlite` hour tracking for this project |
| `track-billable` | Project | `mental option track-billable active` | Sets stopped-clock billable time to `active` or `wall` (default `wall`) |
| `trailer` | Project | `mental option trailer on` | Installs a `prepare-commit-msg` git hook that adds a `Mental-Decision` trailer |
| `failures` | User | `mental option failures on` | With hooks on, [remembers shell commands that keep failing](agents/hooks.md#remember-failures-that-come-back) in Claude Code |
| `decide` | User | `mental option decide on` | Enables the decision model after you save a provider key |

Key rules when toggling options:

- To set `track`, `track-billable`, or `trailer` for one project, you need an existing binding. Run `mental status` or write one record in the repository first.
- Add `--all` to a project-scoped option (such as `mental option track on --all`) to set the default for all projects and clear opposite per-project overrides.
- `trailer --all` changes the default, but Mental installs or removes the git hook only in the current repository.
- `hooks`, `mcp` and `failures` apply to your user account on this computer. Passing `--this` fails with exit code `2`.
- `mental option track off` checks for running clocks only in the current project, even with `--all`. Stop or discard clocks in each affected project first.
- `mental option hooks on` and `mental option mcp on` save `on` even when a host JSON file cannot be parsed. Run `mental hooks on` if you want a parse error to fail before changing saved state.

## Configure a decision model

Mental never calls an external decision model until you save a provider key in your terminal. Keys cannot be set over MCP or read from environment variables.

| Provider | Default model | Required setup | Example |
| --- | --- | --- | --- |
| `typesafe` | `jev-latest` | API key | `printf '%s' "$KEY" \| mental option decide key -` |
| `openai` | `gpt-6-luna` | API key | `printf '%s' "$KEY" \| mental option decide key - --provider openai` |
| `cloudflare` | `clef` (also supports `clef-flash`) | API key and account ID | `mental option decide account <ID> --provider cloudflare` |
| `custom` | `default` | API key and endpoint URL | `mental option decide url https://example.com/v1/decide --provider custom` |

Common `mental option decide` commands:

```bash
mental option decide
printf '%s' "$KEY" | mental option decide key - --provider typesafe
mental option decide fallback openai
mental option decide budget 50000
mental option decide personal off
mental option decide off
mental option decide key clear --provider typesafe
```

Use `mental option decide model <name>` to override a provider's default model. Add `--provider <name>` to target another provider. Run `mental option decide budget off` to clear the daily input-token limit.

> [!WARNING]
> Mental can send personal records by default. Run `mental option decide personal off` to keep them on this computer. Mental removes common credential shapes and `.env` values from every request, but it cannot recognize every secret.

See [Decision models](decide.md) for what each command sends and returns.

## How config.json works

Mental saves options and provider keys in plaintext inside `~/.mental/config.json` (mode `0600` on POSIX). On Windows, `0o600` is a no-op, so Mental relies on your user profile's NTFS permissions and attempts to restrict access to your account. `mental backup` and Mental Pro sync exclude this file.

```json
{
  "version": 1,
  "features": {
    "hooks": { "default": "off", "on": [], "off": [] },
    "mcp": { "default": "off", "on": [], "off": [] },
    "track": { "default": "off", "on": ["84e41f85-69ba-40d9-909c-540a643d4aa4"], "off": [] },
    "trailer": { "default": "off", "on": [], "off": [] },
    "track-billable": { "default": "off", "on": [], "off": [] },
    "failures": { "default": "off", "on": [], "off": [] }
  },
  "seenOptionals": ["track"],
  "decide": {
    "provider": "typesafe",
    "enabled": true,
    "dailyTokens": null,
    "personal": true,
    "fallback": null,
    "providers": {}
  }
}
```

For every feature in `features`, Mental resolves state in this order:

1. Start with `default` (`"on"` or `"off"`).
2. If the current project UUID is in `on`, switch to enabled.
3. If the current project UUID is in `off`, switch to disabled (`off` wins over `on`).

`track-billable` uses `"off"` for `wall` (the default) and `"on"` for `active`. `decide.enabled` defaults to `true`, yet Mental sends no decision-model requests until `providers` holds an API key.

If `~/.mental/config.json` contains invalid JSON, Mental treats optional features as off. `mental doctor` warns you, and `mental option` refuses changes with `config`. Repair the file to keep your settings and keys.

## Environment variables

| Variable | Values | Effect |
| --- | --- | --- |
| `MENTAL_DIR` | Directory path | Overrides the active bundle folder (same as `--dir`) |
| `MENTAL_ASCII` | `1`, `true`, `yes` | Replaces emoji with ASCII labels such as `[mental]` |
| `NO_COLOR` | Any non-empty value | Disables color and emoji (same as `--plain`) |
| `TERM` | `dumb` | Disables color and emoji (same as `--plain`) |
| `MENTAL_NO_HINTS` | `1` | Hides periodic decision-model setup reminders |
| `MENTAL_JEV_TIMEOUT_MS` | Milliseconds (default `4000`) | Sets the request timeout for decision-model calls |
| `MENTAL_SKIP_UPDATE_CHECK` | `1` | Disables the npm update check |
| `MENTAL_AUTO_SETUP` | `off` | Stops new CLI versions from auto-refreshing installed skills and rules |
| `MENTAL_PRO_BACKGROUND` | `0` | Disables automatic background Mental Pro sync after commands |
| `XDG_CACHE_HOME` | Directory path | Sets the cache directory root (default `~/.cache`) |
| `HOME`, `USERPROFILE` | Directory path | Locates `~/.mental/`; if unset without `MENTAL_DIR`, writes exit `1` |

## Global flags

Every `mental` command accepts these flags before or after the subcommand name:

| Flag | Effect | Notes |
| --- | --- | --- |
| `--json` | Prints a JSON result for most commands | Help, version, completions, hooks, and MCP have their own output formats |
| `--dir <path>` | Targets an explicit bundle directory | Overrides `MENTAL_DIR` and repository detection |
| `-h`, `--help` | Prints help text and exits `0` | Pass after a subcommand for command-specific help |
| `-v`, `--version` | Prints the CLI version and exits `0` | Works with or without a subcommand |
| `--plain`, `--no-color` | Prints plain labels instead of emoji and color | `NO_COLOR=1` does the same for every command |

See [CLI commands](cli.md) and [JSON and exit codes](json.md).
