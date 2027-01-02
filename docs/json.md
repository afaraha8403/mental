# JSON output and exit codes

Use `--json` so scripts and agents can parse command results without scraping terminal text. This page documents the response envelope, exit codes, error codes, paging, field selection, and stability guarantees.

## Response envelope

Most commands with `--json` write one UTF-8 JSON object followed by a newline to stdout. Help, version, and shell completions still print text. `mental serve` and host hooks use their own protocols.

Mental also prints envelope warnings to stderr as `warning:` lines, so parse stdout only.

Success responses set `ok` to `true` and return command data in `data`. This example exits `0`:

```bash
mental heartbeat --json --fields id,mode,handoff,attentionCount,openDecisionCount
```

```json
{
  "ok": true,
  "data": {
    "id": "84e41f85-69ba-40d9-909c-540a643d4aa4",
    "mode": "home",
    "handoff": {
      "resume": "Add the idempotency key to POST /charges, then run the checkout tests",
      "outcome": "Add idempotency key to checkout",
      "file": "journal/2026-12-26.md",
      "when": { "date": "2026-12-26", "time": "15:49" },
      "against": "src/checkout.js",
      "via": "cli",
      "heading": "15:49 — Add idempotency key to checkout",
      "resumeInLast": true,
      "explicitTeam": false
    },
    "attentionCount": 1,
    "openDecisionCount": 0
  }
}
```

Error responses set `ok` to `false` and return an `error` object with `code`, `message`, and an optional `hint`. This missing file gives exit code `1`:

```bash
mental show attention/does-not-exist.md --json
```

```json
{
  "ok": false,
  "error": {
    "code": "not-found",
    "message": "no such file: attention/does-not-exist.md"
  }
}
```

Omitting `--resume` on `park` gives exit code `2` and `code: "usage"`:

```bash
mental park --json
```

```json
{
  "ok": false,
  "error": {
    "code": "usage",
    "message": "mental park requires --resume"
  }
}
```

Three optional top-level keys can appear alongside `ok`:

| Field | Present when | Shape |
| --- | --- | --- |
| `data` on error | A failing command still returns diagnostics, such as `mental doctor --json` | Command-specific object |
| `warnings` | The command succeeded or failed with non-fatal warnings | Array of strings |
| `update` | A newer npm version is cached locally | `{ current, latest, hint }` |

An `error` object can also include `path` on I/O errors or `review` when a time export needs customer wording.

## Exit codes

| Code | Meaning | Examples |
| --- | --- | --- |
| `0` | Success | Empty `search` or `list`, `doctor` with warnings only, `sync` with held records |
| `1` | Runtime, lookup, or write failure | Missing file, unknown command, lock timeout, secret detected, write `EACCES` |
| `2` | Usage or flag failure | Unknown flag, missing required flag, bare `mental` without a TTY or `--json` |
| `3` | Health check failed | `mental doctor` found at least one error-level issue (`doctor-failed`) |
| `4` | Certain unhandled I/O errors or partial install | `status --json` cannot write its snapshot, `install` fails to write a destination |

> [!NOTE]
> Record commands such as `journal` catch write errors and exit `1`. The same permission error can exit `4` under `status --json`. Check `ok === false` and `error.code` instead of assuming all I/O failures exit `4`.

A few commands also exit `1` instead of `2` for invalid option values, including `brief`, `supersede`, `obsolete`, `extract`, `retag --limit`, and `--project` on writes.

## Error codes and caller actions

Compare system I/O error codes case-insensitively because caught write errors emit uppercase codes (`EACCES`) while unhandled `--json` throws emit lowercase codes (`eacces`).

### Core error codes

| `error.code` | Cause | What your caller should do |
| --- | --- | --- |
| `usage` | Missing required flag or invalid argument | Fix the arguments; check `mental schema <command>` |
| `unknown-flag` | Unrecognized option name | Read `error.hint` for legal flags on that command |
| `unknown-command` | Unrecognized subcommand name | Check `mental schema` for legal command names |
| `not-found` | Missing record, section, or project | Stop or prompt the user; check `mental list` |
| `exists` | Target note, decision, or attention file exists | Pick a new title or update the existing record |
| `path` | Invalid record path, such as one containing `..` | Pass a bundle-relative path like `notes/api.md` |
| `personal-slice` | `retag`, `relink` or `extract` cannot send personal data with `personal off` | Run inside a project bundle |
| `env-dir-missing` | `--dir` or `MENTAL_DIR` is not a directory | Create the directory or fix the path |
| `no-home` | `HOME` and `USERPROFILE` are unset | Set `HOME` |
| `not-git` | Repository command ran outside git | Run inside a git repository |
| `not-ignored` | `./.mental` is not gitignored | Run `mental doctor --fix-ignore`, then retry |
| `no-id` | `reindex` needs a project UUID | Run `mental status` in the repository, then retry there |
| `bindings`, `config` | Mental cannot use the bindings or settings file | Run `mental doctor` and repair the file without deleting project links or keys |
| `ambiguous-origin`, `ambiguous-path` | Multiple projects match this clone | Stop and ask the user to run `mental remap --to <id>` |
| `fork` | Remote `upstream` matches an existing project | Ask before linking with `mental remap --from <id>` or [splitting the fork](identity.md#fork-of-a-repository) |
| `ambiguous` | Several projects match the git origin of an imported pack | Run `mental import` inside the clone that must get the records |
| `unknown-id` | Project ID is not in `bindings.json` | Pass the full UUID from `mental remap` |
| `lock`, `busy` | Another process holds the file or database lock | Back off and retry once |
| `secrets` | Share or import contains credential-shaped text | Remove credentials before sharing or importing |
| `doctor-failed` | `mental doctor` found error-level problems | Inspect `data` and surface fixes to the user |
| `port`, `index`, `read`, `write` | Dashboard port in use, index error, or file access failure | Free the port, run `mental reindex`, or check file access |
| `eacces`, `erofs`, `eperm`, `enospc`, `enotdir`, `eio` | Filesystem permission, path, or disk error | Check the target path, permissions, and disk space |

### Optional feature and Mental Pro error codes

| `error.code` | Cause | What your caller should do |
| --- | --- | --- |
| `jev-off` | `--apply` of `relink`, `retag` or `extract` needs a configured decision model | Make a plan without `--apply`, judge it, and run `mental apply` |
| `needs-customer-copy` | A stopped interval lacks a distinct customer title or a customer body | Amend the entries in `error.review.interval_ids` |
| `sqlite` | Track cannot load `node:sqlite` | Use a Node build with SQLite support |
| `hooks-parse`, `mcp-parse` | Host JSON config file could not be parsed | Ask the user to repair the host config file |
| `not-logged-in`, `unauthorized` | No signed-in profile, or the server rejected the token | Ask the user to run `mental login` |
| `bad-credentials` | Mental could not save the login | Check the error message and local file permissions |
| `no-project`, `not-joined` | No local project binding or no team membership | Check `mental where` or ask before running `mental team join` |
| `profile_missing`, `profile_exists` | Named Pro profile is missing or already exists | Check `mental profile list` |
| `device_cloned` | The server detected copied device credentials | Sign in again separately on each computer |
| `pro_required`, `pro_lapsed` | Pro access is unavailable or in its grace period | Check the plan and repository access. Local reads and writes still work. |

A successful journal, park, or handoff can return `data.timer_stop_failed: true`. Check `mental track --json` before retrying the stop. Repeating the write adds another journal entry.

During the Pro grace period, `sync` can succeed with `data.paused.reason` set to `pro_lapsed`. Downloads still work, but uploads pause.

## Page and filter results

`mental search` and `mental list` return up to 50 items per page by default. Use `--limit <n>` and `--offset <n>` to walk pages, or `--all` to fetch every match in one response. This query exits `0`:

```bash
mental search payment --limit 2 --json
```

```json
{
  "ok": true,
  "data": {
    "root": "/home/ada/.mental/projects/84e41f85-69ba-40d9-909c-540a643d4aa4",
    "id": "84e41f85-69ba-40d9-909c-540a643d4aa4",
    "mode": "home",
    "reason": "matched origin github.com/acme/shop at path",
    "gitRoot": "/home/ada/code/shop",
    "imported": null,
    "q": "payment",
    "any": false,
    "backend": "sqlite",
    "hits": [
      {
        "path": "decisions/2026-12-26-use-idempotency-keys-for-payments.md",
        "type": "Decision",
        "title": "Use idempotency keys for payments",
        "description": "Use idempotency keys for payments",
        "status": "decided",
        "kind": "",
        "tags": ["payments"],
        "snippet": "Use idempotency keys for payments\nUse idempotency keys for payments\n# Use idempotency keys for payments\n\nRetry requests reuse the same key so checkout never charges a customer twice.",
        "timestamp": "2026-12-26T20:49:01.366Z",
        "updated": "2026-12-26T20:49:01.366Z",
        "project": "84e41f85-69ba-40d9-909c-540a643d4aa4"
      },
      {
        "path": "notes/the-payment-sandbox-needs-tls-1-2.md",
        "type": "Note",
        "title": "The payment sandbox needs TLS 1.2",
        "description": "The payment sandbox needs TLS 1.2",
        "status": "active",
        "kind": "",
        "tags": ["payments"],
        "snippet": "The payment sandbox needs TLS 1.2\nThe payment sandbox needs TLS 1.2\n# The payment sandbox needs TLS 1.2\n\nOlder test runners fail against the sandbox endpoint unless TLS 1…",
        "timestamp": "2026-12-26T20:49:01.507Z",
        "updated": "2026-12-26T20:49:01.507Z",
        "project": "84e41f85-69ba-40d9-909c-540a643d4aa4"
      }
    ],
    "total": 3,
    "offset": 0,
    "tokens": ["payment"],
    "op": "and",
    "limit": 2,
    "returned": 2,
    "truncated": true,
    "nextOffset": 2,
    "scope": "current",
    "since": null,
    "on": null
  }
}
```

To read all pages without `--all`, loop while `data.truncated` is `true` and pass `data.nextOffset` to `--offset`.

Both `mental search` and `mental list` accept `--type`, `--status`, `--tag`, `--kind`, `--since`, `--on`, `--project`, and `--all-projects`. `mental search` also accepts `--any` to match any query word instead of all query words.

## Fields that appear only when they apply

These fields are absent in most answers. Test that a field exists before you read it.

| Field | Where | Meaning |
| --- | --- | --- |
| `trust` | `search`, `list`, `show`, `confirm` | `confirmed` when a person checked the record, `changed` when its text changed after that |
| `until`, `expired` | `search`, `list`, `show` | Last day a record holds, and `true` when that day has passed |
| `expired`, `failures` | `heartbeat` | `{ count, items }` of records past their date, and of commands that failed the same way in several sessions |
| `partial` | `search` | `true` when no record has every word, so the hits have only some of them |
| `similar` | `decide`, `note`, `attention` | Records with nearly the same title |
| `plan` | `relink`, `retag`, `extract`, `distill` | Items for your agent to judge, then for [`mental apply`](cli/write.md#apply) |

## Pick fields on heartbeat

`mental heartbeat --fields <names>` returns JSON even without `--json`. Omit the value to list the legal names (exit `0`):

```bash
mental heartbeat --json --fields
```

```json
{
  "ok": true,
  "data": {
    "fields": [
      "id", "mode", "git", "gitRoot", "handoff", "against", "attention",
      "openDecisions", "attentionCount", "needYouCount", "freshEyesCount",
      "agingCount", "directionCount", "openDecisionCount", "needsEyes",
      "needsEyesCount", "later", "laterCount", "guardrails", "guardrailCount",
      "hopsToday", "delta", "stale", "expired", "failures", "track", "team", "sync"
    ]
  }
}
```

> [!TIP]
> The current resume string lives inside `handoff.resume`, not at a top-level `resume` key. Request `--fields handoff` when you need the resume text.

## Inspect commands and flags with schema

`mental schema` prints the full catalog of commands, global flags, and subcommand flags as JSON, even without `--json`. Pass a command name to inspect one command (exit `0`):

```bash
mental schema heartbeat
```

```json
{
  "ok": true,
  "data": {
    "command": {
      "name": "heartbeat",
      "group": "Daily",
      "summary": "Cheap in-repo reload: resume, last outcome, git, hops, residue (Needs eyes / In the air / Later), unsettled + settled. No notes. Does not write the pulse watermark.",
      "usage": "mental heartbeat",
      "examples": ["mental heartbeat", "mental heartbeat --json", "mental heartbeat --json --fields handoff,attention"],
      "flags": [
        { "name": "fields", "takesValue": "optional", "required": false, "summary": "JSON field mask (comma-separated). Omit the value to list legal names." },
        { "name": "passive", "takesValue": false, "required": false, "summary": "Do not refresh the Mental Track last_seen ping (for panels that poll)" }
      ],
      "effects": "read_only",
      "rest": null,
      "mcp": true,
      "aliasOf": null
    },
    "globals": [
      { "name": "json", "takesValue": false, "required": false, "summary": "Machine-readable { ok, data } | { ok, error }" },
      { "name": "dir", "takesValue": true, "required": false, "summary": "Override resolve (same as MENTAL_DIR)" },
      { "name": "help", "takesValue": false, "required": false, "summary": "Command help; with no command, full grouped usage" },
      { "name": "version", "takesValue": false, "required": false, "summary": "Print version" },
      { "name": "plain", "takesValue": false, "required": false, "summary": "No emoji, no ANSI (same as --no-color)" },
      { "name": "no-color", "takesValue": false, "required": false, "summary": "No ANSI; also honored via NO_COLOR and TERM=dumb" }
    ]
  }
}
```

Use `mental schema` to discover flags rather than parsing `--help`. The third example above currently exits `2` because `resume` is not a field. Use `mental heartbeat --json --fields handoff,attention` instead.

## What your script may rely on

| Rely on | Do not rely on |
| --- | --- |
| Top-level `ok`, success `data`, failure `error.code` and `error.message` | A hint on every error, terminal formatting, alignment, or emoji |
| Exit codes `0` through `4` | `--help` prose wording |
| `mental schema` for command and flag discovery | Cache SQLite schemas or cache filenames |
| Additive fields inside `data` (ignore unknown keys) | Local dashboard HTTP endpoints |

See [CLI commands](cli.md) for every subcommand and [How agents use Mental](agents.md) for agent integration patterns.
