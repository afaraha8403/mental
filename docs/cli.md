# Mental CLI

This page covers CLI behavior shared across every `mental` command: global flags, pipes, shell completion, update checks, and exit codes. Each command has its own syntax, flags, and examples on the six pages below.

## Command pages

| Page | Commands |
| --- | --- |
| [Daily commands](cli/daily.md) | `heartbeat`, `park`, `handoff`, `decide`, `attention`, `search`, `brief` |
| [Lookup commands](cli/lookup.md) | `why`, `where`, `status`, `pulse`, `list`, `show`, `relink`, `extract`, `retag`, `schema` |
| [Write commands](cli/write.md) | `journal`, `note`, `supersede`, `obsolete`, `move`, `trailer` |
| [Identity and backup commands](cli/identity.md) | `local`, `remap`, `split`, `new`, `link`, `backup`, `restore`, `import` |
| [Setup and maintenance commands](cli/setup.md) | `install`, `uninstall`, `option`, `track`, `hooks`, `serve`, `dashboard`, `doctor`, `reindex`, `completion` |
| [Mental Pro commands](cli/pro.md) | `login`, `logout`, `sync`, `project`, `pro`, `profile`, `team`, `focus` |

## Running mental with no arguments

In an interactive terminal, plain `mental` runs [`mental heartbeat`](cli/daily.md#heartbeat).

When piped or run without a terminal, plain `mental` prints full help and exits with code `2`. In scripts and agent tools, pass `mental heartbeat` or `mental --json` instead. Passing `--json` with no command runs `heartbeat` even without a terminal.

## Help and version

| Command | What it prints |
| --- | --- |
| `mental -h` | Daily commands and short help |
| `mental --help` | Every command grouped by area |
| `mental <command> --help` | Usage, flags, and examples for one command |
| `mental -v` or `mental --version` | Installed Mental version |

You can also put `help` before the command name. Help commands exit with code `0`. Asking for help on an unknown command exits with code `1`.

```bash
mental -h
```

```text
mental — local-first OKF continuity

Daily:
  heartbeat              Cheap in-repo reload: resume, last outcome, git, hops, residue (Needs eyes / In the air / Later), unsettled + settled.
  park                   Encode at an interruption (default title Parked).
  handoff                Planned close: journal then heartbeat.
  decide                 Create or update a decision.
  attention              Create or update residue still in the air.
  search                 Query notes/journal/decisions/attention (sqlite or scan).

  mental --help              all commands
  mental <command> --help    one command (examples first)
  --json                     agents (same envelope every time)

TTY: no args = one-shot heartbeat. Non-TTY: pass --json or a command.
```

## Global flags

Global flags work before or after the command name. Both `--flag value` and `--flag=value` work. Put `--` before positional arguments that start with `-`.

| Flag | What it does |
| --- | --- |
| `--json` | Print a result as one UTF-8 JSON object with `ok` and `data` or `error`. |
| `--dir <path>` | Use an existing folder for commands that resolve the active project. |
| `--plain` or `--no-color` | Request plain labels such as `[mental]` instead of emoji. |
| `-h`, `--help` | Print help and exit. |
| `-v`, `--version` | Print the installed version and exit. |

`--dir <path>` overrides `MENTAL_DIR`, a repository-local `./.mental` folder, git repository bindings, and the personal folder under `~/.mental`. See [Repositories and clones](identity.md) for how Mental resolves a repository.

Some commands, including `note` and `show`, still print emoji with `--plain` or `--no-color`. Set `MENTAL_ASCII=1`, `TERM=dumb`, or a non-empty `NO_COLOR` to get the plain labels shown here. See [Settings and variables](config.md).

## Standard output, errors, and pipes

Command output goes to `stdout`. Errors, their hints, and `warning:` lines go to `stderr`. An update notice can follow successful output on `stdout`.

With `--json`, both results and errors go to `stdout`. Warnings appear in the JSON `warnings` array and on `stderr`. Help, version, and completion scripts stay in plain text. `mental serve` uses JSON-RPC. See [JSON and exit codes](json.md) for the response envelope and error codes.

## Shell completion

Run `mental completion bash`, `mental completion zsh`, or `mental completion fish` to print a completion script on `stdout`. Completion fills in command names only, not flags. See [`mental completion`](cli/setup.md#completion) for shell setup lines.

## Update checks

Mental checks npm for newer versions of `@balacode/mental` and caches the result on this computer. It rechecks after 24 hours when current, after 7 days when already behind, and waits 15 minutes after a failed check.

An update notice prints at most once per day, even when you pipe the output. Each JSON envelope includes `update` while Mental knows about a newer version. A failed check does not stop the command. Set `MENTAL_SKIP_UPDATE_CHECK=1` to turn update checks off.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Success. Also returned for zero search hits, empty lists, `doctor` with warnings only, and `sync` with held items or quota warnings. |
| `1` | Runtime or data error: missing file, unknown command, duplicate note filename, busy lock, or repository identity conflict. |
| `2` | Usage error: missing or unknown flag, plain `mental` without a terminal and without `--json`, ambiguous Mental Pro project, or missing confirmation. |
| `3` | `mental doctor` found at least one error-level problem. |
| `4` | Certain unhandled I/O errors under `--json`, such as a full disk, or a failed skill or rule write in `mental install`. |

See [JSON and exit codes](json.md) for the structured `error.code` values returned under `--json`.
