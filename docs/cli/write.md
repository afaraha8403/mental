# Write commands

These commands append journal checkpoints, create notes, retire or move records, and support commit trailers. See [CLI commands](../cli.md) for global flags and exit codes.

## journal

Append a dated checkpoint to today's journal. Like [`mental park`](daily.md#park) and [`mental handoff`](daily.md#handoff), `journal` stops the focused clock when Mental Track is on.

<!-- cli:journal -->
```text
mental journal --title <text> --resume <text>
```

| Flag | What it does |
| --- | --- |
| `--title <value>` | Required. Title of the entry |
| `--resume <value>` | Required. Exact next action — open loops: none or list |
| `--body <value>` | Text of the entry or record |
| `--title-internal <value>` | Internal time-entry title |
| `--body-internal <value>` | Internal time-entry detail |
| `--title-external <value>` | Customer-ready time-entry title |
| `--body-external <value>` | Customer-ready time-entry detail |
| `--billable <value>` | Billable h:mm override, or suggested (last_seen elapsed); defaults to wall |
| `--project-name <value>` | Project/client label for reports and exports |
| `--against <value>` | Repo-relative plan path (no ..) |
| `--via <value>` | Short client token (cursor, claude-code, copilot, codex, opencode, antigravity, mcp, cli). Not a session id. |
| `--ref <value>` | Link to the full session (https URL or repo-relative path). Repeatable. Never fetched. |
| `--no-redact` | Store text as given. Logged on the result. Default redacts obvious credentials locally. |
<!-- /cli -->

```bash
mental journal \
  --title "Wired idempotency key into charges client" \
  --resume "Run the checkout tests against the payment sandbox" \
  --body "Passed key header on POST /charges."
```

```text
[journal] appended journal/2026-12-26.md
```

- `journal` updates the active resume line without printing the full heartbeat summary.
- Like `park` and `handoff`, it redacts common credential shapes locally unless you pass `--no-redact`.

See [A working day](../daily.md).

## note

Create a durable project note for facts, constraints, or runbook details that do not fit a decision or loose end.

<!-- cli:note -->
```text
mental note --title <text>
```

| Flag | What it does |
| --- | --- |
| `--title <value>` | Required. Title of the note. An existing title is refused |
| `--status <value>` | Default: active. One of `draft`, `active`, `superseded`, `obsolete`. |
| `--description <value>` | One line for lists and search (default: the title) |
| `--body <value>` | Text of the entry or record |
| `--slug <value>` | File name to use instead of one made from the title |
| `--tag <value>` | Required: 1–3 comma-separated topic slugs. |
| `--project <value>` | File into another project's bundle instead of the active one (id, id prefix, or name from bindings) |
| `--ref <value>` | Link to the full session (https URL or repo-relative path). Repeatable. Never fetched. |
| `--no-redact` | Store text as given. Logged on the result. Default redacts obvious credentials locally. |
| `--private` | Write visibility: private, so this record never goes to teammates through Mental Pro |
<!-- /cli -->

```bash
mental note \
  --title "The payment sandbox needs TLS 1.2" \
  --tag payments,sandbox \
  --body "Set TLS 1.2 in the test client when calling the payment sandbox."
```

```text
[note] wrote notes/the-payment-sandbox-needs-tls-1-2.md
```

- `note` never updates an existing file. If the filename derived from the title or `--slug` already exists, the command exits with code `1`. Write a new note and retire the old one with [`mental supersede`](#supersede).
- Note filenames do not include a date prefix.
- Creating a note requires `--tag` with 1 to 3 comma-separated slugs.
- `--private` stops Mental Pro team sync from sharing the note with teammates.

See [Decisions, notes, loose ends](../records.md).

## supersede

Mark an older decision or note as superseded by a newer one. Both files stay on disk, and Mental links them together.

<!-- cli:supersede -->
```text
mental supersede <old> --by <new> [--restore]
```

| Flag | What it does |
| --- | --- |
| `--by <value>` | The newer note or decision that replaces it (required unless `--restore`) |
| `--restore` | Make it current again (decided for decisions, active for notes) |
<!-- /cli -->

```bash
mental supersede notes/the-payment-sandbox-needs-tls-1-2.md \
  --by notes/the-payment-sandbox-supports-tls-1-3.md
```

```text
notes/the-payment-sandbox-needs-tls-1-2.md is now superseded by notes/the-payment-sandbox-supports-tls-1-3.md (kept on disk; hidden from heartbeat and ranked last in search)
```

- `supersede` works on decisions and notes only. Passing a journal or attention item exits with code `1`.
- Superseded records stay on disk, drop out of `heartbeat`, and rank last on each page of a single-project search.
- `--restore` returns the older file to `decided` (for decisions) or `active` (for notes), leaving the `supersedes` link in the newer file untouched.

See [Decisions, notes, loose ends](../records.md).

## obsolete

Mark a decision or note as obsolete when it no longer applies and nothing replaces it.

<!-- cli:obsolete -->
```text
mental obsolete <file> [--restore]
```

| Flag | What it does |
| --- | --- |
| `--restore` | Make it current again (decided for decisions, active for notes) |
<!-- /cli -->

```bash
mental obsolete notes/the-payment-sandbox-supports-tls-1-3.md
```

```text
notes/the-payment-sandbox-supports-tls-1-3.md is now obsolete (kept on disk; hidden from heartbeat and ranked last in search)
```

```bash
mental obsolete notes/the-payment-sandbox-supports-tls-1-3.md --restore
```

```text
restored notes/the-payment-sandbox-supports-tls-1-3.md: obsolete -> active
```

- `obsolete` works on decisions and notes only. Passing a journal or attention item exits with code `1`.
- Obsolete records stay on disk, drop out of `heartbeat`, and rank last on each page of a single-project search.

See [Decisions, notes, loose ends](../records.md).

## move

Move a decision, note, or attention item from the active project into another bound project, keeping its timestamp and body.

<!-- cli:move -->
```text
mental move <path> --to <project>
```

| Flag | What it does |
| --- | --- |
| `--to <value>` | Required. Target project (id, id prefix, or name from bindings) |
| `--path <value>` | Bundle-relative OKF path |
<!-- /cli -->

```bash
mental move attention/2026-12-26-ask-ben-who-owns-the-refund-webhook.md --to billing
```

```text
[move] attention/2026-12-26-ask-ben-who-owns-the-refund-webhook.md -> billing:attention/2026-12-26-ask-ben-who-owns-the-refund-webhook.md
```

- `move` accepts decisions, notes, and attention items. Moving a journal file fails with exit code `2`.
- `--to` accepts a bound project UUID, unique UUID prefix, or project name.

See [Repositories and clones](../identity.md).

## trailer

The installed hooks run this. You do not need it.

<!-- cli:trailer -->
```text
mental trailer
```
<!-- /cli -->

See [Settings and variables](../config.md) to enable or disable commit trailers.
