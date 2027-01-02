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
| `--about <value>` | Repo path this record explains, for `mental why`. Repeatable. Replaces the guess from changed files. |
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
| `--via <value>` | Short client token (cursor, claude-code, copilot, codex, opencode, antigravity, mcp, cli). Not a session id. |
| `--project <value>` | File into another project's bundle instead of the active one (id, id prefix, or name from bindings) |
| `--ref <value>` | Link to the full session (https URL or repo-relative path). Repeatable. Never fetched. |
| `--depends-on <value>` | Evidence this record depends on (`file:&lt;rel>`, `commit:&lt;sha>`, `pr:&lt;num\|owner/repo#num>`, `issue:&lt;num\|owner/repo#num>`, or GitHub URL). Repeatable. |
| `--until <value>` | Last day this holds (YYYY-MM-DD), for a freeze or a workaround. After it Mental says so. `none` takes the date away |
| `--about <value>` | Repo path this record explains, for `mental why`. Repeatable. Replaces the guess from changed files. |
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

## correct

After a decision or a note changed, find the places that still repeat the old claim.

<!-- cli:correct -->
```text
mental correct <current record> [--was <old words>]
```

| Flag | What it does |
| --- | --- |
| `--was <value>` | Exact words of the old claim. Repeatable. Default: what differs in the titles of the records it replaced |
<!-- /cli -->

```bash
mental correct decisions/2026-12-27-use-postgres-for-the-ledger.md
```

```text
[doc] docs/setup.md:14  The ledger is one SQLite file next to the app.
[record] notes/back-up-the-ledger.md:12  Copy the SQLite file of the ledger every night.
Looked for: sqlit
2 place(s) still say the old thing. Correct them and run this again. History left as it is: 3 line(s).
```

- Without `--was`, it takes the old claim from the titles of the records that this one replaced. It looks for the words that the new title dropped in text about the same subject. When the new title dropped more than 4 words, it asks for `--was`. With `--was "port 4100"`, it looks for those exact words.
- It reads current decisions, notes and open attention items, and the tracked text files in your repository, such as Markdown. It does not read source code.
- A line that seems to say the old thing is over, such as "we used to run SQLite", is listed apart.
- It changes nothing. Your agent corrects the places and runs the command again until none is left.
- `--was` matches whole numbers and the start of words: `4100` does not find `41000`, and `postgres` finds `PostgreSQL`.
- Documents larger than 1 MB are not read. The output names them (`data.notRead` in JSON).

See [Decisions, notes, loose ends](../records.md).

## distill

Find lasting facts in finished work, so that the next session does not have to learn them again.

<!-- cli:distill -->
```text
mental distill [--since <day>] [--limit N]
```

| Flag | What it does |
| --- | --- |
| `--since <value>` | Read work from this day on (YYYY-MM-DD; default: the last 60 days) |
| `--limit <value>` | Most items to list (1 to 50, default 8) |
<!-- /cli -->

```bash
mental distill --json > plan.json
# the agent keeps the few that matter and writes a title and a tag for each
mental apply plan.json --via claude-code
```

- Reads the journal entries and closed attention items of the last 60 days. It lists sentences that state a rule, a limit or a surprise, and leaves out reports such as "fixed the test".
- Prints a [plan for your agent to judge](../agents.md#let-your-agent-judge) and writes nothing. It needs no key and calls no model.
- A sentence that a current note or decision already covers is left out. So is one that was approved or rejected before.
- Each note that `mental apply` writes links to the journal day or the item that it came from.

See [Decisions, notes, loose ends](../records.md).

## apply

Write the items that were approved in a plan from [`mental relink`](lookup.md#relink), `retag`, `extract` or `distill`.

<!-- cli:apply -->
```text
mental apply <plan.json|->
```

| Flag | What it does |
| --- | --- |
| `--via <value>` | Short client token (cursor, claude-code, copilot, codex, opencode, antigravity, mcp, cli). Not a session id. |
<!-- /cli -->

```bash
mental retag --json > plan.json
# the agent sets "approved": true on the right items
mental apply plan.json --via claude-code
```

```text
applied  tag    notes/dev-server-port.md
1 applied, 0 skipped, 0 rejected, 3 left without a decision
```

- Only items with `"approved": true` are written. Items with `"rejected": true` are not offered again on this computer.
- An item is skipped, with its reason, when a file it is about changed since the plan was made. The other items still run.
- `apply` accepts the plan itself or the whole JSON answer that holds it.

See [Let your agent judge](../agents.md#let-your-agent-judge).

## confirm

Record that a person checked a note or decision and found it right.

<!-- cli:confirm -->
```text
mental confirm <file> [--by <name>] [--until <day>] [--undo]
```

| Flag | What it does |
| --- | --- |
| `--by <value>` | Who checked it (stored in the file) |
| `--until <value>` | Last day this holds (YYYY-MM-DD), for a freeze or a workaround. After it Mental says so. `none` takes the date away |
| `--undo` | Take the confirmation away |
<!-- /cli -->

```bash
mental confirm notes/dev-server-port.md --by Sam
```

```text
[note] confirmed notes/dev-server-port.md
```

- An agent runs `confirm` only when a person says that they checked the record. It never confirms its own work.
- Any later change of the title or the text cancels the confirmation. New tags, a new status and links to other records do not.
- `show`, `search` and `list` add `trust: "confirmed"`, or `trust: "changed"` when the text was edited after the confirmation.
- `--until` sets or moves the last day the record holds. `--until none` takes the date away.

See [How far you can trust a record](../records.md#how-far-you-can-trust-a-record).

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
