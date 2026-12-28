# Files and format

Mental stores continuity records as plain Markdown files under `~/.mental/` by default. It keeps caches under `${XDG_CACHE_HOME:-~/.cache}/mental/`. This page maps the main files, shows each record type, and explains which manual edits are safe.

## Where Mental stores files

Mental writes records outside your repository by default so they never pollute `git status`. Each git repository maps to one folder under `~/.mental/projects/<id>/`, and work outside git lives directly under `~/.mental/`.

```text
~/.mental/
  bindings.json                   repository-to-project map
  config.json                     options and decision-model keys (mode 0600)
  pro.json                        Mental Pro login profiles (mode 0600)
  dashboard.json                  local dashboard address and process ID
  claude-profiles.json            saved Claude profile links, when used
  journal/ decisions/ attention/ notes/ status/ index.md
                                  personal bundle (work outside git)
  projects/<id>/
    journal/2026-12-26.md         one file per local day, one section per entry
    decisions/*.md                one file per decision
    attention/*.md                one file per attention item
    notes/*.md                    one file per note
    status/current.md             derived snapshot written by `mental status`
    index.md                      generated table of contents
    conflicts/                    your local copies when Mental Pro sync conflicts
    conflicts/deleted/            local copies of files deleted on another computer
    time.sqlite                   tracked hours, kept after you turn Track off

<repository>/
  .mental-id                      optional gitignored pin written by remap, link, or split
  .mental/                        optional gitignored local bundle created by `mental local`
    .mental-local                 tells Mental to use `./.mental`, and holds the project ID

${XDG_CACHE_HOME:-~/.cache}/mental/
  <id>.sqlite                     Mental Pro sync ledger (do not delete while syncing)
  pro/<prj_id>/peers/             read-only copies of teammates' shared notes
  search, frontmatter, git, pulse, and update caches
```

Markdown files use your account's default permissions. On POSIX, Mental writes `config.json` and `pro.json` with mode `0600` (owner read and write only). Mental does not encrypt records at rest, so protect `~/.mental/` on shared computers.

### Files inside `~/.mental/`

The first six rows start in `~/.mental/projects/<id>/`. The other paths start in `~/.mental/`.

| Path | What deletion removes | Backup | Pro sync |
| --- | --- | --- | --- |
| `journal/YYYY-MM-DD.md` | All local entries for that day | Yes | By entry |
| `decisions/`, `attention/`, `notes/` | Selected records; deletions sync | Yes | By file |
| `status/current.md` | Snapshot; run `mental status` to rebuild | No | After `status` |
| `index.md` | Generated table of contents; safe to delete | No | No |
| `conflicts/`, `conflicts/deleted/` | Conflicting or deleted copies; review first | Yes | No |
| `time.sqlite` | Your only copy of tracked hours | No | No |
| Personal records | Personal entries and files | Yes | Personal link only |
| `bindings.json` | Project links, including path-only links | IDs, names, origins | No |
| `config.json` | Options and model keys | No | No |
| `pro.json` | Local logins on this computer | No | No |
| `dashboard.json` | Dashboard address; safe when stopped | No | No |
| `claude-profiles.json` | Saved Claude profile paths | No | No |

File sync skips dotfiles, non-Markdown files, and local `Sync conflict` items. Personal records use the same four record folders outside git and never go to a team. Never copy `pro.json` between computers.

### Files in your repository and cache

| Path | Purpose | Delete and backup | Mental Pro sync |
| --- | --- | --- | --- |
| `<repository>/.mental-id` | Pins a clone to one project UUID | Deleting restores origin or path matching; not in backup | Never syncs |
| `<repository>/.mental/` | Opt-in local bundle with `.mental-local` marker | `git clean -fdx` deletes it. Backup and share include it. | Syncs only if linked |
| Search, frontmatter, git, pulse, and update caches | Speed up queries and track changes since your last pulse | Rebuildable; deleting the pulse marker loses the comparison point. Not in backup. | Never syncs |
| Cache folder `<id>.judged.json` | Proposals that your agent rejected or used | Deleting offers them once more. Not in backup. | Never syncs |
| Cache folder `<id>.failures.json` | Error lines of commands that failed, when the option `failures` is on | Safe to delete. Not in backup. | Never syncs |
| Cache folder `<id>.sqlite` | Tracks Mental Pro sync progress per project | Do not delete while syncing; not in backup | Local sync state |
| Cache folder `pro/<prj_id>/peers/` | Read-only copies of teammates' records | Not in backup. Deleting can leave gaps until a full sync. | Pulled from team sync |

> [!WARNING]
> Never place `~/.mental/` inside Dropbox, iCloud, OneDrive, or Syncthing. File-sync daemons can corrupt `bindings.json` and SQLite databases. Use [Back up and move](backup.md) or [Mental Pro](pro.md) to move records across computers.

To switch to local storage, run `mental local --import`. The home copy stays. To delete it as well, run `mental local --move --delete-home`. Mental deletes it only when every record and every hour is in `./.mental/` and no other clone on this computer uses it.

Without `node:sqlite` in your Node runtime, Mental Pro syncs journal files only.

## Record file formats

Every record is a Markdown file with a YAML header between `---` lines. Filenames and journal section times use your local clock, and `timestamp` fields use UTC.

### Decision

Path: `decisions/2026-12-26-use-idempotency-keys-for-payments.md`

```markdown
---
type: Decision
title: Use idempotency keys for payments
description: Use idempotency keys for payments
tags: [payments]
timestamp: "2026-12-26T20:49:01.366Z"
status: decided
via: cli
head: bbdd575f55f805a831278f3f7eabbda645f83683
---
# Use idempotency keys for payments

Retry requests reuse the same key so checkout never charges a customer twice.
```

### Attention item

Path: `attention/2026-12-26-ask-ben-who-owns-the-refund-webhook.md`

```markdown
---
type: Attention
title: Ask Ben who owns the refund webhook
description: Refund retries may need the same idempotency check.
tags: [payments]
timestamp: "2026-12-26T20:49:01.438Z"
status: open
kind: verify
against: src/checkout.js
via: cli
head: bbdd575f55f805a831278f3f7eabbda645f83683
---
# Ask Ben who owns the refund webhook
```

### Note

Notes have no date prefix in their filename. Path: `notes/the-payment-sandbox-needs-tls-1-2.md`

```markdown
---
type: Note
title: The payment sandbox needs TLS 1.2
description: The payment sandbox needs TLS 1.2
tags: [payments]
timestamp: "2026-12-26T20:49:01.507Z"
status: active
head: bbdd575f55f805a831278f3f7eabbda645f83683
---
# The payment sandbox needs TLS 1.2

Older test runners fail against the sandbox endpoint unless TLS 1.2 is enabled.
```

### Journal day

One file per local date holds every journal, park, and handoff entry written that day. Path: `journal/2026-12-26.md`

```markdown
---
type: Journal
title: Journal — 2026-12-26
description: Work log for 2026-12-26.
tags: [journal]
timestamp: "2026-12-26T20:49:01.660Z"
status: active
---
# 2026-12-26

## 15:49 — Parked
Hop: park
Via: cli
Head: bbdd575f55f805a831278f3f7eabbda645f83683
Resume: Finish the retry check in POST /charges

## 15:49 — Add idempotency key to checkout
Via: cli
Head: bbdd575f55f805a831278f3f7eabbda645f83683
Wired request keys into the payment helper.

Against: src/checkout.js
Resume: Add the idempotency key to POST /charges, then run the checkout tests
```

## Header and journal fields

### YAML header fields

| Field | Used on | Meaning |
| --- | --- | --- |
| `type` | All records | `Decision`, `Attention`, `Note`, or `Journal` |
| `title`, `description` | All records | Display title and one-line summary |
| `tags` | All records | Flat list like `[payments, checkout]`. `--tag` takes 1 to 3 slugs of 2 to 32 characters each. |
| `timestamp` | All records | UTC write time in ISO 8601 format. Restore compares timestamps for non-journal records. |
| `status` | All records | Attention: `open`, `later`, `resolved`; Decision: `open`, `deferred`, `decided`, `superseded`, `obsolete`; Note: `active`, `superseded`, `obsolete`; Journal: `active` |
| `kind`, `from`, `against` | Attention items | Attention kind (`direction`, `concern`, `thread`, `verify`), author or source, related path |
| `via` | Decisions, attention items | Writing host |
| `head`, `paths` | Decisions, attention items, notes | Git commit SHA and the paths passed with `--about`, or else the changed and newly added paths at write time. An update adds paths; `--about` replaces them. |
| `superseded_by` | Decisions, notes | Relative path of the replacing file written by `mental supersede` |
| `stale_after` | Decisions, notes | First moment the record no longer holds, from `--until`. `--until 2027-03-31` stores the start of 1 April in your time zone. |
| `verified` | Decisions, notes | Who checked the record and when, as `{ by: "human:Sam", at: "…" }`. Written by `mental confirm`. Without `--by` the name is `unnamed`. |
| `verified_hash` | Decisions, notes | Hash of the title and text that the person checked, so that Mental sees a later edit |
| `generated` | Decisions | Time of the last change that Mental made to a text after a person checked it |
| `visibility` | All records | `private` keeps the file out of team sync, not backups or `handoff --share`. It covers a whole journal day. |
| `redact` | Decisions, attention items, notes | `false` when written with `--no-redact` to keep credential-shaped text |

### Journal section lines

| Line | Meaning |
| --- | --- |
| `## HH:MM — Title` | Entry heading in local 24-hour time; repeated minutes append `-2`, `-3` in links |
| `Hop:` | `mental park` writes `Hop: park`. Journal and handoff entries omit it. |
| `Via:` | Host or import label that wrote the entry |
| `Head:` | Git commit SHA when written |
| `Paths:` | Paths passed with `--about`, or else the changed and newly added paths at write time |
| `Ref:` | Optional URL or reference passed with `--ref` |
| `Against:` | Target file or area passed with `--against` |
| `Resume:` | Next concrete step; the last `Resume:` line in the latest journal drives `mental heartbeat` |

## Links between records

Mental writes a link as a path from the file that holds it, such as `../decisions/2026-12-26-use-sqlite.md`. The link opens in any Markdown viewer. A path that starts with `/` counts from the project folder.

Mental 0.17 and older wrote `decisions/2026-12-26-use-sqlite.md` without the `../`. Mental still reads those links. `mental doctor --fix` rewrites them, except in journals.

## Safe edits by hand

You can open any record in your editor. Mental reindexes changed files before the next search.

### Safe manual edits

- Edit Markdown body text, `title`, `description`, `tags`, or `status` on any decision, attention item, or note.
- Add `visibility: private` to a YAML header to keep that file out of team sync.
- Delete only records you no longer want on any computer. Mental Pro sync propagates deletions of decisions, attention items, and notes. It can hold large deletions for confirmation.

### Edits that need care

- Keep YAML headers flat with single-line values and `[api, payments]` tag lists. Team sync skips files whose header cannot be parsed.
- Never put a `## ` heading inside a journal entry body. Mental splits journal entries on `## ` lines.
- Editing or deleting an older journal entry does not remove it from your other computers on Mental Pro. Journal sync merges entries by text.
- Remember that Mental only removes text matching built-in credential shapes during CLI writes, not during manual edits.

### Files you should not edit by hand

- `status/current.md` and `index.md`: `mental status` rewrites the snapshot. Mental creates the index only when it is missing.
- `time.sqlite`: use `mental track` commands instead.
- `bindings.json`: use `mental remap`, `mental split`, or `mental link`.
- `pro.json`: never edit or copy between computers. Copying login tokens triggers a `device_cloned` lock.

> [!NOTE]
> `mental restore` and `mental import` append merged journal entries to the day file. An imported entry can become your current `Resume:`. Write a new `mental park` or `mental handoff` after restoring onto a computer with newer work.

See [Back up and move](backup.md), [Repositories and clones](identity.md), and [How sync works](pro/sync.md).
