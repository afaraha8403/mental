# Write and manage records

Choose the right record type so your heartbeat stays readable and lasting facts stay easy to find. This page covers types, tags, updates, retirement, moves, deletes and credential redaction.

## Pick the right record type

Follow two questions to place any new item:

```mermaid
flowchart TD
  accTitle: Which Mental record type fits your information
  accDescr: For active work, pick Journal for a pause or stop and Attention for an open follow-up. For lasting knowledge, pick Decision for a choice with reasons and Note for a repository fact.
  Q1{Active work or lasting?}
  Q1 -->|Active work| Q2{Pause or stop?}
  Q2 -->|Yes| J[Journal]
  Q2 -->|No| A[Attention]
  Q1 -->|Lasting| Q3{Choice with reasons?}
  Q3 -->|Yes| D[Decision]
  Q3 -->|No| N[Note]
```

If you hesitate between a decision and a note, ask whether another option existed. A choice you could revisit later belongs in a decision. A fact about how something behaves belongs in a note.

## Good and bad examples

### Journal

A [journal](glossary.md#journal) entry records a pause with `mental park`, a stop with `mental handoff`, or a milestone with `mental journal`.

- **Good:** `--resume "Add the idempotency key to POST /charges, then run the checkout tests"`. It names the endpoint, the change and the check.
- **Bad:** `--resume "Keep working on checkout"`. The next chat has to rediscover where you stopped.

### Decision

A [decision](glossary.md#decision) saves a choice and why it won in `decisions/YYYY-MM-DD-<slug>.md`. New decisions start with `--status open` unless you pass `decided` or `deferred`.

- **Good:** `--title "Use idempotency keys for payments"` with `--body "Mobile clients retry POST /charges on slow networks. Cache Idempotency-Key responses for 24 hours."`. Both the rule and reason survive.
- **Bad:** `--body "Use idempotency keys"`. Repeating the title drops the reason, so nobody knows when the rule stops applying.

### Attention

An [attention item](glossary.md#attention-item) tracks an open follow-up in `attention/YYYY-MM-DD-<slug>.md` until you resolve it.

- **Good:** `--title "Ask Ben who owns the refund webhook" --kind thread --tag payments`. It names one open question and clears out once answered.
- **Bad:** `--title "DONE: Refund webhook uses Stripe" --kind thread --tag payments`. For new unresolved items, Mental warns on titles starting with `DONE`, `CLOSED`, `COMPLETE`, `COMPLETED`, `CORRECTION` or `LEDGER CORRECTION`. Save finished facts as notes or journal entries instead.

| Kind | Use it for | Heartbeat section |
| --- | --- | --- |
| `verify` | Check before shipping | `Needs eyes` |
| `direction` | Standing guidance from someone | `In the air` |
| `concern` | Risk or smell to revisit | `In the air` |
| `thread` | Open question | `In the air` |

Pass `--status later` to set an item aside, or `--status resolved` to clear it. The terminal still shows `verify` items under `Needs eyes` when you set them aside.

### Note

A [note](glossary.md#note) holds one durable repository fact in `notes/<slug>.md`, with no date in the filename.

- **Good:** `--title "The payment sandbox needs TLS 1.2"` with `--body "Sandbox requests fail on TLS 1.3. Set maxVersion to TLSv1.2 in test config."`. It stays true across tasks.
- **Bad:** `--title "Check sandbox TLS tomorrow"`. Notes never appear in the heartbeat, so a temporary task saved as a note gets forgotten.

## Tag your records

When creating a record with `mental decide`, `mental attention` or `mental note`, pass 1 to 3 comma-separated tags, such as `--tag payments,testing`. Each tag has 2 to 32 characters from `a-z`, `0-9`, `_` and `-`. Mental lowercases capital letters and turns spaces into hyphens.

Updating a record without `--tag` keeps its existing tags. `mental park --attention` creates an attention item without tags.

## Change a record

Run `mental decide` or `mental attention` again with the exact same `--title` to update that file. Updates need no `--body` or `--tag`:

```bash
mental decide \
  --title "Use idempotency keys for payments" \
  --status decided
```

```text
[decision] updated decisions/2026-12-26-use-idempotency-keys-for-payments.md
```

- Title matching is exact and case-sensitive. Pass `--path <file>` to target a specific decision or attention file regardless of title.
- Updating a `resolved` attention item without `--status` reopens it to `open`.
- Notes cannot be updated by title. Reusing an existing title fails:

```bash
mental note \
  --title "The payment sandbox needs TLS 1.2" \
  --body "Sandbox now supports TLS 1.3." \
  --tag payments,testing
```

```text
Note already exists: notes/the-payment-sandbox-needs-tls-1-2.md
```

To replace a note, write a new one and run `mental supersede`. To fix a typo, edit the file under `~/.mental/projects/<id>/`. Your next search refreshes the index.

## Retire, resolve or restore a record

Resolve finished loose ends and retire outdated decisions or notes. Retired items leave the heartbeat and rank last in search.

| Action | Works on | Result |
| --- | --- | --- |
| `--status resolved` | Attention | Leaves heartbeat, stays searchable |
| `mental supersede` | Decisions, notes | Marks old file [superseded](glossary.md#supersede), links replacement |
| `mental obsolete` | Decisions, notes | Marks file [obsolete](glossary.md#obsolete), no replacement |
| `mental supersede --restore` | Decisions, notes | Restores `decided` or `active` status |

Replace an outdated note with a newer one:

```bash
mental supersede notes/the-payment-sandbox-needs-tls-1-2.md \
  --by notes/the-payment-sandbox-supports-tls-1-3.md
```

```text
notes/the-payment-sandbox-needs-tls-1-2.md is now superseded by notes/the-payment-sandbox-supports-tls-1-3.md (kept on disk; hidden from heartbeat and ranked last in search)
```

Undo a retirement with `--restore`:

```bash
mental supersede notes/the-payment-sandbox-needs-tls-1-2.md --restore
```

```text
restored notes/the-payment-sandbox-needs-tls-1-2.md: superseded -> active
```

Restoring sets a decision to `decided` or a note to `active`, regardless of its earlier status. The newer file keeps its `- supersedes:` link. Without a replacement, use `mental obsolete`:

```bash
mental obsolete notes/the-payment-sandbox-needs-tls-1-2.md
```

```text
notes/the-payment-sandbox-needs-tls-1-2.md is now obsolete (kept on disk; hidden from heartbeat and ranked last in search)
```

Journals and attention items cannot be superseded or marked obsolete.

Other records and documents can still repeat what the old record said. Find them with `mental correct` and the path of the new record:

```bash
mental correct notes/the-payment-sandbox-supports-tls-1-3.md --was "TLS 1.2"
```

It lists each line that still says the old thing, in current records and in the Markdown and text files that git tracks. It changes nothing, and it leaves journals, retired records and changelogs alone. See [`mental correct`](cli/write.md#correct).

## How far you can trust a record

An agent writes most records, and some facts hold only for a while. Two marks on a decision or note show how far you can rely on it.

**A person checked it.** When you have read a record and it is right, say so to your agent, or run:

```bash
mental confirm notes/dev-server-port.md --by Sam
```

`mental show`, `search` and `list` then say `confirmed by a person`. If the title or text changes later, they say `edited since a person confirmed it` instead. Agents must not confirm a record on their own.

**It holds until a day.** Give a freeze, a workaround or a temporary limit its last day:

```bash
mental decide --title "Freeze the public API" --body "Partners test this month." \
  --status decided --tag api --until 2027-03-31
```

After that day, `heartbeat`, `brief`, `search`, `list`, `show` and `doctor` say that the record is past its date. Mental does not hide or change it. If it still holds, run `mental confirm <file> --until <new day>`, or `--until none` to take the date away. If it is over, run `mental obsolete <file>`.

**Age, last-checked state, and evidence.** `mental search`, `show`, `list` and `heartbeat` guardrails serve `ageDays` and `lastChecked` (`YYYY-MM-DD` when confirmed, or `never`), so an agent can verify old unconfirmed records before relying on them.

- **Unlinked supersession warnings:** when a new decision or note states in prose that it replaces or supersedes an older record, `mental decide` and `mental note` return `proposeSupersede` suggestions without mutating the older file. `search`, `show` and `doctor` flag unlinked superseded records with `possibleSupersession` and rank current records first.
- **Evidence dependencies (`--depends-on`):** pass repeatable `--depends-on` on `mental decide`, `mental note` or `mental attention` to name a `file:<rel>`, `commit:<sha>`, `pr:<num|owner/repo#num>`, `issue:<num|owner/repo#num>`, or GitHub PR/issue URL. `show`, `search` and `doctor` run local, zero-network checks for missing files, live constant or setting drift, git file edits since anchor commit, reverted commits, and local PR merges.
- **Opt-in remote PR/issue check:** pass `mental doctor --check-remote` (skipped with `--offline`) to query `api.github.com` for closed or merged PR/issue dependencies. Only `owner/repo` and the PR/issue number leave the machine; record text never leaves. Mental reports evidence drift and never auto-closes records.

Both marks use fields of the [Open Knowledge Format](files.md), `verified` and `stale_after`, so other tools that read this format understand them too.

## Move or delete a record

### Move a record to another project

Move a decision, attention item or note to another project with `mental move`:

```bash
mental move attention/2026-12-26-check-refund-retry-limit.md --to billing
```

```text
[move] attention/2026-12-26-check-refund-retry-limit.md -> billing:attention/2026-12-26-check-refund-retry-limit.md
```

If the target project already has a file with the same name, Mental appends `-2`. Journal files cannot move between projects.

### Delete a record

Mental has no delete command. Use `resolved`, `mental supersede` or `mental obsolete` to clear a record while keeping history.

To erase a record, run `mental where` and delete only that record's file, not the project folder. Your next search drops it from the index. [How sync works](pro/sync.md) holds back bulk deletes until you confirm, but other changes still sync.

## What Mental removes as a credential

Before writing to disk, Mental scans text and replaces strings that look like credentials with `[REDACTED:<kind>]`. This guard catches common formats, not every secret, so never paste real credentials on purpose.

This example uses made-up text to show what Mental catches without a local `.env` file:

```bash
mental note \
  --title "Sandbox debug token" \
  --body "Tested with Bearer tok_abcdef0123456789xyz. Prose password is hunter2secret." \
  --tag payments
```

```text
[note] wrote notes/sandbox-debug-token.md
```

Inspect the saved file with `mental show`:

```bash
mental show notes/sandbox-debug-token.md
```

```text
[read] Sandbox debug token  [Note]
notes/sandbox-debug-token.md

# Sandbox debug token

Tested with [REDACTED:bearer] Prose password is hunter2secret.
```

| Replaced with `[REDACTED:<kind>]` | Not detected |
| --- | --- |
| Private key blocks | Plain-English passwords |
| GitHub, Slack, AWS, OpenAI and Mental tokens | Long hex strings like commit hashes |
| Bearer tokens, JWTs and URL passwords | File paths with usernames |
| Long mixed letter-and-digit tokens | `.env` values under 8 characters |
| Values from local `.env*` files | Names, emails and customer data |

Mental reads `.env*` files up to two folders deep, skipping example and template files, and redacts values of 8 or more characters. Redaction scans titles, bodies, resumes and metadata flags, not `--tag` or `--ref`, and skips `.env*` files in another repository when you pass `--project`.

Pass `--no-redact` only when a harmless string triggers a false positive. Mental skips redaction and returns `redact: false` in the JSON result.

> [!WARNING]
> Mental removes the same shapes before it sends text to a configured [decision model](decide.md), but it cannot recognize every secret. If a real secret lands in a record, rotate it at the provider first. Remove it from the file and check any shared copies. `mental doctor --fix` catches only some credential patterns.

## Less common cases

### Titles with accents or non-Latin letters

File names use only ASCII letters, digits and hyphens, so they work on every system. Accents are dropped: `Café crème` becomes `cafe-creme`. A title in another script gets a short code at the end, such as `untitled-77710aed.md` or `redis-e5960eac.md`, so two of them never collide. The record keeps the full title, and `mental search` finds it by its own words. Pass `--slug` for a readable name.

The same code is added when two long titles have the same first 60 characters.

### Keeping a record out of team sync

Pass `--private` on a decision, attention item or note to keep it out of [team sync](pro/team.md). It still enters `mental backup` and `mental handoff --share`.

## Where to go next

- [Find what you wrote](search.md): query records by keyword, tag, type or commit.
- [Files and format](files.md): inspect the exact YAML header and Markdown format of every record type.
- [Decision models](decide.md): check what text leaves your computer when an optional decision model is set.
