# Lookup commands

These commands inspect why code or commits exist, check project bindings, list or read saved records, run optional decision-model helpers, and dump the command schema. See [CLI commands](../cli.md) for global flags and exit codes.

## why

Explain why a file, line, or commit exists by matching saved records, `Mental-Decision` trailers, teammate focus overlap, and recent commits by others.

<!-- cli:why -->
```text
mental why <path|sha|path:line>
```
<!-- /cli -->

```bash
mental why src/checkout/charges.js
```

```text
why src/checkout/charges.js
  Decision  Use idempotency keys for payments  (decisions/2026-12-26-use-idempotency-keys-for-payments.md)  ba4faa4
```

- Commit SHAs must be 7 to 40 hex characters. Mental treats `HEAD` as a path, not a commit.
- In a repository with a commit, records capture up to 50 changed or untracked paths at write time.
- Team sync adds overlapping teammate work. Without team sync, Mental can find recent commits by others on remote-tracking branches.

See [Find what you wrote](../search.md) and [See what teammates do](../pro/awareness.md).

## where

Print the active project root, project ID, and resolution mode without creating a project binding.

<!-- cli:where -->
```text
mental where
```
<!-- /cli -->

```bash
mental where
```

```text
root:    /home/ada/.mental/projects/6d454525-790f-4163-8b5c-93fae4d2f7fc
id:      6d454525-790f-4163-8b5c-93fae4d2f7fc
mode:    home
reason:  matched origin github.com/acme/shop at path
gitRoot: /home/ada/code/shop
```

- If the repository has no project identity yet, `where` prints a dash for the ID. First-run setup can still write files in your home folder.
- Resolution modes are `env` (`--dir` or `MENTAL_DIR`), `local` (`./.mental` after `mental local`), `home` (`~/.mental/projects/<uuid>`), and `personal` (`~/.mental` outside a repository).

See [Repositories and clones](../identity.md).

## status

Print the project snapshot, including notes, and refresh `status/current.md` when the snapshot changes.

<!-- cli:status -->
```text
mental status
```
<!-- /cli -->

```bash
mental status
```

```text
root:    /home/ada/.mental/projects/6d454525-790f-4163-8b5c-93fae4d2f7fc
mode:    home
git:     main (clean)
resume:  Add the idempotency key to POST /charges, then run the checkout tests
against: —
now:     Reproduced double-charge timeout
in the air:
  - [thread] Ask Ben who owns the refund webhook (attention/2026-12-26-ask-ben-who-owns-the-refund-webhook.md)
unsettled:
  - [open] Use idempotency keys for payments (decisions/2026-12-26-use-idempotency-keys-for-payments.md)
notes:
  none
```

- Creates the project identity on first run in a repository. Run `mental status` once in a fresh clone before calling [`mental import`](identity.md#import).
- Intended as a full snapshot, not a per-turn check. Use [`mental heartbeat`](daily.md#heartbeat) for routine orientation.

See [Repositories and clones](../identity.md), [Files and format](../files.md), and [Back up and move](../backup.md).

## pulse

Show a compact one-line summary for every bound project on this computer.

<!-- cli:pulse -->
```text
mental pulse
```
<!-- /cli -->

```bash
mental pulse
```

```text
shop  Add the idempotency key to POST /charges, then run the checkout tests  air:1  open:1
```

- Omits journal bodies so the output stays compact across many projects.
- Updates the baseline for recent changes in `mental heartbeat --json` and the dashboard for the active project only.

See [A working day](../daily.md) and [The local dashboard](../dashboard.md).

## list

List records in the active project, another bound project, or every bound project with type, status, tag, and date filters.

<!-- cli:list -->
```text
mental list
```

| Flag | What it does |
| --- | --- |
| `--type <value>` | Concept type (Decision, Attention, Note, Journal) |
| `--status <value>` | Only records with this status |
| `--tag <value>` | Only records with this tag |
| `--kind <value>` | Attention kind. One of `direction`, `concern`, `thread`, `verify`. |
| `--limit <value>` | Page size (default 50; integer >= 1) |
| `--offset <value>` | Skip this many rows (default 0) |
| `--all` | Return every row (cannot combine with `--limit`/`--offset`) |
| `--since <value>` | Only items on/after YYYY-MM-DD (local day) or an ISO timestamp, by frontmatter timestamp else mtime |
| `--on <value>` | Only items on this local day (YYYY-MM-DD) |
| `--project <value>` | Read one other project instead of the active one (id, id prefix, or name from bindings) |
| `--all-projects` | Read every bound project (rows carry `project`; paging applies to the union) |
<!-- /cli -->

```bash
mental list --type Decision
```

```text
[Decision] Use idempotency keys for payments (decisions/2026-12-26-use-idempotency-keys-for-payments.md)
```

- Uses the same filters and 50-row default page size as [`mental search`](daily.md#search).
- `--all` cannot be combined with `--limit` or `--offset`.
- An unknown `--type` or `--status` value prints `(none)` and exits `0`.

See [Find what you wrote](../search.md).

## show

Print a record's Markdown body and backlinks. Use the path from `mental list` or `mental search`. Add `--json` to include the frontmatter.

<!-- cli:show -->
```text
mental show <path>
```

| Flag | What it does |
| --- | --- |
| `--path <value>` | Bundle-relative OKF path |
<!-- /cli -->

```bash
mental show decisions/2026-12-26-use-idempotency-keys-for-payments.md
```

```text
[read] Use idempotency keys for payments  [Decision]
decisions/2026-12-26-use-idempotency-keys-for-payments.md

# Use idempotency keys for payments
…
```

- Backlinks from journal entries are currently omitted while the SQLite search index is active.

See [Find what you wrote](../search.md).

## relink

Ask the optional decision model to suggest links between one record (or recent records) and related decisions, notes, or attention items.

<!-- cli:relink -->
```text
mental relink [path] [--apply]
```

| Flag | What it does |
| --- | --- |
| `--apply` | Append high-confidence links to the file as markdown (default: dry run) |
<!-- /cli -->

```bash
mental relink decisions/2026-12-26-use-idempotency-keys-for-payments.md
mental relink decisions/2026-12-26-use-idempotency-keys-for-payments.md --apply
```

- Requires a configured decision model (`mental option decide key <KEY>`). Without a key, exits with code `1`.
- Runs as a dry run by default. Pass `--apply` to append high-confidence links as plain Markdown.
- Without a path, inspects the 5 most recently changed non-journal records (`decisions/`, `notes/`, and `attention/`).
- `relink` can send personal records to the model even with `mental option decide personal off`.

See [Decision models](../decide.md).

## extract

Ask the optional decision model to extract attention items or open decisions from a text file or `stdin`.

<!-- cli:extract -->
```text
mental extract <file|-> [--apply --tag <slug>]
```

| Flag | What it does |
| --- | --- |
| `--apply` | Write each proposal as an attention or open decision (default: dry run) |
| `--tag <value>` | Topic slug for written files (required with `--apply`) |
<!-- /cli -->

```bash
mental extract notes-meeting.txt
mental extract notes-meeting.txt --apply --tag checkout
```

- Requires a configured decision model (`mental option decide key <KEY>`). Without a key, exits with code `1`.
- Rejects inputs larger than 256 KiB. The model receives up to 60 lines after Mental removes common credential patterns.
- The default is a preview. `--apply` requires `--tag` and saves selected lines as record bodies, not the whole input.
- Refuses the personal folder if `mental option decide personal off` is set.

See [Decision models](../decide.md).

## retag

Ask the optional decision model to add one topic tag to untagged records using the project's existing tag vocabulary.

<!-- cli:retag -->
```text
mental retag [path] [--apply] [--limit N]
```

| Flag | What it does |
| --- | --- |
| `--apply` | Write the suggested tag into each file's frontmatter (default: dry run) |
| `--limit <value>` | Max untagged files to consider (default 40) |
<!-- /cli -->

```bash
mental retag
mental retag --apply --limit 20
```

- Requires a configured decision model (`mental option decide key <KEY>`). Without a key, exits with code `1`.
- Runs as a dry run by default. Pass `--apply` to add one tag to each untagged file's frontmatter without changing existing tags.
- `--limit` accepts `1` to `500` (default `40`). Needs an existing vocabulary: a tag used on at least 2 files, or a title word shared by at least 3 files.
- Refuses the personal folder if `mental option decide personal off` is set.

See [Decision models](../decide.md).

## schema

Print the machine-readable catalog of every `mental` command, or the parameter schema for one command.

<!-- cli:schema -->
```text
mental schema [command] --json
```
<!-- /cli -->

```bash
mental schema why --json
```

```json
{
  "ok": true,
  "data": {
    "command": {
      "name": "why",
      "group": "Lookup",
      "summary": "Decisions and hops that explain a path, a commit, or path:line. Reads anchors stored at write time and Mental-Decision trailers.",
      "usage": "mental why <path|sha|path:line>",
      "examples": [
        "mental why src/foo.ts --json",
        "mental why src/foo.ts:42 --json"
      ],
      "flags": [],
      "effects": "read_only",
      "rest": {
        "name": "target",
        "required": true,
        "mcpName": "target",
        "summary": "Repo path, commit SHA, or path:line"
      },
      "mcp": true,
      "aliasOf": null
    },
    "globals": [
      {"name": "json", "takesValue": false, "required": false, "summary": "Machine-readable { ok, data } | { ok, error }"},
      "…"
    ]
  }
}
```

- Always outputs JSON, even when you omit `--json`.
- Asking for an unknown command name exits with code `1`.

See [JSON and exit codes](../json.md).
